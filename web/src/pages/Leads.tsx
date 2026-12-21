import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, formatPhone, fullName, get, when, type Lead, type LeadStatus } from '../api';
import { useSession } from '../session';
import { STATUSES, StatusSelect, statusLabel } from '../components/StatusPill';
import { useServerNow } from '../components/ClockStrip';
import { areaInfo } from '../lib/areaCodes';
import LeadBoard from '../components/LeadBoard';
import AddLead from '../components/AddLead';
import { TodoChip } from '../components/LeadWork';
import CopyText from '../components/CopyText';

const SRC = { request: ['R', 'Request (web form or lead provider)'], email: ['E', 'Email'], call: ['C', 'Phone call'] } as const;
const postedDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export default function Leads() {
  const { projects, user, projectId } = useSession();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<{ leads: Lead[]; total: number } | null>(null);
  const [error, setError] = useState('');
  const now = useServerNow();
  const [q, setQ] = useState(params.get('q') ?? '');
  const status = params.get('status') ?? '';
  const mine = params.get('mine') === '1';
  const spam = params.get('spam') === '1';
  const [view, setView] = useState<'list' | 'board'>(() => (localStorage.getItem('crm_leads_view') === 'board' ? 'board' : 'list'));
  const switchView = (v: 'list' | 'board') => { localStorage.setItem('crm_leads_view', v); setView(v); };
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const changeStatus = async (lead: Lead, to: LeadStatus) => {
    if (lead.status === to) return;
    const was = lead.status;
    setError(''); setSaving(lead.id);
    setData((d) => d && { ...d, leads: d.leads.map((l) => (l.id === lead.id ? { ...l, status: to } : l)) });
    try { await api('PATCH', `/api/leads/${lead.id}`, { status: to }); }
    catch (e) {
      setData((d) => d && { ...d, leads: d.leads.map((l) => (l.id === lead.id ? { ...l, status: was } : l)) });
      setError((e as Error).message);
    } finally { setSaving(null); }
  };

  const set = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };

  useEffect(() => {
    if (!projectId) return;
    const p = new URLSearchParams();
    p.set('projectId', projectId);
    if (status && view === 'list') p.set('status', status);
    if (view === 'board') p.set('limit', '200');
    if (mine) p.set('assignedTo', user.id);
    if (spam) p.set('spam', 'true');
    if (params.get('q')) p.set('q', params.get('q')!);
    get(`/api/leads?${p}`).then(setData, (e) => setError(e.message));
  }, [projectId, status, mine, spam, params, user.id, view, reload]);

  if (!projectId) return <div className="empty">You are not in any project yet. Ask an admin to add you.</div>;

  return (
    <>
      <div className="head">
        <h1>Leads</h1>
        <span className="muted">{projects.find((p) => p.id === projectId)?.name}</span>
        <span className="muted">{data ? `${data.total} total` : ''}</span>
        <div className="grow" />
        <button className="btn primary" onClick={() => setAdding(true)} disabled={adding}>+ Add lead</button>
        <form onSubmit={(e) => { e.preventDefault(); set('q', q.trim()); }}>
          <input placeholder="Search name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} />
        </form>
      </div>
      <div className="row">
        <div className="view-toggle">
          <button className={view === 'list' ? 'on' : ''} onClick={() => switchView('list')}>List</button>
          <button className={view === 'board' ? 'on' : ''} onClick={() => switchView('board')}>Board</button>
        </div>
        {view === 'list' && <select value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">Any status</option>
          {STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
        </select>}
        <label className="row muted"><input type="checkbox" checked={mine} onChange={(e) => set('mine', e.target.checked ? '1' : '')} style={{ height: 'auto' }} /> Only mine</label>
        <label className="row muted"><input type="checkbox" checked={spam} onChange={(e) => set('spam', e.target.checked ? '1' : '')} style={{ height: 'auto' }} /> Spam</label>
      </div>
      {adding && <AddLead projectId={projectId} onClose={() => setAdding(false)} />}
      {error && <div className="err">{error}</div>}
      {view === 'board' ? (data && <LeadBoard leads={data.leads} onChanged={() => setReload((n) => n + 1)} />) : (
      <div className="card" style={{ padding: 0, overflow: 'auto' }}>
        {data && data.leads.length === 0 ? (
          <div className="empty">No leads yet. New inquiries from your website show up here, or use Add lead for emails and calls.</div>
        ) : (
          <table>
            <thead><tr><th title="Source: R = request, E = email, C = call">Src</th><th>Date</th><th>Name</th><th>Message</th><th>Contact</th><th>From</th><th>Status</th><th>Last activity</th></tr></thead>
            <tbody>
              {data?.leads.map((l) => {
                const area = areaInfo(l.phone);
                return (
                <tr key={l.id} className="click" onClick={() => nav(`/leads/${l.id}`)}>
                  <td><span className={`src src-${l.channel}`} title={SRC[l.channel]?.[1]}>{SRC[l.channel]?.[0] ?? 'R'}</span></td>
                  <td className="nowrap">{postedDay(l.created_at)}</td>
                  <td><div style={{ fontWeight: 600 }}>{fullName(l)}</div>{l.vehicle_interest && <div className="muted" style={{ fontSize: 12 }}>{l.vehicle_interest}</div>}{(l.open_todos ?? 0) > 0 && <TodoChip n={l.open_todos!} due={l.next_due ?? null} />}</td>
                  <td>{l.message?.trim() ? <div className="msg-clip" title={l.message}>{l.message}</div> : <span className="muted">-</span>}</td>
                  <td><div><CopyText text={l.email ?? ''} /></div><div className="muted"><CopyText text={formatPhone(l.phone)} /></div></td>
                  <td>{area ? <><div>{area.state}</div><div className="muted nowrap">{now.toLocaleTimeString('en-US', { timeZone: area.timeZone, hour: 'numeric', minute: '2-digit' })}</div></> : <span className="muted">-</span>}</td>
                  <td><StatusSelect status={l.status} disabled={saving === l.id} onChange={(to) => changeStatus(l, to)} /></td>
                  <td className="muted">{when(l.last_activity_at)}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      )}
    </>
  );
}
