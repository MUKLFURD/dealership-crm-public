import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, workspaceHeader, type SavedDraft } from '../api';
import { useDraftSaving } from '../lib/savedDrafts';
import { useFileDrop } from '../lib/fileDrop';
import { DraftStatus } from './SavedDraftGate';

/**
 * A plain email to anyone from the project's mailbox: a new email, or a reply to someone who is not a lead.
 * (Emails to leads use EmailComposer, with the AI, templates and car photos.) The server adds the signature.
 * What the user writes and attaches is saved as they go (Mail > Drafts).
 */
export default function MailComposer({ projectId, to: toFixed, subject: subjectStart = '', replyToId, saved, draftId, onSent, onDiscard }: {
  projectId: string; to?: string; subject?: string; replyToId?: string;
  /** Go on with this draft. */
  saved: SavedDraft | null;
  /** The id a new draft gets. */
  draftId?: string; onDiscard?: () => void; onSent: (r: { key: string; leadId: string | null }) => void;
}) {
  const [to, setTo] = useState(toFixed ?? saved?.to_addrs ?? '');
  const [subject, setSubject] = useState(saved?.subject ?? subjectStart);
  const [files, setFiles] = useState<SavedDraft['files']>(saved?.files ?? []);
  const [busy, setBusy] = useState<'' | 'send' | 'upload'>('');
  const [err, setErr] = useState('');
  const ed = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ed.current && saved) ed.current.innerHTML = saved.html;
    document.execCommand('defaultParagraphSeparator', false, 'div');
  }, []);
  /** Files are being added: they need the draft, also while it is still empty. */
  const attaching = useRef(false);
  const saving = useDraftSaving(projectId, saved?.id ?? draftId ?? null, !!saved, () => {
    const written = !!(ed.current?.innerText ?? '').trim() || files.length > 0 || attaching.current || (!toFixed && !!(to.trim() || subject.trim()));
    return written ? { threadAddr: toFixed ?? null, to, subject, html: ed.current?.innerHTML ?? '' } : null;
  });
  const { touch } = saving;
  const filesUrl = () => `/api/projects/${projectId}/mail/drafts/${saving.id.current}/files`;
  const attach = async (add: File[]) => {
    if (!add.length || busy) return;
    if ([...files, ...add].reduce((n, f) => n + f.size, 0) > 10 * 1048576) return setErr('The files are over 10 MB together. Remove some.');
    setBusy('upload'); setErr(''); attaching.current = true;
    try {
      touch(); await saving.flush();
      const form = new FormData();
      for (const f of add) form.append('file', f, f.name);
      const res = await fetch(filesUrl(), { method: 'POST', body: form, credentials: 'same-origin', headers: workspaceHeader() });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? 'The files could not be attached');
      setFiles((x) => [...x, ...data.files]);
    } catch (e) { setErr((e as Error).message); touch(); } finally { attaching.current = false; setBusy(''); }
  };
  const drop = useFileDrop({ className: 'draft composer', label: 'Drop files to attach them', disabled: !!busy, onFiles: attach, onError: (m) => { if (m) setErr(m); } });
  const detach = async (id: string) => {
    setErr('');
    try { await api('DELETE', `${filesUrl()}/${id}`); setFiles((x) => x.filter((f) => f.id !== id)); touch(); } catch (e) { setErr((e as Error).message); }
  };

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
    setBusy('send'); setErr('');
    try {
      const form = new FormData();
      form.append('to', to); form.append('subject', subject); form.append('html', ed.current!.innerHTML);
      if (replyToId) form.append('replyToId', replyToId);
      form.append('draftId', saving.id.current); form.append('fileIds', files.map((f) => f.id).join(','));
      const res = await fetch(`/api/projects/${projectId}/mail`, { method: 'POST', body: form, credentials: 'same-origin', headers: workspaceHeader() });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? 'The email could not be sent');
      saving.remove();
      onSent(data);
    } catch (e) { setErr((e as Error).message); setBusy(''); }
  };

  const discard = () => {
    saving.remove();
    if (!toFixed) setTo('');
    setSubject(subjectStart); setFiles([]); setErr('');
    if (ed.current) ed.current.innerHTML = '';
    onDiscard?.();
  };

  return (
    <div {...drop} id="reply-box" onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); } }}>
      {toFixed ? <div className="row"><strong>Reply</strong><span className="muted">to {toFixed}</span></div>
        : <label className="f">To<input autoFocus value={to} onChange={(e) => { setTo(e.target.value); touch(); }} placeholder="name@example.com" /></label>}
      <label className="f">Subject<input value={subject} onChange={(e) => { setSubject(e.target.value); touch(); }} placeholder="Subject" /></label>
      <div className="editor-wrap">
        <div className="toolbar">
          {tb(<b>B</b>, 'Bold', () => document.execCommand('bold'))}
          {tb(<i>I</i>, 'Italic', () => document.execCommand('italic'))}
          {tb(<u>U</u>, 'Underline', () => document.execCommand('underline'))}
          {tb('• List', 'Bullet list', () => document.execCommand('insertUnorderedList'))}
          {tb('1. List', 'Numbered list', () => document.execCommand('insertOrderedList'))}
          {tb('Link', 'Add a link to the selected text', link)}
        </div>
        <div ref={ed} className="editor" contentEditable suppressContentEditableWarning onInput={touch} data-placeholder="Write your email" />
      </div>
      {files.length > 0 && (
        <div className="mail-files">
          {files.map((f) => <span key={f.id} className="mail-file">📎 {f.name}
            <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} disabled={!!busy} onClick={() => detach(f.id)}>×</button></span>)}
        </div>
      )}
      <input ref={input} type="file" multiple hidden onChange={(e) => { const add = Array.from(e.target.files ?? []); e.target.value = ''; attach(add); }} />
      {err && <div className="err">{err}</div>}
      <div className="row">
        <button className="btn" onClick={() => input.current?.click()} disabled={!!busy} title="Pick files, or drag them onto the email">{busy === 'upload' ? 'Attaching…' : 'Attach files'}</button>
        <button className="btn primary" onClick={send} disabled={!!busy} title="Ctrl+Enter">{busy === 'send' ? 'Sending…' : 'Send'}</button>
        {saving.status && <button className="btn danger" onClick={discard} disabled={!!busy}>Discard draft</button>}
        <DraftStatus status={saving.status} />
        <span className="muted">Your signature is added when it goes out.</span>
      </div>
    </div>
  );
}
