import { useServerNow } from './ClockStrip';

/** A small calendar of the current month for the sidebar, today marked (Eastern time, like the rest of the CRM). */
export default function MiniCalendar() {
  const now = useServerNow();
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(now).map((p) => [p.type, p.value]));
  const y = Number(parts.year), m = Number(parts.month) - 1, today = Number(parts.day);
  const first = new Date(Date.UTC(y, m, 1)).getUTCDay(); // 0 = Sunday
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const cells: (number | null)[] = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  const title = new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <div className="widget cal">
      <div className="widget-head">{title}</div>
      <div className="cal-grid">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <span key={`h${i}`} className="cal-h">{d}</span>)}
        {cells.map((d, i) => <span key={i} className={`cal-d${d === today ? ' today' : ''}${i % 7 === 0 || i % 7 === 6 ? ' wknd' : ''}`}>{d ?? ''}</span>)}
      </div>
    </div>
  );
}
