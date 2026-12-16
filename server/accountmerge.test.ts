import { describe, expect, it } from 'vitest';
import { all, get, run } from './db.ts';
import { openDb } from './db-node.ts';
import { mergeAccounts } from './accountmerge.ts';
import { balanceNow } from './balances.ts';
import { linkTransfer } from './ingest.ts';

describe('Slå sammen kontoer', () => {
  it('makes the same bank account in the app twice into one, without counting anything double', () => {
    const db = openDb(':memory:');
    run(db, "INSERT INTO settings(key, value) VALUES ('budget_start', '2026-11-01')");
    const acc = (name: string) => Number(run(db, "INSERT INTO accounts(name, kind, on_budget) VALUES (?, 'checking', 1)", name).lastInsertRowid);
    const old = acc('Nikita');
    const nu = acc('Nikita');
    const andreas = acc('Andreas');
    const conn = Number(run(db, "INSERT INTO connections(provider, name, status, data) VALUES ('sparebank1', 'SB1', 'active', '{}')").lastInsertRowid);
    run(db, "INSERT INTO connection_accounts(connection_id, remote_id, remote_name, account_id) VALUES (?, 'n1', 'Nikita', ?)", conn, nu);
    const cat = (n: string) => get<{ id: number }>(db, 'SELECT id FROM categories WHERE name = ?', n)!.id;
    const tx = (account: number, date: string, amount: number, payee: string, ext: string | null, extra = '') =>
      Number(
        run(db, `INSERT INTO transactions(account_id, date, amount, payee, raw_description, source, external_id, reviewed${extra ? ', category_id' : ''}) VALUES (?, ?, ?, ?, ?, 'sparebank1', ?, ${extra ? '1, ?' : '0'})`,
          ...(extra ? [account, date, amount, payee, payee, ext, Number(extra)] : [account, date, amount, payee, payee, ext])).lastInsertRowid,
      );
    // Each copy has its own starting balance from "Start på nytt".
    run(db, "INSERT INTO transactions(account_id, date, amount, payee, source, reviewed) VALUES (?, '2026-11-01', 2000000, 'Startsaldo', 'freshstart', 1)", old);
    run(db, "INSERT INTO transactions(account_id, date, amount, payee, source, reviewed) VALUES (?, '2026-11-01', 2000000, 'Startsaldo', 'freshstart', 1)", nu);
    // The old copy: history from before, and November categorised by you, one as a transfer.
    const sept = tx(old, '2026-09-10', -40000, 'Kiwi', 'a0', String(cat('Dagligvarer')));
    const oldKiwi = tx(old, '2026-11-05', -52000, 'Kiwi', 'a1', String(cat('Dagligvarer')));
    run(db, "UPDATE transactions SET memo = 'middag' WHERE id = ?", oldKiwi);
    const oldTransfer = tx(old, '2026-11-20', 500000, 'Andreas', 'a2');
    const andreasOut = tx(andreas, '2026-11-20', -500000, 'Til Nikita', 'b1');
    linkTransfer(db, oldTransfer, andreasOut);
    // The new copy fetched the same November again (same bank ids, nothing categorised yet) and December.
    const newKiwi = tx(nu, '2026-11-05', -52000, 'Kiwi', 'a1');
    const newTransfer = tx(nu, '2026-11-20', 500000, 'Andreas', 'a2');
    tx(nu, '2026-12-03', -30000, 'Rema', 'a3');
    run(db, "UPDATE accounts SET bank_balance = 2418000, bank_balance_at = '2026-12-15 23:59:59' WHERE id = ?", nu);

    expect(mergeAccounts(db, old, nu)).toEqual({ matched: 2, moved: 1 });
    expect(get(db, 'SELECT id FROM accounts WHERE id = ?', old)).toBeUndefined();
    // One Kiwi, with your category and note; the transfer is now the synced row's; September came along.
    expect(get<any>(db, 'SELECT category_id, memo, reviewed FROM transactions WHERE id = ?', newKiwi)).toEqual({ category_id: cat('Dagligvarer'), memo: 'middag', reviewed: 1 });
    expect(get<any>(db, 'SELECT transfer_id FROM transactions WHERE id = ?', newTransfer)).toEqual({ transfer_id: andreasOut });
    expect(get<any>(db, 'SELECT transfer_id FROM transactions WHERE id = ?', andreasOut)).toEqual({ transfer_id: newTransfer });
    expect(get<any>(db, 'SELECT account_id FROM transactions WHERE id = ?', sept)).toEqual({ account_id: nu });
    // One starting balance, and it follows the bank: the account adds up to what the bank says.
    expect(all(db, "SELECT amount FROM transactions WHERE account_id = ? AND source = 'freshstart'", nu).length).toBe(1);
    expect(balanceNow(db, nu, '2026-12-15')).toMatchObject({ balance: 2418000, appBalance: 2418000 });
  });
});
