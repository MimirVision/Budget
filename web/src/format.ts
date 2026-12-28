const twoDecimals = new Intl.NumberFormat('nb-NO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const wholeKroner = new Intl.NumberFormat('nb-NO', { maximumFractionDigits: 0 });
let showOre = true;

/** Innstillinger → Utseende: show øre, or round to whole kroner for a calmer look. */
export function setShowOre(show: boolean) {
  showOre = show;
}

/** 123456 øre → "1 234,56 kr"; whole kroner drop ",00", and 10 øre shows as ",10" (not ",1"). `whole` rounds to kroner. */
export function kr(ore: number, opts: { sign?: boolean; whole?: boolean } = {}): string {
  const value = opts.whole ? Math.round(ore / 100) : ore / 100;
  const nok = !opts.whole && showOre && Math.round(ore) % 100 !== 0 ? twoDecimals : wholeKroner;
  const text = nok.format(Math.abs(value));
  const sign = value < 0 ? '−' : opts.sign && value > 0 ? '+' : '';
  return `${sign}${text}\u00a0kr`; // never a line break between the number and kr
}

/** Accepts "1 234,50", "1234.5", "-200", and simple maths like "1500+250" or "3*120". Returns øre. */
export function parseMoney(input: string): number | null {
  const s = input.replace(/kr/gi, '').replace(/[\s ]/g, '').replace(/−/g, '-').replace(/,/g, '.');
  if (!s) return 0;
  if (!/^[-+*/().\d]+$/.test(s)) return null;
  try {
    // Only digits and operators are allowed through, so this can't run anything else.
    const n = Function(`"use strict"; return (${s});`)();
    return Number.isFinite(n) ? Math.round(n * 100) : null;
  } catch {
    return null;
  }
}

export function toInput(ore: number): string {
  if (!ore) return '';
  return (ore / 100).toFixed(2).replace(/\.00$/, '').replace('.', ',');
}

const monthFmt = new Intl.DateTimeFormat('nb-NO', { month: 'long', year: 'numeric' });
const shortMonthFmt = new Intl.DateTimeFormat('nb-NO', { month: 'short' });
const dayFmt = new Intl.DateTimeFormat('nb-NO', { day: 'numeric', month: 'short' });

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const monthLabel = (m: string) => capitalize(monthFmt.format(new Date(`${m}-15T12:00:00`)));
export const shortMonth = (m: string) => shortMonthFmt.format(new Date(`${m}-15T12:00:00`)).replace('.', '');
export const dayLabel = (d: string) => dayFmt.format(new Date(`${d}T12:00:00`));

export function relativeDay(d: string): string {
  const today = new Date();
  const date = new Date(`${d}T12:00:00`);
  const diff = Math.round((date.getTime() - new Date(today.toDateString()).getTime() - 12 * 3600_000) / 86_400_000);
  if (diff === 0) return 'I dag';
  if (diff === -1) return 'I går';
  if (diff === 1) return 'I morgen';
  if (diff > 1 && diff < 7) return `Om ${diff} dager`;
  return dayLabel(d);
}

export function timeAgo(iso: string | null): string {
  if (!iso) return 'aldri';
  const t = Date.parse(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`);
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return 'akkurat nå';
  if (mins < 60) return `for ${mins} min siden`;
  const h = Math.round(mins / 60);
  if (h < 24) return `for ${h} t siden`;
  return `for ${Math.round(h / 24)} dager siden`;
}
