import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, get, type MailMessage, type MailThread } from '../api';
import MailMessages from './MailMessages';
import MailComposer from './MailComposer';
import SavedDraftGate from './SavedDraftGate';

/** The emails with someone who is not a lead: read, reply, star, archive, delete, or make them a lead. */
export default function PersonMail({ projectId, thread, onChanged, onGone }: {
  projectId: string; thread: MailThread; onChanged: () => void; /** Archived or deleted: close it. */ onGone: () => void;
}) {
  const nav = useNavigate();
  const [data, setData] = useState<{ messages: MailMessage[]; starred: boolean; pinned: boolean; unmatchedEmailId: string | null } | null>(null);
  const [err, setErr] = useState('');
  const url = `/api/projects/${projectId}/mail/thread`;
  const load = useCallback(() => get(`${url}?addr=${encodeURIComponent(thread.addr)}`).then(setData, (e) => setErr(e.message)), [url, thread.addr]);
  useEffect(() => { load(); }, [load]);
  const run = async (f: () => Promise<unknown>) => { setErr(''); try { await f(); return true; } catch (e) { setErr((e as Error).message); return false; } };
  const mark = (b: Record<string, boolean>) => run(() => api('PATCH', url, { addr: thread.addr, ...b }));
  // looking at it reads it
  useEffect(() => { if (thread.unread) mark({ unread: false }).then(onChanged); }, [thread.addr]);

  const remove = async () => {
    if (!window.confirm(`Delete the emails with ${thread.name} from the CRM? They stay in your mailbox.`)) return;
    if (await run(() => api('DELETE', `${url}?addr=${encodeURIComponent(thread.addr)}`))) onGone();
  };
  const makeLead = async () => {
    const name = data?.messages.find((m) => m.direction === 'in' && m.from_name)?.from_name.trim().split(/\s+/) ?? [];
    await run(async () => {
      const r = await api<{ leadId: string }>('POST', `/api/emails/${data!.unmatchedEmailId}/lead`,
        { first_name: name[0] ?? '', last_name: name.slice(1).join(' '), email: thread.addr });
      window.dispatchEvent(new Event('crm:review-changed'));
      nav(`/leads/${r.leadId}`);
    });
  };

  const last = data?.messages.at(-1);
  const lastIn = data && [...data.messages].reverse().find((m) => m.direction === 'in');
  const subject = (last?.subject ?? '').replace(/^(\s*(re|fwd?|aw)\s*:\s*)+/i, '').trim();
  return (
    <>
      <div className="row">
        <div style={{ minWidth: 0 }}>
          <h2 style={{ margin: 0 }}>{thread.name}</h2>
          <div className="muted">{thread.addr} · Not a lead</div>
        </div>
        <div style={{ flex: 1 }} />
        {data?.unmatchedEmailId && <button className="btn small" onClick={makeLead}>Make lead</button>}
        <button className="btn small" onClick={async () => { if (await mark({ archived: !thread.archived })) onGone(); }}>{thread.archived ? 'Unarchive' : 'Archive'}</button>
        <button className="btn small" onClick={async () => { if (await mark({ starred: !data?.starred })) { load(); onChanged(); } }}>{data?.starred ? '★ Starred' : '☆ Star'}</button>
        <button className="btn small" onClick={async () => { if (await mark({ pinned: !data?.pinned })) { load(); onChanged(); } }}>{data?.pinned ? 'Unpin' : 'Pin'}</button>
        <button className="btn small" onClick={async () => { if (await mark({ unread: true })) onGone(); }}>Mark unread</button>
        <button className="btn small danger" onClick={remove}>Delete</button>
      </div>
      {err && <div className="err">{err}</div>}
      {data && (
        <>
          {last && <MailMessages key={last.id} messages={data.messages} openLast />}
          {thread.addr.includes('@') && (
            <SavedDraftGate key={`c${last?.id}`} projectId={projectId} match={(d) => d.thread_addr === thread.addr.toLowerCase()}>
              {(saved) => <MailComposer projectId={projectId} to={thread.addr} subject={subject ? `Re: ${subject}` : ''} saved={saved}
                replyToId={(lastIn ?? last)?.id} onSent={() => { load(); onChanged(); }} />}
            </SavedDraftGate>
          )}
        </>
      )}
    </>
  );
}
