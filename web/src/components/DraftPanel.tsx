import { useCallback, useEffect, useState } from 'react';
import { loadVariables } from './VariableHelp';
import { api, get, type Draft, type Lead } from '../api';
import { thumbUrl, photoUrl, type Photo } from './CarPhotos';

interface CarRef { id: string; year: number | null; make: string; model: string; trim: string }
const carName = (c?: CarRef) => (c ? [c.year, c.make, c.model, c.trim].filter(Boolean).join(' ') : 'Car');

/** Photos going with the email: remove with ×, add from any car in the project. */
function PhotoPicker({ projectId, selected, onChange }: { projectId: string; selected: string[]; onChange: (ids: string[]) => void }) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [cars, setCars] = useState<CarRef[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    get(`/api/projects/${projectId}/car-photos`).then((r) => setPhotos(r.photos));
    get(`/api/projects/${projectId}/cars`).then((r) => setCars(r.cars));
  }, [projectId]);
  const chosen = selected.map((id) => photos.find((p) => p.id === id)).filter(Boolean) as Photo[];
  const mb = chosen.reduce((n, p) => n + p.size_bytes, 0) / 1048576;
  const byCar = cars.map((c) => ({ car: c, photos: photos.filter((p) => p.car_id === c.id) })).filter((x) => x.photos.length);
  if (!photos.length && !chosen.length) return null;
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="row">
        <span className="muted">{chosen.length ? `${chosen.length} photo${chosen.length > 1 ? 's' : ''} attached (${mb.toFixed(1)} MB of 10 MB)` : 'No photos attached'}</span>
        <button className="btn small" onClick={() => setOpen(!open)}>{open ? 'Done' : 'Add photos'}</button>
      </div>
      {chosen.length > 0 && (
        <div className="photos">
          {chosen.map((p) => (
            <div key={p.id} className="photo">
              <a href={photoUrl(p.id)} target="_blank" rel="noreferrer"><img src={thumbUrl(p.id)} alt={p.file_name} /></a>
              <button className="photo-x" onClick={() => toggle(p.id)} aria-label="Remove photo" title="Remove from this email">×</button>
            </div>
          ))}
        </div>
      )}
      {open && byCar.map(({ car, photos: ps }) => (
        <div key={car.id}>
          <div className="row" style={{ marginBottom: 6 }}>
            <strong style={{ fontSize: 13 }}>{carName(car)}</strong>
            <button className="btn small" onClick={() => onChange([...selected, ...ps.map((p) => p.id).filter((id) => !selected.includes(id))])}>Add all</button>
          </div>
          <div className="photos">
            {ps.map((p) => (
              <div key={p.id} className={`photo${selected.includes(p.id) ? '' : ' off'}`}>
                <img src={thumbUrl(p.id)} alt={p.file_name} loading="lazy" />
                <button className="photo-pick" onClick={() => toggle(p.id)} aria-label={selected.includes(p.id) ? 'Remove photo' : 'Add photo'} />
                {selected.includes(p.id) && <span className="check">✓</span>}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** The email box on a lead: the AI draft (or a blank email), editable, sent only when the user clicks Send. */
export default function DraftPanel({ lead, onSent }: { lead: Lead; onSent: () => void }) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [signature, setSignature] = useState('');
  const [known, setKnown] = useState<string[]>([]);
  useEffect(() => { loadVariables().then((v) => setKnown(v.map((x) => x.name.toLowerCase()))); }, []);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [instructions, setInstructions] = useState('');
  const [manual, setManual] = useState(false);
  const [busy, setBusy] = useState<'' | 'ai' | 'send' | 'save'>('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [photoIds, setPhotoIds] = useState<string[]>([]);
  const [showPrompt, setShowPrompt] = useState(false);

  const draft = drafts.find((d) => d.status === 'ready' || d.status === 'generating' || d.status === 'failed') ?? null;

  const load = useCallback(async () => {
    const r = await get<{ drafts: Draft[]; signature: string; signature_html: string }>(`/api/leads/${lead.id}/drafts`);
    setDrafts(r.drafts);
    setSignature(r.signature_html || r.signature);
    const d = r.drafts.find((x) => x.status === 'ready');
    if (d) { setSubject(d.subject); setBody(d.body); setPhotoIds(d.photo_ids ?? []); }
  }, [lead.id]);
  useEffect(() => { load().catch((e) => setError(e.message)); }, [load]);

  // While the AI is writing in the background, check again every few seconds.
  useEffect(() => {
    if (draft?.status !== 'generating') return;
    const t = setInterval(() => load(), 3000);
    return () => clearInterval(t);
  }, [draft?.status, load]);

  if (!lead.email) return <div className="card muted">This lead has no email address. Add one on the Overview to email them.</div>;

  const askAi = async () => {
    setBusy('ai'); setError(''); setNote('');
    try {
      const r = await api<{ draft: Draft }>('POST', `/api/leads/${lead.id}/drafts`, { instructions: instructions || undefined });
      setManual(false);
      setInstructions('');
      if (r.draft.status === 'failed') setError(r.draft.error ?? 'The AI could not write a draft');
      await load();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  };

  const save = async () => {
    if (!draft) return;
    setBusy('save'); setError('');
    try { await api('PATCH', `/api/drafts/${draft.id}`, { subject, body }); setNote('Saved'); await load(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  };

  const send = async () => {
    setBusy('send'); setError(''); setNote('');
    try {
      if (manual || !draft) {
        await api('POST', `/api/leads/${lead.id}/emails`, { subject, text: body.trim(), photoIds }); // the server adds the signature
      } else {
        await api('POST', `/api/drafts/${draft.id}/send`, { subject, body });
      }
      setManual(false); setSubject(''); setBody(''); setPhotoIds([]);
      setNote('Sent');
      await load();
      onSent();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  };

  const discard = async () => {
    if (draft) await api('DELETE', `/api/drafts/${draft.id}`);
    setManual(false); setSubject(''); setBody('');
    await load();
  };

  const editing = manual || draft?.status === 'ready';
  const leftovers = [...new Set([...`${subject}\n${body}`.matchAll(/\[([^\]\n]{1,60})\]/g)].map((m) => m[1].trim().toLowerCase().replace(/\s+/g, ' ')).filter((n) => known.includes(n)))];

  return (
    <div className="draft">
      <div className="row">
        {manual ? <strong>New email</strong> : draft ? (
          <span className="badge-ai">AI draft · {draft.kind === 'first' ? 'first email' : 'reply'}{draft.edited ? ' · edited' : ''}</span>
        ) : <strong>Email {lead.first_name || 'this lead'}</strong>}
        <span className="muted">to {lead.email}</span>
      </div>

      {draft?.status === 'generating' && <div className="muted">The AI is writing a draft…</div>}
      {draft?.status === 'failed' && !manual && <div className="err">The AI could not write a draft: {draft.error}</div>}

      {editing ? (
        <>
          <input placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <textarea rows={10} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write your email" />
          {leftovers.length > 0 && <div className="err">Still has {leftovers.map((x) => `[${x}]`).join(', ')}. Fill it in or rewrite that part before sending.</div>}
          <PhotoPicker projectId={lead.project_id} selected={photoIds} onChange={async (ids) => {
            setPhotoIds(ids);
            if (!manual && draft) await api('PATCH', `/api/drafts/${draft.id}`, { photo_ids: ids }).catch((e) => setError(e.message));
          }} />
          {signature.trim()
            ? <div className="sig" dangerouslySetInnerHTML={{ __html: signature }} />
            : <div className="muted">No signature yet. Add one in the project settings.</div>}
          <div className="row">
            <button className="btn primary" onClick={send} disabled={!!busy || !subject.trim() || !body.trim()}>{busy === 'send' ? 'Sending…' : 'Send'}</button>
            {!manual && <button className="btn" onClick={save} disabled={!!busy}>Save edits</button>}
            <button className="btn danger" onClick={discard} disabled={!!busy}>Discard</button>
          </div>
        </>
      ) : draft?.status !== 'generating' && (
        <div className="row">
          <button className="btn" onClick={() => { setManual(true); setSubject(''); setBody(''); setPhotoIds([]); }}>Write it myself</button>
        </div>
      )}

      {!manual && draft?.status !== 'generating' && (
        <div className="row">
          <input style={{ flex: 1, minWidth: 200 }} placeholder={draft ? 'Tell the AI what to change (optional)' : 'Anything the AI should mention? (optional)'}
            value={instructions} onChange={(e) => setInstructions(e.target.value)} />
          <button className="btn" onClick={askAi} disabled={!!busy}>{busy === 'ai' ? 'Writing…' : draft ? 'Redo with AI' : 'Write with AI'}</button>
        </div>
      )}
      {!manual && draft?.prompt && (
        <div>
          <button className="link" onClick={() => setShowPrompt(!showPrompt)}>{showPrompt ? '▾' : '▸'} What the AI saw</button>
          {showPrompt && <pre className="prompt-view">{draft.prompt}</pre>}
        </div>
      )}
      {error && <div className="err">{error}</div>}
      {note && <div className="ok">{note}</div>}
    </div>
  );
}
