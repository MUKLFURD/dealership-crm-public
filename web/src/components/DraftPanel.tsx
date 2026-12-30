import { useCallback, useEffect, useState } from 'react';
import { get, type Draft, type Lead } from '../api';
import { jobFor, useAiJobs } from '../lib/aiJobs';
import EmailComposer from './EmailComposer';

/**
 * The reply box under a lead's email conversation: the AI draft (or a blank email) in the full editor,
 * sent only when the user clicks Send, or scheduled to go out later.
 * replyTo: the latest email in the conversation; a reply keeps the conversation's subject.
 */
export default function DraftPanel({ lead, replyTo, initial, onSent, onScheduled }: {
  lead: Lead;
  replyTo: { id: string; subject: string } | null;
  initial?: { subject: string; html: string };
  onSent: () => void;
  onScheduled: () => void;
}) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [round, setRound] = useState(0);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [showPrompt, setShowPrompt] = useState(false);

  const draft = drafts.find((d) => d.status === 'ready' || d.status === 'generating' || d.status === 'failed') ?? null;
  // the user asked the AI for a change here: the editor shows how that goes
  const job = jobFor(useAiJobs(), lead.id, replyTo?.id ?? null, draft?.status === 'ready' ? draft : null);
  const load = useCallback(async () => {
    const r = await get<{ drafts: Draft[] }>(`/api/leads/${lead.id}/drafts`);
    setDrafts(r.drafts); setLoaded(true);
  }, [lead.id]);
  useEffect(() => { load().catch((e) => setError(e.message)); }, [load]);

  // While the AI is writing in the background, check again every few seconds.
  useEffect(() => {
    if (draft?.status !== 'generating') return;
    const t = setInterval(() => load(), 3000);
    return () => clearInterval(t);
  }, [draft?.status, load]);

  if (!lead.email) return <div className="card muted">This lead has no email address. Add one on the Overview to email them.</div>;
  if (!loaded) return null;

  // an email coming back from the schedule is edited as typed, not as the AI draft
  // (when the AI could not write a new version, the one before it is still there)
  const ready = !initial && draft?.status !== 'generating' ? drafts.find((d) => d.status === 'ready') ?? null : null;

  return (
    <div className="draft" id="reply-box">
      <div className="row">
        {ready ? <span className="badge-ai">AI draft · {ready.kind === 'first' ? 'first email' : ready.kind === 'followup' ? 'follow-up' : 'reply'}{ready.edited ? ' · edited' : ''}</span>
          : <strong>{replyTo ? 'Reply to' : 'Email'} {lead.first_name || 'this lead'}</strong>}
        <span className="muted">to {lead.email}</span>
      </div>
      {draft?.status === 'generating' && !initial && !job ? <div className="muted">The AI is writing a draft…</div> : (
        <>
          {draft?.status === 'failed' && !initial && !job && <div className="err">The AI could not write a draft: {draft.error}</div>}
          <EmailComposer key={round} lead={lead} draft={ready} replyTo={replyTo} lockSubject initial={initial}
            onSent={() => { setNote('Sent'); setRound((n) => n + 1); load(); onSent(); }}
            onScheduled={() => { setNote('Scheduled'); setRound((n) => n + 1); load(); onScheduled(); }}
            onDiscard={() => { setNote(''); load().then(() => setRound((n) => n + 1)); }}
            onDraft={() => { setNote(''); load(); }} />
        </>
      )}
      {ready?.prompt && (
        <div>
          <button className="link" onClick={() => setShowPrompt(!showPrompt)}>{showPrompt ? '▾' : '▸'} What the AI saw</button>
          {showPrompt && <pre className="prompt-view">{ready.prompt}</pre>}
        </div>
      )}
      {error && <div className="err">{error}</div>}
      {note && <div className="ok">{note}</div>}
    </div>
  );
}
