import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type Transaction } from '../api';
import { dayLabel, monthLabel, relativeDay } from '../format';
import { useStore } from '../store';
import { useIsMobile } from '../hooks';
import { CategorySelect, Empty, Icon, Money, Skeleton, useToast } from '../components/ui';
import { Tile, nameTint } from '../components/apple';
import { TransactionEditor } from '../components/TransactionEditor';
import { addMonths, currentMonth } from '../../../shared/months';

const PAGE = 100;

export default function TransactionsPage() {
  const [params, setParams] = useSearchParams();
  const { summary, refresh, version } = useStore();
  const mobile = useIsMobile();
  const [showFilters, setShowFilters] = useState(false);
  const [pending, setPending] = useState<Pending[]>([]);
  const toast = useToast();
  const [rows, setRows] = useState<Transaction[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [editing, setEditing] = useState<Transaction | 'new' | null>(null);
  // Velg: tick several transactions and change them together.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const stopSelecting = () => {
    setSelecting(false);
    setSelected([]);
  };
  const open = (t: Transaction) => (selecting ? toggle(t.id) : setEditing(t));

  const account = params.get('account') ?? '';
  const category = params.get('category') ?? '';
  const month = params.get('month') ?? '';
  const q = params.get('q') ?? '';
  const payee = params.get('payee') ?? '';
  const auto = params.get('auto') ?? '';

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  };

  const load = useCallback(
    async (offset = 0) => {
      const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
      if (account) qs.set('account', account);
      if (category) qs.set('category', category);
      if (month) qs.set('month', month);
      if (q) qs.set('q', q);
      if (payee) qs.set('payee', payee);
      if (auto) qs.set('auto', auto);
      const r = await api.get<{ transactions: Transaction[]; total: number }>(`/transactions?${qs}`);
      setRows((prev) => (offset ? [...prev, ...r.transactions] : r.transactions));
      setTotal(r.total);
      setLoaded(true);
      if (!offset) {
        // Reserved purchases only make sense in the plain list, not when filtering by category, month or text.
        setPending(category || month || q || payee || auto ? [] : await api.get<Pending[]>(`/pending${account ? `?account=${account}` : ''}`));
      }
    },
    [account, category, month, q, payee, auto],
  );
  useEffect(() => {
    load();
  }, [load, version]);
  const [dupes, setDupes] = useState(0);
  useEffect(() => {
    api
      .get<{ groups: Array<{ rows: unknown[] }> }>('/duplicates')
      .then((d) => setDupes(d.groups.reduce((n, g) => n + g.rows.length - 1, 0)))
      .catch(() => setDupes(0));
  }, [version]);

  // Search as you type, but not on every keystroke.
  useEffect(() => {
    const t = setTimeout(() => search !== q && setFilter('q', search), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const setCategory = async (t: Transaction, categoryId: number | null) => {
    await api.patch(`/transactions/${t.id}`, { category_id: categoryId });
    await Promise.all([load(), refresh()]);
    toast('Kategori oppdatert');
  };

  const days = useMemo(() => byDay(rows), [rows]);

  if (!summary) return null;
  const acc = summary.accounts.find((a) => String(a.id) === account);
  const cat = summary.categories.find((c) => String(c.id) === category);
  const filtered = !!(account || category || month || q || payee || auto);
  const months = Array.from({ length: 24 }, (_, i) => addMonths(currentMonth(), -i));
  if (month && !months.includes(month)) months.push(month);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{acc ? acc.name : payee || 'Transaksjoner'}</h1>
          <div className="sub">
            {acc ? (
              <>
                Saldo <Money value={acc.balance} />
                {acc.balance_from_bank && <span className="faint"> · fra banken</span>}
              </>
            ) : (
              loaded ? `${total} ${total === 1 ? 'transaksjon' : 'transaksjoner'}` : 'Henter…'
            )}
          </div>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
          {rows.length > 0 && (
            <button className={`btn ${mobile ? 'sm ' : ''}${selecting ? 'primary' : 'ghost'}`} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
              <Icon name="check" size={16} /> {selecting ? 'Ferdig' : 'Velg'}
            </button>
          )}
          {mobile ? (
            <button className="icon-btn" onClick={() => setEditing('new')} aria-label="Legg til manuelt" title="Legg til manuelt">
              <Icon name="plus" />
            </button>
          ) : (
            <button className="btn primary" onClick={() => setEditing('new')}>
              <Icon name="plus" size={16} /> Ny transaksjon
            </button>
          )}
        </div>
      </div>

      <div className="row" style={{ marginBottom: 14 }}>
        <div style={{ position: 'relative', flex: '1 1 220px' }}>
          <input className="input" placeholder={mobile ? 'Søk' : 'Søk i mottaker, tekst eller beløp'} value={search} onChange={(e) => setSearch(e.target.value)} style={{ paddingLeft: 34 }} />
          <span style={{ position: 'absolute', left: 10, top: 9, color: 'var(--faint)' }}>
            <Icon name="search" size={18} />
          </span>
        </div>
        {mobile && (
          <button className={`btn ${showFilters ? 'primary' : ''}`} onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters}>
            <Icon name="filter" size={16} /> Filter{[account, category, month].filter(Boolean).length ? ` (${[account, category, month].filter(Boolean).length})` : ''}
          </button>
        )}
        {(!mobile || showFilters) && (
        <>
        <select className="select" style={{ flex: mobile ? '1 1 100%' : '0 1 200px' }} value={account} onChange={(e) => setFilter('account', e.target.value)} aria-label="Konto">
          <option value="">Alle kontoer</option>
          {summary.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <div style={{ flex: mobile ? '1 1 100%' : '0 1 220px' }}>
          <CategorySelect
            categories={summary.categories}
            value={category === 'none' ? 'none' : cat?.id ?? null}
            onChange={(id) => setFilter('category', id ? String(id) : '')}
            label="Kategori"
            placeholder="Alle kategorier"
            extra={<option value="none">Uten kategori</option>}
          />
        </div>
        <select className="select" style={{ flex: mobile ? '1 1 100%' : '0 1 180px' }} value={month} onChange={(e) => setFilter('month', e.target.value)} aria-label="Måned">
          <option value="">Alle måneder</option>
          {months.map((m) => (
            <option key={m} value={m}>
              {monthLabel(m)}
            </option>
          ))}
        </select>
        </>
        )}
        {filtered && (
          <button
            className="btn ghost sm"
            onClick={() => {
              setSearch('');
              setParams({});
            }}
          >
            Fjern filtre
          </button>
        )}
      </div>
      {auto && (
        <div className="payee-filter">
          <span className="chip">
            <Icon name="sparkle" size={12} /> Fikk kategori automatisk
            <button onClick={() => setFilter('auto', '')} aria-label="Fjern filteret">
              <Icon name="close" size={12} />
            </button>
          </span>
          <span className="small muted">Trykk på en for å endre kategorien. Da lærer appen det til neste gang.</span>
        </div>
      )}
      {payee && (
        <div className="payee-filter">
          <span className="chip">
            Mottaker: {payee}
            <button onClick={() => setFilter('payee', '')} aria-label="Fjern mottakerfilter">
              <Icon name="close" size={12} />
            </button>
          </span>
          <Link to="/payees" className="small">
            Fast kategori og navn under Mottakere →
          </Link>
        </div>
      )}
      {category === 'none' && <div className="callout info small" style={{ marginBottom: 12 }}>Viser transaksjoner uten kategori.</div>}

      {!filtered && dupes > 0 && (
        <Link to="/duplicates" className="callout warn small" style={{ marginBottom: 12, textDecoration: 'none', color: 'inherit' }}>
          <Icon name="alert" size={18} />
          <div>
            <strong>{dupes} {dupes === 1 ? 'transaksjon ser ut' : 'transaksjoner ser ut'} til å være registrert flere ganger.</strong>{' '}
            <span style={{ color: 'var(--brand-text)', fontWeight: 600 }}>Se og rydd opp →</span>
          </div>
        </Link>
      )}
      {!filtered && <RefundList />}
      {pending.length > 0 && <PendingList items={pending} />}
      {!loaded ? (
        <Skeleton rows={8} />
      ) : rows.length === 0 ? (
        filtered ? (
          <Empty icon="search" title="Ingenting passer med filtrene">
            Prøv et annet søk, eller fjern filtrene for å se alt.
          </Empty>
        ) : (
          <Empty icon="list" title="Ingen transaksjoner ennå">
            Koble til en bank eller importer en CSV-fil under <Link to="/accounts">Kontoer</Link>.
          </Empty>
        )
      ) : mobile ? (
        <DayList rows={rows} onOpen={open} selecting={selecting} selected={selected} />
      ) : (
        <div className="card table-wrap">
          <table className="table tx-table">
            <thead>
              <tr>
                <th>
                  {selecting ? (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={selected.length > 0 && rows.every((t) => selected.includes(t.id))}
                        onChange={(e) => setSelected(e.target.checked ? rows.map((t) => t.id) : [])}
                      />
                      Velg alle viste
                    </label>
                  ) : (
                    'Mottaker'
                  )}
                </th>
                <th>Kategori</th>
                <th>Konto</th>
                <th className="right">Beløp</th>
              </tr>
            </thead>
            {days.map((d) => (
              <tbody key={d.date}>
                <tr className="day">
                  <th colSpan={3} scope="rowgroup">
                    {relativeDay(d.date)}
                  </th>
                  <td className="right">{d.total !== 0 && <Money value={d.total} />}</td>
                </tr>
                {d.items.map((t) => (
                  <tr key={t.id} className={`clickable ${selected.includes(t.id) ? 'selected' : ''}`} onClick={() => open(t)}>
                    <td>
                      <div className="tx-who">
                        {selecting ? (
                          <span className="tx-pick" onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" aria-label={`Velg ${t.payee}`} checked={selected.includes(t.id)} onChange={() => toggle(t.id)} />
                          </span>
                        ) : (
                          <TxTile t={t} />
                        )}
                        <div style={{ minWidth: 0 }}>
                          <div className="ellipsis tx-name">
                            {t.payee || t.raw_description}
                            {!t.reviewed && <span className="chip brand">ny</span>}
                            {!!t.auto_approved && (
                              <span className="txn-flags" title="Fikk kategori automatisk">
                                <Icon name="sparkle" size={13} />
                              </span>
                            )}
                            {!!t.attachment_count && (
                              <span className="txn-flags" title={`${t.attachment_count} vedlegg`}>
                                <Icon name="clip" size={14} />
                              </span>
                            )}
                          </div>
                          {t.memo && <div className="small muted ellipsis">{t.memo}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="tx-cat" onClick={(e) => !selecting && !t.transfer_id && !t.splits.length && e.stopPropagation()}>
                      {t.transfer_id ? (
                        <span className="tx-kind">
                          <Icon name="swap" size={14} /> {t.amount < 0 ? 'Til' : 'Fra'} {t.transfer_account_name}
                        </span>
                      ) : t.splits.length ? (
                        <span className="tx-kind">
                          <Icon name="split" size={14} /> Delt i {t.splits.length}
                        </span>
                      ) : selecting ? (
                        <span className="tx-kind">{t.category_name ?? 'Uten kategori'}</span>
                      ) : (
                        <CategorySelect
                          className={`select quiet ${t.category_id ? '' : 'unset'}`}
                          categories={summary.categories}
                          label={`Kategori for ${t.payee || t.raw_description}`}
                          value={t.category_id}
                          amount={t.amount}
                          onChange={(id) => setCategory(t, id)}
                          placeholder={t.suggested_category_name ? `${t.suggested_category_name}?` : 'Uten kategori'}
                        />
                      )}
                    </td>
                    <td className="muted tx-acc">
                      <span className="ellipsis">{t.account_name}</span>
                    </td>
                    <td className="right tx-sum">
                      <Money value={t.amount} sign />
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
      {rows.length < total && (
        <div style={{ textAlign: 'center', marginTop: 14 }}>
          <button className="btn" onClick={() => load(rows.length)}>
            Vis flere ({total - rows.length} igjen)
          </button>
        </div>
      )}

      {selecting && (
        <BulkBar
          rows={rows}
          ids={selected}
          visible={rows.map((t) => t.id)}
          onSelectAll={() => setSelected(rows.map((t) => t.id))}
          onDone={async (msg, undo) => {
            toast(msg, undo && {
              action: {
                label: 'Angre',
                run: async () => {
                  await undo();
                  await Promise.all([load(), refresh()]);
                },
              },
            });
            stopSelecting();
            await Promise.all([load(), refresh()]);
          }}
        />
      )}

      {editing && (
        <TransactionEditor
          txn={editing === 'new' ? undefined : editing}
          defaultAccountId={acc?.id}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </>
  );
}

/** The list a day at a time, with what the day came to (moving your own money around doesn't count). */
function byDay(rows: Transaction[]) {
  const days: Array<{ date: string; items: Transaction[]; total: number }> = [];
  for (const t of rows) {
    let day = days[days.length - 1];
    if (day?.date !== t.date) days.push((day = { date: t.date, items: [], total: 0 }));
    day.items.push(t);
    if (!t.transfer_id) day.total += t.amount;
  }
  return days;
}

/** The merchant's own colour and first letter, so you recognise who it is while scrolling. */
function TxTile({ t }: { t: Transaction }) {
  const name = t.payee || t.raw_description || '?';
  return t.transfer_id ? <Tile color="var(--t-gray)" icon="swap" soft size={34} /> : <Tile color={nameTint(name)} letter={name} size={34} />;
}

/** Phone list: grouped by day with a daily total, big rows, category under the payee. */
function DayList({
  rows,
  onOpen,
  selecting,
  selected,
}: {
  rows: Transaction[];
  onOpen: (t: Transaction) => void;
  selecting: boolean;
  selected: number[];
}) {
  const days = byDay(rows);
  return (
    <div>
      {days.map((d) => {
        return (
          <section key={d.date}>
            <div className="day-head">
              <span>{relativeDay(d.date)}</span>
              {d.total !== 0 && <Money value={d.total} />}
            </div>
            <div className="card" style={{ overflow: 'hidden' }}>
              {d.items.map((t) => (
                <button
                  key={t.id}
                  className={`tx-row ${selected.includes(t.id) ? 'selected' : ''}`}
                  onClick={() => onOpen(t)}
                  aria-pressed={selecting ? selected.includes(t.id) : undefined}
                >
                  {selecting ? (
                    <span className={`tx-avatar ${selected.includes(t.id) ? 'checked' : ''}`} aria-hidden="true">
                      {selected.includes(t.id) && <Icon name="check" size={16} />}
                    </span>
                  ) : (
                    <TxTile t={t} />
                  )}
                  <span className="tx-main">
                    <span className="ellipsis" style={{ display: 'block', fontWeight: 600 }}>
                      {t.payee || t.raw_description}
                      {!t.reviewed && <span className="chip brand" style={{ marginLeft: 6 }}>ny</span>}
                      {!!t.attachment_count && (
                        <span className="txn-flags" style={{ marginLeft: 6 }} title={`${t.attachment_count} vedlegg`}>
                          <Icon name="clip" size={14} />
                        </span>
                      )}
                    </span>
                    <span className="small muted ellipsis" style={{ display: 'block' }}>
                      {t.transfer_id
                        ? `Overføring ${t.amount < 0 ? 'til' : 'fra'} ${t.transfer_account_name}`
                        : t.splits.length
                          ? `Delt (${t.splits.length})`
                          : t.category_name ?? (t.suggested_category_name ? `${t.suggested_category_name}?` : 'Uten kategori')}
                      {' · '}
                      {t.account_name}
                    </span>
                    {t.memo && (
                      <span className="small faint ellipsis" style={{ display: 'block' }}>
                        {t.memo}
                      </span>
                    )}
                  </span>
                  <span className="tx-amount">
                    <Money value={t.amount} sign />
                  </span>
                </button>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

interface Pending {
  id: number;
  account_name: string;
  date: string;
  amount: number;
  payee: string;
  description: string;
}

/** Card purchases the bank has reserved but not booked yet: visible right away, but not part of the budget. */
function PendingList({ items }: { items: Pending[] }) {
  const total = items.reduce((s, p) => s + p.amount, 0);
  return (
    <section className="pending" style={{ marginBottom: 14 }}>
      <div className="day-head">
        <span>Reservert · ikke bokført ennå</span>
        <Money value={total} />
      </div>
      <div className="card" style={{ overflow: 'hidden' }}>
        {items.map((p) => (
          <div key={p.id} className="tx-row pending-row" title={p.description}>
            <span className="tx-avatar" aria-hidden="true">
              <Icon name="calendar" size={16} />
            </span>
            <span className="tx-main">
              <span className="ellipsis" style={{ display: 'block', fontWeight: 600 }}>
                {p.payee || p.description}
              </span>
              <span className="small muted ellipsis" style={{ display: 'block' }}>
                {dayLabel(p.date)} · {p.account_name} · telles når banken bokfører
              </span>
            </span>
            <span className="tx-amount">
              <Money value={p.amount} />
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** The bar that appears while choosing: what to do with the ticked transactions. */
function BulkBar({
  rows,
  ids,
  visible,
  onSelectAll,
  onDone,
}: {
  rows: Transaction[];
  ids: number[];
  visible: number[];
  onSelectAll: () => void;
  onDone: (message: string, undo?: () => Promise<void>) => void;
}) {
  const { summary } = useStore();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (action: 'category' | 'reviewed' | 'delete', categoryId?: number | null) => {
    if (!ids.length) return;
    if (action === 'delete' && !confirm(`Slette ${ids.length} transaksjoner?`)) return;
    setBusy(true);
    try {
      let changed = 0;
      let skipped = 0;
      const deleted: unknown[] = [];
      // What they were before, so "Angre" can put it back.
      const before = rows.filter((t) => ids.includes(t.id)).map((t) => ({ id: t.id, category_id: t.category_id, reviewed: t.reviewed }));
      // In chunks: each request stays small (Cloudflare's free plan).
      for (let i = 0; i < ids.length; i += 90) {
        const r = await api.post<{ changed: number; skipped: number; deleted?: unknown }>('/transactions/bulk', {
          ids: ids.slice(i, i + 90),
          action,
          category_id: categoryId,
        });
        changed += r.changed;
        skipped += r.skipped;
        if (r.deleted) deleted.push(r.deleted);
      }
      const verb = action === 'delete' ? 'Slettet' : action === 'reviewed' ? 'Godkjente' : 'Oppdaterte';
      onDone(`${verb} ${changed} transaksjoner${skipped ? ` (${skipped} overføringer hoppet over)` : ''}`, async () => {
        if (action === 'delete') for (const d of deleted) await api.post('/transactions/restore', { deleted: d });
        else for (let i = 0; i < before.length; i += 90) await api.post('/transactions/bulk-restore', { items: before.slice(i, i + 90) });
      });
    } catch (e: any) {
      toast(e.message, { error: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bulk-bar" role="toolbar" aria-label="Endre valgte transaksjoner">
      <span className="bulk-count">
        <strong>{ids.length}</strong> valgt
        {ids.length < visible.length && (
          <button className="link-btn" onClick={onSelectAll}>
            Velg alle {visible.length}
          </button>
        )}
      </span>
      <div className="bulk-actions">
        <div style={{ minWidth: 170, flex: '1 1 170px' }}>
          <CategorySelect
            categories={summary?.categories ?? []}
            value={null}
            onChange={(id) => id && run('category', id)}
            placeholder="Sett kategori…"
          />
        </div>
        <button className="btn sm" disabled={busy || !ids.length} onClick={() => run('reviewed')}>
          <Icon name="check" size={15} /> Godkjenn
        </button>
        <button className="btn sm ghost danger" disabled={busy || !ids.length} onClick={() => run('delete')}>
          <Icon name="trash" size={15} /> Slett
        </button>
      </div>
    </div>
  );
}

/** Purchases waiting for money back, oldest first. Over two weeks gets a nudge. */
function RefundList() {
  const { version } = useStore();
  const [items, setItems] = useState<Array<{ id: number; payee: string; amount: number; days: number; purchase_date: string; resolved_transaction_id: number | null }>>([]);
  useEffect(() => {
    api
      .get<typeof items>('/refunds')
      .then((r) => setItems(r.filter((x) => !x.resolved_transaction_id)))
      .catch(() => setItems([]));
  }, [version]);
  if (!items.length) return null;
  return (
    <div className="card refund-list" style={{ marginBottom: 12 }}>
      <div className="card-pad" style={{ paddingBottom: 6 }}>
        <strong>Venter penger tilbake</strong>
      </div>
      {items.map((r) => (
        <div key={r.id} className="list-item" style={{ padding: '8px 18px' }}>
          <div className="grow">
            <div style={{ fontWeight: 550 }}>{r.payee}</div>
            <div className={`small ${r.days > 14 ? 'warn-text' : 'muted'}`}>
              Kjøpt {dayLabel(r.purchase_date)} · venter i {r.days} {r.days === 1 ? 'dag' : 'dager'}
              {r.days > 14 ? '. Lenge siden: verdt å purre?' : ''}
            </div>
          </div>
          <Money value={r.amount} />
        </div>
      ))}
    </div>
  );
}
