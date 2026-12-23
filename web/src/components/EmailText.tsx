import { useState } from 'react';
import { splitQuoted } from '../lib/quoted';

/** The button that shows or hides the earlier emails under a reply. */
export function HistoryButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return <button type="button" className="mail-more" aria-expanded={open} onClick={onClick}>{open ? 'Hide earlier emails' : '••• Show earlier emails'}</button>;
}

/** An email's plain text: only what is new, with the earlier emails quoted under it one click away. */
export default function EmailText({ text, subject }: { text: string; subject: string }) {
  const [open, setOpen] = useState(false);
  const { body, quoted } = splitQuoted(text, subject);
  return (
    <>
      <pre className="msg-body">{body}</pre>
      {quoted && <div className="msg-history"><HistoryButton open={open} onClick={() => setOpen(!open)} />{open && <pre className="msg-quoted">{quoted}</pre>}</div>}
    </>
  );
}
