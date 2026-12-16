import { describe, expect, it } from 'vitest';
import { all, run } from './db.ts';
import { openDb } from './db-node.ts';
import { createApp } from './app.ts';
import { balanceNow, cardOwed, recordBankBalance, setBalance } from './balances.ts';
import { cardOverview, saveStatement } from './cards.ts';

/** A card without sync: its balance comes from a file or what you type in, and what happened since is added. */
function setup() {
  const db = openDb(':memory:');
  const card = Number(
    run(db, "INSERT INTO accounts(name, kind, on_budget, statement_day, due_day) VALUES ('DNB MC', 'credit', 1, 31, 20)").lastInsertRowid,
  );
  let n = 0;
  /** A transaction from the bank sync. */
  const bank = (date: string, amount: number, payee: string) =>
    run(db, "INSERT INTO transactions(account_id, date, amount, payee, reviewed, source, external_id) VALUES (?, ?, ?, ?, 1, 'enablebanking', ?)", card, date, amount, payee, `x${++n}`);
  return { db, card, bank };
}

describe('Saldo uten synk: bankens siste tall pluss det som har skjedd siden', () => {
  it('does not double the debt when the bank balance is days old and a payment came after it (the bug)', () => {
    const { db, card, bank } = setup();
    bank('2026-11-03', -118300, 'Rema'); // in the bank's balance
    bank('2026-11-15', 3000000, 'Innbetaling'); // the bill paid: after the bank's balance
    bank('2026-11-16', -50000, 'Kiwi'); // after it too
    saveStatement(db, card, { closed: '2026-10-31', due: '2026-11-20', amount: 3000000 }, '2026-11-14');
    // The sync on the 16th still says 31 183 kr: DNB's balance is from the 13th.
    recordBankBalance(db, card, -3118300, '2026-11-13');
    const [c] = cardOverview(db, '2026-11-16');
    expect(c.owed).toBe(3118300 - 3000000 + 50000);
    expect(c.statement).toMatchObject({ left: 0, status: 'paid' });
    expect(c.purchases.filter((p) => p.kind === 'unknown' && p.left > 0)).toEqual([]);
    expect(c.breakdown).toMatchObject({ nextBill: 0, overdue: 0, unbilled: 168300 });
  });

  it('keeps the date of a bank balance that has not changed, so newer transactions are added on top', () => {
    const { db, card, bank } = setup();
    recordBankBalance(db, card, -3118300, undefined, '2026-11-13');
    bank('2026-11-14', -22200, 'Tesla');
    // Two more syncs with the same (stale) number: it stays the 13th's.
    recordBankBalance(db, card, -3118300, undefined, '2026-11-14');
    recordBankBalance(db, card, -3118300, undefined, '2026-11-16');
    expect(balanceNow(db, card, '2026-11-16')).toMatchObject({ balance: -3140500, anchor: { date: '2026-11-13', source: 'csv' } });
    // The bank catches up: a new number, dated the day it changed.
    recordBankBalance(db, card, -3140500, undefined, '2026-11-17');
    expect(balanceNow(db, card, '2026-11-17')).toMatchObject({ balance: -3140500, anchor: { date: '2026-11-17' } });
  });

  it('adds the other half of a transfer you marked until the bank books it', () => {
    const { db, card } = setup();
    recordBankBalance(db, card, -3118300, '2026-11-04');
    // You moved 3 000 kr from the card to Revolut on the 4th; the app made the card's half.
    run(db, "INSERT INTO transactions(account_id, date, amount, payee, reviewed, source) VALUES (?, '2026-11-04', -300000, 'Overføring: Revolut', 1, 'transfer')", card);
    expect(cardOwed(db, card, '2026-11-05')).toBe(3418300);
  });

  it('lets a balance you type in win over an older bank balance, until the bank gives a newer one', () => {
    const { db, card, bank } = setup();
    recordBankBalance(db, card, -3118300, '2026-11-13');
    bank('2026-11-14', -22200, 'Tesla');
    setBalance(db, card, -3389000, '2026-11-16'); // what DNB's app shows now
    bank('2026-11-17', -10000, 'Kiwi');
    expect(cardOwed(db, card, '2026-11-17')).toBe(3399000);
    // A sync stamped later but with the same old number doesn't override what you typed.
    recordBankBalance(db, card, -3118300, undefined, '2026-11-17');
    expect(cardOwed(db, card, '2026-11-17')).toBe(3399000);
    // A bank balance from after it does.
    recordBankBalance(db, card, -3400000, '2026-11-18');
    expect(balanceNow(db, card, '2026-11-18')).toMatchObject({ balance: -3400000, anchor: { source: 'csv' } });
  });

  it('shows the same balance in Kontoer as on Kredittkort, and takes a typed balance as owed whatever the sign', async () => {
    const { db, card, bank } = setup();
    const app = createApp(db, { password: '', publicUrl: 'http://localhost' });
    bank('2026-11-03', -118300, 'Rema');
    recordBankBalance(db, card, -3118300, '2026-11-02');
    const post = await app.request(`/api/cards/${card}/balance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ owed: -3389000, date: '2026-11-02' }), // typed as DNB's app shows it: minus
    });
    expect(post.status).toBe(200);
    expect(all(db, 'SELECT balance FROM balance_checks')).toEqual([{ balance: -3389000 }]);
    const summary = await (await app.request('/api/summary')).json();
    const cards = await (await app.request('/api/cards')).json();
    const acc = summary.accounts.find((a: any) => a.id === card);
    expect(acc.balance).toBe(-cards[0].owed);
    expect(cards[0].owed).toBe(3389000 + 118300);
  });
});

describe('Saldo med synk: nøyaktig det banken sier', () => {
  it('shows the bank balance as it is, whatever the app has made itself or you typed in', () => {
    const db = openDb(':memory:');
    const revolut = Number(run(db, "INSERT INTO accounts(name, kind, on_budget) VALUES ('Revolut', 'checking', 1)").lastInsertRowid);
    const conn = Number(run(db, "INSERT INTO connections(provider, name, status, data) VALUES ('enablebanking', 'Revolut', 'active', '{}')").lastInsertRowid);
    run(db, "INSERT INTO connection_accounts(connection_id, remote_id, remote_name, account_id) VALUES (?, 'r1', 'Revolut', ?)", conn, revolut);
    recordBankBalance(db, revolut, 61900, undefined, '2026-12-14');
    // A transfer half the app made itself, and a newer transaction: neither changes what the bank says.
    run(db, "INSERT INTO transactions(account_id, date, amount, payee, reviewed, source) VALUES (?, '2026-12-13', 200000, 'Overføring: Andreas', 1, 'transfer')", revolut);
    run(db, "INSERT INTO transactions(account_id, date, amount, payee, reviewed, source, external_id) VALUES (?, '2026-12-15', -5000, 'Kaffe', 1, 'enablebanking', 'k1')", revolut);
    setBalance(db, revolut, 99999, '2026-12-16');
    expect(balanceNow(db, revolut, '2026-12-16')).toMatchObject({ balance: 61900, anchor: { source: 'sync' } });
  });
});
