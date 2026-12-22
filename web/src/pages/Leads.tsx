import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, formatPhone, fullName, get, when, type Lead, type LeadStatus } from '../api';
import { useSession } from '../session';
import { STATUSES, StatusSelect, statusLabel } from '../components/StatusPill';
import { useServerNow } from '../components/ClockStrip';
import { areaInfo } from '../lib/areaCodes';
import LeadBoard from '../components/LeadBoard';
import AddLead from '../components/AddLead';
import { TodoChip } from '../components/LeadWork';
import NoteCell from '../components/NoteCell';
import HScroll from '../components/HScroll';
import CopyText from '../components/CopyText';

const SRC = { request: ['R', 'Request (web form or lead provider)'], email: ['E', 'Email'], call: ['C', 'Phone call'] } as const;
const postedDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** List columns; widths are px and each user can drag them (kept per user in this browser). */
const COLS = [
  { key: 'src', label: 'Src', w: 44, title: 'Source: R = request, E = email, C = call' },
  { key: 'date', label: 'Date', w: 60 },
  { key: 'name', label: 'Name', w: 140 },
  { key: 'message', label: 'Message', w: 220, edit: true },
  { key: 'contact', label: 'Contact', w: 180 },
  { key: 'from', label: 'From', w: 80 },
  { key: 'status', label: 'Status', w: 104 },
  { key: 'activity', label: 'Last activity', w: 110 },
  { key: 'sent', label: 'Sent', w: 56, title: 'Ticked when the first email goes out. Click to change.' },
  { key: 'comment', label: 'Comment', w: 120, edit: true },
  { key: 'lastComment', label: 'Last comment', w: 160, edit: true, title: 'Newest comment on the lead page. Type over it to change it, or + New to add one.' },
  { key: 'day1', label: 'Day 1', w: 120, edit: true },
  { key: 'day2', label: 'Day 2', w: 120, edit: true },
  { key: 'day3', label: 'Day 3', w: 120, edit: true },
] as const;
type ColKey = (typeof COLS)[number]['key'];
const MIN_COL = 36;
const DAYS = [['day1', 'day1_note', 'day1_note_at'], ['day2', 'day2_note', 'day2_note_at'], ['day3', 'day3_note', 'day3_note_at']] as const;


function useColumnWidths(userId: string) {
  const storeKey = `crm_lead_cols_${userId}`;
  const defaults = Object.fromEntries(COLS.map((c) => [c.key, c.w])) as Record<ColKey, number>;
  const [widths, setWidths] = useState<Record<ColKey, number>>(() => {
    try { return { ...defaults, ...JSON.parse(localStorage.getItem(storeKey) ?? '{}') }; } catch { return defaults; }
  });
  useEffect(() => { try { localStorage.setItem(storeKey, JSON.stringify(widths)); } catch { /* private mode */ } }, [storeKey, widths]);
  const startResize = (key: ColKey, e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, w0 = widths[key];
    const move = (ev: PointerEvent) => setWidths((w) => ({ ...w, [key]: Math.max(MIN_COL, Math.round(w0 + ev.clientX - x0)) }));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('col-resizing'); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    document.body.classList.add('col-resizing');
  };
  const reset = (key: ColKey) => setWidths((w) => ({ ...w, [key]: defaults[key] }));
  return { widths, startResize, reset };
}

export default function Leads() {
  const { projects, user, projectId } = useSession();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<{ leads: Lead[]; total: number } | null>(null);
  const [error, setError] = useState('');
  const now = useServerNow();
  const [q, setQ] = useState(params.get('q') ?? '');
  const status = params.get('status') ?? '';
  /** Which leads the list shows: still in work (default), sold, lost, or all. Search looks through all of them. */
  const group = (['potential', 'sold', 'lost', 'all'].includes(params.get('show') ?? '') ? params.get('show') : 'open') as 'open' | 'potential' | 'sold' | 'lost' | 'all';
  const mine = params.get('mine') === '1';
  const spam = params.get('spam') === '1';
  const [view, setView] = useState<'list' | 'board'>(() => (localStorage.getItem('crm_leads_view') === 'board' ? 'board' : 'list'));
  const switchView = (v: 'list' | 'board') => { localStorage.setItem('crm_leads_view', v); setView(v); };
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const cols = useColumnWidths(user.id);
  // The row you're working on: one click highlights it (kept when you come back from the lead), a double click opens the lead.
  const [selected, setSelected] = useState<string | null>(() => { try { return sessionStorage.getItem('crm_leads_selected'); } catch { return null; } });
  const select = (id: string) => { setSelected(id); try { sessionStorage.setItem('crm_leads_selected', id); } catch { /* private mode */ } };
  const scrolledBack = useRef(false);
  useEffect(() => {
    if (scrolledBack.current || !selected || !data) return;
    scrolledBack.current = true;
    document.querySelector(`tr[data-lead="${selected}"]`)?.scrollIntoView({ block: 'center' });
  }, [data, selected]);

  const patchLocal = (id: string, p: Partial<Lead>) => setData((d) => d && { ...d, leads: d.leads.map((l) => (l.id === id ? { ...l, ...p } : l)) });
  const saveField = async (lead: Lead, body: Record<string, unknown>, local: Partial<Lead>) => {
    const { lead: updated } = await api('PATCH', `/api/leads/${lead.id}`, body);
    patchLocal(lead.id, { ...local, email_sent_at: updated.email_sent_at,
      day1_note_at: updated.day1_note_at, day2_note_at: updated.day2_note_at, day3_note_at: updated.day3_note_at });
  };
  const dismissReturning = async (lead: Lead) => {
    setError(''); patchLocal(lead.id, { returned_at: null });
    try { await api('PATCH', `/api/leads/${lead.id}`, { returning: false }); }
    catch (e) { patchLocal(lead.id, { returned_at: lead.returned_at }); setError((e as Error).message); }
  };
  const toggleSent = async (lead: Lead, on: boolean) => {
    setError(''); patchLocal(lead.id, { email_sent_at: on ? new Date().toISOString() : null });
    try { await saveField(lead, { email_sent: on }, {}); }
    catch (e) { patchLocal(lead.id, { email_sent_at: lead.email_sent_at }); setError((e as Error).message); }
  };

  const changeStatus = async (lead: Lead, to: LeadStatus) => {
    if (lead.status === to) return;
    const was = lead.status;
    setError(''); setSaving(lead.id);
    setData((d) => d && { ...d, leads: d.leads.map((l) => (l.id === lead.id ? { ...l, status: to } : l)) });
    try {
      await api('PATCH', `/api/leads/${lead.id}`, { status: to });
      // Lost leads leave the In work list; nothing else moves.
      if (to === 'lost' && group === 'open' && !lead.returned_at) setData((d) => d && { ...d, total: d.total - 1, leads: d.leads.filter((l) => l.id !== lead.id) });
    }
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
    if (view === 'list' && !params.get('q')) {
      if (group === 'potential' || group === 'sold' || group === 'lost') p.set('status', group);
      else if (group === 'open') { if (status) p.set('status', status); else p.set('open', 'true'); }
    }
    p.set('limit', '5000'); // every lead on one page
    p.set('order', 'created'); // rows keep their place: newest lead first, edits and emails don't move them
    if (mine) p.set('assignedTo', user.id);
    if (spam) p.set('spam', 'true');
    if (params.get('q')) p.set('q', params.get('q')!);
    get(`/api/leads?${p}`).then(setData, (e) => setError(e.message));
  }, [projectId, status, group, mine, spam, params, user.id, view, reload]);

  if (!projectId) return <div className="empty">{user.role === 'admin' ? <>No projects in this workspace yet. <Link to="/projects">Create the first one</Link></> : 'You are not in any project yet. Ask an admin to add you.'}</div>;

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
        {view === 'list' && <div className="view-toggle" role="group" aria-label="Which leads">
          {([['open', 'In work'], ['potential', 'Potential'], ['sold', 'Sold'], ['lost', 'Lost'], ['all', 'All']] as const).map(([g, label]) => (
            <button key={g} className={group === g ? 'on' : ''} aria-pressed={group === g}
              onClick={() => { const p = new URLSearchParams(params); if (g === 'open') p.delete('show'); else p.set('show', g); p.delete('status'); setParams(p, { replace: true }); }}>{label}</button>
          ))}
        </div>}
        {view === 'list' && group === 'open' && <select value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">Any stage in work</option>
          {STATUSES.filter((s) => s !== 'lost').map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
        </select>}
        <label className="row muted"><input type="checkbox" checked={mine} onChange={(e) => set('mine', e.target.checked ? '1' : '')} style={{ height: 'auto' }} /> Only mine</label>
        <label className="row muted"><input type="checkbox" checked={spam} onChange={(e) => set('spam', e.target.checked ? '1' : '')} style={{ height: 'auto' }} /> Spam</label>
      </div>
      {adding && <AddLead projectId={projectId} onClose={() => setAdding(false)} />}
      {error && <div className="err">{error}</div>}
      {view === 'board' ? (data && <LeadBoard leads={data.leads} onChanged={() => setReload((n) => n + 1)} />) : (
      <HScroll className="card" style={{ padding: 0 }}>
        {data && data.leads.length === 0 ? (
          <div className="empty">No leads yet. New inquiries from your website show up here, or use Add lead for emails and calls.</div>
        ) : (
          <table className="lead-grid-t" style={{ width: COLS.reduce((n, c) => n + cols.widths[c.key], 0) }}>
            <colgroup>{COLS.map((c) => <col key={c.key} style={{ width: cols.widths[c.key] }} />)}</colgroup>
            <thead><tr>{COLS.map((c) => (
              <th key={c.key} className={'edit' in c ? 'ed' : undefined} title={'title' in c ? c.title : undefined}>
                <span className="th-l">{c.label}</span>
                <span className="col-grip" role="separator" aria-orientation="vertical" aria-label={`Resize ${c.label} column`} title="Drag to resize, double-click to reset"
                  onPointerDown={(e) => cols.startResize(c.key, e)} onDoubleClick={() => cols.reset(c.key)} onClick={(e) => e.stopPropagation()} />
              </th>))}</tr></thead>
            <tbody>
              {data?.leads.map((l) => {
                const area = areaInfo(l.phone);
                return (
                <tr key={l.id} data-lead={l.id} aria-selected={selected === l.id}
                  className={`click row-${l.status}${l.returned_at ? ' row-returning' : ''}${selected === l.id ? ' row-sel' : ''}`}
                  onMouseDown={() => select(l.id)} onFocus={() => select(l.id)} onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('textarea, input, select, button')) nav(`/leads/${l.id}`); }}>
                  <td><span className={`src src-${l.channel}`} title={SRC[l.channel]?.[1]}>{SRC[l.channel]?.[0] ?? 'R'}</span></td>
                  <td className="nowrap">{postedDay(l.created_at)}</td>
                  <td><div style={{ fontWeight: 600 }}>{l.email_pinned && <span className="lead-flag" title="Pinned">📌</span>}{l.email_starred && <span className="lead-flag star" title="Starred">★</span>}{fullName(l)}{l.email_unread && <span className="unread-dot" title="Unread email" />}</div>{l.vehicle_interest && <div className="muted" style={{ fontSize: 12 }}>{l.vehicle_interest}</div>}{(l.open_todos ?? 0) > 0 && <TodoChip n={l.open_todos!} due={l.next_due ?? null} />}
                    {l.returned_at && <div className="returning-tag" title={`Was already a lead. New request ${new Date(l.returned_at).toLocaleString()}`}>
                      Returning · new request {postedDay(l.returned_at)}
                      <button type="button" aria-label="Dismiss returning mark" title="Seen, remove the mark" onClick={(e) => { e.stopPropagation(); dismissReturning(l); }}>×</button>
                    </div>}</td>
                  <td className="cell-ed"><NoteCell value={l.message ?? ''} label={`Message from ${fullName(l)}`} placeholder="-" className="msg"
                    save={(v) => saveField(l, { message_edit: v }, { message: v, message_edit: v })} /></td>
                  <td className="contact-c"><div className="ell" title={l.email ?? ''}><CopyText text={l.email ?? ''} /></div><div className="muted"><CopyText text={formatPhone(l.phone)} /></div></td>
                  <td>{area ? <><div>{area.state}</div><div className="muted">{now.toLocaleTimeString('en-US', { timeZone: area.timeZone, hour: 'numeric', minute: '2-digit' })}</div></> : <span className="muted">-</span>}</td>
                  <td><StatusSelect status={l.status} disabled={saving === l.id} onChange={(to) => changeStatus(l, to)} /></td>
                  <td className="muted">{when(l.last_activity_at)}</td>
                  <td className="sent-c" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" className="sent-box" checked={!!l.email_sent_at} aria-label={`First email sent to ${fullName(l)}`}
                      title={l.email_sent_at ? `Sent ${when(l.email_sent_at)}` : 'Not sent yet'} onChange={(e) => toggleSent(l, e.target.checked)} /></td>
                  <td className="cell-ed"><NoteCell value={l.comment ?? ''} label={`Comment for ${fullName(l)}`} placeholder="Add comment"
                    save={(v) => saveField(l, { comment: v }, { comment: v })} /></td>
                  <td className="cell-ed last-c"><LastComment lead={l} userName={user.name} onSaved={(c) => patchLocal(l.id, { last_comment: c })} /></td>
                  {DAYS.map(([key, field, at], i) => (
                    <td key={key} className="cell-ed day">
                      {l[at] && <div className="day-d" title={new Date(l[at]!).toLocaleString()}>{postedDay(l[at]!)}</div>}
                      <NoteCell value={l[field] ?? ''} label={`${fullName(l)}, day ${i + 1} follow-up`} placeholder="Add note"
                        save={(v) => saveField(l, { [field]: v }, { [field]: v })} />
                    </td>
                  ))}
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </HScroll>
      )}
    </>
  );
}

/**
 * The newest lead-page comment, editable right in the list: type over it to change it,
 * or "+ New" to add another comment (it shows on the lead page too).
 */
function LastComment({ lead, userName, onSaved }: { lead: Lead; userName: string; onSaved: (c: NonNullable<Lead['last_comment']>) => void }) {
  const c = lead.last_comment;
  const [adding, setAdding] = useState(false);
  const add = async (text: string) => {
    if (!text) { setAdding(false); return; }
    const { event } = await api('POST', `/api/leads/${lead.id}/notes`, { text });
    onSaved({ id: event.id, text: event.body.text, at: event.created_at, by: userName });
    setAdding(false);
  };
  const edit = async (text: string) => {
    if (!c) return add(text);
    if (!text) throw new Error('A comment cannot be empty. Use the lead page to see all comments.');
    const { event } = await api('PATCH', `/api/leads/${lead.id}/notes/${c.id}`, { text });
    onSaved({ ...c, text: event.body.text });
  };
  if (adding || !c) {
    return (
      <>
        <NoteCell key="new" value="" label={`New comment for ${fullName(lead)}`} placeholder="Add comment" save={add} autoFocus={adding} />
        {adding && <button type="button" className="link-btn" onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.stopPropagation(); setAdding(false); }}>Cancel</button>}
      </>
    );
  }
  return (
    <>
      <NoteCell key={`edit-${c.id}`} value={c.text} label={`Last comment for ${fullName(lead)}`} placeholder="Add comment" save={edit} />
      <div className="last-c-meta">
        <span className="muted" title={new Date(c.at).toLocaleString()}>{c.by ? `${c.by} · ` : ''}{when(c.at)}</span>
        <button type="button" className="link-btn" onClick={(e) => { e.stopPropagation(); setAdding(true); }}>+ New</button>
      </div>
    </>
  );
}
