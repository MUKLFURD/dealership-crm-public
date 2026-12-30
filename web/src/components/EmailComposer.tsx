import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { loadVariables } from './VariableHelp';
import { workspaceHeader, api, get, type Draft, type Lead, type SavedDraft } from '../api';
import { clearAiJob, jobFor, keepEmail, markSeen, startAiJob, useAiJobs, type EditorEmail, type Upload } from '../lib/aiJobs';
import { useDraftSaving } from '../lib/savedDrafts';
import { useFileDrop } from '../lib/fileDrop';
import SavedDraftGate, { DraftStatus } from './SavedDraftGate';
import { thumbUrl, photoUrl } from './CarPhotos';

interface TemplateRef { id: string; name: string }
/** One car's photos that can go on this email. "asked": the car the lead asked about. */
interface PhotoSet { car_id: string; label: string; available: boolean; asked: boolean; photo_ids: string[] }

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Plain text (templates) to editor HTML. */
export const textToHtml = (t: string) => esc(t.trim()).replace(/\r?\n/g, '<br>');

const SIZES = [{ v: '2', label: 'Small' }, { v: '3', label: 'Normal' }, { v: '4', label: 'Large' }, { v: '5', label: 'Larger' }, { v: '6', label: 'Huge' }];

/**
 * The email editor, the same on a lead and on the Mail page: subject, formatted text, insert a template at the cursor,
 * ask the AI to write or change it, the car photos a first email starts with (removable, or swapped for another
 * car's photos when the wrong car was picked), pictures from the computer
 * (paper clip, or dragged onto the email), Send and Discard. The signature is not shown; the server adds it when sending.
 * The AI goes on when the user leaves this email; opening it again shows its version (lib/aiJobs.ts).
 * What the user writes is saved as they type (Mail > Drafts) and is here again when they come back.
 * Nothing is sent until the user clicks Send.
 */
export default function EmailComposer(p: ComposerProps) {
  // a cancelled scheduled email takes the place of a saved draft
  return <SavedDraftGate projectId={p.lead.project_id} match={(d) => d.lead_id === p.lead.id} skip={!!p.initial}>{(saved) => <Editor {...p} saved={saved} />}</SavedDraftGate>;
}

interface ComposerProps {
  lead: Lead;
  /** The AI draft being edited, or null for an email typed from scratch. */
  draft: Draft | null;
  /** The customer's email this answers (threads the reply). */
  replyTo: { id: string; subject: string } | null;
  sendLabel?: string;
  /** A reply in a conversation keeps the conversation's subject ("Re: ..."); it cannot be changed. */
  lockSubject?: boolean;
  /** Start with this email (a cancelled scheduled email coming back for editing). */
  initial?: { subject: string; html: string };
  /** Shows "Schedule send" next to Send. */
  onScheduled?: () => void;
  onSent: () => void;
  onDiscard?: () => void;
  /** The AI wrote a new version (a new draft). */
  onDraft?: (d: Draft) => void;
}

function Editor({ lead, draft, replyTo, sendLabel = 'Send', lockSubject = false, initial, saved, onSent, onDiscard, onDraft, onScheduled }: ComposerProps & { saved: SavedDraft | null }) {
  const reSubject = replyTo ? (/^re:/i.test(replyTo.subject) ? replyTo.subject : `Re: ${replyTo.subject}`) : '';
  const jobs = useAiJobs();
  // an AI change to this email that was started before the user went to another one
  const [start] = useState(() => (initial ? null : jobFor(jobs, lead.id, replyTo?.id ?? null, draft)));
  /** The AI change this editor shows. */
  const jobId = useRef<number | null>(start?.id ?? null);
  const [draftId, setDraftId] = useState<string | null>(start ? start.email.draftId
    // the AI draft it was started from may be used up or replaced by now
    : saved && saved.ai_draft_id !== draft?.id ? null : draft?.status === 'ready' ? draft.id : null);
  const locked = lockSubject && !!replyTo;
  const [subjectState, setSubjectState] = useState(start?.email.subject ?? (initial?.subject || saved?.subject || draft?.subject || reSubject));
  const subject = locked ? reSubject : subjectState;
  const setSubject = (v: string) => { if (!locked) setSubjectState(v); };
  const [schedOpen, setSchedOpen] = useState(false);
  const [schedAt, setSchedAt] = useState('');
  const [photoIds, setPhotoIds] = useState<string[]>(start?.email.photoIds ?? saved?.photo_ids ?? draft?.photo_ids ?? []);
  const [uploads, setUploads] = useState<Upload[]>(start?.email.uploads ?? saved?.uploads ?? []);
  const [showAttach, setShowAttach] = useState(false);
  const [photoSets, setPhotoSets] = useState<PhotoSet[]>([]);
  const [templates, setTemplates] = useState<TemplateRef[]>([]);
  const [known, setKnown] = useState<string[]>([]);
  const [instructions, setInstructions] = useState(start?.email.instructions ?? '');
  const [busy, setBusy] = useState<'' | 'ai' | 'send' | 'upload' | 'tpl' | 'schedule'>(start?.status === 'writing' ? 'ai' : '');
  const [err, setErr] = useState(start?.error ?? '');
  const [text, setText] = useState(draft?.body ?? '');
  const ed = useRef<HTMLDivElement>(null);
  const range = useRef<Range | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // keeps what the user writes (an AI draft nobody changed is not theirs, and is on the lead already)
  const saving = useDraftSaving(lead.project_id, start?.saved.id ?? saved?.id ?? null, !!saved, () => {
    if (!(ed.current?.innerText ?? '').trim() && !uploads.length) return null;
    return { leadId: lead.id, aiDraftId: draftId, subject, html: ed.current?.innerHTML ?? '', photoIds, uploads };
  });
  const { touch } = saving;

  useEffect(() => {
    if (ed.current) ed.current.innerHTML = initial?.html ?? start?.email.html ?? saved?.html ?? draft?.body_html ?? '';
    if (initial || start || saved || draft) setText(ed.current?.innerText ?? '');
    if (initial) touch(); // it is no longer scheduled: keep it
    document.execCommand('defaultParagraphSeparator', false, 'div');
  }, []);
  useEffect(() => {
    loadVariables().then((v) => setKnown(v.map((x) => x.name.toLowerCase())));
    get(`/api/projects/${lead.project_id}/templates`).then((r) => setTemplates(r.templates)).catch(() => {});
    get(`/api/leads/${lead.id}/drafts`).then((r) => {
      setPhotoSets(r.photo_sets ?? []);
      // a first email typed by hand starts with the car's photos too
      // (also an older first-email draft that was written before its car had photos)
      const firstEmail = !replyTo && !start && !saved && (!draft || (draft.kind === 'first' && !draft.photo_ids?.length));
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

  const askAi = () => {
    if (busy) return;
    setBusy('ai'); setErr('');
    const html = ed.current?.innerHTML ?? '';
    const current = (ed.current?.innerText ?? '').trim();
    jobId.current = startAiJob(lead.id, replyTo?.id ?? null, { subject, html, photoIds, uploads, draftId, instructions }, {
      instructions: instructions.trim() || undefined,
      current: current ? { subject, body: current, html } : undefined,
      // keep the pictures on this email (and tell the AI which car they show)
      photoIds: draftId || current || photoIds.length ? photoIds : undefined,
    }, { projectId: lead.project_id, id: saving.id.current }).id;
  };
  const job = jobs.get(lead.id);
  useEffect(() => {
    if (!job || job.id !== jobId.current || job.status === 'writing') return;
    markSeen(job);
    if (busy !== 'ai') return; // already shown
    setBusy('');
    if (job.status === 'failed') return setErr(job.error);
    setDraftId(job.email.draftId);
    setSubject(job.email.subject);
    setHtml(job.email.html);
    setInstructions('');
    onDraft?.(job.draft!);
  }, [job, busy]);
  // leaving this email: what was typed and attached stays with the AI change, so it is there on return
  const leave = useRef(() => {});
  leave.current = () => {
    // a result that is not in the editor yet must not be replaced by the older text
    if (!job || job.id !== jobId.current || !ed.current || (busy === 'ai' && job.status !== 'writing')) return;
    const email: EditorEmail = { subject, html: ed.current.innerHTML, photoIds, uploads, draftId, instructions };
    keepEmail(job, email);
  };
  useLayoutEffect(() => () => leave.current(), []);
  // the AI's reply to a new email came in while the empty editor was open
  useEffect(() => {
    if (draft?.status !== 'ready' || draft.id === draftId || jobId.current !== null || initial || busy || (ed.current?.innerText ?? '').trim()) return;
    setDraftId(draft.id); setSubject(draft.subject); setHtml(draft.body_html); setPhotoIds(draft.photo_ids);
  }, [draft?.id]);

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    setBusy('upload'); setErr('');
    try {
      const form = new FormData();
      for (const f of files) form.append('file', f, f.name);
      const res = await fetch(`/api/leads/${lead.id}/uploads`, { method: 'POST', body: form, credentials: 'same-origin', headers: workspaceHeader() });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? 'Upload failed');
      setUploads((u) => [...u, ...data.uploads]); touch();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); if (fileInput.current) fileInput.current.value = ''; }
  };

  const drop = useFileDrop({ className: 'composer', label: 'Drop pictures to attach them', accept: 'image/*', disabled: !!busy, onFiles: addFiles, onError: setErr });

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
      clearAiJob(lead.id); saving.remove();
      onSent();
    } catch (e) { setErr((e as Error).message); setBusy(''); }
  };

  /** Sends by itself at this time (the server checks every minute). */
  const schedule = async (at: Date) => {
    if (busy) return;
    const html = ed.current?.innerHTML ?? '';
    if (!subject.trim()) return setErr('Add a subject.');
    if (!(ed.current?.innerText ?? '').trim()) return setErr('Write a message before scheduling it.');
    if (Number.isNaN(at.getTime()) || at.getTime() < Date.now()) return setErr('Pick a time in the future.');
    setBusy('schedule'); setErr(''); setSchedOpen(false);
    try {
      await api('POST', `/api/leads/${lead.id}/scheduled`, { subject, html, photoIds, uploadIds: uploads.map((u) => u.id),
        replyToEmailId: replyTo?.id ?? null, draftId, sendAt: at.toISOString() });
      clearAiJob(lead.id); saving.remove();
      onScheduled?.();
    } catch (e) { setErr((e as Error).message); setBusy(''); }
  };
  const presets = schedulePresets(new Date());

  // Swap the car photos on this email for another car's (or none). Pictures from the computer stay.
  const pickCar = (carId: string) => {
    const ids = photoSets.find((x) => x.car_id === carId)?.photo_ids ?? [];
    setPhotoIds(ids); touch();
    if (ids.length) setShowAttach(true);
    if (draftId) api('PATCH', `/api/drafts/${draftId}`, { photo_ids: ids }).catch(() => {});
  };
  const shownCar = photoSets.find((x) => photoIds.length > 0 && photoIds.every((id) => x.photo_ids.includes(id)))
    ?? photoSets.find((x) => photoIds.some((id) => x.photo_ids.includes(id)));

  const discard = async () => {
    if (draftId) await api('DELETE', `/api/drafts/${draftId}`).catch(() => {});
    clearAiJob(lead.id); saving.remove(); jobId.current = null;
    setDraftId(null); setHtml(''); setPhotoIds([]); setUploads([]); setSubjectState(reSubject);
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
      <button className="photo-x" onClick={() => { setUploads((x) => x.filter((y) => y.id !== u.id)); touch(); }} aria-label="Remove picture" title="Remove from this email">×</button>
    </div>
  ));

  return (
    <div {...drop}>
      {locked
        ? <div className="subject-locked" title="Replies keep the conversation's subject"><span className="muted">Subject</span> {subject}</div>
        : <label className="f">Subject<input value={subject} onChange={(e) => { setSubject(e.target.value); touch(); }} placeholder="Subject" /></label>}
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
          onKeyUp={keep} onMouseUp={keep} onInput={() => { keep(); touch(); }} onBlur={keep} data-placeholder="Write your email, or ask the AI below" />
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
                  <button className="photo-x" onClick={() => { setPhotoIds((x) => x.filter((y) => y !== id)); touch(); }} aria-label="Remove photo" title="Remove from this email">×</button>
                </div>
              ))}
              {uploadThumbs}
            </div>
          )}
        </div>
      )}
      <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => addFiles([...(e.target.files ?? [])])} />

      {err && <div className="err">{err}</div>}
      <div className="row">
        <button className="btn clip" onClick={() => fileInput.current?.click()} disabled={!!busy} title="Attach pictures from your computer, or drag them onto the email" aria-label="Attach pictures">
          {busy === 'upload' ? '…' : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>}
          {uploads.length > 0 && <span className="clip-n">{uploads.length}</span>}
        </button>
        {onScheduled ? (
          <div className="sched-pop">
            <div className="split">
              <button className="btn primary" onClick={send} disabled={!!busy} title="Ctrl+Enter">{busy === 'send' ? 'Sending…' : busy === 'schedule' ? 'Scheduling…' : sendLabel}</button>
              <button className="btn primary caret" onClick={() => setSchedOpen(!schedOpen)} disabled={!!busy} title="Schedule send" aria-label="Schedule send" aria-expanded={schedOpen}>▾</button>
            </div>
            {schedOpen && (
              <div className="sched-menu" role="menu">
                <div className="muted" style={{ padding: '6px 10px' }}>Schedule send</div>
                {presets.map((p) => (
                  <button key={p.label} className="it" role="menuitem" onClick={() => schedule(p.at)}>{p.label}<span>{fmtWhen(p.at)}</span></button>
                ))}
                <div className="sched-custom">
                  <input type="datetime-local" value={schedAt} onChange={(e) => setSchedAt(e.target.value)} aria-label="Pick date and time" />
                  <button className="btn small primary" disabled={!schedAt} onClick={() => schedule(new Date(schedAt))}>Schedule</button>
                </div>
              </div>
            )}
          </div>
        ) : <button className="btn primary" onClick={send} disabled={!!busy} title="Ctrl+Enter">{busy === 'send' ? 'Sending…' : sendLabel}</button>}
        {(draftId || hasText) && <button className="btn danger" onClick={discard} disabled={!!busy}>{draftId || saving.status ? 'Discard draft' : 'Clear'}</button>}
        <DraftStatus status={saving.status} />
      </div>
    </div>
  );
}

/** "Tue, Dec 22, 9:00 AM" */
export const fmtWhen = (d: Date) => d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Quick times for Schedule send, in the user's own time: tomorrow 9 AM and 1 PM, and next Monday 9 AM. */
export function schedulePresets(now: Date): { label: string; at: Date }[] {
  const at = (days: number, h: number) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d; };
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  const out = [{ label: 'Tomorrow morning', at: at(1, 9) }, { label: 'Tomorrow afternoon', at: at(1, 13) }];
  if (toMonday > 1) out.push({ label: 'Monday morning', at: at(toMonday, 9) });
  return out;
}
