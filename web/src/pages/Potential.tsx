import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatPhone, fullName, get, when, type Lead } from '../api';
import { useSession } from '../session';
import { areaInfo } from '../lib/areaCodes';
import { TodoChip } from '../components/LeadWork';
import CopyText from '../components/CopyText';

const DAY = 86_400_000;

/** Potential leads in every project you can see, the ones waiting longest for a follow-up first. */
export default function Potential() {
  const { projects, user } = useSession();
  const nav = useNavigate();
  const [leads, setLeads] = useState<(Lead & { message?: string | null })[] | null>(null);
  const [mine, setMine] = useState(user.role !== 'admin');
  const [err, setErr] = useState('');

  useEffect(() => {
    const p = new URLSearchParams({ status: 'potential', limit: '200' });
    if (mine) p.set('assignedTo', user.id);
    get<{ leads: Lead[] }>(`/api/leads?${p}`).then((r) => setLeads(
      [...r.leads].sort((a, b) => +new Date(a.last_activity_at) - +new Date(b.last_activity_at))), (e) => setErr(e.message));
  }, [mine, user.id]);

  const project = (id: string) => projects.find((x) => x.id === id)?.name ?? '';
  const idle = (l: Lead) => Math.floor((Date.now() - +new Date(l.last_activity_at)) / DAY);

  return (
    <>
      <div className="head"><h1>Potential leads</h1><span className="muted">{leads ? `${leads.length}` : ''}</span><div className="grow" />
        <label className="row muted"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} style={{ height: 'auto' }} /> Only mine</label>
      </div>
      <div className="muted">Leads marked Potential, longest without any activity first. Open one to follow up.</div>
      {err && <div className="err">{err}</div>}
      <div className="card" style={{ padding: 0, overflow: 'auto' }}>
        {leads && leads.length === 0 ? <div className="empty">No potential leads. Set a lead's status to Potential to see it here.</div> : (
          <table>
            <thead><tr><th>Name</th><th>Project</th><th>Message</th><th>Contact</th><th>From</th><th>No activity for</th><th>Last activity</th></tr></thead>
            <tbody>
              {leads?.map((l) => {
                const d = idle(l); const area = areaInfo(l.phone);
                return (
                  <tr key={l.id} className="click" onClick={() => nav(`/leads/${l.id}`)}>
                    <td><div style={{ fontWeight: 600 }}>{fullName(l)}</div>{l.vehicle_interest && <div className="muted" style={{ fontSize: 12 }}>{l.vehicle_interest}</div>}{(l.open_todos ?? 0) > 0 && <TodoChip n={l.open_todos!} due={l.next_due ?? null} />}</td>
                    <td>{project(l.project_id)}</td>
                    <td>{l.message?.trim() ? <div className="msg-clip" title={l.message}>{l.message}</div> : <span className="muted">-</span>}</td>
                    <td><div><CopyText text={l.email ?? ''} /></div><div className="muted"><CopyText text={formatPhone(l.phone)} /></div></td>
                    <td>{area ? area.state : <span className="muted">-</span>}</td>
                    <td className="nowrap">{d === 0 ? <span className="muted">Today</span> : <b className={d >= 3 ? 'err' : ''}>{d} day{d === 1 ? '' : 's'}</b>}</td>
                    <td className="muted nowrap">{when(l.last_activity_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
