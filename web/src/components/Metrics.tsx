import { useEffect, useState } from 'react';
import { get } from '../api';
import { useSession } from '../session';

interface Row { project_id: string; received: number; reached: number; answered_phone: number; potential: number; deal: number; sold: number; lost: number }
const PERIODS: [string, string][] = [['today', 'Today'], ['1', 'Last 24 hours'], ['3', 'Last 72 hours'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['all', 'All time']];
const pct = (n: number, of: number) => (of ? ` (${Math.round((n / of) * 100)}%)` : '');

/** Admin numbers per project, for leads received in the chosen period. */
export default function Metrics() {
  const { projects } = useSession();
  const [days, setDays] = useState('30');
  const [rows, setRows] = useState<Row[] | null>(null);
  useEffect(() => { setRows(null); get(`/api/admin/metrics?days=${days}`).then((r) => setRows(r.metrics)); }, [days]);
  const all = projects.map((p) => rows?.find((r) => r.project_id === p.id) ?? { project_id: p.id, received: 0, reached: 0, answered_phone: 0, potential: 0, deal: 0, sold: 0, lost: 0 });
  const total = all.reduce((t, r) => ({ ...t, received: t.received + r.received, reached: t.reached + r.reached, answered_phone: t.answered_phone + r.answered_phone, potential: t.potential + (r.potential ?? 0), deal: t.deal + r.deal, sold: t.sold + r.sold, lost: t.lost + r.lost }),
    { project_id: '', received: 0, reached: 0, answered_phone: 0, potential: 0, deal: 0, sold: 0, lost: 0 });
  const line = (r: Row, name: string, bold = false) => (
    <tr key={name} style={bold ? { fontWeight: 700 } : undefined}>
      <td>{name}</td><td>{r.received}</td><td>{r.reached}<span className="muted">{pct(r.reached, r.received)}</span></td>
      <td>{r.answered_phone}<span className="muted">{pct(r.answered_phone, r.received)}</span></td>
      <td>{r.potential ?? 0}</td><td>{r.deal}</td><td>{r.sold}<span className="muted">{pct(r.sold, r.received)}</span></td><td>{r.lost}</td>
    </tr>
  );
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div><h2 style={{ margin: 0 }}>Metrics</h2>
          <div className="muted">Leads received in the period, per project. Reached means they opened our first email. Spam is not counted.</div></div>
        <select value={days} onChange={(e) => setDays(e.target.value)}>{PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </div>
      <div style={{ overflow: 'auto' }}>
        <table>
          <thead><tr><th>Project</th><th>Received</th><th>Reached</th><th>Answered phone</th><th>Potential</th><th>Ongoing deal</th><th>Sold</th><th>Lost</th></tr></thead>
          <tbody>
            {rows === null ? <tr><td colSpan={7} className="muted">Loading…</td></tr> : (
              <>
                {all.map((r) => line(r, projects.find((p) => p.id === r.project_id)?.name ?? ''))}
                {all.length > 1 && line(total, 'All projects', true)}
              </>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
