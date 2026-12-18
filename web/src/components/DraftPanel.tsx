import { useCallback, useEffect, useState } from 'react';
import { get, type Draft, type Email, type Lead } from '../api';
import EmailComposer from './EmailComposer';
import { EmailThread } from './Timeline';

/** The email box on a lead: the AI draft (or a blank email) in the full editor, sent only when the user clicks Send. */
export default function DraftPanel({ lead, emails, onSent }: { lead: Lead; emails: Email[]; onSent: () => void }) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [round, setRound] = useState(0);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [showPrompt, setShowPrompt] = useState(false);

  const draft = drafts.find((d) => d.status === 'ready' || d.status === 'generating' || d.status === 'failed') ?? null;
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

  const latest = emails.length ? emails.reduce((a, b) => (a.created_at > b.created_at ? a : b)) : null;
  const lastIn = latest?.direction === 'in' ? latest : null;
  const ready = draft?.status === 'ready' ? draft : null;

  return (
    <div className="draft">
      <div className="row">
        {ready ? <span className="badge-ai">AI draft · {ready.kind === 'first' ? 'first email' : 'reply'}{ready.edited ? ' · edited' : ''}</span>
          : <strong>{lastIn ? 'Reply to' : 'Email'} {lead.first_name || 'this lead'}</strong>}
        <span className="muted">to {lead.email}</span>
      </div>
      {lastIn && (
        <div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>Their latest email</div>
          <div className="queue-convo"><EmailThread emails={[lastIn]} /></div>
        </div>
      )}
      {draft?.status === 'generating' ? <div className="muted">The AI is writing a draft…</div> : (
        <>
          {draft?.status === 'failed' && <div className="err">The AI could not write a draft: {draft.error}</div>}
          <EmailComposer key={round} lead={lead} draft={ready} replyTo={lastIn ? { id: lastIn.id, subject: lastIn.subject } : null}
            onSent={() => { setNote('Sent'); setRound((n) => n + 1); load(); onSent(); }}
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
