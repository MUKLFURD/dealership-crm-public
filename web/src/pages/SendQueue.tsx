import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fullName, get, when, type Draft, type Email, type Lead, type LeadEvent } from '../api';
import { useSession } from '../session';
import { areaInfo, timeIn } from '../lib/areaCodes';
import { useServerNow } from '../components/ClockStrip';
import { EmailThread } from '../components/Timeline';
import EmailComposer from '../components/EmailComposer';
import { threadSubject } from '../components/Conversation';

interface Item {
  section: 'first' | 'reply'; lead: Lead; draft: Draft | null;
  lastIn: { id: string; subject: string; created_at: string } | null; since: string;
}

/** Which queue entry this is. The selection follows this, not the position in the list, so it stays put when entries above it are sent and leave. */
const keyOf = (x: Item) => `${x.lead.id}:${x.draft?.id ?? ''}:${x.lastIn?.id ?? ''}`;

/**
 * Everything waiting for an email, in one place: new leads with an AI first email on top, then customers who
 * replied (the whole conversation, with the AI's suggested reply when there is one). Send & next. Nothing is sent without a click.
 */
export default function SendQueue() {
  const { projects, projectId } = useSession();
  const [items, setItems] = useState<Item[] | null>(null);
  const [mine, setMine] = useState(false);
  const [sel, setSel] = useState('');
  const [emails, setEmails] = useState<Email[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [message, setMessage] = useState('');
  const [err, setErr] = useState('');
  const [sentCount, setSentCount] = useState(0);
  const [drafting, setDrafting] = useState(0);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState('');
  const now = useServerNow();
  const convo = useRef<HTMLDivElement>(null);

  const i = Math.max(0, items ? items.findIndex((x) => keyOf(x) === sel) : 0);
  const cur = items?.[i];
  const curKey = cur ? keyOf(cur) : '';
  const curRef = useRef('');
  curRef.current = curKey;
  const itemsRef = useRef<Item[] | null>(null);
  itemsRef.current = items;

  // keep: stay on the email that is open (a refresh while someone is typing must not jump to another lead)
  const load = useCallback((keep = false) => {
    if (!projectId) return;
    // one project at a time: the one picked in the sidebar
    const q = new URLSearchParams({ projectId });
    if (mine) q.set('mine', '1');
    get<{ queue: Item[]; drafting: number }>(`/api/drafts/queue?${q}`).then((r) => {
      const stay = keep && r.queue.some((x) => keyOf(x) === curRef.current);
      setItems(r.queue); setSel(stay ? curRef.current : r.queue[0] ? keyOf(r.queue[0]) : ''); setDrafting(r.drafting ?? 0);
      if (!r.drafting) setNote((n) => (n.startsWith('Writing') ? 'Done. The new first emails are in the queue.' : n));
      window.dispatchEvent(new Event('crm:queue-changed'));
    }, (e) => setErr(e.message));
  }, [mine, projectId]);
  useEffect(() => { load(); }, [load]);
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
  // the conversation and what they wrote in the inquiry
  useEffect(() => {
    if (!cur) return;
    setEmails([]); setMessage(''); setErr(''); setShowAll(false);
    get(`/api/leads/${cur.lead.id}/emails`).then((r) => setEmails(r.emails)).catch(() => {});
    get(`/api/leads/${cur.lead.id}`).then((r) => {
      const m = [...(r.timeline as LeadEvent[])].reverse().find((e) => e.kind === 'inquiry' && String(e.body.message ?? '').trim());
      setMessage(m ? String(m.body.message) : '');
    }).catch(() => {});
  }, [curKey]);
  useEffect(() => { convo.current?.scrollTo({ top: convo.current.scrollHeight }); }, [emails, showAll]);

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
  };

  const project = (id: string) => projects.find((p) => p.id === id)?.name ?? '';
  const area = cur ? areaInfo(cur.lead.phone) : null;
  const firsts = (items ?? []).map((r, k) => ({ r, k })).filter((x) => x.r.section === 'first');
  const replies = (items ?? []).map((r, k) => ({ r, k })).filter((x) => x.r.section === 'reply');
  const entry = ({ r, k }: { r: Item; k: number }) => (
    <button key={`${r.lead.id}-${k}`} className={`queue-item${k === i ? ' on' : ''}`} onClick={() => setSel(keyOf(r))}>
      <div style={{ fontWeight: 600 }}>{fullName(r.lead)}</div>
      <div className="muted" style={{ fontSize: 12 }}>{r.section === 'reply' ? r.lastIn?.subject : r.lead.vehicle_interest || r.draft?.subject}</div>
      <div className="muted" style={{ fontSize: 11 }}>
        {r.section === 'reply' ? (r.draft ? 'AI reply ready' : 'Needs a reply') : 'First email'} · {when(r.since)}
      </div>
    </button>
  );

  return (
    <>
      <div className="head"><h1>Send queue</h1>
        {projectId && <span className="pill">{project(projectId)}</span>}
        <span className="muted">
          {items ? `${firsts.length} new · ${replies.length} repl${replies.length === 1 ? 'y' : 'ies'}` : ''}{sentCount ? ` · ${sentCount} sent` : ''}
        </span>
        <div className="grow" />
        {(note || drafting > 0) && <span className="muted" style={{ fontSize: 13 }}>{note || `AI is writing ${drafting} first email${drafting === 1 ? '' : 's'}…`}</span>}
        <button className="btn small" onClick={checkMissing} disabled={checking || !projectId}
          title="Find new leads that have no first email in the queue and have the AI write one">
          {checking ? 'Checking…' : 'Check for missing first emails'}
        </button>
        <label className="row muted"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} style={{ height: 'auto' }} /> Only my leads</label>
      </div>
      {items && items.length === 0 ? (
        <div className="card empty">All caught up. New AI drafts and customer replies show up here.</div>
      ) : cur && (
        <div className="queue">
          <div className="card queue-list">
            <div className="queue-sec">New leads (first email) <span>{firsts.length}</span></div>
            {firsts.length ? firsts.map(entry) : <div className="muted queue-none">None waiting</div>}
            <div className="queue-sec">Replies <span>{replies.length}</span></div>
            {replies.length ? replies.map(entry) : <div className="muted queue-none">None waiting</div>}
          </div>
          <div className="card queue-main">
            <div className="row">
              <div>
                <h2 style={{ margin: 0 }}>{fullName(cur.lead)} <span className="muted" style={{ fontWeight: 400, fontSize: 14 }}>{cur.lead.email}</span></h2>
                <div className="muted" style={{ fontSize: 13 }}>
                  {[project(cur.lead.project_id), cur.lead.vehicle_interest, area && `${area.stateName} | ${timeIn(area.timeZone, now)}`].filter(Boolean).join(' · ')}
                </div>
              </div>
              <div className="grow" />
              <span className="muted">{i + 1} of {items!.length}</span>
              <Link className="btn small" to={`/leads/${cur.lead.id}`}>Open lead</Link>
            </div>
            {cur.section === 'first' && message && <div className="queue-msg"><div className="muted" style={{ fontSize: 12, marginBottom: 2 }}>Their inquiry</div>{message}</div>}
            {cur.section === 'reply' && (
              <div>
                <div className="row" style={{ marginBottom: 4 }}>
                  <span className="muted" style={{ fontSize: 12 }}>{showAll ? 'Conversation, latest at the bottom' : 'Their latest email'}</span>
                  {emails.length > 1 && <button className="link" style={{ fontSize: 12 }} onClick={() => setShowAll(!showAll)}>{showAll ? 'Show only the latest' : `Show earlier emails (${emails.length - 1})`}</button>}
                </div>
                <div className="queue-convo" ref={convo}>
                  <EmailThread emails={showAll ? emails : emails.filter((e) => e.id === cur.lastIn?.id)} oldestFirst />
                </div>
              </div>
            )}
            <div className="queue-compose-head">
              {cur.draft ? <span className="badge-ai">AI {cur.draft.kind === 'reply' ? 'suggested reply' : 'first email'}</span> : <strong>Your reply</strong>}
            </div>
            <EmailComposer key={curKey} lead={cur.lead} draft={cur.draft}
              replyTo={cur.lastIn ? { id: cur.lastIn.id, subject: emails.length ? threadSubject(emails) : cur.lastIn.subject } : null}
              lockSubject
              sendLabel="Send & next"
              onSent={() => { setSentCount((c) => c + 1); drop(curKey); }}
              onDiscard={() => { if (cur.section === 'first') drop(curKey); }} />
            {err && <div className="err">{err}</div>}
          </div>
        </div>
      )}
    </>
  );
}
