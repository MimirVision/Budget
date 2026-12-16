import { describe, expect, it } from 'vitest';
import { all, get, run } from './db.ts';
import { openDb } from './db-node.ts';
import { ingest, settleWithBank, transferToAccount } from './ingest.ts';
import { findDuplicates } from './duplicates.ts';

function setup() {
  const db = openDb(':memory:');
  const acc = (name: string) => Number(run(db, "INSERT INTO accounts(name, kind, on_budget) VALUES (?, 'checking', 1)", name).lastInsertRowid);
  const andreas = acc('Andreas');
  const revolut = acc('Revolut');
  let n = 0;
  const bank = (account: number, date: string, amount: number, text: string) =>
    ingest(db, account, [{ date, amount, description: text, externalId: `x${++n}` }], 'enablebanking').ids[0];
  const t = (id: number) => get<any>(db, 'SELECT * FROM transactions WHERE id = ?', id);
  const rows = (account: number) => all<any>(db, 'SELECT id, amount, source, transfer_id, reviewed FROM transactions WHERE account_id = ? ORDER BY id', account);
  return { db, andreas, revolut, bank, t, rows };
}

describe('Banken vinner: det appen laget selv byttes ut med bankens rad', () => {
  it('replaces the transfer half the app made when the bank row comes more than five days later', () => {
    const { db, andreas, revolut, bank, t, rows } = setup();
    const out = bank(andreas, '2026-12-01', -300000, 'Til Revolut');
    // You marked it as a transfer before Revolut's side had come: the app made Revolut's half itself.
    const made = transferToAccount(db, out, revolut);
    expect(t(made).source).toBe('transfer');
    // Revolut books it a week later: too far for the import to see it's the same, so it came in as new.
    const real = bank(revolut, '2026-12-08', 300000, 'Top-up fra DNB');
    expect(rows(revolut).length).toBe(2);
    expect(settleWithBank(db, revolut, 'enablebanking', '2026-12-08')).toBe(1);
    // One row on Revolut: the bank's, as the other half of the transfer. Nothing waiting in Gjennomgå.
    expect(rows(revolut)).toEqual([{ id: real, amount: 300000, source: 'enablebanking', transfer_id: out, reviewed: 1 }]);
    expect(t(out)).toMatchObject({ transfer_id: real, reviewed: 1 });
    expect(findDuplicates(db).groups).toEqual([]);
  });

  it('keeps what you typed in (category, note) on the bank row that replaces it', () => {
    const { db, andreas, bank, t, rows } = setup();
    const cat = get<{ id: number }>(db, "SELECT id FROM categories WHERE name = 'Dagligvarer'")!.id;
    const typed = Number(
      run(db, "INSERT INTO transactions(account_id, date, amount, payee, memo, category_id, reviewed, source) VALUES (?, '2026-12-02', -45000, 'Kiwi', 'julemat', ?, 1, 'manual')", andreas, cat)
        .lastInsertRowid,
    );
    const real = bank(andreas, '2026-12-09', -45000, 'KIWI 552 GULSET');
    expect(settleWithBank(db, andreas, 'enablebanking', '2026-12-09')).toBe(1);
    expect(rows(andreas).map((r) => r.id)).toEqual([real]);
    expect(t(real)).toMatchObject({ category_id: cat, memo: 'julemat', reviewed: 1 });
    expect(t(typed)).toBeUndefined();
  });

  it('pairs two equal ones each with its own bank row, and leaves alone what the bank does not have', () => {
    const { db, andreas, revolut, bank, rows } = setup();
    const a1 = bank(andreas, '2026-12-01', -100000, 'Til Revolut');
    const a2 = bank(andreas, '2026-12-03', -100000, 'Til Revolut');
    const m1 = transferToAccount(db, a1, revolut);
    const m2 = transferToAccount(db, a2, revolut);
    const r1 = bank(revolut, '2026-12-09', 100000, 'Top-up');
    expect(settleWithBank(db, revolut, 'enablebanking', '2026-12-09')).toBe(1);
    // The oldest of the app's goes first, to the bank row; the other waits for its own.
    expect(rows(revolut).map((r) => [r.id, r.source])).toEqual([
      [m2, 'transfer'],
      [r1, 'enablebanking'],
    ]);
    expect(get<any>(db, 'SELECT transfer_id FROM transactions WHERE id = ?', m1)).toBeUndefined();
    const r2 = bank(revolut, '2026-12-11', 100000, 'Top-up');
    expect(settleWithBank(db, revolut, 'enablebanking', '2026-12-11')).toBe(1);
    expect(rows(revolut).map((r) => [r.id, r.transfer_id])).toEqual([
      [r1, a1],
      [r2, a2],
    ]);
  });

  it('does not touch a bank row that is already the half of another transfer', () => {
    const { db, andreas, revolut, bank, rows } = setup();
    const other = bank(andreas, '2026-12-05', -100000, 'Til Revolut igjen');
    const r = bank(revolut, '2026-12-05', 100000, 'Top-up');
    // The bank's two halves are already a transfer.
    run(db, 'UPDATE transactions SET transfer_id = ? WHERE id = ?', other, r);
    run(db, 'UPDATE transactions SET transfer_id = ? WHERE id = ?', r, other);
    // Another one you mark: the app makes Revolut's half, and Revolut's row is taken.
    const a1 = bank(andreas, '2026-12-01', -100000, 'Til Revolut');
    transferToAccount(db, a1, revolut);
    expect(settleWithBank(db, revolut, 'enablebanking', '2026-12-09')).toBe(0);
    expect(rows(revolut).length).toBe(2);
  });

  it('untangles a transfer marked from both ends, where each bank row got the other app copy', () => {
    const { db, andreas, revolut, bank, rows } = setup();
    // 2 000 kr from Andreas to Revolut. Marked from Andreas before Revolut's row came: the app made Revolut's half.
    const out = bank(andreas, '2026-12-01', -200000, 'Til Revolut');
    const madeOnRevolut = transferToAccount(db, out, revolut);
    // Revolut's row came over a week later (so not recognised), and was marked as from Andreas: since Andreas'
    // row was taken, the app made an Andreas half too. Now each account has the money twice.
    const inn = bank(revolut, '2026-12-09', 200000, 'Top-up fra Andreas');
    const madeOnAndreas = transferToAccount(db, inn, andreas);
    expect(rows(revolut).length).toBe(2);
    expect(rows(andreas).length).toBe(2);
    expect(settleWithBank(db, revolut, 'enablebanking', '2026-12-09')).toBe(1);
    // One row on each account, the bank's, linked to each other. Both copies gone.
    expect(rows(revolut)).toEqual([{ id: inn, amount: 200000, source: 'enablebanking', transfer_id: out, reviewed: 1 }]);
    expect(rows(andreas)).toEqual([{ id: out, amount: -200000, source: 'enablebanking', transfer_id: inn, reviewed: 1 }]);
    expect(get(db, 'SELECT id FROM transactions WHERE id IN (?, ?)', madeOnRevolut, madeOnAndreas)).toBeUndefined();
  });
});
