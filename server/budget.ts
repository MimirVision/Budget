/**
 * Zero-based budget maths (the YNAB way):
 *  - Income lands in "Ready to assign".
 *  - You assign money to categories each month.
 *  - Available = everything ever assigned to a category + everything ever spent from it, so leftovers
 *    roll over automatically and overspending shows up as a negative you can cover.
 *  - Transfers between your own budget accounts (paying the credit card, topping up Revolut) are not spending.
 */
import { all, get, getSetting, run, tx, type DB } from './db.ts';
import { addMonths, currentMonth, daysInMonth, monthDiff, todayISO } from '../shared/months.ts';
import { effectiveTerms, latestStatement, type CardTerms } from './cardledger.ts';
import { cardOwed } from './balances.ts';

export interface CategoryRow {
  id: number;
  group_id: number;
  name: string;
  hidden: number;
  target_type: 'monthly' | 'by_date' | 'balance' | null;
  target_amount: number | null;
  target_date: string | null;
  note: string | null;
  /** An emoji chosen for the category, or null for its first letter. */
  icon: string | null;
  assigned: number;
  activity: number;
  available: number;
  lastMonthAssigned: number;
  lastMonthActivity: number;
  avgActivity: number; // average monthly spending over the last 3 months
  needed: number; // how much more to assign this month to stay on target
  targetProgress: number | null; // 0..1
  /** Set on a Kortregning category: the card it pays, what's owed on it, and the day the bill is due. */
  card?: { accountId: number; owed: number; dueDay: number | null };
}

export interface BudgetMonth {
  month: string;
  readyToAssign: number;
  /** Assigned in coming months: planned ahead, not taken from this month. */
  assignedLater: number;
  income: number; // income received this month
  assigned: number;
  activity: number;
  available: number;
  uncategorized: { count: number; amount: number };
  unreviewed: number;
  pace: number; // how far into the month we are (0..1), for spending pace bars
  groups: Array<{ id: number; name: string; hidden: number; categories: CategoryRow[] }>;
}

/**
 * "Start på nytt": when set, the budget begins on this date. Older transactions and assignments stay as history
 * but don't count, and each account starts with an opening balance on the start date (see freshstart.ts).
 */
/**
 * What's waiting in Gjennomgå, counted the way it's shown there: a guessed transfer is one question, though both
 * its halves wait.
 */
export function countUnreviewed(db: DB): number {
  return get<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM transactions t WHERE t.reviewed = 0 AND t.date >= ?
       AND NOT (t.amount > 0 AND EXISTS (SELECT 1 FROM transactions o WHERE o.id = t.suggested_transfer_id AND o.reviewed = 0 AND o.suggested_transfer_id = t.id))`,
    budgetStart(db),
  )!.n;
}

export function budgetStart(db: DB): string {
  return getSetting(db, 'budget_start') ?? '0000-01-01';
}

/**
 * Kortregning (credit card payment pots, the YNAB way). Each credit card on the budget has a category that holds
 * the money for its bill:
 *  - a purchase on the card takes money from its category (as usual) and moves the same amount into the pot,
 *  - paying the card (a transfer into it) takes the money out of the pot again.
 * Both are simply "minus the amount on the card", so the pot always equals what the budget has set aside.
 */
const CARD_POT_LINES = `
       UNION ALL
       SELECT pc.id AS category_id, -t.amount AS amount, t.date FROM transactions t
         JOIN accounts a ON a.id = t.account_id AND a.on_budget = 1
         JOIN categories pc ON pc.card_account_id = a.id
         LEFT JOIN categories c ON c.id = t.category_id LEFT JOIN category_groups g ON g.id = c.group_id
        WHERE (
          (t.transfer_id IS NULL AND t.category_id IS NOT NULL AND t.category_id != pc.id AND COALESCE(g.is_income, 0) = 0)
          OR (t.transfer_id IS NULL AND EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id))
          OR (t.transfer_id IS NOT NULL AND t.amount > 0)
        )`;

/** Makes sure every credit card on the budget has its Kortregning category, in a "Kredittkort" group. */
export function ensureCardPots(db: DB) {
  const cards = all<{ id: number; name: string; on_budget: number; closed: number; pot: number | null; hidden: number | null }>(
    db,
    `SELECT a.id, a.name, a.on_budget, a.closed, c.id AS pot, c.hidden FROM accounts a
       LEFT JOIN categories c ON c.card_account_id = a.id WHERE a.kind = 'credit'`,
  );
  const want = cards.filter((c) => c.on_budget && !c.closed);
  if (!want.some((c) => !c.pot) && !cards.some((c) => c.pot && !!c.hidden === !!(c.on_budget && !c.closed))) return;
  tx(db, () => {
    let group = get<{ id: number }>(db, "SELECT id FROM category_groups WHERE name = 'Kredittkort' AND is_income = 0")?.id;
    for (const c of cards) {
      const active = !!(c.on_budget && !c.closed);
      if (!c.pot && active) {
        if (!group)
          group = Number(
            run(db, "INSERT INTO category_groups(name, sort) VALUES ('Kredittkort', (SELECT COALESCE(MIN(sort), 0) - 1 FROM category_groups))").lastInsertRowid,
          );
        run(db, 'INSERT INTO categories(group_id, name, sort, card_account_id) VALUES (?, ?, 0, ?)', group, `Kortregning ${c.name}`, c.id);
      } else if (c.pot) {
        // A card taken off the budget (or closed) hides its pot; back on the budget, it shows again.
        run(db, 'UPDATE categories SET hidden = ? WHERE id = ?', active ? 0 : 1, c.pot);
      }
    }
  });
}

/** Sum of category activity per category for a set of months, counting splits and ignoring transfers. */
function activityBy(db: DB, where: string, ...params: any[]): Map<number, number> {
  const rows = all<{ category_id: number; total: number }>(
    db,
    `SELECT category_id, SUM(amount) AS total FROM (
       SELECT t.category_id, t.amount, t.date FROM transactions t JOIN accounts a ON a.id = t.account_id
        WHERE a.on_budget = 1 AND t.category_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)
       UNION ALL
       SELECT s.category_id, s.amount, t.date FROM splits s
         JOIN transactions t ON t.id = s.transaction_id JOIN accounts a ON a.id = t.account_id
        WHERE a.on_budget = 1 AND s.category_id IS NOT NULL
       ${CARD_POT_LINES}
     ) WHERE date >= ? AND ${where} GROUP BY category_id`,
    budgetStart(db),
    ...params,
  );
  return new Map(rows.map((r) => [r.category_id, r.total]));
}

function assignedBy(db: DB, where: string, ...params: any[]): Map<number, number> {
  const rows = all<{ category_id: number; total: number }>(
    db,
    `SELECT category_id, SUM(amount) AS total FROM assignments WHERE month >= ? AND ${where} GROUP BY category_id`,
    budgetStart(db).slice(0, 7),
    ...params,
  );
  return new Map(rows.map((r) => [r.category_id, r.total]));
}

const endOf = (month: string) => `${month}-31`;

/**
 * What happens to overspending when a month ends (Innstillinger → Budsjett):
 * - 'carry' (default): the category stays negative into the next month until you cover it.
 * - 'reset' (like YNAB): the category starts the new month at 0, and the overspent amount is taken
 *   from that month's "Klar til fordeling" instead.
 */
export type OverspendMode = 'carry' | 'reset';
export function overspendMode(db: DB): OverspendMode {
  return getSetting(db, 'overspending') === 'reset' ? 'reset' : 'carry';
}

/** Per category: month → assigned + activity for that month, from the budget start up to `untilMonth`. */
function monthlyNet(db: DB, untilMonth: string): Map<number, Map<string, number>> {
  const start = budgetStart(db);
  const out = new Map<number, Map<string, number>>();
  const add = (cat: number, month: string, v: number) => {
    if (!out.has(cat)) out.set(cat, new Map());
    const m = out.get(cat)!;
    m.set(month, (m.get(month) ?? 0) + v);
  };
  for (const r of all<{ category_id: number; month: string; total: number }>(
    db,
    `SELECT category_id, month, SUM(amount) AS total FROM assignments WHERE month >= ? AND month <= ? GROUP BY category_id, month`,
    start.slice(0, 7),
    untilMonth,
  ))
    add(r.category_id, r.month, r.total);
  for (const r of all<{ category_id: number; month: string; total: number }>(
    db,
    `SELECT category_id, substr(date, 1, 7) AS month, SUM(amount) AS total FROM (
       SELECT t.category_id, t.amount, t.date FROM transactions t JOIN accounts a ON a.id = t.account_id
        WHERE a.on_budget = 1 AND t.category_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)
       UNION ALL
       SELECT s.category_id, s.amount, t.date FROM splits s
         JOIN transactions t ON t.id = s.transaction_id JOIN accounts a ON a.id = t.account_id
        WHERE a.on_budget = 1 AND s.category_id IS NOT NULL
       ${CARD_POT_LINES}
     ) WHERE date >= ? AND date <= ? GROUP BY category_id, month`,
    start,
    endOf(untilMonth),
  ))
    add(r.category_id, r.month, r.total);
  return out;
}

/**
 * Walks a category month by month in 'reset' mode: only money left over carries forward; a negative end
 * of month is written off (and reported as overspending, which comes out of "Klar til fordeling").
 */
function walkReset(byMonth: Map<string, number> | undefined, untilMonth: string) {
  const months = [...(byMonth?.keys() ?? [])].filter((m) => m <= untilMonth).sort();
  let balance = 0;
  let last: string | null = null;
  const overspent = new Map<string, number>();
  for (const m of months) {
    if (last !== null && balance < 0) overspent.set(last, -balance);
    // Months with nothing happening in between still reset the balance.
    balance = Math.max(0, balance) + (byMonth!.get(m) ?? 0);
    last = m;
  }
  if (last !== null && last < untilMonth && balance < 0) {
    overspent.set(last, -balance);
    balance = 0;
  }
  return { available: last !== null && last < untilMonth ? Math.max(0, balance) : balance, overspent };
}

/** Overspending from finished months in 'reset' mode: it has been taken out of "Klar til fordeling". */
function writtenOffOverspending(db: DB, month: string): number {
  if (overspendMode(db) !== 'reset') return 0;
  // Overspending in a finished month comes out of what's left to assign from the month after it.
  const lastFinished = [addMonths(currentMonth(), -1), addMonths(month, -1)].sort()[0];
  const spendingCats = new Set(
    all<{ id: number }>(db, 'SELECT c.id FROM categories c JOIN category_groups g ON g.id = c.group_id WHERE g.is_income = 0').map((c) => c.id),
  );
  let total = 0;
  for (const [cat, byMonth] of monthlyNet(db, lastFinished)) {
    if (!spendingCats.has(cat)) continue;
    const { overspent } = walkReset(byMonth, currentMonth());
    for (const [m, v] of overspent) if (m <= lastFinished) total += v;
  }
  return total;
}

/**
 * Klar til fordeling as seen from `month`: the income up to the end of that month, less what's assigned up to and
 * including it. Planning a coming month (December) doesn't take from this month (November); the coming month
 * sees this month's leftover, and the pay it expects, instead.
 */
export function readyToAssign(db: DB, month = currentMonth()): number {
  const income = get<{ total: number }>(
    db,
    `SELECT COALESCE(SUM(amount), 0) AS total FROM (
       SELECT t.amount FROM transactions t JOIN accounts a ON a.id = t.account_id
         JOIN categories c ON c.id = t.category_id JOIN category_groups g ON g.id = c.group_id
        WHERE a.on_budget = 1 AND g.is_income = 1 AND t.date >= ? AND t.date <= ? AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)
       UNION ALL
       SELECT s.amount FROM splits s JOIN transactions t ON t.id = s.transaction_id JOIN accounts a ON a.id = t.account_id
         JOIN categories c ON c.id = s.category_id JOIN category_groups g ON g.id = c.group_id
        WHERE a.on_budget = 1 AND g.is_income = 1 AND t.date >= ? AND t.date <= ?
     )`,
    budgetStart(db),
    `${month}-31`,
    budgetStart(db),
    `${month}-31`,
  )!.total;
  const assigned = get<{ total: number }>(
    db,
    `SELECT COALESCE(SUM(a.amount), 0) AS total FROM assignments a
       JOIN categories c ON c.id = a.category_id JOIN category_groups g ON g.id = c.group_id WHERE g.is_income = 0 AND a.month >= ? AND a.month <= ?`,
    budgetStart(db).slice(0, 7),
    month,
  )!.total;
  return income - assigned - writtenOffOverspending(db, month);
}

/** What's already assigned in the months after `month` (planned ahead). */
export function assignedLater(db: DB, month: string): number {
  return get<{ total: number }>(
    db,
    `SELECT COALESCE(SUM(a.amount), 0) AS total FROM assignments a
       JOIN categories c ON c.id = a.category_id JOIN category_groups g ON g.id = c.group_id WHERE g.is_income = 0 AND a.month > ?`,
    month,
  )!.total;
}

export function computeNeeded(
  c: Pick<CategoryRow, 'target_type' | 'target_amount' | 'target_date' | 'assigned' | 'available'>,
  month: string,
): { needed: number; progress: number | null } {
  const target = c.target_amount ?? 0;
  if (!c.target_type || target <= 0) return { needed: 0, progress: null };
  switch (c.target_type) {
    case 'monthly': {
      return { needed: Math.max(0, target - c.assigned), progress: Math.min(1, c.assigned / target) };
    }
    case 'balance': {
      return { needed: Math.max(0, target - c.available), progress: Math.max(0, Math.min(1, c.available / target)) };
    }
    case 'by_date': {
      if (!c.target_date || monthDiff(month, c.target_date) < 0) {
        return { needed: Math.max(0, target - c.available), progress: Math.max(0, Math.min(1, c.available / target)) };
      }
      // Spread what's still missing evenly over the months left, including this one.
      const monthsLeft = monthDiff(month, c.target_date) + 1;
      const startOfMonth = c.available - c.assigned;
      const perMonth = Math.ceil(Math.max(0, target - startOfMonth) / monthsLeft);
      return { needed: Math.max(0, perMonth - c.assigned), progress: Math.max(0, Math.min(1, c.available / target)) };
    }
  }
  return { needed: 0, progress: null };
}

export function getBudget(db: DB, month: string): BudgetMonth {
  ensureCardPots(db);
  const groups = all<any>(db, 'SELECT * FROM category_groups WHERE is_income = 0 ORDER BY sort, id');
  const cats = all<any>(
    db,
    `SELECT c.* FROM categories c JOIN category_groups g ON g.id = c.group_id WHERE g.is_income = 0 ORDER BY c.sort, c.id`,
  );
  const prev = addMonths(month, -1);
  const assigned = assignedBy(db, 'month = ?', month);
  const assignedCum = assignedBy(db, 'month <= ?', month);
  const lastAssigned = assignedBy(db, 'month = ?', prev);
  const activity = activityBy(db, 'date BETWEEN ? AND ?', `${month}-01`, endOf(month));
  const activityCum = activityBy(db, 'date <= ?', endOf(month));
  const lastActivity = activityBy(db, 'date BETWEEN ? AND ?', `${prev}-01`, endOf(prev));
  const threeMonths = activityBy(db, 'date BETWEEN ? AND ?', `${addMonths(month, -3)}-01`, endOf(prev));
  const reset = overspendMode(db) === 'reset' ? monthlyNet(db, month) : null;
  // What's owed on each card with a Kortregning pot, as of the end of this month.
  const cards = new Map(
    all<{ pot: number; account_id: number; owed: number; due_day: number | null }>(
      db,
      `SELECT pc.id AS pot, a.id AS account_id, a.due_day,
              -COALESCE((SELECT SUM(t.amount) FROM transactions t WHERE t.account_id = a.id AND t.date >= ? AND t.date <= ?), 0) AS owed
         FROM categories pc JOIN accounts a ON a.id = pc.card_account_id`,
      budgetStart(db),
      endOf(month),
    ).map((r) => [r.pot, { accountId: r.account_id, owed: Math.max(0, r.owed), dueDay: r.due_day }]),
  );
  // The bank's bill or balance is the truth for what's owed now (the app may not have the card's whole history).
  if (month >= currentMonth())
    for (const card of cards.values()) {
      // The same "owed now" as Kontoer and Kredittkort (balanceNow).
      card.owed = Math.max(0, cardOwed(db, card.accountId));
      const bank = latestStatement(db, card.accountId);
      const terms = get<CardTerms & { id: number }>(
        db,
        'SELECT id, statement_day, due_day, interest_rate, credit_limit, free_days, min_pay_pct, min_pay_kr FROM accounts WHERE id = ?',
        card.accountId,
      );
      if (terms) card.dueDay = effectiveTerms(terms, bank).due_day;
    }

  let totalAssigned = 0;
  let totalActivity = 0;
  let totalAvailable = 0;

  const rows: CategoryRow[] = cats.map((c) => {
    const row: CategoryRow = {
      id: c.id,
      group_id: c.group_id,
      name: c.name,
      hidden: c.hidden,
      target_type: c.target_type,
      target_amount: c.target_amount,
      target_date: c.target_date,
      note: c.note,
      icon: c.icon ?? null,
      assigned: assigned.get(c.id) ?? 0,
      activity: activity.get(c.id) ?? 0,
      available: reset ? walkReset(reset.get(c.id), month).available : (assignedCum.get(c.id) ?? 0) + (activityCum.get(c.id) ?? 0),
      lastMonthAssigned: lastAssigned.get(c.id) ?? 0,
      lastMonthActivity: lastActivity.get(c.id) ?? 0,
      avgActivity: Math.round((threeMonths.get(c.id) ?? 0) / 3),
      needed: 0,
      targetProgress: null,
    };
    const t = computeNeeded(row, month);
    row.needed = t.needed;
    row.targetProgress = t.progress;
    const card = cards.get(c.id);
    if (card) {
      // The pot's goal is the whole card bill: what's owed and not yet set aside is what's needed.
      row.card = card;
      row.needed = Math.max(0, card.owed - row.available);
      row.targetProgress = card.owed > 0 ? Math.max(0, Math.min(1, row.available / card.owed)) : 1;
    }
    totalAssigned += row.assigned;
    // A card purchase moves money from its category into the card's pot: counting the pot's side too would cancel
    // the purchase out, as if nothing was spent. What's spent is the categories' side.
    if (!card) totalActivity += row.activity;
    totalAvailable += row.available;
    return row;
  });

  const income = get<{ total: number }>(
    db,
    `SELECT COALESCE(SUM(t.amount), 0) AS total FROM transactions t JOIN accounts a ON a.id = t.account_id
       JOIN categories c ON c.id = t.category_id JOIN category_groups g ON g.id = c.group_id
      WHERE a.on_budget = 1 AND g.is_income = 1 AND t.date BETWEEN ? AND ? AND t.payee != 'Startsaldo'`,
    `${month}-01`,
    endOf(month),
  )!.total;

  const uncategorized = get<{ count: number; amount: number }>(
    db,
    `SELECT COUNT(*) AS count, COALESCE(SUM(t.amount), 0) AS amount FROM transactions t JOIN accounts a ON a.id = t.account_id
      WHERE a.on_budget = 1 AND t.category_id IS NULL AND t.transfer_id IS NULL AND t.date >= ? AND t.source NOT IN ('freshstart', 'cardsync')
        AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)`,
    budgetStart(db),
  )!;
  const unreviewed = countUnreviewed(db);

  const today = todayISO();
  const cm = currentMonth();
  const pace = month < cm ? 1 : month > cm ? 0 : Number(today.slice(8, 10)) / daysInMonth(month);

  return {
    month,
    readyToAssign: readyToAssign(db, month),
    assignedLater: assignedLater(db, month),
    income,
    assigned: totalAssigned,
    activity: totalActivity,
    available: totalAvailable,
    uncategorized,
    unreviewed,
    pace,
    groups: groups.map((g) => ({ id: g.id, name: g.name, hidden: g.hidden, categories: rows.filter((r) => r.group_id === g.id) })),
  };
}

export function setAssigned(db: DB, month: string, categoryId: number, amount: number) {
  run(
    db,
    `INSERT INTO assignments(month, category_id, amount) VALUES (?, ?, ?)
     ON CONFLICT(month, category_id) DO UPDATE SET amount = excluded.amount`,
    month,
    categoryId,
    Math.round(amount),
  );
}

export function moveMoney(db: DB, month: string, fromId: number | null, toId: number | null, amount: number) {
  const budget = getBudget(db, month);
  const find = (id: number) => budget.groups.flatMap((g) => g.categories).find((c) => c.id === id);
  tx(db, () => {
    if (fromId) setAssigned(db, month, fromId, (find(fromId)?.assigned ?? 0) - amount);
    if (toId) setAssigned(db, month, toId, (find(toId)?.assigned ?? 0) + amount);
  });
}

export type AutoAssignMode = 'targets' | 'last_month_assigned' | 'last_month_spent' | 'average_spent' | 'reset';

/** One-click budgeting. Only fills what's missing, and never assigns more than you have (except "reset"). */
/** `extra`: money not here yet that may be assigned too (the expected pay still to come). */
export function autoAssign(db: DB, month: string, mode: AutoAssignMode, categoryIds?: number[], extra = 0) {
  const budget = getBudget(db, month);
  let pool = budget.readyToAssign + Math.max(0, extra);
  const cats = budget.groups
    .filter((g) => !g.hidden)
    .flatMap((g) => g.categories)
    .filter((c) => !c.hidden && (!categoryIds || categoryIds.includes(c.id)));
  let total = 0;
  tx(db, () => {
    for (const c of cats) {
      let want = 0;
      if (mode === 'reset') {
        setAssigned(db, month, c.id, 0);
        continue;
      }
      // Card pots fill themselves from spending; only "Fyll opp målene" tops them up to the whole card bill.
      if (c.card && mode !== 'targets') continue;
      if (mode === 'targets') want = c.needed;
      else if (mode === 'last_month_assigned') want = c.lastMonthAssigned - c.assigned;
      else if (mode === 'last_month_spent') want = -c.lastMonthActivity - c.assigned;
      else if (mode === 'average_spent') want = -c.avgActivity - c.assigned;
      want = Math.max(0, Math.min(want, pool));
      if (want <= 0) continue;
      setAssigned(db, month, c.id, c.assigned + want);
      pool -= want;
      total += want;
    }
  });
  return { assigned: total };
}
