import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A plain email to anyone from the project's mailbox: a new email, or a reply to someone who is not a lead.
 * (Emails to leads use EmailComposer, with the AI, templates and car photos.) The server adds the signature.
 */
export default function MailComposer({ projectId, to: toFixed, subject: subjectStart = '', replyToId, onSent }: {
  projectId: string; to?: string; subject?: string; replyToId?: string; onSent: (r: { key: string; leadId: string | null }) => void;
}) {
  const [to, setTo] = useState(toFixed ?? '');
  const [subject, setSubject] = useState(subjectStart);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ed = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { document.execCommand('defaultParagraphSeparator', false, 'div'); }, []);

  const tb = (label: ReactNode, title: string, run: () => void) => (
    <button type="button" className="tb" title={title} onMouseDown={(e) => { e.preventDefault(); ed.current?.focus(); run(); }}>{label}</button>
  );
  const link = () => {
    const url = window.prompt('Link address (https://…)');
    if (url) document.execCommand('createLink', false, /^(https?:|mailto:|tel:)/i.test(url) ? url : `https://${url}`);
  };
  const send = async () => {
    if (busy) return;
    if (!to.trim()) return setErr('Add who the email is for.');
    if (!subject.trim()) return setErr('Add a subject.');
    if (!(ed.current?.innerText ?? '').trim()) return setErr('Write a message before sending.');
    if (files.reduce((n, f) => n + f.size, 0) > 10 * 1048576) return setErr('The files are over 10 MB together. Remove some.');
    setBusy(true); setErr('');
    try {
      const form = new FormData();
      form.append('to', to); form.append('subject', subject); form.append('html', ed.current!.innerHTML);
      if (replyToId) form.append('replyToId', replyToId);
      for (const f of files) form.append('file', f, f.name);
      const res = await fetch(`/api/projects/${projectId}/mail`, { method: 'POST', body: form, credentials: 'same-origin' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? 'The email could not be sent');
      onSent(data);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <div className="draft composer" id="reply-box" onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); } }}>
      {toFixed ? <div className="row"><strong>Reply</strong><span className="muted">to {toFixed}</span></div>
        : <label className="f">To<input autoFocus value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@example.com" /></label>}
      <label className="f">Subject<input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" /></label>
      <div className="editor-wrap">
        <div className="toolbar">
          {tb(<b>B</b>, 'Bold', () => document.execCommand('bold'))}
          {tb(<i>I</i>, 'Italic', () => document.execCommand('italic'))}
          {tb(<u>U</u>, 'Underline', () => document.execCommand('underline'))}
          {tb('• List', 'Bullet list', () => document.execCommand('insertUnorderedList'))}
          {tb('1. List', 'Numbered list', () => document.execCommand('insertOrderedList'))}
          {tb('Link', 'Add a link to the selected text', link)}
        </div>
        <div ref={ed} className="editor" contentEditable suppressContentEditableWarning data-placeholder="Write your email" />
      </div>
      {files.length > 0 && (
        <div className="mail-files">
          {files.map((f, i) => <span key={i} className="mail-file">📎 {f.name}
            <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((_, k) => k !== i))}>×</button></span>)}
        </div>
      )}
      <input ref={input} type="file" multiple hidden onChange={(e) => { const add = Array.from(e.target.files ?? []); setFiles((x) => [...x, ...add]); e.target.value = ''; }} />
      {err && <div className="err">{err}</div>}
      <div className="row">
        <button className="btn" onClick={() => input.current?.click()} disabled={busy}>Attach files</button>
        <button className="btn primary" onClick={send} disabled={busy} title="Ctrl+Enter">{busy ? 'Sending…' : 'Send'}</button>
        <span className="muted">Your signature is added when it goes out.</span>
      </div>
    </div>
  );
}
