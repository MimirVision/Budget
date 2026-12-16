/**
 * What an account's balance is now. One rule, used everywhere (Kontoer, the sidebar, Kredittkort and the card pots
 * in Budsjett), so the numbers always agree:
 *
 *   A synced account: exactly the balance the bank reports. The bank is the truth.
 *   Otherwise: the newest balance there is (a file's, one you typed in, or a card's last bill), on the day it's
 *   from, plus what has happened since. Without any, the transactions added up.
 */
import { get, run, type DB } from './db.ts';
import { addDays, todayISO } from '../shared/months.ts';

export interface Anchor {
  /** The account's balance on `date`, in its own sign (a card's debt is negative). */
  balance: number;
  date: string;
  /** sync: from the bank connection. csv: a file's balance. manual: typed in (Kredittkort → Oppdater). bill: a card's
   *  bill entered from the bank (what was owed the day it closed). */
  source: 'sync' | 'csv' | 'manual' | 'bill';
  /** A typed-in balance can be removed again. */
  id?: number;
}

/** Rows that only exist to make the app's own sum match a bank's: not real money moving. */
const NOT_REAL = "t.payee NOT IN ('Startsaldo', 'Saldojustering') AND t.source NOT IN ('cardsync', 'freshstart')";
/** How long a bank can take to book something the app already knows about. */
const BOOKING_DAYS = 10;

/**
 * The newest balance there is for the account: typed in, the bank's, or (a card) the last bill entered. On the same
 * day, what you typed wins, then the bank's.
 */
export function anchorFor(db: DB, accountId: number): Anchor | null {
  const typed = get<{ id: number; balance: number; date: string }>(
    db,
    'SELECT id, balance, date FROM balance_checks WHERE account_id = ? ORDER BY date DESC, id DESC LIMIT 1',
    accountId,
  );
  const acc = get<{ bank_balance: number | null; bank_balance_at: string | null; synced: number }>(
    db,
    'SELECT bank_balance, bank_balance_at, EXISTS(SELECT 1 FROM connection_accounts WHERE account_id = accounts.id) AS synced FROM accounts WHERE id = ?',
    accountId,
  );
  const bank: Anchor | null =
    acc && acc.bank_balance !== null && acc.bank_balance_at
      ? { balance: acc.bank_balance, date: acc.bank_balance_at.slice(0, 10), source: acc.synced ? 'sync' : 'csv' }
      : null;
  // A synced account: the bank's word is the only one.
  if (bank?.source === 'sync') return bank;
  const manual: Anchor | null = typed ? { balance: typed.balance, date: typed.date, source: 'manual', id: typed.id } : null;
  const last = get<{ closed: string; amount: number }>(
    db,
    'SELECT closed, amount FROM card_statements WHERE account_id = ? ORDER BY closed DESC, id DESC LIMIT 1',
    accountId,
  );
  const bill: Anchor | null = last ? { balance: -last.amount, date: last.closed, source: 'bill' } : null;
  const rank = { manual: 0, sync: 1, csv: 1, bill: 2 } as const;
  return (
    [manual, bank, bill]
      .filter((a): a is Anchor => !!a)
      .sort((a, b) => b.date.localeCompare(a.date) || rank[a.source] - rank[b.source])[0] ?? null
  );
}

export interface BalanceNow {
  balance: number;
  anchor: Anchor | null;
  /** The transactions since the budget start added up (what the app has on its own). */
  appBalance: number;
}

export function balanceNow(db: DB, accountId: number, today = todayISO()): BalanceNow {
  const start = get<{ value: string }>(db, "SELECT value FROM settings WHERE key = 'budget_start'")?.value ?? '0000-01-01';
  const appBalance = get<{ s: number }>(
    db,
    "SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND date >= ? AND date <= ? AND source != 'cardsync'",
    accountId,
    start,
    today,
  )!.s;
  const anchor = anchorFor(db, accountId);
  if (!anchor || anchor.date > today) return { balance: appBalance, anchor: null, appBalance };
  // A synced account shows exactly what the bank says, nothing added and nothing taken away.
  if (anchor.source === 'sync') return { balance: anchor.balance, anchor, appBalance };
  const since = get<{ s: number }>(
    db,
    `SELECT COALESCE(SUM(t.amount), 0) AS s FROM transactions t WHERE t.account_id = ? AND t.date > ? AND t.date <= ? AND ${NOT_REAL}`,
    accountId,
    anchor.date,
    today,
  )!.s;
  // A file's balance has only what the bank had booked. What the app made itself (the other half of a transfer
  // you marked, something typed in) from just before isn't in it yet. A balance you typed in from the bank's app is.
  const notBooked =
    anchor.source === 'manual' || anchor.source === 'bill'
      ? 0
      : get<{ s: number }>(
          db,
          `SELECT COALESCE(SUM(t.amount), 0) AS s FROM transactions t
            WHERE t.account_id = ? AND t.source IN ('manual', 'transfer') AND t.external_id IS NULL AND t.import_hash IS NULL
              AND t.date > ? AND t.date <= ? AND ${NOT_REAL}`,
          accountId,
          addDays(anchor.date, -BOOKING_DAYS),
          anchor.date,
        )!.s;
  return { balance: anchor.balance + since + notBooked, anchor, appBalance };
}

/** What is owed on a card now (positive), by the same rule. */
export function cardOwed(db: DB, accountId: number, today = todayISO()): number {
  return -balanceNow(db, accountId, today).balance;
}

/**
 * A balance from a bank sync. Its date is the day the bank says it's from, or else the day the number last changed:
 * a balance that hasn't moved while new transactions came in is older than they are (DNB's can be days behind),
 * so it keeps its date and what came after is added on top of it.
 */
export function recordBankBalance(db: DB, accountId: number, balance: number, balanceDate?: string, today = todayISO()) {
  const prev = get<{ bank_balance: number | null; bank_balance_at: string | null }>(
    db,
    'SELECT bank_balance, bank_balance_at FROM accounts WHERE id = ?',
    accountId,
  );
  const at = balanceDate
    ? `${balanceDate} 23:59:59`
    : prev?.bank_balance === balance && prev.bank_balance_at
      ? prev.bank_balance_at
      : `${today} 23:59:59`;
  run(db, 'UPDATE accounts SET bank_balance = ?, bank_balance_at = ? WHERE id = ?', balance, at, accountId);
}

/** You typed in what the bank says the balance is (a card: what's owed). It counts until the bank gives a newer one. */
export function setBalance(db: DB, accountId: number, balance: number, date = todayISO()): number {
  return Number(run(db, 'INSERT INTO balance_checks(account_id, balance, date) VALUES (?, ?, ?)', accountId, Math.round(balance), date).lastInsertRowid);
}

export function removeBalance(db: DB, accountId: number, id: number) {
  run(db, 'DELETE FROM balance_checks WHERE id = ? AND account_id = ?', id, accountId);
}

/** Every account's balance now, for Kontoer and the sidebar. */
export function balancesNow(db: DB, ids: number[], today = todayISO()): Map<number, BalanceNow> {
  return new Map(ids.map((id) => [id, balanceNow(db, id, today)]));
}

