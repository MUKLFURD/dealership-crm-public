import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api, get, type User } from '../api';
import { useSession } from '../session';
import { tabInView } from '../lib/smallScreen';
import TemplateEditor from '../components/TemplateEditor';
import Metrics from '../components/Metrics';
import HelperSettings from '../components/HelperSettings';
import Contacts from './Contacts';
import CarLibrary from './CarLibrary';
import Workspaces from './Workspaces';
import PhoneAdmin from '../phone/PhoneAdmin';
import SalesLibrary from './SalesLibrary';
import AgentAdmin from '../phone/AgentAdmin';

const TABS = [
  ['users', 'Members'], ['phone', 'Phone numbers'], ['agent', 'AI phone agent'], ['contacts', 'Contacts'], ['library', 'Car library'], ['workspaces', 'Workspaces'],
  ['metrics', 'Metrics'], ['ai', 'AI settings'], ['sales', 'Sales library'], ['helper', 'AI helper'], ['templates', 'Default templates'],
] as const;

export default function Admin() {
  const { user, workspace } = useSession();
  const { tab = 'users' } = useParams();
  const navigate = useNavigate();
  const tabs = TABS.filter(([t]) => t !== 'workspaces' || user.general);
  if (!tabs.some(([t]) => t === tab)) return <Navigate to="/admin" replace />;
  return (
    <>
      <div className="head"><h1>Admin</h1><span className="muted">{workspace.name}</span></div>
      <div className="tabs">
        {tabs.map(([t, l]) => (
          <button key={t} ref={tab === t ? tabInView : undefined} className={tab === t ? 'on' : ''} onClick={() => navigate(t === 'users' ? '/admin' : `/admin/${t}`)}>{l}</button>
        ))}
      </div>
      {tab === 'users' && <UsersTab />}
      {tab === 'phone' && <PhoneAdmin />}
      {tab === 'agent' && <AgentAdmin />}
      {tab === 'contacts' && <Contacts inAdmin />}
      {tab === 'library' && <CarLibrary inAdmin />}
      {tab === 'workspaces' && <Workspaces />}
      {tab === 'metrics' && <Metrics />}
      {tab === 'ai' && <AiTab />}
      {tab === 'sales' && <SalesLibrary />}
      {tab === 'helper' && <HelperSettings />}
      {tab === 'templates' && <TemplateEditor listUrl="/api/basic-templates" title="Default templates" help="Every project in this workspace starts with these and can edit its own copy. A change here also updates projects that haven't edited that template, and any project can restore the defaults." />}
    </>
  );
}

function UsersTab() {
  const { user: me, projects } = useSession();
  const [users, setUsers] = useState<User[]>([]);
  const [form, setForm] = useState<{ name: string; email: string; password: string; role: 'user' | 'admin'; projectIds: string[] } | null>(null);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => get('/api/users').then((r) => setUsers(r.users));
  useEffect(() => { load(); }, []);
  const create = async () => {
    if (!form) return;
    setErr('');
    try { await api('POST', '/api/users', form); setForm(null); setMsg('Member added'); load(); } catch (e) { setErr((e as Error).message); }
  };
  const del = async (u: User) => {
    if (!confirm(`Delete ${u.name}? Their open leads stay in their projects for the rest of the team.`)) return;
    try { const r = await api('DELETE', `/api/users/${u.id}`); setMsg(`${u.name} deleted. ${r.leadsReassigned} lead(s) reassigned.`); load(); }
    catch (e) { setErr((e as Error).message); }
  };
  const resetPw = async (u: User) => {
    const password = prompt(`New password for ${u.name} (at least 10 characters)`);
    if (!password) return;
    try { await api('PATCH', `/api/users/${u.id}`, { password }); setMsg('Password changed'); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>Members</h2>
        <button className="btn" onClick={() => setForm({ name: '', email: '', password: '', role: 'user', projectIds: [] })}>Add member</button>
      </div>
      {form && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: '14px 0', padding: 14, background: '#f9fafb', borderRadius: 10 }}>
          <div className="grid2">
            <label className="f">Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="f">Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
            <label className="f">Password (10+ characters)<input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
            <label className="f">Role<select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as 'user' | 'admin' })}><option value="user">User</option><option value="admin">Admin</option></select></label>
          </div>
          <div className="muted">Projects</div>
          <div className="row">
            {projects.map((p) => (
              <label key={p.id} className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={form.projectIds.includes(p.id)}
                onChange={(e) => setForm({ ...form, projectIds: e.target.checked ? [...form.projectIds, p.id] : form.projectIds.filter((x) => x !== p.id) })} /> {p.name}</label>
            ))}
          </div>
          <div className="row"><button className="btn primary" onClick={create}>Add member</button><button className="btn" onClick={() => setForm(null)}>Cancel</button></div>
        </div>
      )}
      {err && <div className="err">{err}</div>}{msg && <div className="ok">{msg}</div>}
      <div style={{ marginTop: 8 }}>
        {users.map((u) => (
          <div key={u.id} className="list-item">
            <div className="avatar">{u.name[0]?.toUpperCase()}</div>
            <div style={{ flex: 1 }}><div style={{ fontWeight: 600 }}>{u.name}{!u.active && <span className="muted"> (off)</span>}{u.ai && <span className="ai-tag">AI</span>}</div><div className="muted">{u.ai ? 'Answers phone calls' : `${u.email} · ${u.general ? 'General admin' : u.role === 'admin' ? 'Admin' : 'User'}`}</div></div>
            {!u.ai && <input className="title-input" placeholder="Title, e.g. Sales Manager" defaultValue={u.title} title="Used in signatures and [salesperson title]"
              onBlur={async (e) => { if (e.target.value !== u.title) { await api('PATCH', `/api/users/${u.id}`, { title: e.target.value }); setMsg(`Title saved for ${u.name}`); load(); } }} />}
            {u.ai ? <Link className="btn small with-icon" to={`/admin/agent?id=${u.id}`}>Set up</Link> : <button className="btn small" onClick={() => resetPw(u)}>Reset password</button>}
            {u.id !== me.id && <button className="btn small" onClick={async () => { await api('PATCH', `/api/users/${u.id}`, { active: !u.active }); load(); }}>{u.active ? 'Turn off' : 'Turn on'}</button>}
            {u.id !== me.id && <button className="btn small danger" onClick={() => del(u)}>Delete</button>}
          </div>
        ))}
      </div>
    </div>
  );
}

type Provider = 'claude' | 'openai' | 'custom';

function AiTab() {
  const [s, setS] = useState<{ provider: Provider; model: string; base_url: string; has_api_key: boolean } | null>(null);
  const [saved, setSaved] = useState<{ provider: Provider; base_url: string } | null>(null);
  const [key, setKey] = useState('');
  const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [test, setTest] = useState<string>('');
  useEffect(() => { get('/api/admin/ai').then((r) => { setS(r.settings); setSaved(r.settings); }); }, []);
  if (!s || !saved) return null;
  const needsKey = s.provider !== saved.provider || (s.provider === 'custom' && s.base_url !== saved.base_url) || !s.has_api_key;
  const save = async () => {
    setErr(''); setMsg(''); setTest('');
    try {
      const r = await api('PUT', '/api/admin/ai', { provider: s.provider, model: s.model, baseUrl: s.provider === 'custom' ? s.base_url : undefined, apiKey: key || undefined });
      setS(r.settings); setSaved(r.settings); setKey(''); setMsg('Saved');
    } catch (e) { setErr((e as Error).message); }
  };
  const runTest = async () => {
    setTest('Asking the AI for a sample email…'); setErr('');
    try {
      const r = await api('POST', '/api/admin/ai/test');
      setTest(r.ok ? `It works. Sample: "${r.subject}". ${r.body}` : ''); if (!r.ok) setErr(`The AI call failed: ${r.error}`);
    } catch (e) { setTest(''); setErr((e as Error).message); }
  };
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 680 }}>
      <div><h2 style={{ margin: 0 }}>AI provider</h2><div className="muted">Used for email drafts and the AI helper in this workspace. Each workspace has its own key.</div></div>
      <label className="f">Provider<select value={s.provider} onChange={(e) => {
        const provider = e.target.value as Provider;
        setS({ ...s, provider, model: provider === saved.provider ? s.model : provider === 'claude' ? 'claude-opus-5-5' : '' });
      }}>
        <option value="custom">Third-party (AI link)</option><option value="claude">Claude (Anthropic)</option><option value="openai">OpenAI</option></select></label>
      {s.provider === 'custom' && (
        <label className="f">AI link (API address from your provider)<input value={s.base_url} onChange={(e) => setS({ ...s, base_url: e.target.value })} placeholder="https://api.yourprovider.com/v1" />
          <span className="muted">Your provider's docs call it the base URL or endpoint. It must work like OpenAI's chat API, which most providers do.</span></label>
      )}
      <label className="f">Model<input value={s.model} onChange={(e) => setS({ ...s, model: e.target.value })} placeholder={s.provider === 'claude' ? '' : 'Model name exactly as your provider writes it'} /></label>
      <label className="f">API key<input type="password" value={key} onChange={(e) => setKey(e.target.value)}
        placeholder={needsKey ? 'Paste the API key for this provider' : 'Saved. Paste a new key to replace it.'} /></label>
      <div className="muted">The key is stored encrypted and never shown again.</div>
      <div className="row">
        <button className="btn primary" onClick={save}>Save</button>
        {saved && s.has_api_key && <button className="btn" onClick={runTest}>Test</button>}
        {err && <span className="err">{err}</span>}{msg && <span className="ok">{msg}</span>}
      </div>
      {test && <div className="ok" style={{ whiteSpace: 'pre-wrap' }}>{test}</div>}
    </div>
  );
}
