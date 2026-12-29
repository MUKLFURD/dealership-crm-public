import { useEffect, useState, type ReactNode } from 'react';
import { type SavedDraft } from '../api';
import { loadDrafts } from '../lib/savedDrafts';

/** Looks up the user's saved draft before it shows the editor, so the editor starts with it. */
export default function SavedDraftGate({ projectId, match, skip = false, children }: {
  projectId: string; match: (d: SavedDraft) => boolean; /** Start without one. */ skip?: boolean; children: (saved: SavedDraft | null) => ReactNode;
}) {
  const [saved, setSaved] = useState<SavedDraft | null | undefined>(skip ? null : undefined);
  const [err, setErr] = useState('');
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (skip) return;
    let on = true;
    setErr('');
    loadDrafts(projectId).then((l) => { if (on) setSaved((s) => (s === undefined ? l.find(match) ?? null : s)); }, (e) => { if (on) setErr((e as Error).message); });
    return () => { on = false; };
  }, [round]);
  if (saved !== undefined) return children(saved);
  return err
    ? <div className="row"><span className="err">Could not check for a saved draft: {err}</span><button className="btn small" onClick={() => setRound((n) => n + 1)}>Try again</button></div>
    : <div className="muted">Loading…</div>;
}

export const DraftStatus = ({ status }: { status: '' | 'saving' | 'saved' | 'failed' }) => (status
  ? <span className={status === 'failed' ? 'err-inline' : 'muted'} role="status">{{ saving: 'Saving draft…', saved: 'Saved in Drafts', failed: 'Draft not saved. Trying again…' }[status]}</span>
  : null);
