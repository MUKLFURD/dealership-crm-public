import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, fullName, get, when, type Email, type Lead, type Member, type ScheduledEmail } from '../api';
import DraftPanel from './DraftPanel';
import EmailText from './EmailText';
import { snippetOf } from '../lib/quoted';
import { fmtWhen, textToHtml } from './EmailComposer';

export const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
export const ICONS = {
  archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  star: 'M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z',
  pin: 'M9 3h6l-1 6 4 4H6l4-4zM12 13v8',
  mail: 'M3 5h18v14H3zM3 7l9 6 9-6',
  mailOpen: 'M3 10l9-6 9 6v10H3zM3 10l9 6 9-6',
  reply: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 6 6v4',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  reload: 'M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7',
};

/** Grey until the customer opens the email, then green with the time. Nothing on emails that cannot tell us. */
export function OpenedEye({ email: m, iconOnly = false }: { email: Pick<Email, 'direction' | 'tracked' | 'opened_at'>; iconOnly?: boolean }) {
  if (m.direction !== 'out' || !(m.tracked || m.opened_at)) return null;
  return m.opened_at
    ? <span className="eye opened" role={iconOnly ? 'img' : undefined} aria-label={iconOnly ? `Opened ${when(m.opened_at)}` : undefined}
        title={`First opened ${new Date(m.opened_at).toLocaleString()}`}><Icon d={ICONS.eye} />{!iconOnly && <>Opened {when(m.opened_at)}</>}</span>
    : <span className="eye" role="img" aria-label="Not opened yet" title="Not opened yet"><Icon d={ICONS.eye} /></span>;
}

/** The conversation's subject: the first email's, without "Re:". */
export const threadSubject = (emails: Email[]) => (emails[0]?.subject ?? '').replace(/^(\s*(re|fwd?|aw)\s*:\s*)+/i, '').trim() || '(no subject)';
/** How many of the latest emails stay as rows below the folded "older messages". */
const KEEP_LATEST = 3;

/**
 * A lead's emails as one conversation, like a mail client: a toolbar (archive, delete, star, pin, read/unread),
 * the subject as the title, older emails as one-line rows (the middle ones folded), the newest open,
 * scheduled emails, and the reply box at the bottom.
 */
export default function Conversation({ lead, emails, members, onChanged, composer, files, embedded = false }: {
  lead: Lead; emails: Email[]; members: Member[]; onChanged: () => Promise<void> | void;
  /**
   * The reply box under the conversation. Default: the lead page's (AI draft or blank email).
   * The Mail page passes its own (Send & next). replyTo is the latest email, with the conversation's subject.
   */
  composer?: (p: { replyTo: { id: string; subject: string } | null; onScheduled: () => void }) => ReactNode;
  /** Files that came with the customer's emails, by email id (Mail page). */
  files?: Record<string, ReactNode>;
  /** Inside the Mail page: no border of its own. */
  embedded?: boolean;
}) {
  const list = [...emails].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
  const latest = list.at(-1) ?? null;
  const replyTo = latest ? { id: latest.id, subject: threadSubject(list) } : null;
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [showOlder, setShowOlder] = useState(false);
  const [scheduled, setScheduled] = useState<ScheduledEmail[]>([]);
  const [restore, setRestore] = useState<{ key: number; subject: string; html: string } | null>(null);
  const [error, setError] = useState('');
  const markedRead = useRef('');

  const loadScheduled = useCallback(() => get<{ scheduled: ScheduledEmail[] }>(`/api/leads/${lead.id}/scheduled`)
    .then((r) => setScheduled(r.scheduled)).catch((e) => setError(e.message)), [lead.id]);
  useEffect(() => { loadScheduled(); }, [loadScheduled]);
  // the newest email starts open
  useEffect(() => { if (latest) setOpen((o) => (o.size ? o : new Set([latest.id]))); }, [latest?.id]);
  // looking at the conversation reads it (once; "Mark unread" afterwards sticks)
  useEffect(() => {
    if (markedRead.current === lead.id) return;
    markedRead.current = lead.id;
    if (lead.email_unread) flags({ unread: false });
  }, [lead.id, lead.email_unread]);

  const run = async (f: () => Promise<unknown>) => {
    setError('');
    try { await f(); await onChanged(); } catch (e) { setError((e as Error).message); }
  };
  const flags = (f: Partial<Record<'starred' | 'pinned' | 'unread' | 'archived', boolean>>) =>
    run(() => api('PATCH', `/api/leads/${lead.id}/conversation`, f));
  const deleteAll = () => {
    if (!window.confirm(`Delete all ${list.length} emails with ${fullName(lead)} from the CRM? The lead stays, and the emails stay in your mailbox.`)) return;
    run(() => api('DELETE', `/api/leads/${lead.id}/emails`));
  };
  const deleteOne = (m: Email) => {
    if (!window.confirm('Delete this email from the CRM? It stays in your mailbox.')) return;
    run(() => api('DELETE', `/api/emails/${m.id}`));
  };
  const cancel = async (s: ScheduledEmail, edit: boolean) => {
    setError('');
    try {
      await api('DELETE', `/api/scheduled/${s.id}`);
      if (edit) setRestore({ key: Date.now(), subject: s.subject, html: s.html_body ?? textToHtml(s.text_body) });
      await loadScheduled(); await onChanged();
      if (edit) document.getElementById('reply-box')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) { setError((e as Error).message); }
  };
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const focusReply = () => {
    document.getElementById('reply-box')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    (document.querySelector('#reply-box .editor') as HTMLElement | null)?.focus();
  };

  const who = (m: Email) => (m.direction === 'in'
    ? fullName(lead)
    : members.find((u) => u.id === m.sent_by)?.name ?? 'me');
  // unread: the customer's emails since our last one
  let unreadFrom = list.length;
  if (lead.email_unread) { unreadFrom = -1; list.forEach((m, i) => { if (m.direction === 'out') unreadFrom = i; }); }

  const row = (m: Email, i: number) => {
    if (open.has(m.id)) {
      const pics = m.attachments?.length ?? 0;
      return (
        <div key={m.id} className={`msg-open ${m.direction}`}>
          <div className="msg-head" onClick={() => toggle(m.id)}>
            <div className={`avatar${m.direction === 'out' ? ' me' : ''}`}>{who(m)[0]?.toUpperCase()}</div>
            <div className="who">
              <b>{who(m)}</b> <span className="muted">&lt;{m.from_addr}&gt;</span>
              <div className="muted">To: {m.direction === 'in' ? 'me' : fullName(lead)}</div>
            </div>
            <div className="msg-meta" onClick={(e) => e.stopPropagation()}>
              <span>{when(m.created_at)}</span>
              <OpenedEye email={m} />
              {pics > 0 && <span title={m.attachments!.map((a) => a.filename).join(', ')}>📎 {pics}</span>}
              <button className="ib" title="Reply" aria-label="Reply" onClick={focusReply}><Icon d={ICONS.reply} /></button>
              <button className="ib" title="Delete this email" aria-label="Delete this email" onClick={() => deleteOne(m)}><Icon d={ICONS.trash} /></button>
            </div>
          </div>
          <EmailText text={m.text_body} subject={m.subject} />
          {files?.[m.id]}
        </div>
      );
    }
    return (
      <button key={m.id} className={`msg-row ${m.direction}${i > unreadFrom && m.direction === 'in' ? ' unread' : ''}`} onClick={() => toggle(m.id)}>
        <b>{m.direction === 'out' ? 'me' : lead.first_name || who(m)}</b>
        <span className="snip">{snippetOf(m.text_body, m.subject)}</span>
        <OpenedEye email={m} />
        <span className="d">{new Date(m.created_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
      </button>
    );
  };

  const hidden = list.length - 1 - KEEP_LATEST;
  const rows = [];
  if (list.length) {
    rows.push(row(list[0], 0));
    if (hidden > 1 && !showOlder) rows.push(
      <button key="older" className="older" onClick={() => setShowOlder(true)}><span>{hidden} older messages</span></button>);
    else for (let i = 1; i <= hidden; i++) rows.push(row(list[i], i));
    for (let i = Math.max(1, list.length - KEEP_LATEST); i < list.length; i++) rows.push(row(list[i], i));
  }

  const btn = (label: string, icon: string, onClick: () => void, on = false) => (
    <button className={on ? 'on' : ''} onClick={onClick}><Icon d={icon} />{label}</button>
  );

  return (
    <div className={`card conv${embedded ? ' embedded' : ''}`}>
      {list.length > 0 && (
        <>
          <div className="conv-bar">
            {btn(lead.email_archived_at ? 'Unarchive' : 'Archive', ICONS.archive, () => flags({ archived: !lead.email_archived_at }), !!lead.email_archived_at)}
            {btn('Delete', ICONS.trash, deleteAll)}
            {btn(lead.email_starred ? 'Starred' : 'Star', ICONS.star, () => flags({ starred: !lead.email_starred }), lead.email_starred)}
            {btn(lead.email_pinned ? 'Unpin' : 'Pin', ICONS.pin, () => flags({ pinned: !lead.email_pinned }), lead.email_pinned)}
            {btn(lead.email_unread ? 'Mark read' : 'Mark unread', ICONS.mail, () => flags({ unread: !lead.email_unread }))}
          </div>
          <div className="conv-title">
            <h2>{threadSubject(list)}</h2>
            {lead.email_starred && <span className="flag">★ Starred</span>}
            {lead.email_pinned && <span className="flag">Pinned</span>}
            {lead.email_archived_at && <span className="flag">Archived</span>}
            <span className="count" title={`${list.length} emails`}>✉ {list.length}</span>
          </div>
        </>
      )}
      {error && <div className="err" style={{ padding: '0 18px' }}>{error}</div>}
      <div className="msgs">
        {rows}
        {scheduled.map((s) => (
          <div key={s.id} className={`sched${s.status === 'failed' ? ' failed' : ''}`}>
            <Icon d={ICONS.clock} />
            <div style={{ flex: 1, minWidth: 0 }}>
              {s.status === 'failed'
                ? <><b>Not sent</b> · was scheduled for {fmtWhen(new Date(s.send_at))}<div className="err">{s.error}</div></>
                : <><b>{s.status === 'sending' ? 'Sending now' : 'Scheduled'}</b> · sends {fmtWhen(new Date(s.send_at))}</>}
              <div className="muted snip">{s.text_body.replace(/\s+/g, ' ').slice(0, 200)}</div>
            </div>
            {s.status !== 'sending' && <>
              <button className="btn small" onClick={() => cancel(s, true)}>Edit</button>
              <button className="btn small danger" onClick={() => cancel(s, false)}>Cancel</button>
            </>}
          </div>
        ))}
        {composer ? composer({ replyTo, onScheduled: () => { loadScheduled(); onChanged(); } }) : <DraftPanel key={restore?.key ?? 0} lead={lead}
          replyTo={replyTo}
          initial={restore ? { subject: restore.subject, html: restore.html } : undefined}
          onSent={() => { setRestore(null); setOpen(new Set()); onChanged(); }}
          onScheduled={() => { setRestore(null); loadScheduled(); onChanged(); }} />}
      </div>
    </div>
  );
}
