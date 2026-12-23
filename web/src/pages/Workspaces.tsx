import { useEffect, useState } from 'react';
import { api, get } from '../api';
import { useSession } from '../session';

interface Workspace { id: string; name: string; projects: number; members: number; admins: string[] }
const EMPTY = { name: '', withAdmin: true, adminName: '', email: '', password: '' };
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Admin tab with every workspace, for the general admin: make one with its local admin, open, rename or delete. */
export default function Workspaces() {
  const { workspace, openWorkspace, reload } = useSession();
  const [list, setList] = useState<Workspace[] | null>(null);
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => get<{ workspaces: Workspace[] }>('/api/workspaces').then((r) => setList(r.workspaces), (e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  /** Runs one change, then refreshes this list and the switcher in the sidebar. */
  const change = async (run: () => Promise<unknown>, done: string) => {
    setErr(''); setMsg('');
    try { await run(); setMsg(done); await Promise.all([load(), reload()]); return true; } catch (e) { setErr((e as Error).message); return false; }
  };
  const create = async () => {
    if (!form) return;
    const admin = form.withAdmin ? { name: form.adminName, email: form.email, password: form.password } : undefined;
    if (await change(() => api('POST', '/api/workspaces', { name: form.name, admin }), `${form.name.trim()} created`)) setForm(null);
  };
  const saveName = async () => {
    if (rename && await change(() => api('PATCH', `/api/workspaces/${rename.id}`, { name: rename.name }), 'Name saved')) setRename(null);
  };
  const remove = (w: Workspace) => {
    if (confirm(`Delete the workspace "${w.name}"?`)) change(() => api('DELETE', `/api/workspaces/${w.id}`), `${w.name} deleted`);
  };
  const ready = !!form?.name.trim() && (!form.withAdmin || (!!form.adminName.trim() && !!form.email.trim() && form.password.length >= 10));

  return (
    <>
      <div className="head">
        <h2>Workspaces</h2><div className="grow" />
        {!form && <button className="btn primary" onClick={() => setForm(EMPTY)}>New workspace</button>}
      </div>
      <div className="muted">Each workspace has its own projects, leads, members, car library, templates and AI settings. Only you can see more than one.</div>
      {form && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2 style={{ margin: 0 }}>New workspace</h2>
          <label className="f" style={{ maxWidth: 420 }}>Workspace name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus /></label>
          <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={form.withAdmin}
            onChange={(e) => setForm({ ...form, withAdmin: e.target.checked })} /> Add a local admin, who runs this workspace and its members</label>
          {form.withAdmin && (
            <div className="grid2">
              <label className="f">Admin's name<input value={form.adminName} onChange={(e) => setForm({ ...form, adminName: e.target.value })} /></label>
              <label className="f">Admin's email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
              <label className="f">Password (10+ characters)<input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
            </div>
          )}
          <div className="row"><button className="btn primary" onClick={create} disabled={!ready}>Create workspace</button>
            <button className="btn" onClick={() => setForm(null)}>Cancel</button></div>
        </div>
      )}
      {err && <div className="err">{err}</div>}{msg && <div className="ok">{msg}</div>}
      <div className="card" style={{ padding: '4px 18px' }}>
        {list?.map((w) => (
          <div key={w.id} className="list-item">
            <div className="avatar">{w.name[0]?.toUpperCase()}</div>
            {rename?.id === w.id ? (
              <form className="row" style={{ flex: 1 }} onSubmit={(e) => { e.preventDefault(); saveName(); }}>
                <input value={rename.name} aria-label="Workspace name" autoFocus onChange={(e) => setRename({ ...rename, name: e.target.value })} />
                <button className="btn small primary" disabled={!rename.name.trim()}>Save</button>
                <button type="button" className="btn small" onClick={() => setRename(null)}>Cancel</button>
              </form>
            ) : (
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600 }}>{w.name}</div>
                <div className="muted">{count(w.projects, 'project')} · {count(w.members, 'member')} · {w.admins.length ? `Local admin: ${w.admins.join(', ')}` : 'No local admin'}</div>
              </div>
            )}
            {w.id === workspace.id ? <span className="muted">Open now</span> : <button className="btn small" onClick={() => openWorkspace(w.id)}>Open</button>}
            <button className="btn small" onClick={() => setRename({ id: w.id, name: w.name })}>Rename</button>
            {w.id !== workspace.id && w.projects === 0 && w.members === 0 && <button className="btn small danger" onClick={() => remove(w)}>Delete</button>}
          </div>
        ))}
      </div>
    </>
  );
}
