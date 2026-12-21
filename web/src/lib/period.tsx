import { useSyncExternalStore } from 'react';

/**
 * The one date filter every page uses. Any page that filters by date puts <PeriodSelect /> on it,
 * or reads usePeriod(), so they all show the same choice: change it on one page and every page follows,
 * in every open tab of this browser. The server has the same list in server/src/shared/period.ts: change both together.
 */
export const PERIODS = [
  ['today', 'Today'],
  ['1', 'Last 24 hours'],
  ['3', 'Last 72 hours'],
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
  ['90', 'Last 90 days'],
  ['all', 'All time'],
] as const;
export type Period = (typeof PERIODS)[number][0];

const KEY = 'crm_period';
const DEFAULT: Period = '7';
const valid = (v: string | null): v is Period => PERIODS.some(([p]) => p === v);
const listeners = new Set<() => void>();

function read(): Period {
  try { const v = localStorage.getItem(KEY); return valid(v) ? v : DEFAULT; } catch { return DEFAULT; }
}
let current = read();

export function setPeriod(p: Period) {
  current = p;
  try { localStorage.setItem(KEY, p); } catch { /* private mode: still shared on this tab */ }
  listeners.forEach((l) => l());
}

// another tab changed it
window.addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  current = read();
  listeners.forEach((l) => l());
});

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The chosen period and how to change it, the same on every page. Send it to the API as ?days=<period>. */
export function usePeriod(): [Period, (p: Period) => void] {
  return [useSyncExternalStore(subscribe, () => current), setPeriod];
}

/** The date filter dropdown. Every copy of it shows and changes the same period. */
export function PeriodSelect({ style }: { style?: React.CSSProperties }) {
  const [period, set] = usePeriod();
  return (
    <select value={period} onChange={(e) => set(e.target.value as Period)} title="Date filter, the same on every page" style={{ width: 'auto', ...style }}>
      {PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}
