/**
 * Slå sammen to kontoer: the same bank account in the app twice (for example after connecting the bank again and
 * getting a new account instead of the old one). Everything moves into the account that stays. Transactions both
 * have become one (the one that stays wins; what you gave the other, like a category, a note, receipts or a transfer
 * link, moves over). Transactions only the other one has (older history) are moved. The other account is removed.
 */
import { all, get, getSetting, run, tx, type DB } from './db.ts';
import { linkTransfer } from './ingest.ts';
import { followBankBalance } from './freshstart.ts';
import { dayDiff } from '../shared/months.ts';

interface Row {
  id: number;
  date: string;
  amount: number;
  payee: string;
  raw_description: string;
  source: string;
  external_id: string | null;
  category_id: number | null;
  memo: string | null;
  reviewed: number;
  transfer_id: number | null;
  auto_approved: number;
}

const norm = (s: string) => (s ?? '').toLowerCase().replace(/[^a-zæøå0-9]+/g, ' ').trim();
const isFix = (r: Row) => r.payee === 'Startsaldo' || r.payee === 'Saldojustering' || r.source === 'freshstart' || r.source === 'cardsync';

export function mergeAccounts(db: DB, fromId: number, intoId: number): { matched: number; moved: number } {
  if (fromId === intoId) throw new Error('Velg en annen konto å slå sammen med');
  const from = get<{ id: number }>(db, 'SELECT id FROM accounts WHERE id = ?', fromId);
  const into = get<{ id: number }>(db, 'SELECT id FROM accounts WHERE id = ?', intoId);
  if (!from || !into) throw new Error('Fant ikke kontoen');
  const cols = 'id, date, amount, payee, raw_description, source, external_id, category_id, memo, reviewed, transfer_id, auto_approved';
  let matched = 0;
  let moved = 0;
  tx(db, () => {
    const mine = all<Row>(db, `SELECT ${cols} FROM transactions WHERE account_id = ? ORDER BY date, id`, fromId);
    const theirs = all<Row>(db, `SELECT ${cols} FROM transactions WHERE account_id = ? ORDER BY date, id`, intoId).filter((r) => !isFix(r));
    const byExternal = new Map(theirs.filter((r) => r.external_id).map((r) => [r.external_id!, r]));
    const intoIds = new Set(theirs.map((r) => r.id));
    const used = new Set<number>();
    const drop = (id: number) => {
      run(db, 'UPDATE transactions SET suggested_transfer_id = NULL WHERE suggested_transfer_id = ?', id);
      run(db, 'DELETE FROM splits WHERE transaction_id = ?', id);
      run(db, 'DELETE FROM transactions WHERE id = ?', id);
    };

    for (const r of mine) {
      // The account that stays has its own starting balance.
      if (isFix(r)) {
        drop(r.id);
        continue;
      }
      // A transfer between the two would become one inside a single account: it's just two ordinary rows then.
      if (r.transfer_id && intoIds.has(r.transfer_id)) {
        run(db, 'UPDATE transactions SET transfer_id = NULL WHERE id IN (?, ?)', r.id, r.transfer_id);
        r.transfer_id = null;
      }
      const same = r.external_id ? byExternal.get(r.external_id) : undefined;
      const m =
        same && !used.has(same.id)
          ? same
          : theirs
              .filter((x) => !used.has(x.id) && x.amount === r.amount && Math.abs(dayDiff(x.date, r.date)) <= 4)
              .sort(
                (a, b) =>
                  Number(norm(b.raw_description) === norm(r.raw_description)) - Number(norm(a.raw_description) === norm(r.raw_description)) ||
                  Math.abs(dayDiff(a.date, r.date)) - Math.abs(dayDiff(b.date, r.date)),
              )[0];
      if (!m) {
        run(db, 'UPDATE transactions SET account_id = ? WHERE id = ?', intoId, r.id);
        moved++;
        continue;
      }
      used.add(m.id);
      matched++;
      // What you gave this copy moves to the one that stays.
      run(db, 'UPDATE attachments SET transaction_id = ? WHERE transaction_id = ?', m.id, r.id);
      run(db, 'UPDATE refunds SET transaction_id = ? WHERE transaction_id = ?', m.id, r.id);
      run(db, 'UPDATE refunds SET resolved_transaction_id = ? WHERE resolved_transaction_id = ?', m.id, r.id);
      if (!m.memo && r.memo) run(db, 'UPDATE transactions SET memo = ? WHERE id = ?', r.memo, m.id);
      const splits = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM splits WHERE transaction_id = ?', r.id)!.n;
      const theirSplits = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM splits WHERE transaction_id = ?', m.id)!.n;
      if (r.transfer_id && !m.transfer_id) {
        linkTransfer(db, m.id, r.transfer_id);
      } else if (splits && !theirSplits && !m.transfer_id && (!m.category_id || m.auto_approved)) {
        run(db, 'UPDATE splits SET transaction_id = ? WHERE transaction_id = ?', m.id, r.id);
        run(db, 'UPDATE transactions SET category_id = NULL, reviewed = 1, auto_approved = 0 WHERE id = ?', m.id);
      } else if (r.category_id && r.reviewed && !m.transfer_id && (!m.category_id || m.auto_approved || !m.reviewed)) {
        run(db, 'UPDATE transactions SET category_id = ?, reviewed = 1, auto_approved = 0 WHERE id = ?', r.category_id, m.id);
      } else if (r.reviewed) run(db, 'UPDATE transactions SET reviewed = 1 WHERE id = ?', m.id);
      // Anything still pointing at the copy as its transfer partner points at the one that stays.
      run(db, 'UPDATE transactions SET transfer_id = ? WHERE transfer_id = ? AND id != ?', m.id, r.id, m.id);
      drop(r.id);
    }

    // Everything else that belongs to the account.
    run(db, 'UPDATE forgotten_imports SET account_id = ? WHERE account_id = ?', intoId, fromId);
    run(db, 'UPDATE rules SET account_id = ? WHERE account_id = ?', intoId, fromId);
    run(db, 'UPDATE card_statements SET account_id = ? WHERE account_id = ?', intoId, fromId);
    run(db, 'UPDATE balance_checks SET account_id = ? WHERE account_id = ?', intoId, fromId);
    if (get(db, 'SELECT 1 FROM categories WHERE card_account_id = ?', intoId))
      run(db, 'UPDATE categories SET card_account_id = NULL, hidden = 1 WHERE card_account_id = ?', fromId);
    else run(db, 'UPDATE categories SET card_account_id = ? WHERE card_account_id = ?', intoId, fromId);
    if (get(db, 'SELECT 1 FROM connection_accounts WHERE account_id = ?', intoId))
      run(db, 'UPDATE connection_accounts SET account_id = NULL WHERE account_id = ?', fromId);
    else run(db, 'UPDATE connection_accounts SET account_id = ? WHERE account_id = ?', intoId, fromId);
    run(db, 'DELETE FROM pending WHERE account_id = ?', fromId);
    run(db, 'DELETE FROM accounts WHERE id = ?', fromId);
    // After "Start på nytt": the starting balance follows the bank again, so moved history isn't counted twice.
    if (getSetting(db, 'budget_start')) followBankBalance(db, intoId);
  });
  return { matched, moved };
}
