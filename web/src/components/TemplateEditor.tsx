import { useEffect, useState } from 'react';
import { api, get } from '../api';

interface Template { id: string; name: string; subject: string; body: string; copied_from?: string | null; customized?: boolean }

/** List + edit templates. Used for a project's templates and for the admin's basic templates. */
export default function TemplateEditor({ listUrl, help, restoreUrl, title = 'Templates' }: { listUrl: string; help: string; restoreUrl?: string; title?: string }) {
  const [items, setItems] = useState<Template[]>([]);
  const [open, setOpen] = useState<Partial<Template> | null>(null);
  const [error, setError] = useState('');
  const load = () => get(listUrl).then((r) => setItems(r.templates));
  useEffect(() => { load(); }, [listUrl]);

  const save = async () => {
    if (!open) return;
    setError('');
    try {
      const body = { name: open.name, subject: open.subject ?? '', body: open.body };
      if (open.id) await api('PATCH', `/api/templates/${open.id}`, body);
      else await api('POST', listUrl, body);
      setOpen(null); await load();
    } catch (e) { setError((e as Error).message); }
  };
  const restore = async () => {
    if (!restoreUrl || !confirm('Put the default templates back as they are now? Your edits to them are lost. Templates you added yourself stay.')) return;
    await api('POST', restoreUrl); await load();
  };
  const remove = async (t: Template) => {
    if (!confirm(`Delete "${t.name}"?`)) return;
    await api('DELETE', `/api/templates/${t.id}`); await load();
  };

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div><h2 style={{ margin: 0 }}>{title}</h2><div className="muted">{help}</div></div>
        <div className="row">
          {restoreUrl && <button className="btn" onClick={restore}>Restore defaults</button>}
          <button className="btn" onClick={() => setOpen({ name: '', subject: '', body: '' })}>Add template</button>
        </div>
      </div>
      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: '14px 0', padding: 14, background: '#f9fafb', borderRadius: 10 }}>
          <label className="f">Name<input value={open.name ?? ''} onChange={(e) => setOpen({ ...open, name: e.target.value })} /></label>
          <label className="f">Subject<input value={open.subject ?? ''} onChange={(e) => setOpen({ ...open, subject: e.target.value })} /></label>
          <label className="f">Body<textarea rows={7} value={open.body ?? ''} onChange={(e) => setOpen({ ...open, body: e.target.value })} /></label>
          <div className="muted">Use {'{{variables}}'} like {'{{first_name}}'}, {'{{vehicle}}'}, {'{{salesperson}}'} or your own, such as {'{{hours}}'}. Each project sets its own values under Variables.</div>
          {error && <div className="err">{error}</div>}
          <div className="row"><button className="btn primary" onClick={save} disabled={!open.name?.trim() || !open.body?.trim()}>Save</button><button className="btn" onClick={() => setOpen(null)}>Cancel</button></div>
        </div>
      )}
      <div style={{ marginTop: 8 }}>
        {items.map((t) => (
          <div key={t.id} className="list-item">
            <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 600 }}>{t.name}{restoreUrl && <span className="muted" style={{ fontWeight: 400 }}> · {t.copied_from ? (t.customized ? 'default, edited' : 'default') : 'this project only'}</span>}</div><div className="muted">{t.subject}</div></div>
            <button className="btn small" onClick={() => setOpen(t)}>Edit</button>
            <button className="btn small danger" onClick={() => remove(t)}>Delete</button>
          </div>
        ))}
        {items.length === 0 && <div className="muted" style={{ paddingTop: 10 }}>No templates.</div>}
      </div>
    </div>
  );
}
