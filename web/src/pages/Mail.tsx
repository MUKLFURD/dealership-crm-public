import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError, fullName, get, when, type Draft, type Email, type Lead, type LeadEvent, type MailMessage, type MailThread, type Member, type SavedDraft } from '../api';
import { useSession } from '../session';
import { areaInfo, timeIn } from '../lib/areaCodes';
import { useServerNow } from '../components/ClockStrip';
import EmailComposer from '../components/EmailComposer';
import Conversation, { Icon, ICONS, OpenedEye } from '../components/Conversation';
import MailMessages, { MailFiles } from '../components/MailMessages';
import MailComposer from '../components/MailComposer';
import SavedDraftGate from '../components/SavedDraftGate';
import { clearAiJob, jobFor, useAiJobs } from '../lib/aiJobs';
import { loadDrafts, removeDraft } from '../lib/savedDrafts';
import { snippetOf } from '../lib/quoted';
import { isSmallScreen, useSmallScreen } from '../lib/smallScreen';
import PersonMail from '../components/PersonMail';
import ListSplit, { useListSplit } from '../components/ListSplit';

interface Item {
  section: 'first' | 'followup' | 'reply'; lead: Lead; draft: Draft | null;
  lastIn: { id: string; subject: string; created_at: string } | null; since: string;
}

/** Which queue entry this is. The selection follows this, not the position in the list, so it stays put when entries above it are sent and leave.
 * A new version of the AI's draft is still the same entry. */
const keyOf = (x: Item) => `${x.lead.id}:${x.lastIn?.id ?? ''}`;

/** The email this entry's editor answers or follows up on. */
const replyIdOf = (x: Item) => x.lastIn?.id ?? (x.section === 'followup' ? x.draft?.reply_to_email_id ?? null : null);

/** An email that has not loaded after this long gets an error and a Try again button. */
const LOAD_MS = 20_000;

type View = 'inbox' | 'replies' | 'sent' | 'drafts' | 'starred' | 'archived';
const VIEWS: [View, string][] = [['inbox', 'Inbox'], ['replies', 'Replies'], ['sent', 'Sent'], ['drafts', 'Drafts'], ['starred', 'Starred'], ['archived', 'Archived']];

/** What the quick buttons on a row need to know. */
type RowTarget = Pick<MailThread, 'lead_id' | 'addr' | 'name' | 'unread' | 'pinned' | 'archived'>;

/**
 * The project's mail. On top, new leads with an AI first email to send, and follow-up emails for leads without a phone number. Under them the whole mailbox: every
 * conversation, with leads and with anyone else, and "Replies" for customers waiting for an answer.
 * Send & next goes through new leads, follow-ups and replies one after another. Nothing is sent without a click.
 */
export default function Mail() {
  const { projects, projectId } = useSession();
  const [items, setItems] = useState<Item[] | null>(null);
  const [mine, setMine] = useState(false);
  const [sel, setSel] = useState('');
  const [emails, setEmails] = useState<Email[]>([]);
  const [lead, setLead] = useState<Lead | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [message, setMessage] = useState('');
  const [err, setErr] = useState('');
  const [sentCount, setSentCount] = useState(0);
  const [drafting, setDrafting] = useState(0);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState('');
  const now = useServerNow();
  const split = useListSplit();
  // the mailbox list, and what is open when it is not a queue entry: a conversation, or a new email
  const [view, setView] = useState<View>('inbox');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(50);
  const [threads, setThreads] = useState<MailThread[] | null>(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<MailThread | 'new' | null>(null);
  const [extra, setExtra] = useState<{ messages: MailMessage[]; files: { email_id: string; id: string; files: { name: string; size: number }[] }[] } | null>(null);
  /** The emails the user started and has not sent, and the one in the "New email" box (fresh: nothing written yet). */
  const [drafts, setDrafts] = useState<SavedDraft[] | null>(null);
  const [writing, setWriting] = useState({ id: '', fresh: true });
  const [checkingMail, setCheckingMail] = useState(false);

  const i = items && !open ? items.findIndex((x) => keyOf(x) === sel) : -1;
  const cur = i >= 0 ? items![i] : undefined;
  const curKey = cur ? keyOf(cur) : '';
  const curRef = useRef('');
  curRef.current = curKey;
  const itemsRef = useRef<Item[] | null>(null);
  itemsRef.current = items;
  const openRef = useRef(open);
  openRef.current = open;
  // On a phone the list and the open email take turns on the screen. The address says which one, so the phone's back button goes back to the list.
  const small = useSmallScreen();
  const nav = useNavigate();
  const { state: cameFrom } = useLocation();
  const [params, setParams] = useSearchParams();
  const reading = small && params.has('open');
  const nothingOpen = !cur && !open;
  const read = () => { if (small && !reading) setParams({ open: '1' }, { state: { fromList: true } }); };
  const toList = () => { if (cameFrom?.fromList) nav(-1); else setParams({}, { replace: true }); };
  useEffect(() => { if (small && !reading) { setOpen(null); setSel(''); } }, [small, reading]);
  useEffect(() => { if (reading && nothingOpen && items) toList(); }, [reading, nothingOpen, !items]); // eslint-disable-line react-hooks/exhaustive-deps
  const thread = open && open !== 'new' ? open : null;
  /** The lead whose conversation is open, from the queue or from the mailbox. */
  const leadId = cur?.lead.id ?? thread?.lead_id ?? null;

  // keep: stay on the email that is open (a refresh while someone is typing must not jump to another lead)
  const load = useCallback((keep = false) => {
    if (!projectId) return;
    // one project at a time: the one picked in the sidebar
    const q = new URLSearchParams({ projectId });
    if (mine) q.set('mine', '1');
    get<{ queue: Item[]; drafting: number }>(`/api/drafts/queue?${q}`).then((r) => {
      const stay = keep && r.queue.some((x) => keyOf(x) === curRef.current);
      setItems(r.queue);
      // start on the first new lead; replies wait in the list until someone opens them. After that, as in the queue: on to the next one
      if (!stay && !openRef.current) {
        const next = curRef.current ? r.queue[0] : isSmallScreen() ? undefined : r.queue.find((x) => x.section === 'first'); // on a phone the list comes first
        setSel(next ? keyOf(next) : '');
      } setDrafting(r.drafting ?? 0);
      if (!r.drafting) setNote((n) => (n.startsWith('Writing') ? 'Done. The new first emails are in the queue.' : n));
      window.dispatchEvent(new Event('crm:queue-changed'));
    }, (e) => setErr(e.message));
  }, [mine, projectId]);
  useEffect(() => { load(); }, [load]);

  const seq = useRef(0);
  const loadThreads = useCallback(() => {
    if (!projectId || view === 'replies' || view === 'drafts') return;
    const n = ++seq.current;
    const p = new URLSearchParams({ view, limit: String(limit) });
    if (q) p.set('q', q);
    if (mine) p.set('mine', '1');
    get<{ threads: MailThread[]; more: boolean }>(`/api/projects/${projectId}/mail?${p}`)
      .then((r) => { if (n === seq.current) { setThreads(r.threads); setMore(r.more); } }, (e) => setErr(e.message));
  }, [projectId, view, q, mine, limit]);
  useEffect(() => { loadThreads(); }, [loadThreads]);
  const draftSeq = useRef(0);
  useEffect(() => {
    if (!projectId) return;
    const load = () => {
      const n = ++draftSeq.current;
      loadDrafts(projectId).then((d) => { if (n === draftSeq.current) setDrafts(d); }, (e) => { if (n === draftSeq.current) setErr(e.message); });
    };
    load();
    window.addEventListener('crm:drafts-changed', load);
    return () => { draftSeq.current++; window.removeEventListener('crm:drafts-changed', load); };
  }, [projectId]);
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t); }, [search]);
  // new mail shows by itself; the queue is left alone while one of its emails is open, so nothing moves under someone typing
  useEffect(() => {
    const t = setInterval(() => { loadThreads(); if (!curRef.current) load(true); }, 60_000);
    return () => clearInterval(t);
  }, [loadThreads, load]);
  // the AI finished a change the user asked for, on this email or one they left: the list has its new draft too
  const jobs = useAiJobs();
  useEffect(() => {
    setItems((r) => {
      const next = r?.map((x) => {
        const d = jobFor(jobs, x.lead.id, replyIdOf(x), x.draft)?.draft;
        return d && d.id !== x.draft?.id ? { ...x, draft: d } : x;
      });
      return next?.some((x, k) => x !== r![k]) ? next : r;
    });
  }, [jobs, items]);
  /** How the AI change on this lead's email is going, for the lists. */
  const aiState = (leadId: string, x?: Item) => {
    // (a change to an answer the customer has written after is out of date)
    const j = x ? jobFor(jobs, leadId, replyIdOf(x), x.draft) : jobs.get(leadId);
    return !j || (j.seen && j.status !== 'writing') ? '' : j.status === 'writing' ? 'AI is writing…' : j.status === 'ready' ? 'AI version ready' : 'AI could not write it';
  };
  const refresh = () => { load(true); loadThreads(); };
  // a check can take seconds: afterwards, reload the list that is on screen by then
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const checkMail = async () => {
    setCheckingMail(true); setErr('');
    try {
      await api('POST', `/api/projects/${projectId}/mail/check`);
      refreshRef.current();
      if (leadRef.current) loadLead(leadRef.current).catch(() => {});
    }
    catch (e) { setErr((e as Error).message); } finally { setCheckingMail(false); }
  };
  /** The quick buttons on a row of the list. The same marks as in the open conversation. */
  const act = async (t: RowTarget, what: 'archived' | 'pinned' | 'unread' | 'delete') => {
    if (what === 'delete' && !window.confirm(`Delete the emails with ${t.name} from the CRM? They stay in your mailbox.`)) return;
    const url = t.lead_id ? `/api/leads/${t.lead_id}/${what === 'delete' ? 'emails' : 'conversation'}` : `/api/projects/${projectId}/mail/thread`;
    setErr('');
    try {
      if (what === 'delete') await api('DELETE', t.lead_id ? url : `${url}?addr=${encodeURIComponent(t.addr)}`);
      else await api('PATCH', url, { ...(t.lead_id ? {} : { addr: t.addr }), [what]: !t[what] });
    } catch (e) { setErr((e as Error).message); return; }
    const isOpen = t.lead_id ? leadRef.current === t.lead_id : openRef.current !== 'new' && openRef.current?.key === t.addr;
    // gone from the list, or put back as unread: close it. Otherwise whatever is open stays as it is
    if (isOpen && (what === 'delete' || what === 'archived' || (what === 'unread' && !t.unread))) return close();
    if (isOpen && t.lead_id) loadLead(t.lead_id).catch(() => {});
    refresh();
  };
  const openQueue = (x: Item) => { setOpen(null); setSel(keyOf(x)); setErr(''); read(); };
  const openThread = (t: MailThread) => {
    // waiting for an answer or a first email: open it with the AI's draft
    const waiting = t.lead_id && items?.find((x) => x.lead.id === t.lead_id);
    if (waiting) openQueue(waiting); else { setSel(''); setErr(''); setOpen(t); read(); }
  };
  const newEmail = (id?: string) => { setSel(''); setErr(''); setWriting({ id: id ?? crypto.randomUUID(), fresh: !id }); setOpen('new'); read(); };
  const isOpenDraft = (d: SavedDraft) => (d.lead_id ? d.lead_id === leadId : d.thread_addr ? thread?.key === d.thread_addr : open === 'new' && writing.id === d.id);
  const openDraft = (d: SavedDraft) => {
    if (isOpenDraft(d)) return;
    if (!d.lead_id && !d.thread_addr) return newEmail(d.id);
    // the conversation it belongs to; its reply box has the draft
    openThread({ key: d.lead_id ?? d.thread_addr!, lead_id: d.lead_id, addr: d.thread_addr ?? '', name: d.name, subject: d.subject, snippet: '', direction: 'out',
      last_at: d.updated_at, count: 0, has_files: false, tracked: false, opened_at: null, unread: false, starred: false, pinned: false, archived: false });
  };
  const deleteDraft = (d: SavedDraft) => {
    if (!window.confirm('Delete this draft?')) return;
    if (d.lead_id) clearAiJob(d.lead_id);
    setDrafts((l) => l && l.filter((x) => x.id !== d.id));
    removeDraft(projectId!, d.id).catch((e) => setErr(e.message));
    if (isOpenDraft(d)) close();
  };
  const close = () => { setOpen(null); setSel(''); refresh(); };

  // while the AI is still writing first emails, check back every few seconds
  useEffect(() => {
    if (!drafting) return;
    const t = setTimeout(() => load(true), 4000);
    return () => clearTimeout(t);
  }, [drafting, items, load]);

  const checkMissing = async () => {
    if (!projectId) return;
    setChecking(true); setNote('');
    try {
      const r = await api<{ drafting: number }>('POST', '/api/drafts/queue/refresh', { projectId, mine });
      setNote(r.drafting ? `Writing ${r.drafting} missing first email${r.drafting === 1 ? '' : 's'}…` : 'Every new lead already has a first email.');
      load(true);
    } catch (e) { setNote((e as Error).message); } finally { setChecking(false); }
  };
  const leadRef = useRef<string | null>(null);
  leadRef.current = leadId;
  // the conversation, the lead as it is now (starred, pinned...) and what they wrote in the inquiry
  const loadLead = useCallback(async (leadId: string) => {
    // what else is in the mailbox may come later; the conversation does not wait for it
    get(`/api/leads/${leadId}/mail`, LOAD_MS).then((x) => { if (leadRef.current === leadId) setExtra(x); }, () => {});
    const [e, r] = await Promise.all([get(`/api/leads/${leadId}/emails`, LOAD_MS), get(`/api/leads/${leadId}`, LOAD_MS)])
      .catch((e) => { throw e instanceof ApiError ? e : new Error('Could not load this email. Check your connection and try again.'); });
    if (leadRef.current !== leadId) return; // someone clicked on already
    setEmails(e.emails); setLead(r.lead); setMembers(r.members ?? []);
    const m = [...(r.timeline as LeadEvent[])].reverse().find((x) => x.kind === 'inquiry' && String(x.body.message ?? '').trim());
    setMessage(m ? String(m.body.message) : '');
  }, []);
  const openLead = useCallback((id: string) => {
    setEmails([]); setLead(null); setMessage(''); setExtra(null); setErr('');
    loadLead(id).catch((e) => { if (leadRef.current === id) setErr(e.message); });
  }, [loadLead]);
  useEffect(() => { if (leadId) openLead(leadId); }, [curKey, leadId, openLead]);

  // take one entry out of the list. A send can finish after someone has already clicked on to another lead:
  // only when the one that left is the one open do we move on to the next, otherwise the selection stays where it is.
  const drop = (key: string) => {
    const list = itemsRef.current ?? [];
    const at = list.findIndex((x) => keyOf(x) === key);
    if (at < 0) return;
    const next = list[at + 1] ?? list[at - 1];
    setSel((s) => (s === key ? (next ? keyOf(next) : '') : s));
    setItems((r) => r && r.filter((x) => keyOf(x) !== key));
    window.dispatchEvent(new Event('crm:queue-changed'));
    loadThreads();
  };

  const project = (id: string) => projects.find((p) => p.id === id)?.name ?? '';
  // what the queue knows is shown at once; a conversation from the mailbox waits for its lead
  const shown = cur?.lead ?? (lead?.id === leadId ? lead : null);
  const area = shown ? areaInfo(shown.phone) : null;
  const firsts = (items ?? []).map((r, k) => ({ r, k })).filter((x) => x.r.section === 'first');
  const followUps = (items ?? []).map((r, k) => ({ r, k })).filter((x) => x.r.section === 'followup');
  const replies = (items ?? []).map((r, k) => ({ r, k })).filter((x) => x.r.section === 'reply');
  const entry = ({ r, k }: { r: Item; k: number }) => (
    <button key={`${r.lead.id}-${k}`} className={`queue-item${k === i ? ' on' : ''}`} onClick={() => openQueue(r)}>
      <div style={{ fontWeight: 600 }}>{fullName(r.lead)}</div>
      <div className="muted" style={{ fontSize: 12 }}>{r.section === 'reply' ? r.lastIn?.subject : r.lead.vehicle_interest || r.draft?.subject}</div>
      <div className="muted" style={{ fontSize: 11 }}>
        {aiState(r.lead.id, r) || (drafts?.some((d) => d.lead_id === r.lead.id) ? 'Your draft' : r.section === 'reply' ? (r.draft ? 'AI reply ready' : 'Needs a reply') : r.section === 'followup' ? 'Follow-up ready' : 'First email')} · {when(r.since)}
      </div>
    </button>
  );

  const quick = (t: RowTarget) => {
    const b = (what: Parameters<typeof act>[1], label: string, icon: string, on = false) => (
      <button className={on ? 'on' : ''} aria-label={`${label}: ${t.name}`} data-tip={label} onClick={() => act(t, what)}><Icon d={icon} /></button>
    );
    return (
      <div className="mail-quick">
        {b('archived', t.archived ? 'Unarchive' : 'Archive', ICONS.archive)}
        {b('delete', 'Delete', ICONS.trash)}
        {b('unread', t.unread ? 'Mark read' : 'Mark unread', t.unread ? ICONS.mailOpen : ICONS.mail)}
        {b('pinned', t.pinned ? 'Unpin' : 'Pin', ICONS.pin, t.pinned)}
      </div>
    );
  };
  const replyRow = (x: { r: Item; k: number }) => (
    <div key={keyOf(x.r)} className="mail-row">{entry(x)}
      {quick({ lead_id: x.r.lead.id, addr: x.r.lead.email ?? '', name: fullName(x.r.lead), unread: x.r.lead.email_unread, pinned: x.r.lead.email_pinned, archived: false })}</div>
  );
  const waitingFor = new Map((items ?? []).map((x) => [x.lead.id, x]));
  const row = (t: MailThread) => {
    const w = t.lead_id ? waitingFor.get(t.lead_id) : undefined;
    const ai = t.lead_id ? aiState(t.lead_id, w) : '';
    const on = t.lead_id ? t.lead_id === leadId : thread?.key === t.key;
    return (
      <div key={t.key} className="mail-row"><button className={`queue-item${on ? ' on' : ''}${t.unread ? ' unread' : ''}`} onClick={() => openThread(t)}>
        <div className="ml"><span className="t">{t.starred && <span className="lead-flag star">★</span>}{t.pinned && <span className="mail-pin" title="Pinned"><Icon d={ICONS.pin} /></span>}{t.name}{t.count > 1 && <span className="muted"> {t.count}</span>}</span>
          <OpenedEye email={t} iconOnly />{t.has_files && <span className="d">📎</span>}<span className="d">{when(t.last_at)}</span></div>
        <div className="ml sub"><span className="t">{t.subject || '(no subject)'}</span>
          {draftOf(t) && <span className="mail-tag draft-tag">Draft</span>}
          {(ai || w?.section === 'reply' || w?.section === 'followup') && <span className="mail-tag">{ai || (w!.section === 'followup' ? 'Follow-up ready' : w!.draft ? 'AI reply ready' : 'Needs a reply')}</span>}</div>
        <div className="ml snip"><span className="t">{t.direction === 'out' ? 'You: ' : ''}{snippetOf(t.snippet, t.subject)}</span></div>
      </button>{quick(t)}</div>
    );
  };
  const draftOf = (t: MailThread) => drafts?.some((d) => (t.lead_id ? d.lead_id === t.lead_id : d.thread_addr === t.key));
  const shownDrafts = (drafts ?? []).filter((d) => !q || [d.name, d.to_addrs, d.subject, d.snippet].some((x) => x.toLowerCase().includes(q.toLowerCase())));
  const draftRow = (d: SavedDraft) => (
    <div key={d.id} className="mail-row"><button className={`queue-item${isOpenDraft(d) ? ' on' : ''}`} onClick={() => openDraft(d)}>
      <div className="ml"><span className="t">{d.name || '(no one yet)'}</span>
        {d.files.length + d.uploads.length > 0 && <span className="d">📎</span>}<span className="d">{when(d.updated_at)}</span></div>
      <div className="ml sub"><span className="t">{d.subject || '(no subject)'}</span></div>
      <div className="ml snip"><span className="t">{d.snippet || '(empty)'}</span></div>
    </button>
      <div className="mail-quick"><button aria-label={`Delete draft: ${d.name || 'no one yet'}`} data-tip="Delete draft" onClick={() => deleteDraft(d)}><Icon d={ICONS.trash} /></button></div>
    </div>
  );
  const files = Object.fromEntries((extra?.files ?? []).map((f) => [f.email_id, <MailFiles key={f.id} id={f.id} files={f.files} />]));

  return (
    <div className={`mail-page${reading && !nothingOpen ? ' reading' : ''}`}>
      <div className="head"><h1>Mail</h1>
        {projectId && <span className="pill">{project(projectId)}</span>}
        <span className="muted">
          {items ? `${firsts.length} new · ${followUps.length} follow-up${followUps.length === 1 ? '' : 's'} · ${replies.length} repl${replies.length === 1 ? 'y' : 'ies'}` : ''}{sentCount ? ` · ${sentCount} sent` : ''}
        </span>
        <div className="grow" />
        {(note || drafting > 0) && <span className="muted" style={{ fontSize: 13 }}>{note || `AI is writing ${drafting} first email${drafting === 1 ? '' : 's'}…`}</span>}
        <label className="row muted"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} style={{ height: 'auto' }} /> Only my leads</label>
        <button className="btn small" onClick={checkMissing} disabled={checking || !projectId}
          title="Find new leads that have no first email in the queue and have the AI write one">
          {checking ? 'Checking…' : 'Check for missing first emails'}
        </button>
        <button className="btn small primary" onClick={() => newEmail()} disabled={!projectId}>New email</button>
      </div>
      <div className={`mail-panes${reading && !nothingOpen ? ' picked' : ''}`}>
        <div className="mail-list">
          {small && err && <div className="err" style={{ padding: 12 }}>{err}</div>}
          <div className={`mail-firsts${split.height === null ? '' : ' set'}`} ref={split.top} style={{ height: split.height ?? undefined }}>
            <div className="queue-sec">New leads (first email) <span>{firsts.length}</span></div>
            {firsts.length ? firsts.map(entry) : <div className="muted queue-none">None waiting</div>}
            {followUps.length > 0 && <>
              <div className="queue-sec" title="Leads without a phone number who have not answered. The AI writes a follow-up 2 days after our last email, up to 3 times.">Follow-up emails (no phone) <span>{followUps.length}</span></div>
              {followUps.map(entry)}
            </>}
          </div>
          <ListSplit split={split} />
          <div className="mail-tools">
            {view !== 'replies' && <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search mail" aria-label="Search mail" />}
            <div className="mail-views">
              {VIEWS.map(([v, label]) => (
                <button key={v} className={view === v ? 'on' : ''} onClick={() => { if (v !== view) { setView(v); setThreads(null); setLimit(50); } }}>
                  {label}{v === 'replies' && replies.length > 0 ? ` ${replies.length}` : ''}{v === 'drafts' && drafts?.length ? ` ${drafts.length}` : ''}
                </button>
              ))}
              <button className={`mail-reload${checkingMail ? ' busy' : ''}`} onClick={checkMail} disabled={checkingMail || !projectId}
                aria-label="Check for new mail" title={checkingMail ? 'Checking for new mail…' : 'Check for new mail. It also comes in by itself every minute'}>
                <Icon d={ICONS.reload} />
              </button>
            </div>
          </div>
          <div className="mail-rows">
            {view === 'replies' ? (replies.length ? replies.map(replyRow) : <div className="empty">No one is waiting for a reply.</div>) : view === 'drafts' ? (
              shownDrafts.length ? shownDrafts.map(draftRow) : drafts && <div className="empty">{q ? 'Nothing found.' : 'No drafts. An email you start and do not send is saved here.'}</div>
            ) : (
              <>
                {threads?.map(row)}
                {threads?.length === 0 && <div className="empty">{q ? 'Nothing found.' : 'No emails here.'}</div>}
                {more && <button className="btn small" style={{ margin: 12 }} onClick={() => setLimit((n) => Math.min(1000, n + 50))}>Show more</button>}
              </>
            )}
          </div>
        </div>
        <div className="mail-main">
          {reading && <button className="link-btn mail-back" onClick={toList}>← All mail</button>}
          {err && <div className="err">{err}</div>}
          {open === 'new' && projectId ? (
            <>
              <h2 style={{ margin: 0 }}>New email</h2>
              <SavedDraftGate key={writing.id} projectId={projectId} match={(d) => d.id === writing.id} skip={writing.fresh}>
                {(saved) => <MailComposer projectId={projectId} saved={saved} draftId={writing.id} onDiscard={close} onSent={() => { if (view !== 'sent') setThreads(null); setView('sent'); setLimit(50); close(); }} />}
              </SavedDraftGate>
            </>
          ) : thread && !thread.lead_id && projectId ? (
            <PersonMail key={thread.key} projectId={projectId} thread={thread} onChanged={loadThreads} onGone={close} />
          ) : shown ? (
            <>
              <div className="row mail-who">
                <div>
                  <h2 style={{ margin: 0 }}>{fullName(shown)} <span className="muted" style={{ fontWeight: 400, fontSize: 14 }}>{shown.email}</span></h2>
                  <div className="muted" style={{ fontSize: 13 }}>
                    {[project(shown.project_id), shown.vehicle_interest, area && `${area.stateName} | ${timeIn(area.timeZone, now)}`].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <div style={{ flex: 1 }} />
                {cur && <span className="muted">{i + 1} of {items!.length}</span>}
                <Link className="btn primary go-lead" to={`/leads/${shown.id}`}>Go to lead</Link>
              </div>
              {cur?.section === 'first' && message && <div className="queue-msg"><div className="muted" style={{ fontSize: 12, marginBottom: 2 }}>Their inquiry</div>{message}</div>}
              {extra && extra.messages.length > 0 && (
                <details key={`more-${shown.id}`} open={!emails.length && !cur}>
                  <summary className="muted" style={{ cursor: 'pointer', marginBottom: 8 }}>{extra.messages.length} more email{extra.messages.length === 1 ? '' : 's'} with them in the mailbox</summary>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}><MailMessages messages={extra.messages} /></div>
                </details>
              )}
              {lead?.id === shown.id && (
                <Conversation key={curKey || lead.id} embedded lead={lead} emails={emails} members={members} files={files}
                  onChanged={() => { loadLead(lead.id).catch(() => {}); refresh(); }}
                  composer={cur && (({ replyTo, onScheduled }) => (
                    <div className="draft" id="reply-box">
                      <div className="row">
                        {cur.draft ? <span className="badge-ai">AI {cur.draft.kind === 'reply' ? 'suggested reply' : cur.draft.kind === 'followup' ? 'follow-up' : 'first email'}</span>
                          : <strong>{replyTo ? 'Reply to' : 'Email'} {cur.lead.first_name || 'this lead'}</strong>}
                        <span className="muted">to {cur.lead.email}</span>
                      </div>
                      <EmailComposer key={curKey} lead={cur.lead} draft={cur.draft} replyTo={replyTo} lockSubject
                        sendLabel="Send & next"
                        onSent={() => { setSentCount((c) => c + 1); drop(curKey); }}
                        onScheduled={() => { onScheduled(); drop(curKey); }}
                        onDiscard={() => { if (cur.section !== 'reply') drop(curKey); else setItems((r) => r && r.map((x) => (keyOf(x) === curKey ? { ...x, draft: null } : x))); }} />
                    </div>
                  ))} />
              )}
            </>
          ) : !leadId && items && <div className="empty">Pick an email to read it, or write a new one.</div>}
          {leadId && lead?.id !== leadId && (err
            ? <div><button className="btn small" onClick={() => openLead(leadId)}>Try again</button></div>
            : <div className="muted">Loading the email…</div>)}
        </div>
      </div>
    </div>
  );
}
