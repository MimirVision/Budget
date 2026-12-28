import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { kr, parseMoney, toInput } from '../format';
import type { CategoryOption } from '../api';

// ---------- Icons (inline, so the app has no icon dependency) ----------
const paths: Record<string, string> = {
  card: 'M3 7a2 2 0 012-2h14a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2zM3 10h18M7 15h3',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3',
  home: 'M4 11l8-7 8 7M6 9.5V20h12V9.5',
  trend: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  cart: 'M3 4h2l2.4 11.2a1 1 0 001 .8h9.2a1 1 0 001-.8L20 8H6.2M9 20.5h.01M17 20.5h.01',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z',
  leaf: 'M5 19c0-8 5-13 14-14 0 9-5 14-13 14M5 19c3-4 6-6 9-7',
  budget: 'M4 6h16M4 12h16M4 18h10',
  inbox: 'M4 13l2-8h12l2 8M4 13v6h16v-6M4 13h5l1 2h4l1-2h5',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  bank: 'M3 10l9-6 9 6M5 10v8M9 10v8M15 10v8M19 10v8M3 20h18',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-1.8-.3 1.6 1.6 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.6 1.6 0 00-1-1.5 1.6 1.6 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.6 1.6 0 00.3-1.8 1.6 1.6 0 00-1.5-1H3a2 2 0 110-4h.1a1.6 1.6 0 001.5-1 1.6 1.6 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.6 1.6 0 001.8.3H9a1.6 1.6 0 001-1.5V3a2 2 0 114 0v.1a1.6 1.6 0 001 1.5 1.6 1.6 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.6 1.6 0 00-.3 1.8V9a1.6 1.6 0 001.5 1H21a2 2 0 110 4h-.1a1.6 1.6 0 00-1.5 1z',
  left: 'M15 18l-6-6 6-6',
  right: 'M9 18l6-6-6-6',
  plus: 'M12 5v14M5 12h14',
  close: 'M18 6L6 18M6 6l12 12',
  check: 'M20 6L9 17l-5-5',
  sync: 'M21 12a9 9 0 01-15.5 6.2L3 16M3 12a9 9 0 0115.5-6.2L21 8M21 3v5h-5M3 21v-5h5',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  swap: 'M7 16l-4-4 4-4M3 12h14M17 8l4 4-4 4',
  split: 'M6 3v6a6 6 0 006 6h0a6 6 0 006-6V3M12 15v6',
  magic: 'M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8L19 13M17.8 6.2L19 5M3 21l9-9M12.2 6.2L11 5',
  trash: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6',
  up: 'M18 15l-6-6-6 6',
  down: 'M6 9l6 6 6-6',
  search: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.3-4.3',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z',
  eye: 'M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12zM12 15a3 3 0 100-6 3 3 0 000 6z',
  eyeOff: 'M17.9 17.9A10 10 0 0112 20c-7 0-11-8-11-8a18 18 0 015.1-5.9M9.9 4.2A9 9 0 0112 4c7 0 11 8 11 8a18 18 0 01-2.2 3.2M1 1l22 22',
  alert: 'M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z',
  calendar: 'M3 6h18v15H3zM16 3v4M8 3v4M3 10h18',
  wallet: 'M20 7H5a2 2 0 010-4h13v4M3 5v14a2 2 0 002 2h15v-5M20 12h-4a2 2 0 000 4h4z',
  pie: 'M21.2 15.9A10 10 0 118 2.8M22 12A10 10 0 0012 2v10z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  sun: 'M12 17a5 5 0 100-10 5 5 0 000 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z',
  filter: 'M3 5h18M6 12h12M10 19h4',
  clip: 'M21 11.5l-8.6 8.6a5 5 0 01-7.1-7.1l8.6-8.6a3.3 3.3 0 014.7 4.7l-8.6 8.6a1.7 1.7 0 01-2.4-2.4l7.9-7.9',
  sparkle: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z',
  bolt: 'M13 2L4 14h7l-1 8 9-12h-7z',
  tag: 'M3 3h8l10 10-8 8L3 11zM7.5 7.5h.01',
  gift: 'M4 11h16v10H4zM3 7h18v4H3zM12 7v14M12 7S11 2.5 8 3s0 4 4 4zM12 7s1-4.5 4-4 0 4-4 4z',
  cash: 'M2 6h20v12H2zM12 15a3 3 0 100-6 3 3 0 000 6zM6 12h.01M18 12h.01',
  trendDown: 'M3 7l6 6 4-4 8 8M15 17h6v-6',
  link: 'M10 13a5 5 0 007.5.5l3-3a5 5 0 00-7-7l-1.7 1.7M14 11a5 5 0 00-7.5-.5l-3 3a5 5 0 007 7l1.7-1.7',
  undo: 'M3 7v6h6M3.5 13A9 9 0 1121 12',
  info: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 11v5M12 8h.01',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
};

export function Icon({ name, size = 20, className = '' }: { name: keyof typeof paths | string; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] ?? ''} />
    </svg>
  );
}

// ---------- Money ----------
export function Money({ value, sign, className = '' }: { value: number; sign?: boolean; className?: string }) {
  return <span className={`num ${value > 0 && sign ? 'amount-in' : ''} ${className}`}>{kr(value, { sign })}</span>;
}

/**
 * Text input for kroner. Accepts "1 500", "1500,50" and maths like "1200+300". Commits on blur/Enter; with `live`
 * (forms with a Lagre button) also while typing, so the button works without leaving the field first.
 */
export function MoneyInput({
  value,
  onCommit,
  className = 'input',
  placeholder = '0',
  autoFocus,
  ariaLabel,
  disabled,
  live,
}: {
  value: number;
  onCommit: (ore: number) => void;
  className?: string;
  placeholder?: string;
  autoFocus?: boolean;
  ariaLabel?: string;
  disabled?: boolean;
  live?: boolean;
}) {
  const [text, setText] = useState(toInput(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(toInput(value));
  }, [value, focused]);
  const commit = () => {
    const parsed = parseMoney(text);
    if (parsed === null) {
      setText(toInput(value));
      return;
    }
    if (parsed !== value) onCommit(parsed);
    setText(toInput(parsed));
  };
  return (
    <input
      className={`${className} num`}
      inputMode="decimal"
      value={focused ? text : value ? kr(value).replace(/\s*kr$/, '') : ''}
      placeholder={placeholder}
      autoFocus={autoFocus}
      aria-label={ariaLabel}
      disabled={disabled}
      title={disabled ? 'Måneden er før budsjettet startet, og kan ikke endres' : undefined}
      onFocus={(e) => {
        setFocused(true);
        setText(toInput(value));
        requestAnimationFrame(() => e.target.select());
      }}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onChange={(e) => {
        setText(e.target.value);
        if (live) {
          const parsed = parseMoney(e.target.value);
          if (parsed !== null && parsed !== value) onCommit(parsed);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setText(toInput(value));
          setFocused(false);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

// ---------- Category select (native select: great on phones) ----------
export function CategorySelect({
  categories,
  value,
  onChange,
  amount,
  placeholder = 'Velg kategori…',
  className = 'select',
  extra,
  label,
}: {
  categories: CategoryOption[];
  value: number | string | null;
  onChange: (id: number | null) => void;
  amount?: number;
  placeholder?: string;
  className?: string;
  extra?: ReactNode;
  /** What a screen reader calls it, where there's no visible label. */
  label?: string;
}) {
  const visible = categories.filter((c) => !c.hidden || c.id === value);
  // Show income categories first for money coming in, last for money going out.
  const groups = new Map<string, CategoryOption[]>();
  const sorted = [...visible].sort((a, b) => {
    if (a.is_income !== b.is_income) return amount !== undefined && amount > 0 ? b.is_income - a.is_income : a.is_income - b.is_income;
    return 0;
  });
  for (const c of sorted) groups.set(c.group_name, [...(groups.get(c.group_name) ?? []), c]);
  // The five you use most (for the right direction of money), so the usual choice is at the top of the list.
  const incoming = amount !== undefined && amount > 0;
  const top =
    visible.length > 8
      ? visible
          .filter((c) => !c.hidden && (c.uses ?? 0) > 0 && (amount === undefined || !!c.is_income === incoming))
          .sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0))
          .slice(0, 5)
      : [];
  return (
    <select className={className} aria-label={label} value={value ?? ''} onChange={(e) => {
        const v = e.target.value;
        // Non-numeric values come from `extra` options (e.g. "none"); pass them through untouched.
        onChange(v === '' ? null : Number.isNaN(Number(v)) ? (v as unknown as number) : Number(v));
      }}>
      <option value="">{placeholder}</option>
      {top.length > 0 && (
        <optgroup label="Mest brukt">
          {top.map((c) => (
            <option key={`top-${c.id}`} value={c.id}>
              {c.name}
            </option>
          ))}
        </optgroup>
      )}
      {[...groups].map(([group, cats]) => (
        <optgroup key={group} label={cats[0].is_income ? `${group} → Klar til fordeling` : group}>
          {cats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </optgroup>
      ))}
      {extra}
    </select>
  );
}

// ---------- Modal ----------
/** Open dialogs, oldest first: Escape and Tab belong to the one on top. */
const openDialogs: symbol[] = [];
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const CLOSE_MS = 170;

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(onClose);
  latest.current = onClose;
  // Closing plays a short animation first; `closing` also stops a second tap from closing twice.
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return latest.current();
    setClosing(true);
    setTimeout(() => latest.current(), CLOSE_MS);
  }, []);

  useEffect(() => {
    const me = Symbol('dialog');
    openDialogs.push(me);
    const before = document.activeElement as HTMLElement | null;
    // A field with autoFocus keeps the focus; otherwise the dialog itself gets it, so Tab starts inside.
    if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (openDialogs[openDialogs.length - 1] !== me) return;
      if (e.key === 'Escape') return close();
      if (e.key !== 'Tab' || !box.current) return;
      const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const [first, last] = [items[0], items[items.length - 1]];
      const at = document.activeElement;
      if (e.shiftKey ? at === first || at === box.current : at === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener('keydown', onKey);
    // Don't let the page behind scroll while a sheet is open, and don't let it jump when its scrollbar goes away.
    const { overflow, paddingRight } = document.body.style;
    const bar = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = 'hidden';
    if (bar > 0) document.body.style.paddingRight = `${bar}px`;
    return () => {
      openDialogs.splice(openDialogs.indexOf(me), 1);
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      document.body.style.paddingRight = paddingRight;
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [close]);

  // On phones the dialog is a bottom sheet: drag it down by its top to close it.
  const [dy, setDy] = useState(0);
  const startY = useRef<number | null>(null);
  const grab = {
    onPointerDown: (e: React.PointerEvent) => {
      if (!window.matchMedia('(max-width: 860px)').matches || (e.target as HTMLElement).closest('button')) return;
      startY.current = e.clientY;
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (startY.current !== null) setDy(Math.max(0, e.clientY - startY.current));
    },
    onPointerUp: () => {
      if (startY.current === null) return;
      startY.current = null;
      if (dy > 90) close();
      else setDy(0);
    },
  };

  return (
    <div className={`modal-back ${closing ? 'closing' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={box}
        className={`modal ${wide ? 'wide' : ''} ${startY.current !== null ? 'dragging' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        tabIndex={-1}
        style={dy && !closing ? { transform: `translateY(${dy}px)` } : undefined}
      >
        <div className="sheet-grab" {...grab} onPointerCancel={grab.onPointerUp}>
          <div className="modal-head">
            <h2>{title}</h2>
            <button className="icon-btn modal-close" onClick={close} aria-label="Lukk">
              <Icon name="close" size={18} />
            </button>
          </div>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ---------- Toasts ----------
interface Toast {
  id: number;
  text: string;
  error?: boolean;
  action?: { label: string; run: () => void };
}
const ToastContext = createContext<(text: string, opts?: { error?: boolean; action?: Toast['action'] }) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const push = useCallback((text: string, opts: { error?: boolean; action?: Toast['action'] } = {}) => {
    const id = nextId.current++;
    // At most three at a time; the oldest gives way.
    setToasts((t) => [...t.slice(-2), { id, text, ...opts }]);
    // Longer when there is an "Angre" to reach for.
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), opts.error ? 7000 : opts.action ? 8000 : 4000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.error ? 'error' : ''}`}>
            <span className="toast-icon" aria-hidden="true">
              <Icon name={t.error ? 'alert' : 'check'} size={14} />
            </span>
            <span className="toast-text">{t.text}</span>
            {t.action && (
              <button
                className="toast-action"
                onClick={() => {
                  t.action!.run();
                  setToasts((all) => all.filter((x) => x.id !== t.id));
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

export function Availability({ value, needed = 0 }: { value: number; needed?: number }) {
  const cls = value < 0 ? 'bad' : needed > 0 ? 'warn' : value > 0 ? 'good' : 'zero';
  return <span className={`pill ${cls} num`}>{kr(value)}</span>;
}

/** Counts smoothly from the previous value to the new one. Small, but it makes changes feel alive. */
export function AnimatedMoney({ value, className = '' }: { value: number; className?: string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    if (a === value || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setShown(value);
      from.current = value;
      return;
    }
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / 450);
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(Math.round(a + (value - a) * eased));
      if (p < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      from.current = value;
    };
  }, [value]);
  return <span className={`num ${className}`}>{kr(shown)}</span>;
}

/** A tiny vibration on phones that support it: a physical "done" for approving and assigning. */
export function haptic(ms = 12) {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // Not supported; that's fine.
  }
}

/** Placeholder rows in the shape of a list, so the page doesn't jump when the real one arrives. */
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="card skeleton-list" aria-busy="true" aria-label="Laster">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-row">
          <span className="skeleton dot" />
          <span className="skeleton-lines">
            <span className="skeleton" style={{ width: `${46 - (i % 3) * 9}%` }} />
            <span className="skeleton thin" style={{ width: `${30 - (i % 2) * 8}%` }} />
          </span>
          <span className="skeleton amount" />
        </div>
      ))}
    </div>
  );
}

/** A page that's still fetching: its title is there from the start, so nothing jumps when the content arrives. */
export function PageSkeleton({ title, rows = 6 }: { title: string; rows?: number }) {
  return (
    <>
      <div className="page-head">
        <h1>{title}</h1>
      </div>
      <Skeleton rows={rows} />
    </>
  );
}

/** Nothing to show: a quiet symbol, what's going on, and (optionally) what to do about it. */
export function Empty({ icon, title, children, className = 'card' }: { icon: string; title?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={`empty ${className}`}>
      <span className="empty-icon" aria-hidden="true">
        <Icon name={icon} size={24} />
      </span>
      {title && <strong className="empty-title">{title}</strong>}
      {children && <div className="empty-text">{children}</div>}
    </div>
  );
}
