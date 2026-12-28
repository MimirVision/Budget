import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import './styles.css';
import { api, syncMessage } from './api';
import { kr } from './format';
import { StoreProvider, useStore } from './store';
import { AnimatedMoney, Icon, Modal, Money, ToastProvider, haptic, useToast } from './components/ui';
import { PrefsProvider, usePrefs } from './prefs';
import { SyncNow, ThemeSegment, ThemeToggle } from './components/controls';
import { TransactionEditor } from './components/TransactionEditor';
import { useIsMobile } from './hooks';
import BudgetPage from './pages/Budget';
import ReviewPage from './pages/Review';
import TransactionsPage from './pages/Transactions';
import AccountsPage from './pages/Accounts';
import OverviewPage from './pages/Overview';
import SettingsPage from './pages/Settings';
import DuplicatesPage from './pages/Duplicates';
import BillsPage from './pages/Bills';
import CardsPage from './pages/Cards';
import PayeesPage from './pages/Payees';
import { PageTransition, PullToRefresh, TopBar } from './mobile';
import { AppVersion } from './version';
import { InstallButton } from './install';
import { CommandPalette } from './palette';

const PRIMARY = [
  { to: '/', label: 'Budsjett', icon: 'wallet', end: true, hint: 'Planlegg pengene' },
  { to: '/oversikt', label: 'Oversikt', icon: 'pie', hint: 'Se hvor de gikk' },
];
/** Pages reached from "Mer": on the phone they get a back button at the top. */
const SUB_PAGES = ['/bills', '/cards', '/accounts', '/settings', '/duplicates', '/payees'];

const SECONDARY = [
  { to: '/review', label: 'Gjennomgå', icon: 'inbox' },
  { to: '/transactions', label: 'Transaksjoner', icon: 'list' },
  { to: '/payees', label: 'Mottakere', icon: 'receipt' },
  { to: '/bills', label: 'Faste regninger', icon: 'calendar' },
  { to: '/cards', label: 'Kredittkort', icon: 'card' },
  { to: '/accounts', label: 'Kontoer', icon: 'bank' },
];

function Layout() {
  const { summary, changed } = useStore();
  const toast = useToast();
  const mobile = useIsMobile();
  const [adding, setAdding] = useState(false);
  const [more, setMore] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { prefs } = usePrefs();
  useEffect(() => {
    if (prefs.start === 'overview' && window.location.pathname === '/' && !window.location.search && !sessionStorage.getItem('budget.started')) {
      navigate('/oversikt', { replace: true });
    }
    try {
      sessionStorage.setItem('budget.started', '1');
    } catch {
      // Storage blocked: fine.
    }
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => setMore(false), [location.pathname, location.search]);

  const open = summary?.accounts.filter((a) => !a.closed) ?? [];
  const groups = [
    { label: 'Budsjettkontoer', items: open.filter((a) => a.on_budget) },
    { label: 'Oppfølging', items: open.filter((a) => !a.on_budget) },
  ].filter((g) => g.items.length);
  const badge = summary?.unreviewed ? <span className="badge">{summary.unreviewed}</span> : null;
  const rta = summary?.readyToAssign ?? 0;

  return (
    <div className="app">
      {!mobile && (
        <aside className="sidebar">
          <div className="side-scroll">
          <div className="brand">
            <img src="/icon.svg" alt="" /> Budsjett
          </div>
          <button className="side-search" onClick={() => window.dispatchEvent(new Event('budget:palette'))}>
            <Icon name="search" size={16} />
            <span className="spacer">Søk</span>
            <kbd>{navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'} K</kbd>
          </button>
          <button className="btn side-add" onClick={() => setAdding(true)}>
            <Icon name="plus" size={16} /> Legg til manuelt
          </button>
          <nav className="side-nav" aria-label="Hovedmeny">
          {PRIMARY.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `nav-link primary-link ${isActive ? 'active' : ''}`}>
              <Icon name={n.icon} className="nav-icon" />
              <span>
                {n.label}
                <small>{n.hint}</small>
              </span>
            </NavLink>
          ))}
          <div className="side-divider" />
          {SECONDARY.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <Icon name={n.icon} className="nav-icon" />
              {n.label}
              {n.to === '/review' && badge}
            </NavLink>
          ))}
          </nav>
          {summary && (
            <NavLink to="/" className={`side-rta ${rta > 0 ? 'positive' : rta < 0 ? 'negative' : ''}`}>
              <span className="small">Klar til fordeling</span>
              <AnimatedMoney value={rta} />
            </NavLink>
          )}
          {groups.map((g) => (
            <div key={g.label}>
              <div className="side-section">{g.label}</div>
              {g.items.map((a) => (
                <NavLink key={a.id} to={`/transactions?account=${a.id}`} className="side-account">
                  <span title={a.name}>{a.name}</span>
                  {/* Whole kroner here: the exact amount is on the account itself, and the name gets the room. */}
                  <span className={`num ${a.balance < 0 ? 'faint' : ''}`}>{kr(a.balance, { whole: true })}</span>
                </NavLink>
              ))}
            </div>
          ))}
          </div>
          <div className="side-foot">
          <InstallButton always className="side-install" />
          <SyncNow line />
          <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
            <NavLink to="/settings" className={({ isActive }) => `nav-link spacer ${isActive ? 'active' : ''}`}>
              <Icon name="settings" className="nav-icon" />
              Innstillinger
            </NavLink>
            <ThemeToggle />
          </div>
          </div>
        </aside>
      )}
      <CommandPalette
        onAdd={() => setAdding(true)}
        onSync={async () => {
          try {
            const m = syncMessage(await api.post<Parameters<typeof syncMessage>[0]>('/connections/sync-all'));
            toast(m.text, { error: m.error });
            changed();
          } catch (e: any) {
            toast(e.message, { error: true });
          }
        }}
      />
      {mobile && <TopBar />}
      {mobile && <PullToRefresh />}
      <main className={`main ${mobile && SUB_PAGES.includes(location.pathname) ? 'has-back' : ''}`}>
        <PageTransition>
        <Routes>
          <Route path="/" element={<BudgetPage />} />
          <Route path="/oversikt" element={<OverviewPage />} />
          <Route path="/reports" element={<Navigate to="/oversikt" replace />} />
          <Route path="/review" element={<ReviewPage />} />
          <Route path="/transactions" element={<TransactionsPage />} />
          <Route path="/accounts" element={<AccountsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/duplicates" element={<DuplicatesPage />} />
          <Route path="/bills" element={<BillsPage />} />
          <Route path="/cards" element={<CardsPage />} />
          <Route path="/payees" element={<PayeesPage />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
        </PageTransition>
      </main>
      {mobile && (
        <nav className="tabbar" aria-label="Hovedmeny">
          {PRIMARY.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => (isActive ? 'active' : '')}>
              <Icon name={n.icon} />
              {n.label}
            </NavLink>
          ))}
          <NavLink to="/review" className={({ isActive }) => (isActive ? 'active' : '')}>
            <Icon name="inbox" />
            Gjennomgå
            {badge}
          </NavLink>
          <NavLink to="/transactions" className={({ isActive }) => (isActive ? 'active' : '')}>
            <Icon name="list" />
            Transaksjoner
          </NavLink>
          <button className={more ? 'active' : ''} onClick={() => setMore(true)}>
            <Icon name="more" />
            Mer
          </button>
        </nav>
      )}
      {more && (
        <Modal title="Mer" onClose={() => setMore(false)}>
          <div className="more-grid">
            <Link to="/bills" className="more-tile">
              <Icon name="calendar" size={24} />
              Faste regninger
            </Link>
            <Link to="/cards" className="more-tile">
              <Icon name="card" size={24} />
              Kredittkort
            </Link>
            <Link to="/payees" className="more-tile">
              <Icon name="receipt" size={24} />
              Mottakere
            </Link>
            <Link to="/accounts" className="more-tile">
              <Icon name="bank" size={24} />
              Kontoer
            </Link>
            <Link to="/settings" className="more-tile">
              <Icon name="settings" size={24} />
              Innstillinger
            </Link>
            <button className="more-tile" onClick={() => (setMore(false), setAdding(true))}>
              <Icon name="plus" size={24} />
              Legg til manuelt
            </button>
          </div>
          <SyncNow />
          <div className="row">
            <span className="spacer small muted" style={{ fontWeight: 600 }}>
              Tema
            </span>
            <ThemeSegment />
          </div>
          {groups.map((g) => (
            <div key={g.label}>
              <div className="side-section" style={{ padding: '0 0 4px' }}>{g.label}</div>
              <div className="card list">
                {g.items.map((a) => (
                  <Link key={a.id} to={`/transactions?account=${a.id}`} className="list-item" style={{ color: 'var(--text)', textDecoration: 'none' }}>
                    <span className="grow ellipsis">{a.name}</span>
                    <Money value={a.balance} />
                  </Link>
                ))}
              </div>
            </div>
          ))}
          <InstallButton className="btn" />
          <AppVersion />
        </Modal>
      )}
      {adding && (
        <TransactionEditor
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            haptic();
            changed();
          }}
        />
      )}
    </div>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  return (
    <div className="login">
      <form
        className="card login-card"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api.post('/auth/login', { password });
            onDone();
          } catch (err: any) {
            setError(err.message);
          }
        }}
      >
        <div className="login-head">
          <img src="/icon.svg" alt="" />
          <h1>Budsjett</h1>
          <p>Logg inn for å se husstandens økonomi.</p>
        </div>
        <label className="field">
          Passord
          <input className="input" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <div className="callout bad small">{error}</div>}
        <button className="btn primary">Logg inn</button>
      </form>
    </div>
  );
}

function App() {
  const [auth, setAuth] = useState<'checking' | 'in' | 'out'>('checking');
  useEffect(() => {
    const check = () =>
      api
        .get<{ loggedIn: boolean }>('/auth/status')
        .then((s) => setAuth(s.loggedIn ? 'in' : 'out'))
        .catch(() => setAuth('in'));
    check();
    const onLogout = () => setAuth('out');
    window.addEventListener('budget:logout', onLogout);
    return () => window.removeEventListener('budget:logout', onLogout);
  }, []);
  if (auth === 'checking') return null;
  if (auth === 'out') return <Login onDone={() => setAuth('in')} />;
  return (
    <StoreProvider>
      <Layout />
    </StoreProvider>
  );
}

// SpareBank 1 sends you back to the front page after BankID; hand the code over to the API to finish connecting.
const params = new URLSearchParams(window.location.search);
if (window.location.pathname === '/' && params.has('state') && (params.has('code') || params.has('error'))) {
  window.location.replace(`/api/connections/callback${window.location.search}`);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <PrefsProvider>
        <ToastProvider>
          <App />
        </ToastProvider>
      </PrefsProvider>
    </BrowserRouter>
  </StrictMode>,
);
