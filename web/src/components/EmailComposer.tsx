import { useEffect, useRef, useState, type ReactNode } from 'react';
import { loadVariables } from './VariableHelp';
import { api, get, type Draft, type Lead } from '../api';
import { thumbUrl, photoUrl } from './CarPhotos';

interface Upload { id: string; file_name: string; size_bytes: number }
interface TemplateRef { id: string; name: string }
/** One car's photos that can go on this email. "asked": the car the lead asked about. */
interface PhotoSet { car_id: string; label: string; available: boolean; asked: boolean; photo_ids: string[] }

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Plain text (AI drafts, templates) to editor HTML. */
export const textToHtml = (t: string) => esc(t.trim()).replace(/\r?\n/g, '<br>');

const SIZES = [{ v: '2', label: 'Small' }, { v: '3', label: 'Normal' }, { v: '4', label: 'Large' }, { v: '5', label: 'Larger' }, { v: '6', label: 'Huge' }];

/**
 * The email editor, the same on a lead and in the Send queue: subject, formatted text, insert a template at the cursor,
 * ask the AI to write or change it, the car photos a first email starts with (removable, or swapped for another
 * car's photos when the wrong car was picked), pictures from the computer
 * (paper clip), Send and Discard. The signature is not shown; the server adds it when sending.
 * Nothing is sent until the user clicks Send.
 */
export default function EmailComposer({ lead, draft, replyTo, sendLabel = 'Send', onSent, onDiscard, onDraft }: {
  lead: Lead;
  /** The AI draft being edited, or null for an email typed from scratch. */
  draft: Draft | null;
  /** The customer's email this answers (threads the reply). */
  replyTo: { id: string; subject: string } | null;
  sendLabel?: string;
  onSent: () => void;
  onDiscard?: () => void;
  /** The AI wrote a new version (a new draft). */
  onDraft?: (d: Draft) => void;
}) {
  const reSubject = replyTo ? (/^re:/i.test(replyTo.subject) ? replyTo.subject : `Re: ${replyTo.subject}`) : '';
  const [draftId, setDraftId] = useState<string | null>(draft?.status === 'ready' ? draft.id : null);
  const [subject, setSubject] = useState(draft?.subject || reSubject);
  const [photoIds, setPhotoIds] = useState<string[]>(draft?.photo_ids ?? []);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [showAttach, setShowAttach] = useState(false);
  const [photoSets, setPhotoSets] = useState<PhotoSet[]>([]);
  const [templates, setTemplates] = useState<TemplateRef[]>([]);
  const [known, setKnown] = useState<string[]>([]);
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState<'' | 'ai' | 'send' | 'upload' | 'tpl'>('');
  const [err, setErr] = useState('');
  const [text, setText] = useState(draft?.body ?? '');
  const ed = useRef<HTMLDivElement>(null);
  const range = useRef<Range | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (ed.current) ed.current.innerHTML = draft?.body ? textToHtml(draft.body) : '';
    document.execCommand('defaultParagraphSeparator', false, 'div');
  }, []);
  useEffect(() => {
    loadVariables().then((v) => setKnown(v.map((x) => x.name.toLowerCase())));
    get(`/api/projects/${lead.project_id}/templates`).then((r) => setTemplates(r.templates)).catch(() => {});
    get(`/api/leads/${lead.id}/drafts`).then((r) => {
      setPhotoSets(r.photo_sets ?? []);
      // a first email typed by hand starts with the car's photos too
      // (also an older first-email draft that was written before its car had photos)
      const firstEmail = !replyTo && (!draft || (draft.kind === 'first' && !draft.photo_ids?.length));
      if (firstEmail && r.first_photo_ids?.length) setPhotoIds((cur) => (cur.length ? cur : r.first_photo_ids));
    }).catch(() => {});
  }, [lead.id, lead.project_id]);

  // remember where the cursor is in the editor, so a template goes in there
  const keep = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && ed.current?.contains(sel.getRangeAt(0).commonAncestorContainer)) range.current = sel.getRangeAt(0).cloneRange();
    setText(ed.current?.innerText ?? '');
  };
  const restore = () => {
    ed.current?.focus();
    const sel = window.getSelection();
    if (!sel) return;
    sel.removeAllRanges();
    if (range.current) sel.addRange(range.current);
    else { const r = document.createRange(); r.selectNodeContents(ed.current!); r.collapse(false); sel.addRange(r); }
  };
  const cmd = (name: string, value?: string) => { restore(); document.execCommand(name, false, value); keep(); };
  const link = () => {
    const url = window.prompt('Link address (https://…)');
    if (url) cmd('createLink', /^(https?:|mailto:|tel:)/i.test(url) ? url : `https://${url}`);
  };
  const setHtml = (html: string) => { if (ed.current) ed.current.innerHTML = html; range.current = null; setText(ed.current?.innerText ?? ''); };

  const insertTemplate = async (id: string) => {
    if (!id) return;
    setBusy('tpl'); setErr('');
    try {
      const t = await api<{ subject: string; body: string }>('POST', `/api/leads/${lead.id}/fill-template`, { templateId: id });
      restore();
      document.execCommand('insertHTML', false, textToHtml(t.body));
      keep();
      if (!subject.trim()) setSubject(replyTo ? reSubject : t.subject);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };

  const askAi = async () => {
    setBusy('ai'); setErr('');
    try {
      const current = (ed.current?.innerText ?? '').trim();
      const r = await api<{ draft: Draft }>('POST', `/api/leads/${lead.id}/drafts`, {
        instructions: instructions.trim() || undefined,
        current: current ? { subject, body: current } : undefined,
        // keep the pictures on this email (and tell the AI which car they show)
        photoIds: draftId || current || photoIds.length ? photoIds : undefined,
      });
      if (r.draft.status !== 'ready') throw new Error(r.draft.error ?? 'The AI could not write a draft');
      setDraftId(r.draft.id);
      setSubject(r.draft.subject);
      setHtml(textToHtml(r.draft.body));
      setInstructions('');
      onDraft?.(r.draft);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy('upload'); setErr('');
    try {
      const form = new FormData();
      for (const f of Array.from(files)) form.append('file', f, f.name);
      const res = await fetch(`/api/leads/${lead.id}/uploads`, { method: 'POST', body: form, credentials: 'same-origin' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? 'Upload failed');
      setUploads((u) => [...u, ...data.uploads]);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); if (fileInput.current) fileInput.current.value = ''; }
  };

  const send = async () => {
    if (busy) return;
    const html = ed.current?.innerHTML ?? '';
    if (!subject.trim()) return setErr('Add a subject.');
    if (!(ed.current?.innerText ?? '').trim()) return setErr('Write a message before sending.');
    setBusy('send'); setErr('');
    try {
      const uploadIds = uploads.map((u) => u.id);
      if (draftId) await api('POST', `/api/drafts/${draftId}/send`, { subject, html, photoIds, uploadIds });
      else await api('POST', `/api/leads/${lead.id}/emails`, { subject, html, photoIds, uploadIds, replyToEmailId: replyTo?.id ?? null });
      onSent();
    } catch (e) { setErr((e as Error).message); setBusy(''); }
  };

  // Swap the car photos on this email for another car's (or none). Pictures from the computer stay.
  const pickCar = (carId: string) => {
    const ids = photoSets.find((x) => x.car_id === carId)?.photo_ids ?? [];
    setPhotoIds(ids);
    if (ids.length) setShowAttach(true);
    if (draftId) api('PATCH', `/api/drafts/${draftId}`, { photo_ids: ids }).catch(() => {});
  };
  const shownCar = photoSets.find((x) => photoIds.length > 0 && photoIds.every((id) => x.photo_ids.includes(id)))
    ?? photoSets.find((x) => photoIds.some((id) => x.photo_ids.includes(id)));

  const discard = async () => {
    if (draftId) await api('DELETE', `/api/drafts/${draftId}`).catch(() => {});
    setDraftId(null); setHtml(''); setPhotoIds([]); setUploads([]); setSubject(reSubject);
    onDiscard?.();
  };

  // Ctrl/Cmd+Enter sends
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const leftovers = [...new Set([...`${subject}\n${text}`.matchAll(/\[([^\]\n]{1,60})\]/g)]
    .map((m) => m[1].trim().toLowerCase().replace(/\s+/g, ' ')).filter((n) => known.includes(n)))];
  const tb = (label: ReactNode, title: string, run: () => void) => (
    <button type="button" className="tb" title={title} onMouseDown={(e) => { e.preventDefault(); run(); }}>{label}</button>
  );
  const hasText = !!text.trim();
  const uploadThumbs = uploads.map((u) => (
    <div key={u.id} className="photo" title={u.file_name}>
      <a href={`/api/uploads/${u.id}`} target="_blank" rel="noreferrer"><img src={`/api/uploads/${u.id}`} alt={u.file_name} /></a>
      <button className="photo-x" onClick={() => setUploads((x) => x.filter((y) => y.id !== u.id))} aria-label="Remove picture" title="Remove from this email">×</button>
    </div>
  ));

  return (
    <div className="composer">
      <label className="f">Subject<input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" /></label>
      <div className="editor-wrap">
        <div className="toolbar">
          {tb(<b>B</b>, 'Bold', () => cmd('bold'))}
          {tb(<i>I</i>, 'Italic', () => cmd('italic'))}
          {tb(<u>U</u>, 'Underline', () => cmd('underline'))}
          <select className="tb-select" title="Text size" defaultValue="" onChange={(e) => { if (e.target.value) cmd('fontSize', e.target.value); e.target.value = ''; }}>
            <option value="" disabled>Size</option>
            {SIZES.map((s) => <option key={s.v} value={s.v}>{s.label}</option>)}
          </select>
          <label className="tb tb-color" title="Text colour" onMouseDown={keep}>
            A<input type="color" defaultValue="#c0392b" onChange={(e) => cmd('foreColor', e.target.value)} />
          </label>
          {tb('• List', 'Bullet list', () => cmd('insertUnorderedList'))}
          {tb('1. List', 'Numbered list', () => cmd('insertOrderedList'))}
          {tb('Link', 'Add a link to the selected text', link)}
          {tb('Clear', 'Remove formatting from the selected text', () => cmd('removeFormat'))}
          <div className="grow" />
          <select className="tb-select" value="" disabled={busy === 'tpl' || !templates.length} title="Insert a template where the cursor is"
            onMouseDown={keep} onChange={(e) => insertTemplate(e.target.value)}>
            <option value="">{templates.length ? 'Insert template…' : 'No templates'}</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        <div ref={ed} className="editor" contentEditable suppressContentEditableWarning
          onKeyUp={keep} onMouseUp={keep} onInput={keep} onBlur={keep} data-placeholder="Write your email, or ask the AI below" />
      </div>
      {leftovers.length > 0 && <div className="err">Still has {leftovers.map((x) => `[${x}]`).join(', ')}. Fill it in or rewrite that part before sending.</div>}

      <div className="row ai-row">
        <input style={{ flex: 1, minWidth: 200 }} value={instructions} onChange={(e) => setInstructions(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); askAi(); } }}
          placeholder={hasText ? 'Tell the AI what to change, e.g. shorter, mention the trade-in' : 'Anything the AI should mention? (optional)'} />
        <button className="btn" onClick={askAi} disabled={!!busy}>{busy === 'ai' ? 'Writing…' : hasText ? 'Change with AI' : 'Write with AI'}</button>
      </div>

      {photoSets.length > 0 && (
        <div className="row car-pick">
          <label className="muted" htmlFor={`car-pick-${lead.id}`}>Car photos</label>
          <select id={`car-pick-${lead.id}`} value={shownCar?.car_id ?? ''} onChange={(e) => pickCar(e.target.value)} disabled={!!busy}
            title="Attach the photos of the car this customer asked about">
            <option value="">{photoIds.length && !shownCar ? 'Chosen photos' : 'No car photos'}</option>
            {photoSets.map((x) => (
              <option key={x.car_id} value={x.car_id}>
                {x.label} ({x.photo_ids.length} photo{x.photo_ids.length === 1 ? '' : 's'}){x.asked ? ' · asked about' : ''}{x.available ? '' : ' · not for sale'}
              </option>
            ))}
          </select>
          {shownCar && !shownCar.asked && photoSets.some((x) => x.asked) && <span className="err-inline">Not the car they asked about</span>}
        </div>
      )}
      {(photoIds.length > 0 || uploads.length > 0) && (
        <div className="attach">
          <button type="button" className="attach-chip" onClick={() => setShowAttach(!showAttach)} title={showAttach ? 'Hide' : 'See or remove pictures'}>
            <span className="attach-stack">
              {[...photoIds.map((id) => thumbUrl(id)), ...uploads.map((u) => `/api/uploads/${u.id}`)].slice(0, 3).map((src, k) => <img key={k} src={src} alt="" />)}
            </span>
            <span>📎 {photoIds.length + uploads.length} picture{photoIds.length + uploads.length === 1 ? '' : 's'} attached</span>
            <span className="muted">{showAttach ? 'Hide' : 'Show'}</span>
          </button>
          {showAttach && (
            <div className="photos">
              {photoIds.map((id) => (
                <div key={id} className="photo" title="Car photo">
                  <a href={photoUrl(id)} target="_blank" rel="noreferrer"><img src={thumbUrl(id)} alt="Car photo" /></a>
                  <button className="photo-x" onClick={() => setPhotoIds((x) => x.filter((y) => y !== id))} aria-label="Remove photo" title="Remove from this email">×</button>
                </div>
              ))}
              {uploadThumbs}
            </div>
          )}
        </div>
      )}
      <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => addFiles(e.target.files)} />

      {err && <div className="err">{err}</div>}
      <div className="row">
        <button className="btn clip" onClick={() => fileInput.current?.click()} disabled={!!busy} title="Attach pictures from your computer" aria-label="Attach pictures">
          {busy === 'upload' ? '…' : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>}
          {uploads.length > 0 && <span className="clip-n">{uploads.length}</span>}
        </button>
        <button className="btn primary" onClick={send} disabled={!!busy} title="Ctrl+Enter">{busy === 'send' ? 'Sending…' : sendLabel}</button>
        {(draftId || hasText) && <button className="btn danger" onClick={discard} disabled={!!busy}>{draftId ? 'Discard draft' : 'Clear'}</button>}
      </div>
    </div>
  );
}
