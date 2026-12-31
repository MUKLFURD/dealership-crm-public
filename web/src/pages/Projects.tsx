import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, get } from '../api';
import { useSession } from '../session';

interface Project { id: string; name: string; dealership: string; address: string }

export default function Projects() {
  const { reload } = useSession();
  const nav = useNavigate();
  const [projects, setProjects] = useState<Project[]>([]);
  const [form, setForm] = useState<{ name: string; dealership: string; website: string; address: string } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { get('/api/projects').then((r) => setProjects(r.projects)); }, []);

  const create = async () => {
    if (!form) return;
    setError('');
    try {
      const r = await api('POST', '/api/projects', form);
      await reload();
      nav(`/projects/${r.project.id}`);
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <>
      <div className="head">
        <h1>Projects</h1><div className="grow" />
        {!form && <button className="btn primary" onClick={() => setForm({ name: '', dealership: '', website: '', address: '' })}>New project</button>}
      </div>
      {form && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2 style={{ margin: 0 }}>New project</h2>
          <div className="grid2">
            <label className="f">Project name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus /></label>
            <label className="f">Dealership name<input value={form.dealership} onChange={(e) => setForm({ ...form, dealership: e.target.value })} /></label>
            <label className="f">Website<input value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} /></label>
            <label className="f">Address<input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
          </div>
          <div className="muted">The basic templates are copied in. You can change them in the project afterwards.</div>
          {error && <div className="err">{error}</div>}
          <div className="row">
            <button className="btn primary" onClick={create} disabled={!form.name.trim()}>Create project</button>
            <button className="btn" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}
      <div className="card" style={{ padding: 0 }}>
        {projects.length === 0 ? <div className="empty">No projects yet.</div> : (
          <table className="stack">
            <thead><tr><th>Project</th><th>Dealership</th><th>Address</th><th /></tr></thead>
            <tbody>
              {projects.map((p) => (
                <tr key={p.id} className="click" onClick={() => nav(`/projects/${p.id}`)}>
                  <td style={{ fontWeight: 600 }}>{p.name}</td><td data-label="Dealership">{p.dealership}</td><td data-label="Address" className="muted">{p.address}</td>
                  <td><Link to={`/projects/${p.id}`}>Settings</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
