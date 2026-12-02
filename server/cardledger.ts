/**
 * The credit card ledger: which bill each purchase lands on, when that bill must be paid to stay interest-free,
 * and what each payment paid down.
 *
 * Norwegian cards work like this: purchases are collected over a billing period that closes on a fixed day
 * (fakturadato). The bill for that period is due some days later (forfall). Pay all of it by then and there's no
 * interest; otherwise interest is charged on it, usually from the purchase date. Payments go to the oldest bill
 * first.
 *
 * What's owed now comes from one place (balanceNow: the bank's newest balance, or one you typed in, plus what has
 * happened since). This only splits it up: payments go to the oldest debt first, so what's still owed is the newest
 * purchases. With the bill entered from the bank, the bill's part is exactly what's left of it after the payments
 * since; the rest is newer purchases. Whatever the purchases the app has don't explain is one line of its own.
 */
import { all, get, type DB } from './db.ts';
import { addDays, addMonths, dayDiff, daysInMonth } from '../shared/months.ts';
import { closeIn, closesAround, dueFor } from '../shared/carddates.ts';

export { closeIn, closesAround, dueFor };

export interface CardTerms {
  statement_day: number | null;
  due_day: number | null;
  interest_rate: number | null; // hundredths of a percent a year
  credit_limit: number | null; // øre
  free_days: number | null;
  min_pay_pct: number | null; // hundredths of a percent
  min_pay_kr: number | null; // øre
}

/** A bill as the bank states it. */
export interface CardStatement {
  id: number;
  account_id: number;
  closed: string;
  due: string;
  amount: number;
  minimum: number | null;
  balance: number | null;
  balance_date: string | null;
  created_at: string;
}

export interface Purchase {
  /** The transaction, or a negative id for an amount the app only knows from the bank's numbers. */
  id: number;
  date: string;
  payee: string;
  amount: number;
  /** Still unpaid of this purchase (payments go to the oldest bill first, and its oldest purchases first). */
  left: number;
  /** Must be paid by this date to stay interest-free: the due date of its bill. */
  due: string;
  /** Days from today to `due` (negative when past). */
  daysLeft: number;
  /** Interest-free days this purchase got in total (purchase date to due date). */
  freeDays: number;
  status: 'paid' | 'free' | 'overdue';
  /** Interest so far if overdue, or what one month late would cost if it isn't paid in time. */
  interest: number | null;
  billed: boolean;
  /** The bill it's on, and when that bill closes. */
  bill: string;
  closes: string;
  /** purchase: a transaction. unknown: from the bank's numbers, not a transaction the app has. opening: the
   *  balance the card had when the app started (not a purchase as such). */
  kind: 'purchase' | 'unknown' | 'opening';
  /** A cash withdrawal or a top-up of another wallet (Revolut and the like): many banks treat these as cash,
   *  with interest from day one and a fee, so the interest-free deadline may not apply. */
  cashLike: boolean;
}

export interface Period {
  from: string;
  closes: string;
  due: string;
  label: string;
  charged: number;
  paid: number;
  left: number;
  status: 'open' | 'paid' | 'due' | 'overdue';
  /** The amount is the bank's own (an entered bill), not worked out by the app. */
  fromBank: boolean;
}

export interface Payment {
  id: number;
  date: string;
  amount: number;
  kind: 'payment' | 'refund';
  text: string;
  covered: Array<{ label: string; amount: number }>;
  /** More than was owed: money left on the card. */
  extra: number;
}

const MONTHS = ['januar', 'februar', 'mars', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'desember'];
export const UNBILLED_LABEL = 'nye kjøp (ikke fakturert ennå)';
const isOpening = (r: { payee: string }) => r.payee === 'Startsaldo';
/** Lines that only make the app's balance match the bank's. An entered bill already does that. */
const isBalanceFix = (r: { payee: string }) => r.payee === 'Startsaldo' || r.payee === 'Saldojustering';
const PAYMENT = /innbetal|betaling|payment|overføring|nedbetal/i;
export const CASH_LIKE = /\b(kontantuttak|minibank|atm|cash withdrawal|revolut|skrill|neteller|paysafe|western union|moneygram)\b/i;

export function latestStatement(db: DB, accountId: number): CardStatement | null {
  return get<CardStatement>(db, 'SELECT * FROM card_statements WHERE account_id = ? ORDER BY closed DESC, id DESC LIMIT 1', accountId) ?? null;
}

/**
 * The terms, with the bank's bill filling the gaps: its date is the statement day (it's what the bank actually
 * uses), and its due day is the due day unless the terms give one or count interest-free days instead.
 */
export function effectiveTerms<T extends CardTerms>(c: T, s: CardStatement | null): T {
  if (!s) return c;
  const closeDay = Number(s.closed.slice(8, 10));
  const monthEnd = closeDay === daysInMonth(s.closed.slice(0, 7));
  return {
    ...c,
    statement_day: monthEnd ? 31 : closeDay,
    due_day: c.due_day ?? (c.free_days ? null : Number(s.due.slice(8, 10))),
  };
}

function label(close: string, statementDay: number | null) {
  const month = MONTHS[Number(close.slice(5, 7)) - 1];
  return !statementDay || statementDay >= 28 ? `${month}-regningen` : `regningen ${Number(close.slice(8, 10))}. ${month}`;
}

interface Row {
  id: number;
  date: string;
  amount: number;
  payee: string;
  raw_description: string;
  transfer_id: number | null;
  kind?: Purchase['kind'];
  /** A date in the billing period this belongs to, when that isn't the period of its own date. */
  bucket?: string;
}

/**
 * The card's ledger up to `today`, split from `owedNow` (see balanceNow). `t` should be the effective terms (see
 * effectiveTerms); `s` is the newest bill entered from the bank, if any; `start` is the budget start (a balance from
 * before it shows as the opening balance); `anchorDate` is the day of the balance `owedNow` starts from, if any.
 */
export function ledger(
  db: DB,
  t: CardTerms & { id: number },
  start: string,
  today: string,
  s: CardStatement | null,
  owedNow: number,
  anchorDate: string | null = null,
) {
  const all12 = all<Row>(
    db,
    `SELECT id, date, amount, payee, raw_description, transfer_id FROM transactions
      WHERE account_id = ? AND date >= ? AND date <= ? AND source != 'cardsync' ORDER BY date, id`,
    t.id,
    addMonths(today.slice(0, 7), -12) + '-01',
    today,
  );
  const rows = all12.filter((r) => !isBalanceFix(r));
  const hasOpening = all12.some(isOpening);

  const buckets = new Map<string, Period>();
  type Charge = { id: number; date: string; payee: string; amount: number; left: number; kind: Purchase['kind'] };
  const charges = new Map<string, Charge[]>();
  const bucketFor = (date: string) => {
    const { next: close, before } = closesAround(date, t.statement_day);
    if (!buckets.has(close)) {
      const prev = before(close);
      buckets.set(close, {
        from: addDays(prev, 1),
        closes: close,
        due: dueFor(close, prev, t).due,
        label: label(close, t.statement_day),
        charged: 0,
        paid: 0,
        left: 0,
        status: 'open',
        fromBank: false,
      });
      charges.set(close, []);
    }
    return buckets.get(close)!;
  };
  const add = (ch: Charge) => {
    const b = bucketFor(ch.date);
    b.charged += ch.amount;
    b.left += ch.left;
    charges.get(b.closes)!.push(ch);
  };
  const asCharge = (r: Row): Charge => ({ id: r.id, date: r.date, payee: r.payee || r.raw_description, amount: -r.amount, left: 0, kind: 'purchase' });
  /** Gives `amount` of what's owed to these purchases, newest first. Returns what's left over. */
  const owe = (list: Charge[], amount: number) => {
    for (let i = list.length - 1; i >= 0 && amount > 0; i--) {
      list[i].left = Math.min(amount, list[i].amount);
      amount -= list[i].left;
    }
    return amount;
  };

  // 1. What the app itself knows: purchases and payments replayed in date order. A payment pays the oldest bill
  //    first, and within a bill its oldest purchases first. An entered bill stands for everything up to it: the
  //    bank's amount, shared over that period's purchases newest first, the rest one line of its own.
  const purchases = rows.filter((r) => r.amount < 0).map(asCharge);
  const payments: Payment[] = [];
  let spare = 0; // money on the card
  const unpaid = () => [...charges.entries()].sort((a, b) => a[0].localeCompare(b[0])).flatMap(([, list]) => list);
  type Ev = { date: string; order: number; run: () => void };
  const evs: Ev[] = purchases.map((p) => ({
    date: p.date,
    order: 0,
    run: () => {
      const fromSpare = Math.min(spare, p.amount);
      spare -= fromSpare;
      add({ ...p, left: p.amount - fromSpare });
    },
  }));
  if (s)
    evs.push({
      date: s.closed,
      order: 1,
      run: () => {
        const bill = bucketFor(s.closed);
        bill.due = s.due;
        bill.fromBank = true;
        for (const ch of unpaid()) ch.left = 0;
        spare = 0;
        const onBill = charges.get(bill.closes)!;
        const rest = owe(onBill, s.amount);
        // The part of the bill the app's purchases don't explain (older debt, purchases it never saw).
        if (rest > 0)
          charges
            .get(bill.closes)!
            .unshift({ id: -1, date: bill.from, payee: onBill.length ? 'Eldre saldo og ukjente kjøp' : 'Regningen fra banken', amount: rest, left: rest, kind: 'unknown' });
      },
    });
  for (const r of rows.filter((x) => x.amount > 0))
    evs.push({
      date: r.date,
      order: 2,
      run: () => {
        const isPayment = !!r.transfer_id || PAYMENT.test(`${r.payee} ${r.raw_description}`);
        let rest = r.amount;
        const covered: Payment['covered'] = [];
        for (const [close, list] of [...charges.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
          let took = 0;
          for (const ch of list) {
            if (rest <= 0) break;
            const take = Math.min(rest, ch.left);
            ch.left -= take;
            rest -= take;
            took += take;
          }
          if (took > 0) covered.push({ label: close < today || (!!s && close <= s.closed) ? buckets.get(close)!.label : UNBILLED_LABEL, amount: took });
          if (rest <= 0) break;
        }
        spare += rest;
        payments.push({ id: r.id, date: r.date, amount: r.amount, kind: isPayment ? 'payment' : 'refund', text: r.payee || r.raw_description, covered, extra: rest });
      },
    });
  evs.sort((x, y) => x.date.localeCompare(y.date) || x.order - y.order);
  for (const e of evs) e.run();
  payments.reverse();
  payments.splice(12);

  // 2. The bank's number (owedNow) against what the app knows.
  const known = unpaid().reduce((x, ch) => x + ch.left, 0) - spare;
  let diff = owedNow - known;
  const { last: lastClose } = closesAround(today, t.statement_day);
  if (diff > 0) {
    // More owed than the app knows. Payments always clear the oldest debt first, so it's the newest purchases that
    // are still unpaid: on the last closed bill and since (never reaching back into bills already paid).
    for (const ch of unpaid().filter((c) => c.kind === 'purchase' && bucketFor(c.date).closes >= lastClose).reverse()) {
      if (diff <= 0) break;
      const more = Math.min(diff, ch.amount - ch.left);
      ch.left += more;
      diff -= more;
    }
  }
  if (diff > 0) {
    // Still more: debt from before the app's history (or its start), or purchases and fees it hasn't seen. On the
    // last closed bill, so it's paid in time; if that bill came from the bank (exact), it's newer than the bill.
    const exactBill = !!s && s.closed >= lastClose;
    const opening = hasOpening && (!anchorDate || anchorDate < start);
    if (exactBill) add({ id: -2, date: today, payee: 'Kjøp eller gebyrer appen ikke har sett', amount: diff, left: diff, kind: 'unknown' });
    else {
      const b = bucketFor(lastClose);
      add({
        id: -2,
        date: b.from,
        payee: opening ? 'Saldo da dere startet med appen' : 'Eldre saldo eller kjøp appen ikke har sett',
        amount: diff,
        left: diff,
        kind: opening ? 'opening' : 'unknown',
      });
    }
  } else if (diff < 0) {
    // Less owed: payments the app hasn't seen, which went to the oldest debt first.
    for (const ch of unpaid()) {
      if (diff >= 0) break;
      const take = Math.min(-diff, ch.left);
      ch.left -= take;
      diff += take;
    }
  }
  const credit = Math.max(0, -owedNow);

  const ordered = [...buckets.values()].sort((a, b) => a.closes.localeCompare(b.closes));
  const billed = (b: Period) => b.closes < today || (!!s && b.closes <= s.closed);
  for (const b of ordered) {
    const list = charges.get(b.closes) ?? [];
    b.charged = b.fromBank && s && b.closes === bucketFor(s.closed).closes ? s.amount : list.reduce((x, ch) => x + ch.amount, 0);
    b.left = list.reduce((x, ch) => x + ch.left, 0);
    b.paid = Math.max(0, b.charged - b.left);
    b.status = !billed(b) ? 'open' : b.left <= 0 ? 'paid' : today > b.due ? 'overdue' : 'due';
  }

  const sum = (st: Period['status']) => ordered.filter((b) => b.status === st).reduce((x, b) => x + b.left, 0);
  const rate = t.interest_rate ? t.interest_rate / 10000 : null;
  // Interest so far on what's overdue: on each unpaid purchase, from its own date (Norwegian cards charge from the
  // purchase date when the bill isn't paid in full by its due date).
  const accruedInterest = rate
    ? Math.round(
        ordered
          .filter((b) => b.status === 'overdue')
          .flatMap((b) => charges.get(b.closes) ?? [])
          .reduce((x, ch) => x + (Math.max(0, ch.left) * rate * Math.max(0, dayDiff(ch.date, today))) / 365, 0),
      )
    : null;

  // Every purchase from the last bill on, and anything older that isn't paid, with its deadline.
  const { last } = closesAround(today, t.statement_day);
  const keepFrom = s && s.closed > last ? s.closed : last;
  const list: Purchase[] = [];
  for (const b of ordered)
    for (const ch of charges.get(b.closes) ?? []) {
      if (ch.left <= 0 && b.closes < keepFrom) continue;
      const daysLeft = dayDiff(today, b.due);
      const status: Purchase['status'] = ch.left <= 0 ? 'paid' : daysLeft < 0 ? 'overdue' : 'free';
      const interest =
        rate && ch.left > 0 ? Math.round((ch.left * rate * (status === 'overdue' ? dayDiff(ch.date, today) : dayDiff(ch.date, b.due) + 30)) / 365) : null;
      list.push({
        id: ch.id,
        date: ch.date,
        payee: ch.payee,
        amount: ch.amount,
        left: Math.max(0, ch.left),
        due: b.due,
        daysLeft,
        freeDays: Math.max(0, dayDiff(ch.date, b.due)),
        status,
        interest,
        billed: billed(b),
        bill: billed(b) ? b.label : UNBILLED_LABEL,
        closes: b.closes,
        kind: ch.kind,
        cashLike: ch.kind === 'purchase' && CASH_LIKE.test(ch.payee),
      });
    }
  // Most urgent first: by deadline, oldest purchase first (the order payments pay them down); paid ones last.
  list.sort((a, b) =>
    a.status === 'paid' && b.status === 'paid'
      ? b.date.localeCompare(a.date)
      : a.status === 'paid'
        ? 1
        : b.status === 'paid'
          ? -1
          : a.due.localeCompare(b.due) || a.date.localeCompare(b.date) || a.id - b.id,
  );

  return {
    owed: owedNow,
    purchases: list,
    // The latest bills, and every one that isn't paid.
    periods: ordered
      .slice()
      .reverse()
      .filter((p, i) => i < 8 || p.left > 0),
    payments,
    breakdown: { overdue: sum('overdue'), nextBill: sum('due'), unbilled: sum('open'), credit, accruedInterest },
  };
}
