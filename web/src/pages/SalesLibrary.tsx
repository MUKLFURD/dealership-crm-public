import { useEffect, useState } from 'react';
import { api, get, workspaceHeader } from '../api';
import { useFileDrop } from '../lib/fileDrop';

interface Guide {
  id: string; title: string; about: string; notes: string; active: boolean; builtin: boolean; edited: boolean;
  status: 'reading' | 'ready' | 'failed'; error: string | null; parts: number; parts_done: number;
}
const BOOKS = '.pdf,.epub,.docx,.txt,.md';
const MAX_BYTES = 50 * 1024 * 1024;

/** Admin tab: the sales methods and books the AI uses when it writes emails. */
export default function SalesLibrary() {
  const [guides, setGuides] = useState<Guide[] | null>(null);
  const [open, setOpen] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => get('/api/sales-library').then((r) => setGuides(r.guides)).catch((e) => setErr((e as Error).message));
  useEffect(() => { load(); }, []);
  const reading = !!guides?.some((g) => g.status === 'reading');
  useEffect(() => { if (!reading) return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [reading]);
  const drop = useFileDrop({ className: 'card sl', label: 'Drop books to add them', accept: BOOKS, disabled: !!busy, onFiles: (f) => upload(f), onError: (m) => { if (m) setErr(m); } });
  if (!guides) return err ? <div className="err">{err}</div> : null;

  const run = async (what: string, f: () => Promise<{ guides: Guide[] }>, done = '') => {
    setErr(''); setMsg(''); setBusy(what);
    try { setGuides((await f()).guides); setMsg(done); return true; } catch (e) { setErr((e as Error).message); load(); return false; } finally { setBusy(''); }
  };
  const upload = async (files: File[]) => {
    for (const file of files) {
      const ok = await run(`Uploading ${file.name}...`, async () => {
        if (file.size > MAX_BYTES) throw new Error(`${file.name} is bigger than 50 MB`);
        const f = new FormData();
        f.append('file', file, file.name);
        const r = await fetch('/api/sales-library/books', { method: 'POST', body: f, headers: workspaceHeader() });
        const data = await r.json().catch(() => null);
        if (!r.ok) throw new Error(data?.error ?? 'The upload did not work');
        return data;
      });
      if (!ok) break;
    }
  };
  const current = guides.find((g) => g.id === open);
  const unsaved = !!current && text !== current.notes;
  const show = (g: Guide) => {
    if (unsaved && !confirm('Your changes to the open guide are not saved. Leave them?')) return;
    setErr(''); setMsg('');
    setOpen(open === g.id ? '' : g.id); setText(g.notes);
  };
  const save = async (g: Guide, notes: string) => {
    if (await run('Saving...', async () => {
      const r = await api('PATCH', `/api/sales-library/${g.id}`, { notes });
      setText(r.guides.find((x: Guide) => x.id === g.id)?.notes ?? '');
      return r;
    })) setMsg('Saved');
  };
  const state = (g: Guide) => g.status === 'reading' ? (g.parts ? `The AI is reading it: ${g.parts_done} of ${g.parts} parts done` : 'Waiting for the AI to read it')
    : g.status === 'failed' ? g.error : g.builtin ? g.about + (g.edited ? ' Changed by you.' : '') : 'Your book';

  return (
    <div {...drop}>
      <div><h2>Sales library</h2>
        <div className="muted">The AI uses the guides that are on in every email it writes in this workspace. It picks what fits each customer. Your instructions and each project's email guide always win.</div></div>
      <div className="sl-list">{guides.map((g) => (
        <div key={g.id}>
          <div className="sl-row">
            <input type="checkbox" aria-label={`Use ${g.title}`} checked={g.active} disabled={!!busy}
              onChange={(e) => { const active = e.target.checked; run('Saving...', () => api('PATCH', `/api/sales-library/${g.id}`, { active })); }} />
            <div className="sl-name"><b>{g.title}</b><div className={g.status === 'failed' ? 'err' : 'muted'}>{state(g)}</div></div>
            {g.status === 'ready' && <button className="btn small" aria-expanded={open === g.id} onClick={() => show(g)}>{open === g.id ? 'Close' : 'Read or edit'}</button>}
            {g.status === 'failed' && <button className="btn small" disabled={!!busy} onClick={() => run('Starting...', () => api('POST', `/api/sales-library/${g.id}/read`))}>Try again</button>}
            {!g.builtin && <button className="btn small danger" disabled={!!busy} onClick={() => { if (confirm(`Remove "${g.title}" from the library?`)) run('Removing...', () => api('DELETE', `/api/sales-library/${g.id}`)); }}>Remove</button>}
          </div>
          {open === g.id && g.status === 'ready' && (
            <div className="sl-edit">
              <label className="f">What the AI learns from it<textarea rows={18} maxLength={12000} value={text} onChange={(e) => setText(e.target.value)} /></label>
              <div className="row"><button className="btn primary" disabled={!unsaved || !!busy} onClick={() => save(g, text)}>Save</button>
                {g.edited && <button className="btn" disabled={!!busy} onClick={() => { if (confirm('Put back the original text? Your changes to this guide are lost.')) save(g, ''); }}>Back to the original</button>}
                {unsaved && <span className="muted">Not saved yet</span>}</div>
            </div>
          )}
        </div>
      ))}</div>
      <div className="row">
        <label className="btn with-icon" aria-disabled={!!busy}>Upload a book<input type="file" hidden multiple accept={BOOKS} disabled={!!busy}
          onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) upload(f); }} /></label>
        {busy && <span className="muted">{busy}</span>}{err && <span className="err">{err}</span>}{msg && <span className="ok">{msg}</span>}
      </div>
      <div className="muted">PDF, EPUB, Word or text, up to 50 MB. You can also drag books here. The AI reads the whole book once with your AI key and writes a short guide from it, which you can edit here. The book itself is not kept.</div>
    </div>
  );
}
