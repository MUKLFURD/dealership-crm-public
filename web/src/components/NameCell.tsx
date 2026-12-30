import { useRef, useState } from 'react';
import { fullName, type Lead } from '../api';

/**
 * The lead's name in the leads list, with a pencil that changes it in place. The name itself stays plain text,
 * so the row can still be dragged by it and a double click on it opens the lead.
 * Enter or clicking elsewhere saves, Escape undoes the edit. Clearing both boxes puts the name back.
 */
export default function NameCell({ lead, save }: { lead: Lead; save: (first: string, last: string) => Promise<void> }) {
  const [edit, setEdit] = useState<{ first: string; last: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const closed = useRef(true); // Enter, Escape and losing focus can come together; only the first one counts
  const open = () => { closed.current = false; setErr(''); setEdit({ first: lead.first_name, last: lead.last_name }); };
  const close = () => { closed.current = true; setEdit(null); };

  if (!edit) {
    return <>{fullName(lead)}<button type="button" className="name-pen" aria-label={`Edit name of ${fullName(lead)}`} title="Edit name" onClick={open}>
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="M11 2.5 13.5 5 5.5 13l-3 .5.5-3z" /></svg>
    </button></>;
  }

  const commit = async () => {
    if (closed.current) return;
    const first = edit.first.trim(), last = edit.last.trim();
    if ((!first && !last) || (first === lead.first_name && last === lead.last_name)) { close(); return; }
    closed.current = true; setBusy(true); setErr('');
    try { await save(first, last); close(); }
    catch (e) { closed.current = false; setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const box = (key: 'first' | 'last', label: string) => (
    <input className={err ? 'bad' : undefined} aria-label={label} placeholder={label} maxLength={100} readOnly={busy} autoFocus={key === 'first'}
      value={edit[key]} onChange={(e) => setEdit({ ...edit, [key]: e.target.value })} />
  );
  return (
    <div className="name-boxes" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) commit(); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); commit(); }
        if (e.key === 'Escape' && !busy) close();
      }}>
      {box('first', 'First name')}
      {box('last', 'Last name')}
      {err && <div className="name-err" role="alert">Not saved: {err}</div>}
    </div>
  );
}
