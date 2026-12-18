import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fullName, get, when, type Draft, type Lead, type LeadEvent } from '../api';
import { useSession } from '../session';
import { areaInfo, timeIn } from '../lib/areaCodes';
import { useServerNow } from '../components/ClockStrip';

interface Row { draft: Draft & { lead_id: string; project_id: string }; lead: Lead }

/** Every ready AI draft in one place: read it, fix it if needed, Send & next. Nothing is sent without a click. */
export default function SendQueue() {
  const { projects, user } = useSession();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [mine, setMine] = useState(user.role !== 'admin');
  const [i, setI] = useState(0);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [sig, setSig] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sentCount, setSentCount] = useState(0);
  const now = useServerNow();
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(() => {
    get<{ queue: Row[] }>(`/api/drafts/queue${mine ? '?mine=1' : ''}`).then((r) => { setRows(r.queue); setI(0); }, (e) => setErr(e.message));
  }, [mine]);
  useEffect(() => { load(); }, [load]);

  const cur = rows?.[i];
  // load the current lead's signature and latest message
  useEffect(() => {
    if (!cur) return;
    setSubject(cur.draft.subject); setBody(cur.draft.body); setErr(''); setSig(''); setMessage('');
    get(`/api/leads/${cur.lead.id}/drafts`).then((r) => setSig(r.signature_html ?? '')).catch(() => {});
    get(`/api/leads/${cur.lead.id}`).then((r) => {
      const m = [...(r.timeline as LeadEvent[])].reverse().find((e) => e.kind === 'inquiry' && String(e.body.message ?? '').trim());
      setMessage(m ? String(m.body.message) : '');
    }).catch(() => {});
  }, [cur?.draft.id]);

  const drop = () => { setRows((r) => { const n = r!.filter((_, k) => k !== i); setI((x) => Math.min(x, Math.max(0, n.length - 1))); return n; }); };
  const send = async () => {
    if (!cur || busy) return;
    if (!subject.trim() || !body.trim()) return setErr('Subject and message are required.');
    setBusy(true); setErr('');
    try { await api('POST', `/api/drafts/${cur.draft.id}/send`, { subject, body }); setSentCount((c) => c + 1); drop(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const discard = async () => {
    if (!cur || busy) return;
    setBusy(true); setErr('');
    try { await api('DELETE', `/api/drafts/${cur.draft.id}`); drop(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const skip = () => { if (rows && rows.length) setI((x) => (x + 1) % rows.length); };

  // Ctrl/Cmd+Enter sends
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const project = (id: string) => projects.find((p) => p.id === id)?.name ?? '';
  const area = cur ? areaInfo(cur.lead.phone) : null;

  return (
    <>
      <div className="head"><h1>Send queue</h1>
        <span className="muted">{rows ? `${rows.length} draft${rows.length === 1 ? '' : 's'} ready` : ''}{sentCount ? ` · ${sentCount} sent` : ''}</span>
        <div className="grow" />
        <label className="row muted"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} style={{ height: 'auto' }} /> Only my leads</label>
      </div>
      {rows && rows.length === 0 ? (
        <div className="card empty">All caught up. New AI drafts show up here as leads come in.</div>
      ) : cur && (
        <div className="queue">
          <div className="card queue-list">
            {rows!.map((r, k) => (
              <button key={r.draft.id} className={`queue-item${k === i ? ' on' : ''}`} onClick={() => setI(k)}>
                <div style={{ fontWeight: 600 }}>{fullName(r.lead)}</div>
                <div className="muted" style={{ fontSize: 12 }}>{r.lead.vehicle_interest || r.draft.subject}</div>
                <div className="muted" style={{ fontSize: 11 }}>{r.draft.kind === 'reply' ? 'Reply' : 'First email'} · {when(r.draft.created_at)}</div>
              </button>
            ))}
          </div>
          <div className="card queue-main">
            <div className="row">
              <div>
                <h2 style={{ margin: 0 }}>{fullName(cur.lead)} <span className="muted" style={{ fontWeight: 400, fontSize: 14 }}>{cur.lead.email}</span></h2>
                <div className="muted" style={{ fontSize: 13 }}>
                  {[project(cur.lead.project_id), cur.lead.vehicle_interest, area && `${area.stateName} | ${timeIn(area.timeZone, now)}`].filter(Boolean).join(' · ')}
                </div>
              </div>
              <div className="grow" />
              <span className="muted">{i + 1} of {rows!.length}</span>
              <Link className="btn small" to={`/leads/${cur.lead.id}`}>Open lead</Link>
            </div>
            {message && <div className="queue-msg"><div className="muted" style={{ fontSize: 12, marginBottom: 2 }}>They wrote</div>{message}</div>}
            <label className="f">Subject<input value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
            <label className="f">Message<textarea ref={bodyRef} rows={14} value={body} onChange={(e) => setBody(e.target.value)} /></label>
            {sig && <div><div className="muted" style={{ fontSize: 12 }}>Signature</div><div className="sig-preview" dangerouslySetInnerHTML={{ __html: sig }} /></div>}
            {cur.draft.photo_ids?.length > 0 && <div className="muted">{cur.draft.photo_ids.length} car photo{cur.draft.photo_ids.length === 1 ? '' : 's'} attached</div>}
            {err && <div className="err">{err}</div>}
            <div className="row">
              <button className="btn primary" onClick={send} disabled={busy}>{busy ? 'Sending…' : 'Send & next'}</button>
              <button className="btn" onClick={skip} disabled={busy || rows!.length < 2}>Skip</button>
              <div className="grow" />
              <span className="muted" style={{ fontSize: 12 }}>Ctrl+Enter sends</span>
              <button className="btn danger" onClick={discard} disabled={busy}>Discard draft</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
