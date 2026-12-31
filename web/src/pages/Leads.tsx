import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, formatPhone, fullName, get, when, type Lead, type LeadStatus } from '../api';
import { useSession } from '../session';
import { STATUSES, StatusSelect, statusLabel } from '../components/StatusPill';
import { useServerNow } from '../components/ClockStrip';
import { areaInfo } from '../lib/areaCodes';
import LeadBoard from '../components/LeadBoard';
import AddLead from '../components/AddLead';
import WhyLost from '../components/WhyLost';
import { TodoChip } from '../components/LeadWork';
import NameCell from '../components/NameCell';
import NoteCell from '../components/NoteCell';
import LeadCards from '../components/LeadCards';
import { useSmallScreen } from '../lib/smallScreen';
import HScroll from '../components/HScroll';
import CopyText from '../components/CopyText';

const SRC = { request: ['R', 'Request (web form or lead provider)'], email: ['E', 'Email'], call: ['C', 'Phone call'] } as const;
const postedDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** List columns; widths are px and each user can drag them (kept per user and project). */
const COLS = [
  { key: 'src', label: 'Src', w: 44, title: 'Source: R = request, E = email, C = call' },
  { key: 'date', label: 'Date', w: 60 },
  { key: 'name', label: 'Name', w: 140 },
  { key: 'message', label: 'Message', w: 220, edit: true },
  { key: 'contact', label: 'Contact', w: 180 },
  { key: 'from', label: 'From', w: 80 },
  { key: 'status', label: 'Status', w: 104 },
  { key: 'sent', label: 'Sent', w: 56, title: 'Ticked when the first email goes out. Click to change.' },
  { key: 'comment', label: 'Comment', w: 120, edit: true, title: 'The newest comment on the lead. Type here to add a comment; it shows on the lead page too.' },
  { key: 'day1', label: 'Day 1', w: 120, edit: true },
  { key: 'day2', label: 'Day 2', w: 120, edit: true },
  { key: 'day3', label: 'Day 3', w: 120, edit: true },
  { key: 'day4', label: 'Day 4', w: 120, edit: true },
  { key: 'day5', label: 'Day 5', w: 120, edit: true },
] as const;
type ColKey = (typeof COLS)[number]['key'];
const MIN_COL = 36;
/** Width of the column with × and open in a new tab, only in the Follow-up list. */
const FU_COL = 70;
const DAYS = [
  ['day1', 'day1_note', 'day1_note_at'],
  ['day2', 'day2_note', 'day2_note_at'],
  ['day3', 'day3_note', 'day3_note_at'],
  ['day4', 'day4_note', 'day4_note_at'],
  ['day5', 'day5_note', 'day5_note_at'],
] as const;


/**
 * Column widths as you dragged them, kept per project on the server (so every visit and device
 * shows the same table) with a copy in this browser so the table opens at the right size at once.
 */
function useColumnWidths(userId: string, projectId: string | null) {
  const defaults = Object.fromEntries(COLS.map((c) => [c.key, c.w])) as Record<ColKey, number>;
  const storeKey = `crm_lead_cols_${userId}_${projectId ?? ''}`;
  const cached = (): Record<ColKey, number> => {
    try { return { ...defaults, ...JSON.parse(localStorage.getItem(storeKey) ?? localStorage.getItem(`crm_lead_cols_${userId}`) ?? '{}') }; } catch { return defaults; }
  };
  const [widths, setWidths] = useState<Record<ColKey, number>>(cached);
  const dirty = useRef(false);
  // Switching project: show that project's widths, then take the saved ones from the server.
  useEffect(() => {
    dirty.current = false;
    setWidths(cached());
    if (!projectId) return;
    let live = true;
    get<{ widths: Record<string, number> }>(`/api/leads/columns?projectId=${projectId}`).then((r) => {
      if (!live) return;
      const saved = Object.fromEntries(Object.entries(r.widths).filter(([k]) => k in defaults));
      if (Object.keys(saved).length) setWidths({ ...defaults, ...saved } as Record<ColKey, number>);
      else { dirty.current = true; setWidths((w) => ({ ...w })); } // nothing saved yet: keep this browser's widths for the project
    }, () => {});
    return () => { live = false; };
  }, [storeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Save after a change (a drag sends many; the last one is saved).
  useEffect(() => {
    try { localStorage.setItem(storeKey, JSON.stringify(widths)); } catch { /* private mode */ }
    if (!dirty.current || !projectId) return;
    const t = setTimeout(() => { api('PUT', '/api/leads/columns', { projectId, widths }).catch(() => {}); }, 400);
    return () => clearTimeout(t);
  }, [widths]); // eslint-disable-line react-hooks/exhaustive-deps
  const startResize = (key: ColKey, e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, w0 = widths[key];
    dirty.current = true;
    const move = (ev: PointerEvent) => setWidths((w) => ({ ...w, [key]: Math.max(MIN_COL, Math.round(w0 + ev.clientX - x0)) }));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('col-resizing'); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    document.body.classList.add('col-resizing');
  };
  const reset = (key: ColKey) => { dirty.current = true; setWidths((w) => ({ ...w, [key]: defaults[key] })); };
  return { widths, startResize, reset };
}

/**
 * Drag a row to another place. Any part of a row that is not a control or a text box can be dragged.
 * The line that shows where it lands is drawn straight on the row, so a long table is not rendered again on every move.
 */
function useRowDrag(onMove: (id: string, next: { id: string; side: 'above' | 'below' }) => void) {
  const drag = useRef<{ id: string; row: HTMLElement } | null>(null);
  const mark = useRef<{ row: HTMLElement; side: 'above' | 'below' } | null>(null);
  const clear = () => { mark.current?.row.classList.remove('drop-above', 'drop-below'); mark.current = null; };
  const rowOf = (e: React.SyntheticEvent) => (e.target as HTMLElement).closest<HTMLElement>('tr[data-lead]');
  return {
    onDragStart: (e: React.DragEvent) => {
      const row = rowOf(e);
      if (!row || e.target !== row) return; // selected text or a link
      e.dataTransfer.setData('application/x-crm-lead', row.dataset.lead!);
      e.dataTransfer.effectAllowed = 'move';
      drag.current = { id: row.dataset.lead!, row };
      row.classList.add('row-dragging');
    },
    onDragOver: (e: React.DragEvent) => {
      if (!drag.current) return;
      e.preventDefault(); // also over the note boxes, so nothing lands in them
      e.dataTransfer.dropEffect = 'move';
      const row = rowOf(e);
      if (!row) return;
      const box = row.getBoundingClientRect(), side = e.clientY < box.top + box.height / 2 ? 'above' : 'below';
      if (mark.current?.row === row && mark.current.side === side) return;
      clear();
      if (row === drag.current.row) return;
      row.classList.add(`drop-${side}`);
      mark.current = { row, side };
    },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) clear(); },
    onDrop: (e: React.DragEvent) => {
      if (!drag.current) return;
      e.preventDefault();
      const to = mark.current;
      clear();
      if (to) onMove(drag.current.id, { id: to.row.dataset.lead!, side: to.side });
    },
    onDragEnd: () => { clear(); drag.current?.row.classList.remove('row-dragging'); drag.current = null; },
  };
}
/** Text boxes and controls keep the mouse for themselves; React does not touch draggable after this. */
const NO_DRAG = 'textarea, input, select, button, a, .copy-text';

export default function Leads() {
  const { projects, user, projectId } = useSession();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<{ leads: Lead[]; total: number } | null>(null);
  const [error, setError] = useState('');
  const now = useServerNow();
  const [q, setQ] = useState(params.get('q') ?? '');
  const status = params.get('status') ?? '';
  /** The search in use (Enter in the search box). The board shows only its matches; the list keeps every row and goes to the match. */
  const query = params.get('q') ?? '';
  /** The search only matched leads outside the chosen tab, so the list shows All until the search is cleared. */
  const [widened, setWidened] = useState(false);
  /** Which leads the list shows: still in work (default), sold, lost, or all. */
  const tab = (['potential', 'sold', 'lost', 'all'].includes(params.get('show') ?? '') ? params.get('show') : 'open') as 'open' | 'potential' | 'sold' | 'lost' | 'all';
  const group = widened ? 'all' : tab;
  const mine = params.get('mine') === '1';
  const spam = params.get('spam') === '1';
  const [view, setView] = useState<'list' | 'board'>(() => (localStorage.getItem('crm_leads_view') === 'board' ? 'board' : 'list'));
  const switchView = (v: 'list' | 'board') => { localStorage.setItem('crm_leads_view', v); setView(v); };
  /** On a phone the list is cards, or the same table as on a computer. */
  const small = useSmallScreen();
  const [phoneTable, setPhoneTable] = useState(() => localStorage.getItem('crm_leads_phone_table') === '1');
  const switchPhoneTable = (on: boolean) => { localStorage.setItem('crm_leads_phone_table', on ? '1' : '0'); setPhoneTable(on); switchView('list'); };
  const cards = small && !phoneTable;
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** The lead being marked as lost, while the popup asks why. */
  const [losing, setLosing] = useState<Lead | null>(null);
  /** The stage filter's Follow-up: leads due today, most urgent first, instead of one stage. */
  const following = view === 'list' && group === 'open' && status === 'followup';
  /** The lead just taken off the Follow-up list, to undo it. */
  const [takenOff, setTakenOff] = useState<Lead | null>(null);
  useEffect(() => setTakenOff(null), [projectId, following]);
  const cols = useColumnWidths(user.id, projectId);
  // The row you're working on: one click highlights it (kept when you come back from the lead), a double click opens the lead.
  const [selected, setSelected] = useState<string | null>(() => { try { return sessionStorage.getItem('crm_leads_selected'); } catch { return null; } });
  const select = (id: string) => { setSelected(id); try { sessionStorage.setItem('crm_leads_selected', id); } catch { /* private mode */ } };
  const scrolledBack = useRef(false);
  useEffect(() => {
    if (scrolledBack.current || !selected || !data) return;
    scrolledBack.current = true;
    document.querySelector(`[data-lead="${selected}"]`)?.scrollIntoView({ block: 'center' });
  }, [data, selected]);

  /** Leads matching the search, wherever they are; null while there is no answer yet. */
  const [hits, setHits] = useState<Set<string> | null>(null);
  const jump = useRef(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const found = useMemo(() => (hits && data ? data.leads.filter((l) => hits.has(l.id)).map((l) => l.id) : []), [hits, data]);
  const at = selected ? found.indexOf(selected) : -1;
  const elsewhere = (hits?.size ?? 0) - found.length;
  const goTo = (id: string) => { select(id); document.querySelector(`[data-lead="${id}"]`)?.scrollIntoView({ block: 'center' }); };
  const step = (by: 1 | -1) => {
    if (found.length) goTo(found[at < 0 ? (by === 1 ? 0 : found.length - 1) : (at + by + found.length) % found.length]);
  };
  useEffect(() => {
    setHits(null); jump.current = false;
    if (!query || !projectId || view !== 'list') return;
    const p = new URLSearchParams({ projectId, q: query, limit: '5000' });
    if (mine) p.set('assignedTo', user.id);
    if (spam) p.set('spam', 'true');
    let live = true;
    get<{ leads: Lead[] }>(`/api/leads?${p}`).then((r) => {
      if (!live) return;
      jump.current = true;
      setHits(new Set(r.leads.map((l) => l.id)));
    }, (e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [query, projectId, view, mine, spam, user.id]);
  // A new answer: go to the first match (or stay on the selected row if it is one). None in this tab: look in All.
  useEffect(() => {
    if (!jump.current || !hits || !data) return;
    if (found.length) { jump.current = false; goTo(at < 0 ? found[0] : found[at]); }
    else if (hits.size && group !== 'all') setWidened(true); // jumps once All is loaded
    else jump.current = false;
  }, [hits, data]); // eslint-disable-line react-hooks/exhaustive-deps

  const patchLocal = (id: string, p: Partial<Lead>) => setData((d) => d && { ...d, leads: d.leads.map((l) => (l.id === id ? { ...l, ...p } : l)) });
  const saveField = async (lead: Lead, body: Record<string, unknown>, local: Partial<Lead>) => {
    const { lead: updated } = await api('PATCH', `/api/leads/${lead.id}`, body);
    patchLocal(lead.id, { ...local, email_sent_at: updated.email_sent_at,
      day1_note_at: updated.day1_note_at, day2_note_at: updated.day2_note_at, day3_note_at: updated.day3_note_at,
      day4_note_at: updated.day4_note_at, day5_note_at: updated.day5_note_at });
  };
  /** The Comment cell is the lead's newest comment: what you type there is added to the lead's comments. */
  const addComment = async (lead: Lead, text: string) => {
    const { event } = await api('POST', `/api/leads/${lead.id}/notes`, { text });
    patchLocal(lead.id, { last_comment: { id: event.id, text: event.body.text, at: event.created_at, by: user.name } });
  };
  const dismissReturning = async (lead: Lead) => {
    setError(''); patchLocal(lead.id, { returned_at: null });
    try { await api('PATCH', `/api/leads/${lead.id}`, { returning: false }); }
    catch (e) { patchLocal(lead.id, { returned_at: lead.returned_at }); setError((e as Error).message); }
  };
  /** Double click on a row. From the Follow-up list the lead opens in a new browser tab, so the list stays open behind it. */
  const openLead = (id: string) => { if (following) window.open(`/leads/${id}`, '_blank', 'noopener'); else nav(`/leads/${id}`); };
  /** Scroll click (middle button) on any part of a row opens the lead in a new browser tab. Real links already do that themselves. */
  const isScrollClick = (e: React.MouseEvent) => e.button === 1 && !(e.target as HTMLElement).closest('a');
  const takeOff = async (lead: Lead) => {
    setError('');
    try { await api('PUT', `/api/leads/${lead.id}/followup`, { off: true }); }
    catch (e) { setError((e as Error).message); return; }
    setTakenOff(lead);
    setData((d) => d && { leads: d.leads.filter((l) => l.id !== lead.id), total: d.leads.some((l) => l.id === lead.id) ? d.total - 1 : d.total });
  };
  const putBack = async (lead: Lead) => {
    setError('');
    try { await api('PUT', `/api/leads/${lead.id}/followup`, { off: false }); setTakenOff(null); setReload((n) => n + 1); }
    catch (e) { setError((e as Error).message); }
  };
  const toggleSent = async (lead: Lead, on: boolean) => {
    setError(''); patchLocal(lead.id, { email_sent_at: on ? new Date().toISOString() : null });
    try { await saveField(lead, { email_sent: on }, {}); }
    catch (e) { patchLocal(lead.id, { email_sent_at: lead.email_sent_at }); setError((e as Error).message); }
  };

  /** Puts a row in its new place at once; the server keeps it there for this user. */
  const moveRow = async (id: string, next: { id: string; side: 'above' | 'below' }) => {
    const rows = data?.leads ?? [], from = rows.findIndex((l) => l.id === id);
    if (from < 0) return;
    const rest = rows.filter((l) => l.id !== id), to = rest.findIndex((l) => l.id === next.id) + (next.side === 'below' ? 1 : 0);
    if (to === from) return;
    setError(''); select(id);
    setData((d) => {
      const lead = d?.leads.find((l) => l.id === id);
      if (!d || !lead) return d;
      const leads = d.leads.filter((l) => l.id !== id), at = leads.findIndex((l) => l.id === next.id);
      if (at < 0) return d;
      leads.splice(at + (next.side === 'below' ? 1 : 0), 0, { ...lead, placed: true });
      return { ...d, leads };
    });
    try { await api('PUT', `/api/leads/${id}/place`, next); }
    catch (e) { setError((e as Error).message); setReload((n) => n + 1); }
  };
  const rowDrag = useRowDrag(moveRow);
  const resetOrder = async () => {
    if (!confirm('Put all the leads you moved back in the automatic order?')) return;
    setError('');
    try { await api('DELETE', `/api/leads/places?projectId=${projectId}`); setReload((n) => n + 1); }
    catch (e) { setError((e as Error).message); }
  };

  const changeStatus = async (lead: Lead, to: LeadStatus) => {
    if (lead.status === to) return;
    if (to === 'lost') { setLosing(lead); return; } // asks why first; markLost saves it
    const was = lead.status;
    setError(''); setSaving(lead.id);
    setData((d) => d && { ...d, leads: d.leads.map((l) => (l.id === lead.id ? { ...l, status: to } : l)) });
    try { await api('PATCH', `/api/leads/${lead.id}`, { status: to }); }
    catch (e) {
      setData((d) => d && { ...d, leads: d.leads.map((l) => (l.id === lead.id ? { ...l, status: was } : l)) });
      setError((e as Error).message);
    } finally { setSaving(null); }
  };
  /** Loads the list again after: a lost lead leaves In work, and its Comment cell shows why it's lost. */
  const markLost = async (lead: Lead, reason: string) => {
    setError('');
    await api('PATCH', `/api/leads/${lead.id}`, { status: 'lost', lost_reason: reason });
    setReload((n) => n + 1);
  };

  const set = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };

  const search = () => {
    const text = q.trim();
    if (text && text === query) { if (view === 'list') step(1); return; }
    setWidened(false); setError(''); set('q', text);
  };
  /** Back to the whole table, in the tab you were in; the row you were on stays selected. */
  const clearSearch = () => { setQ(''); setWidened(false); if (query) set('q', ''); };

  const boardQuery = view === 'board' ? query : '';
  useEffect(() => {
    if (!projectId) return;
    const p = new URLSearchParams();
    p.set('projectId', projectId);
    if (view === 'list') {
      if (group === 'potential' || group === 'sold' || group === 'lost') p.set('status', group);
      else if (following) p.set('followup', 'true');
      else if (group === 'open') { if (status) p.set('status', status); else p.set('open', 'true'); }
    }
    p.set('limit', '5000'); // every lead on one page
    p.set('order', 'created'); // rows keep their place: newest lead first, edits and emails don't move them
    if (mine) p.set('assignedTo', user.id);
    if (spam) p.set('spam', 'true');
    if (boardQuery) p.set('q', boardQuery);
    let live = true; // a slow answer for the previous tab must not replace this one
    get(`/api/leads?${p}`).then((d) => { if (live) setData(d); }, (e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [projectId, status, group, mine, spam, boardQuery, user.id, view, reload, following]);

  if (!projectId) return <div className="empty">{user.role === 'admin' ? <>No projects in this workspace yet. <Link to="/projects">Create the first one</Link></> : 'You are not in any project yet. Ask an admin to add you.'}</div>;

  return (
    <>
      <div className={`head${query ? ' searching' : ''}`}>
        <h1>Leads</h1>
        <span className="muted">{projects.find((p) => p.id === projectId)?.name}</span>
        <span className="muted">{data ? `${data.total} total` : ''}</span>
        <div className="grow" />
        <button className="btn primary" onClick={() => setAdding(true)} disabled={adding}>+ Add lead</button>
        <form className="lead-search" role="search" onSubmit={(e) => { e.preventDefault(); search(); }}>
          {view === 'list' && query && q.trim() === query && hits && <span className="found" role="status">
            {hits.size === 0 ? 'No match' : found.length === 0 ? '' : at < 0 ? `${found.length} found` : `${at + 1} of ${found.length}`}
            {found.length > 1 && <>
              <button type="button" className="btn small" aria-label="Previous match" title="Previous match" onClick={() => step(-1)}>↑</button>
              <button type="button" className="btn small" aria-label="Next match" title="Next match (Enter)" onClick={() => step(1)}>↓</button></>}
            {elsewhere > 0 && group !== 'all' && <button type="button" className="btn small" title="These matches are not in this tab" onClick={() => setWidened(true)}>{elsewhere}{found.length > 0 && ' more'} in All</button>}
          </span>}
          <span className="search-in">
            <input ref={searchBox} aria-label="Search leads" placeholder="Search name, email or phone" value={q}
              onChange={(e) => { if (e.target.value) setQ(e.target.value); else clearSearch(); }}
              onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.preventDefault(); clearSearch(); } }} />
            {q && <button type="button" className="search-x" aria-label="Clear search" title="Clear search"
              onClick={() => { clearSearch(); searchBox.current?.focus({ preventScroll: true }); }}>×</button>}
          </span>
        </form>
      </div>
      <div className="row">
        <div className="view-toggle">
          <button className={view === 'list' && !(small && phoneTable) ? 'on' : ''} onClick={() => (small ? switchPhoneTable(false) : switchView('list'))}>List</button>
          {small && <button className={view === 'list' && phoneTable ? 'on' : ''} onClick={() => switchPhoneTable(true)}>Table</button>}
          <button className={view === 'board' ? 'on' : ''} onClick={() => switchView('board')}>Board</button>
        </div>
        {view === 'list' && <div className="view-toggle" role="group" aria-label="Which leads">
          {([['open', 'In work'], ['potential', 'Potential'], ['sold', 'Sold'], ['lost', 'Lost'], ['all', 'All']] as const).map(([g, label]) => (
            <button key={g} className={group === g ? 'on' : ''} aria-pressed={group === g}
              onClick={() => { setWidened(false); const p = new URLSearchParams(params); if (g === 'open') p.delete('show'); else p.set('show', g); p.delete('status'); setParams(p, { replace: true }); }}>{label}</button>
          ))}
        </div>}
        {view === 'list' && group === 'open' && <select value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">Any stage in work</option>
          <option value="followup">Follow-up (today)</option>
          {STATUSES.filter((s) => s !== 'lost').map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
        </select>}
        <label className="row muted"><input type="checkbox" checked={mine} onChange={(e) => set('mine', e.target.checked ? '1' : '')} style={{ height: 'auto' }} /> Only mine</label>
        <label className="row muted"><input type="checkbox" checked={spam} onChange={(e) => set('spam', e.target.checked ? '1' : '')} style={{ height: 'auto' }} /> Spam</label>
        {following && <span className="muted">Most urgent first, potential on top</span>}
        {view === 'list' && !following && data?.leads.some((l) => l.placed) && <button className="btn small" onClick={resetOrder} title="Put the leads you moved back where they were: deals and potential first, then newest first">Reset order</button>}
      </div>
      {adding && <AddLead projectId={projectId} onClose={() => setAdding(false)} />}
      {losing && <WhyLost lead={losing} save={(reason) => markLost(losing, reason)} onClose={() => setLosing(null)} />}
      {following && takenOff && <div className="row fu-undo" role="status">{fullName(takenOff)} is off today's follow-ups. <button className="btn small" onClick={() => putBack(takenOff)}>Undo</button></div>}
      {error && <div className="err">{error}</div>}
      {view === 'board' ? (data && <LeadBoard leads={data.leads} onChanged={() => setReload((n) => n + 1)} />) : (
      cards && data && data.leads.length > 0 ? (
        <LeadCards leads={data.leads} selected={selected} following={following} saving={saving} onSelect={select} onOpen={(id) => nav(`/leads/${id}`)}
          onStatus={changeStatus} onSent={toggleSent} onSeen={dismissReturning} onTakeOff={takeOff} saveField={saveField} addComment={addComment} />
      ) : <HScroll className="card" style={{ padding: 0 }}>
        {data && data.leads.length === 0 ? (
          <div className="empty">{following ? 'Nobody left to follow up today.' : <>No leads yet. New inquiries from your website show up here, or use Add lead for emails and calls.</>}</div>
        ) : (
          <table className="lead-grid-t" style={{ width: COLS.reduce((n, c) => n + cols.widths[c.key], following ? FU_COL : 0) }}>
            <colgroup>{following && <col style={{ width: FU_COL }} />}{COLS.map((c) => <col key={c.key} style={{ width: cols.widths[c.key] }} />)}</colgroup>
            <thead><tr>{following && <th aria-label="Take off today's follow-ups, or open in a new tab" />}{COLS.map((c) => (
              <th key={c.key} className={'edit' in c ? 'ed' : undefined} title={'title' in c ? c.title : undefined}>
                <span className="th-l">{c.label}</span>
                <span className="col-grip" role="separator" aria-orientation="vertical" aria-label={`Resize ${c.label} column`} title="Drag to resize, double-click to reset"
                  onPointerDown={(e) => cols.startResize(c.key, e)} onDoubleClick={() => cols.reset(c.key)} onClick={(e) => e.stopPropagation()} />
              </th>))}</tr></thead>
            <tbody {...(following ? {} : rowDrag)}>
              {data?.leads.map((l) => {
                const area = areaInfo(l.phone);
                return (
                <tr key={l.id} data-lead={l.id} aria-selected={selected === l.id}
                  className={`click row-${l.status}${l.returned_at ? ' row-returning' : ''}${selected === l.id ? ' row-sel' : ''}`}
                  onMouseDown={(e) => {
                    if (isScrollClick(e)) e.preventDefault(); // otherwise the browser starts scrolling with the mouse and there is no click
                    e.currentTarget.draggable = e.button === 0 && !following && !(e.target as HTMLElement).closest(NO_DRAG); select(l.id);
                  }}
                  onAuxClick={(e) => { if (isScrollClick(e)) { e.preventDefault(); window.open(`/leads/${l.id}`, '_blank', 'noopener'); } }}
                  onFocus={() => select(l.id)} onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('textarea, input, select, button, a')) openLead(l.id); }}>
                  {following && <td className="fu-x"><button type="button" aria-label={`Take ${fullName(l)} off today's follow-ups`} title="Take off today's follow-ups. The lead keeps its stage." onClick={(e) => { e.stopPropagation(); takeOff(l); }}>×</button>
                    <a href={`/leads/${l.id}`} target="_blank" rel="noopener" draggable={false} aria-label={`Open ${fullName(l)} in a new tab`} title="Open in a new tab (or double-click the row)">
                      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6.5 3H3v10h10V9.5M9.5 2.5h4v4M13.2 2.8 7.5 8.5" /></svg>
                    </a></td>}
                  <td title={following ? undefined : 'Drag to move this lead'}><span className={`src src-${l.channel}`} title={SRC[l.channel]?.[1]}>{SRC[l.channel]?.[0] ?? 'R'}</span></td>
                  <td className="nowrap">{postedDay(l.created_at)}</td>
                  <td><div style={{ fontWeight: 600 }}>{l.email_pinned && <span className="lead-flag" title="Pinned">📌</span>}{l.email_starred && <span className="lead-flag star" title="Starred">★</span>}<NameCell lead={l} save={(first_name, last_name) => saveField(l, { first_name, last_name }, { first_name, last_name })} />{l.email_unread && <span className="unread-dot" title="Unread email" />}</div>{l.vehicle_interest && <div className="muted" style={{ fontSize: 12 }}>{l.vehicle_interest}</div>}{(l.open_todos ?? 0) > 0 && <TodoChip n={l.open_todos!} due={l.next_due ?? null} />}
                    {following && l.followup && <div><span className={`fu-why fu-${l.followup.level}`}>{l.followup.reason}</span></div>}
                    {l.returned_at && <div className="returning-tag" title={`Was already a lead. New request ${new Date(l.returned_at).toLocaleString()}`}>
                      Returning · new request {postedDay(l.returned_at)}
                      <button type="button" aria-label="Dismiss returning mark" title="Seen, remove the mark" onClick={(e) => { e.stopPropagation(); dismissReturning(l); }}>×</button>
                    </div>}</td>
                  <td className="cell-ed"><NoteCell value={l.message ?? ''} label={`Message from ${fullName(l)}`} placeholder="-" className="msg"
                    save={(v) => saveField(l, { message_edit: v }, { message: v, message_edit: v })} /></td>
                  <td className="contact-c"><div className="ell" title={l.email ?? ''}><CopyText text={l.email ?? ''} /></div><div className="muted"><CopyText text={formatPhone(l.phone)} /></div></td>
                  <td>{area ? <><div>{area.state}</div><div className="muted">{now.toLocaleTimeString('en-US', { timeZone: area.timeZone, hour: 'numeric', minute: '2-digit' })}</div></> : <span className="muted">-</span>}</td>
                  <td><StatusSelect status={l.status} disabled={saving === l.id} onChange={(to) => changeStatus(l, to)} /></td>
                  <td className="sent-c" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" className="sent-box" checked={!!l.email_sent_at} aria-label={`First email sent to ${fullName(l)}`}
                      title={l.email_sent_at ? `Sent ${when(l.email_sent_at)}` : 'Not sent yet'} onChange={(e) => toggleSent(l, e.target.checked)} /></td>
                  <td className="cell-ed" title={l.last_comment ? `${l.last_comment.by ? `${l.last_comment.by}, ` : ''}${when(l.last_comment.at)}. Type to add a new comment; all comments are on the lead page.` : 'Type to add a comment; it shows on the lead page too.'}>
                    <NoteCell value={l.last_comment?.text ?? ''} label={`Comment for ${fullName(l)}`} placeholder="Add comment" keepOnEmpty
                      save={(v) => addComment(l, v)} /></td>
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
