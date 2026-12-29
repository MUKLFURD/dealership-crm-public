import { useEffect, useRef, useState } from 'react';
import { fullName, type Lead } from '../api';

/**
 * Asks why a lead is lost before it is marked as lost. The comment is required and goes to the lead's comments.
 * Enter saves, Shift+Enter adds a line; Cancel or Escape leaves the lead at the stage it had.
 */
export default function WhyLost({ lead, save, onClose }: { lead: Lead; save: (reason: string) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = box.current; d?.showModal(); return () => d?.close(); }, []);

  const submit = async () => {
    if (busy || !text.trim()) return;
    setBusy(true); setErr('');
    try { await save(text.trim()); onClose(); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <dialog ref={box} className="popup" aria-labelledby="why-lost" onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <h2 id="why-lost">Why it's lost</h2>
        <div className="muted">{fullName(lead)}{lead.vehicle_interest ? ` · ${lead.vehicle_interest}` : ''}</div>
        <textarea autoFocus required rows={3} maxLength={500} value={text} disabled={busy} aria-labelledby="why-lost"
          placeholder="Short comment, e.g. Bought from another dealer" onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
        {err && <div className="err" role="alert">{err}</div>}
        <div className="row popup-foot">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !text.trim()}>{busy ? 'Saving...' : 'Mark as lost'}</button>
        </div>
      </form>
    </dialog>
  );
}
