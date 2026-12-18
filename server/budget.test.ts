import { beforeEach, describe, expect, it } from 'vitest';
import { all, get, run, setSetting, type DB } from './db.ts';
import { openDb } from './db-node.ts';
import { autoAssign, getBudget, readyToAssign, setAssigned } from './budget.ts';
import { ingest, linkTransfer, rejectTransferSuggestion, transferToAccount, unlinkTransfer, withImportHashes } from './ingest.ts';

let db: DB;
const cat = (name: string) => get<{ id: number }>(db, 'SELECT id FROM categories WHERE name = ?', name)!.id;
const account = (name: string, kind = 'checking') =>
  Number(run(db, 'INSERT INTO accounts(name, kind) VALUES (?, ?)', name, kind).lastInsertRowid);
const addTx = (accountId: number, date: string, amount: number, category: string | null, payee = 'x') =>
  Number(
    run(
      db,
      'INSERT INTO transactions(account_id, date, amount, payee, category_id, reviewed) VALUES (?, ?, ?, ?, ?, 1)',
      accountId,
      date,
      amount,
      payee,
      category ? cat(category) : null,
    ).lastInsertRowid,
  );
const row = (month: string, name: string) =>
  getBudget(db, month).groups.flatMap((g) => g.categories).find((c) => c.name === name)!;

beforeEach(() => {
  db = openDb(':memory:');
});

describe('budget', () => {
  it('income goes to Ready to assign and assigning takes it out', () => {
    const sb1 = account('SpareBank 1');
    addTx(sb1, '2026-09-25', 4_000_000, 'Lønn');
    expect(readyToAssign(db)).toBe(4_000_000);
    setAssigned(db, '2026-10', cat('Dagligvarer'), 800_000);
    expect(readyToAssign(db)).toBe(3_200_000);
  });

  it('rolls leftovers and overspending into the next month', () => {
    const sb1 = account('SpareBank 1');
    setAssigned(db, '2026-09', cat('Dagligvarer'), 500_000);
    addTx(sb1, '2026-09-10', -300_000, 'Dagligvarer');
    expect(row('2026-09', 'Dagligvarer').available).toBe(200_000);
    expect(row('2026-10', 'Dagligvarer').available).toBe(200_000);
    addTx(sb1, '2026-10-05', -350_000, 'Dagligvarer');
    expect(row('2026-10', 'Dagligvarer').available).toBe(-150_000);
  });

  it('credit card spending is spending, and paying the card is just a transfer', () => {
    const sb1 = account('SpareBank 1');
    const dnb = account('DNB Mastercard', 'credit');
    addTx(sb1, '2026-10-01', 1_000_000, 'Lønn');
    setAssigned(db, '2026-10', cat('Dagligvarer'), 400_000);
    addTx(dnb, '2026-10-03', -250_000, 'Dagligvarer');
    const out = addTx(sb1, '2026-10-20', -250_000, null);
    const into = addTx(dnb, '2026-10-21', 250_000, null);
    linkTransfer(db, out, into);
    const b = getBudget(db, '2026-10');
    expect(row('2026-10', 'Dagligvarer').available).toBe(150_000);
    expect(b.readyToAssign).toBe(600_000);
    expect(b.uncategorized.count).toBe(0);
    // Money in accounts = money in categories + ready to assign.
    const cash = get<{ s: number }>(db, 'SELECT SUM(amount) AS s FROM transactions')!.s;
    expect(cash).toBe(b.readyToAssign + b.available);
  });

  it('can reset overspending each month and take it from ready-to-assign instead (like YNAB)', () => {
    const sb1 = account('SpareBank 1');
    addTx(sb1, '2026-08-01', 1_000_000, 'Lønn');
    setAssigned(db, '2026-08', cat('Dagligvarer'), 300_000);
    addTx(sb1, '2026-08-10', -350_000, 'Dagligvarer'); // 500 kr over in August
    setAssigned(db, '2026-08', cat('Ferie'), 100_000); // 1 000 kr left over, carries
    setSetting(db, 'overspending', 'reset');
    expect(row('2026-08', 'Dagligvarer').available).toBe(-50_000); // still visible in its own month
    expect(row('2026-09', 'Dagligvarer').available).toBe(0); // fresh start in September
    expect(row('2026-09', 'Ferie').available).toBe(100_000); // leftovers still carry
    // Ready to assign: 10 000 − 4 000 assigned − 500 written off (August is a finished month).
    expect(readyToAssign(db)).toBe(1_000_000 - 400_000 - 50_000);
    setSetting(db, 'overspending', null);
    expect(row('2026-09', 'Dagligvarer').available).toBe(-50_000);
    expect(readyToAssign(db)).toBe(600_000);
  });

  it('targets tell you how much is needed', () => {
    run(db, "UPDATE categories SET target_type = 'by_date', target_amount = 1200000, target_date = '2027-03' WHERE id = ?", cat('Ferie'));
    expect(row('2026-10', 'Ferie').needed).toBe(200_000); // 12 000 over 6 months
    run(db, "UPDATE categories SET target_type = 'monthly', target_amount = 150000 WHERE id = ?", cat('Strøm'));
    setAssigned(db, '2026-10', cat('Strøm'), 50_000);
    expect(row('2026-10', 'Strøm').needed).toBe(100_000);
  });

  it('auto-assign funds targets without going below zero', () => {
    const sb1 = account('SpareBank 1');
    addTx(sb1, '2026-10-01', 250_000, 'Lønn');
    run(db, "UPDATE categories SET target_type = 'monthly', target_amount = 200000 WHERE id IN (?, ?)", cat('Boliglån'), cat('Strøm'));
    autoAssign(db, '2026-10', 'targets');
    expect(row('2026-10', 'Boliglån').assigned).toBe(200_000);
    expect(row('2026-10', 'Strøm').assigned).toBe(50_000);
    expect(readyToAssign(db)).toBe(0);
  });

  it('keeps each month separate: planning a coming month does not take from this one', () => {
    const sb1 = account('SpareBank 1');
    addTx(sb1, '2026-10-01', 500_000, 'Lønn');
    setAssigned(db, '2026-10', cat('Dagligvarer'), 300_000);
    setAssigned(db, '2026-11', cat('Dagligvarer'), 400_000); // planning November ahead
    expect(readyToAssign(db, '2026-10')).toBe(200_000);
    expect(getBudget(db, '2026-10')).toMatchObject({ readyToAssign: 200_000, assignedLater: 400_000 });
    // November sees October's leftover and its own plan.
    expect(getBudget(db, '2026-11')).toMatchObject({ readyToAssign: -200_000, assignedLater: 0 });
    // Pay that arrives in November counts from November, not before.
    addTx(sb1, '2026-11-20', 450_000, 'Lønn');
    expect(readyToAssign(db, '2026-10')).toBe(200_000);
    expect(readyToAssign(db, '2026-11')).toBe(250_000);
  });

  it('counts a card purchase as spent in the month (the card pot side is only money moving)', () => {
    const card = Number(run(db, "INSERT INTO accounts(name, kind, on_budget) VALUES ('DNB MC', 'credit', 1)").lastInsertRowid);
    addTx(card, '2026-10-05', -50_000, 'Dagligvarer', 'Kiwi');
    const b = getBudget(db, '2026-10');
    expect(b.activity).toBe(-50_000);
    expect(b.groups.flatMap((g) => g.categories).find((c) => c.card)?.activity).toBe(50_000);
  });

  it('auto-assign can plan with pay that has not come yet', () => {
    const sb1 = account('SpareBank 1');
    addTx(sb1, '2026-10-01', 100_000, 'Lønn');
    run(db, "UPDATE categories SET target_type = 'monthly', target_amount = 200000 WHERE id IN (?, ?)", cat('Boliglån'), cat('Strøm'));
    // 1 000 kr in the account and 3 000 kr on the way: 4 000 kr to give out, the rest stays missing.
    autoAssign(db, '2026-10', 'targets', undefined, 300_000);
    expect(row('2026-10', 'Boliglån').assigned + row('2026-10', 'Strøm').assigned).toBe(400_000);
    expect(readyToAssign(db)).toBe(-300_000);
  });

  it('split transactions count in each category', () => {
    const sb1 = account('SpareBank 1');
    const id = addTx(sb1, '2026-10-02', -100_000, null);
    run(db, 'INSERT INTO splits(transaction_id, category_id, amount) VALUES (?, ?, ?), (?, ?, ?)', id, cat('Dagligvarer'), -70_000, id, cat('Hus og apotek'), -30_000);
    expect(row('2026-10', 'Dagligvarer').activity).toBe(-70_000);
    expect(row('2026-10', 'Hus og apotek').activity).toBe(-30_000);
  });
});

describe('ingest', () => {
  it('cleans payees, suggests categories, and skips duplicates on re-import', () => {
    const sb1 = account('SpareBank 1');
    const rows = withImportHashes([
      { date: '2026-10-01', amount: -34_990, description: 'VISA VARE *1234 REMA 1000 GRIMSTAD' },
      { date: '2026-10-01', amount: -4_500, description: 'VISA VARE *1234 KAFFEBAR' },
      { date: '2026-10-01', amount: -4_500, description: 'VISA VARE *1234 KAFFEBAR' },
    ]);
    const first = ingest(db, sb1, rows, 'csv');
    expect(first.added).toBe(3);
    const rema = get<any>(db, "SELECT * FROM transactions WHERE payee = 'Rema 1000'");
    expect(rema.suggested_category_id).toBe(cat('Dagligvarer'));
    expect(rema.reviewed).toBe(0);
    const again = ingest(db, sb1, rows, 'csv');
    expect(again).toMatchObject({ added: 0, duplicates: 3 });
  });

  it('learns from what you picked last time', () => {
    const sb1 = account('SpareBank 1');
    addTx(sb1, '2026-09-01', -20_000, 'Hobby og sport', 'Klatresenteret');
    ingest(db, sb1, [{ date: '2026-10-01', amount: -20_000, description: 'KLATRESENTERET', externalId: 'a' }], 'sparebank1');
    expect(get<any>(db, "SELECT * FROM transactions WHERE external_id = 'a'").suggested_category_id).toBe(cat('Hobby og sport'));
  });

  it('spots transfers between your own accounts', () => {
    const sb1 = account('SpareBank 1');
    const rev = account('Revolut');
    ingest(db, sb1, [{ date: '2026-10-01', amount: -200_000, description: 'Overføring til Revolut', externalId: '1' }], 'sparebank1');
    const r = ingest(db, rev, [{ date: '2026-10-02', amount: 200_000, description: 'Top-Up by *1234', externalId: '2' }], 'enablebanking');
    expect(r.transfers).toBe(1);
    // Both texts say it's a transfer, and it names the account: linked straight away, nothing to go through.
    const t = get<any>(db, "SELECT * FROM transactions WHERE external_id = '2'");
    expect(t).toMatchObject({ reviewed: 1 });
    expect(t.transfer_id).toBeTruthy();
  });

  it('remembers "not a transfer" and can undo a confirmed transfer', () => {
    const sb1 = account('SpareBank 1');
    const rev = account('Revolut');
    ingest(db, sb1, [{ date: '2026-10-01', amount: -200_000, description: 'Overføring til Revolut', externalId: '1' }], 'sparebank1');
    ingest(db, rev, [{ date: '2026-10-02', amount: 200_000, description: 'Top-Up', externalId: '2' }], 'enablebanking');
    const a = get<any>(db, "SELECT * FROM transactions WHERE external_id = '1'");
    const b = get<any>(db, "SELECT * FROM transactions WHERE external_id = '2'");
    linkTransfer(db, a.id, b.id);
    unlinkTransfer(db, a.id, true);
    expect(get<any>(db, 'SELECT * FROM transactions WHERE id = ?', a.id)).toMatchObject({ transfer_id: null, suggested_transfer_id: b.id, reviewed: 0 });
    rejectTransferSuggestion(db, a.id);
    expect(all<any>(db, 'SELECT suggested_transfer_id FROM transactions').every((t) => t.suggested_transfer_id === null)).toBe(true);
  });

  it('matches a manually entered transaction when the bank catches up', () => {
    const rev = account('Revolut');
    addTx(rev, '2026-10-01', -15_000, 'Spise ute', 'Lunch');
    const r = ingest(db, rev, [{ date: '2026-10-02', amount: -15_000, description: 'Lunsjbaren', externalId: 'x' }], 'enablebanking');
    expect(r).toMatchObject({ added: 0, matched: 1 });
    expect(all(db, 'SELECT * FROM transactions WHERE account_id = ?', rev)).toHaveLength(1);
  });

  it('a transfer to an account that is not synced creates the other half', () => {
    const sb1 = account('SpareBank 1');
    const tf = account('TF Bank', 'credit');
    const id = addTx(sb1, '2026-10-20', -500_000, null);
    transferToAccount(db, id, tf);
    const other = get<any>(db, 'SELECT * FROM transactions WHERE account_id = ?', tf);
    expect(other.amount).toBe(500_000);
    expect(other.transfer_id).toBe(id);
    // When TF Bank's CSV shows up later, the payment is matched, not duplicated.
    const r = ingest(db, tf, withImportHashes([{ date: '2026-10-21', amount: 500_000, description: 'Innbetaling' }]), 'csv');
    expect(r.matched).toBe(1);
  });
});
