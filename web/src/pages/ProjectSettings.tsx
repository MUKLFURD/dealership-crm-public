import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, get, type Member, type User } from '../api';
import { useSession } from '../session';
import TemplateEditor from '../components/TemplateEditor';
import WeatherLocation from '../components/WeatherLocation';
import CarPhotos, { type Photo } from '../components/CarPhotos';

type Tab = 'guide' | 'variables' | 'templates' | 'signature' | 'cars' | 'mailbox' | 'general';
const TABS: [Tab, string][] = [['guide', 'AI instructions'], ['variables', 'Variables'], ['templates', 'Templates'], ['signature', 'Signature'], ['cars', 'Cars'], ['mailbox', 'Mailbox'], ['general', 'General']];

export default function ProjectSettings() {
  const { id } = useParams() as { id: string };
  const { projectId, setProjectId } = useSession();
  useEffect(() => { if (id !== projectId) setProjectId(id); }, [id]);
  const [project, setProject] = useState<any>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [search] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => (TABS.some(([t]) => t === search.get('tab')) ? search.get('tab') as Tab : 'guide'));
  const load = () => get(`/api/projects/${id}`).then((r) => { setProject(r.project); setMembers(r.members); });
  useEffect(() => { load(); }, [id]);
  if (!project || project.id !== id) return null;
  return (
    // key: every tab starts fresh when you switch to another project
    <div key={id} style={{ display: 'contents' }}>
      <div className="head"><h1>{project.name}</h1><span className="muted">{project.dealership}</span></div>
      <div className="tabs">{TABS.map(([t, l]) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{l}</button>)}</div>
      {tab === 'guide' && <GuideTab id={id} />}
      {tab === 'variables' && <VariablesTab id={id} />}
      {tab === 'templates' && <TemplateEditor listUrl={`/api/projects/${id}/templates`} restoreUrl={`/api/projects/${id}/templates/restore-defaults`}
        help="Starts with the default templates. Edit or delete them here; it only changes this project. Defaults you haven't edited update when the admin changes them." />}
      {tab === 'signature' && <SignatureTab id={id} />}
      {tab === 'cars' && <CarsTab id={id} />}
      {tab === 'mailbox' && <MailboxTab id={id} />}
      {tab === 'general' && <GeneralTab project={project} members={members} reload={load} />}
    </div>
  );
}

function Saved({ msg, err }: { msg: string; err: string }) {
  return err ? <span className="err">{err}</span> : msg ? <span className="ok">{msg}</span> : null;
}

function GuideTab({ id }: { id: string }) {
  const [g, setG] = useState<{ guide: string; auto_first_draft: boolean; auto_reply_draft: boolean } | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { get(`/api/projects/${id}/ai-guide`).then((r) => setG(r.guide)); }, [id]);
  if (!g) return null;
  const save = async () => {
    setMsg(''); setErr('');
    try { await api('PUT', `/api/projects/${id}/ai-guide`, g); setMsg('Saved'); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <>
    <GlobalInstructions />
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div><h2 style={{ margin: 0 }}>AI email guide for this project</h2>
        <div className="muted">Everything the AI should know when it writes for this project: tone, hours, offers you are allowed to mention, what to always or never say, how to push for an appointment.</div></div>
      <textarea rows={16} value={g.guide} onChange={(e) => setG({ ...g, guide: e.target.value })}
        placeholder={'Example:\n- Friendly and short, no pressure.\n- We are open Mon-Sat 9am-7pm, closed Sunday.\n- Always offer a test drive and ask for a day and time.\n- Never quote a monthly payment; say finance will go over options.\n- Sign off with the salesperson\'s first name only.'} />
      <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={g.auto_first_draft} onChange={(e) => setG({ ...g, auto_first_draft: e.target.checked })} /> Write a first-email draft for every new lead</label>
      <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={g.auto_reply_draft} onChange={(e) => setG({ ...g, auto_reply_draft: e.target.checked })} /> Write a reply draft when a customer emails back</label>
      <div className="muted">Drafts are never sent by themselves. Someone always reviews and clicks Send.</div>
      <div className="row"><button className="btn primary" onClick={save}>Save guide</button><Saved msg={msg} err={err} /></div>
    </div>
    </>
  );
}

function GlobalInstructions() {
  const [text, setText] = useState<string | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { get('/api/ai/global-instructions').then((r) => setText(r.instructions)); }, []);
  if (text === null) return null;
  const save = async () => {
    setMsg(''); setErr('');
    try { await api('PUT', '/api/ai/global-instructions', { instructions: text }); setMsg('Saved for all projects'); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div><h2 style={{ margin: 0 }}>Instructions for all projects</h2>
        <div className="muted">The AI follows these in every project, and they win if this project's guide says something different. Use {'{{variables}}'} for anything that changes per project; each project fills them in under Variables.</div></div>
      <textarea rows={10} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={'Example:\n- Always mention our {{warranty}}.\n- Our hours are {{hours}}.\n- Invite them to visit {{dealership}} at {{address}}.'} />
      <div className="row"><button className="btn primary" onClick={save}>Save for all projects</button><Saved msg={msg} err={err} /></div>
    </div>
  );
}

function VariablesTab({ id }: { id: string }) {
  const [data, setData] = useState<{ variables: { name: string; value: string; default: string; used: boolean }[]; built_in: { name: string; description: string }[] } | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState('');
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const load = () => get(`/api/projects/${id}/variables`).then((r) => { setData(r); setValues(Object.fromEntries(r.variables.map((v: any) => [v.name, v.value]))); });
  useEffect(() => { load(); }, [id]);
  if (!data) return null;
  const save = async () => {
    setMsg(''); setErr('');
    try { await api('PUT', `/api/projects/${id}/variables`, { values }); setMsg('Saved'); await load(); } catch (e) { setErr((e as Error).message); }
  };
  const missing = data.variables.filter((v) => v.used && !values[v.name]?.trim() && !v.default).length;
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div><h2 style={{ margin: 0 }}>Variables</h2>
        <div className="muted">Values for the {'{{variables}}'} used in the instructions and templates. Empty boxes use the default the admin set. Type your own value to change it for this project only; clear it to go back to the default.</div></div>
      {missing > 0 && <div className="err">{missing} variable{missing > 1 ? 's are' : ' is'} still empty. The AI leaves that detail out until you fill it in.</div>}
      {data.variables.length === 0 && <div className="muted">No variables used yet. Add {'{{something}}'} to the instructions or a template and it shows up here.</div>}
      {data.variables.map((v) => (
        <label key={v.name} className="f">
          <span>{`{{${v.name}}}`}{!v.used && <span className="muted"> (not used anywhere right now)</span>}
            {v.default && <span className="muted">{values[v.name]?.trim() ? ' · changed for this project' : ' · using default'}</span>}</span>
          <textarea rows={2} value={values[v.name] ?? ''} placeholder={v.default ? `Default: ${v.default}` : 'No default. Fill in for this project.'}
            onChange={(e) => setValues({ ...values, [v.name]: e.target.value })} />
        </label>
      ))}
      <div className="row">
        <input placeholder="new_variable_name" value={newName} onChange={(e) => setNewName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))} />
        <button className="btn" disabled={!/^[a-z][a-z0-9_]*$/.test(newName)} onClick={() => {
          setData({ ...data, variables: [...data.variables, { name: newName, value: '', default: '', used: false }] }); setNewName('');
        }}>Add variable</button>
      </div>
      <div className="row"><button className="btn primary" onClick={save}>Save values</button><Saved msg={msg} err={err} /></div>
      <div className="muted" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
        Filled in automatically: {data.built_in.map((b) => `{{${b.name}}}`).join(', ')}
      </div>
    </div>
  );
}

function SignatureTab({ id }: { id: string }) {
  const [sig, setSig] = useState<string | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { get(`/api/projects/${id}/signature`).then((r) => setSig(r.signature)); }, [id]);
  if (sig === null) return null;
  const save = async () => {
    setMsg(''); setErr('');
    try { await api('PUT', `/api/projects/${id}/signature`, { body: sig }); setMsg('Saved'); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div><h2 style={{ margin: 0 }}>Signature</h2><div className="muted">One signature for the project. It is added under every email sent from it.</div></div>
      <textarea rows={6} value={sig} onChange={(e) => setSig(e.target.value)} placeholder={'Main St Motors\n123 Main St, Springfield\n(555) 123-4567'} />
      <div className="row"><button className="btn primary" onClick={save}>Save signature</button><Saved msg={msg} err={err} /></div>
    </div>
  );
}

interface Car { id: string; year: number | null; make: string; model: string; trim: string; price: string | null; mileage: number | null; stock_number: string; color: string; notes: string; available: boolean }
const emptyCar = { year: '', make: '', model: '', trim: '', price: '', mileage: '', stock_number: '', color: '', notes: '', available: true };

function CarsTab({ id }: { id: string }) {
  const [cars, setCars] = useState<Car[]>([]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [form, setForm] = useState<(typeof emptyCar & { id?: string }) | null>(null);
  const [err, setErr] = useState('');
  const loadPhotos = () => get(`/api/projects/${id}/car-photos`).then((r) => setPhotos(r.photos));
  const load = () => Promise.all([get(`/api/projects/${id}/cars`).then((r) => setCars(r.cars)), loadPhotos()]);
  useEffect(() => { load(); }, [id]);
  const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(/[,$]/g, '')));
  const save = async () => {
    if (!form) return;
    setErr('');
    const body = { year: num(String(form.year)), make: form.make, model: form.model, trim: form.trim, price: num(String(form.price)),
      mileage: num(String(form.mileage)), stock_number: form.stock_number, color: form.color, notes: form.notes, available: form.available };
    try {
      if (form.id) await api('PATCH', `/api/cars/${form.id}`, body); else await api('POST', `/api/projects/${id}/cars`, body);
      setForm(null); await load();
    } catch (e) { setErr((e as Error).message); }
  };
  const edit = (c: Car) => setForm({ id: c.id, year: c.year?.toString() ?? '', make: c.make, model: c.model, trim: c.trim, price: c.price ?? '',
    mileage: c.mileage?.toString() ?? '', stock_number: c.stock_number, color: c.color, notes: c.notes, available: c.available });
  const field = (k: keyof typeof emptyCar, label: string) => (
    <label className="f">{label}<input value={String(form![k])} onChange={(e) => setForm({ ...form!, [k]: e.target.value })} /></label>
  );
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div><h2 style={{ margin: 0 }}>Cars</h2><div className="muted">The AI only mentions cars marked available, with the prices you enter here. Photos are attached to the first email when a lead asks about that car.</div></div>
        <button className="btn" onClick={() => setForm({ ...emptyCar })}>Add car</button>
      </div>
      {form && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: '14px 0', padding: 14, background: '#f9fafb', borderRadius: 10 }}>
          <div className="grid2">{field('year', 'Year')}{field('make', 'Make')}{field('model', 'Model')}{field('trim', 'Trim')}
            {field('price', 'Price ($)')}{field('mileage', 'Mileage')}{field('stock_number', 'Stock #')}{field('color', 'Color')}</div>
          <label className="f">Notes for the AI<textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="One owner, new tires, clean history" /></label>
          <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={form.available} onChange={(e) => setForm({ ...form, available: e.target.checked })} /> Available</label>
          {err && <div className="err">{err}</div>}
          <div className="row"><button className="btn primary" onClick={save}>Save car</button><button className="btn" onClick={() => setForm(null)}>Cancel</button></div>
        </div>
      )}
      <table style={{ marginTop: 8 }}>
        <thead><tr><th>Car</th><th>Price</th><th>Miles</th><th>Stock</th><th>Status</th><th /></tr></thead>
        <tbody>
          {cars.map((c) => [
            <tr key={c.id}>
              <td style={{ fontWeight: 600 }}>{[c.year, c.make, c.model, c.trim].filter(Boolean).join(' ')}</td>
              <td>{c.price ? `$${Number(c.price).toLocaleString('en-US')}` : '-'}</td>
              <td>{c.mileage?.toLocaleString('en-US') ?? '-'}</td><td>{c.stock_number || '-'}</td>
              <td>{c.available ? <span className="pill s-sold">Available</span> : <span className="pill s-lost">Sold</span>}</td>
              <td style={{ whiteSpace: 'nowrap' }}><button className="btn small" onClick={() => edit(c)}>Edit</button>{' '}
                <button className="btn small danger" onClick={async () => { if (confirm('Delete this car and its photos?')) { await api('DELETE', `/api/cars/${c.id}`); load(); } }}>Delete</button></td>
            </tr>,
            <tr key={c.id + '-p'}><td colSpan={6} style={{ paddingTop: 0 }}>
              <CarPhotos carId={c.id} photos={photos.filter((p) => p.car_id === c.id)} onChange={loadPhotos} />
            </td></tr>,
          ])}
          {cars.length === 0 && <tr><td colSpan={6} className="muted">No cars yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

const emptyBox = { from_name: '', email: '', smtp_host: '', smtp_port: 587, smtp_secure: false, smtp_user: '', smtp_pass: '',
  imap_host: '', imap_port: 993, imap_secure: true, imap_user: '', imap_pass: '', enabled: true };

function MailboxTab({ id }: { id: string }) {
  const [m, setM] = useState<typeof emptyBox | null>(null);
  const [info, setInfo] = useState<any>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const load = () => get(`/api/projects/${id}/mailbox`).then((r) => {
    setInfo(r.mailbox);
    setM(r.mailbox ? { ...emptyBox, ...r.mailbox, smtp_pass: '', imap_pass: '' } : { ...emptyBox });
  });
  useEffect(() => { load(); }, [id]);
  if (!m) return null;
  const save = async () => {
    setMsg(''); setErr('');
    try {
      await api('PUT', `/api/projects/${id}/mailbox`, { ...m, smtp_port: Number(m.smtp_port), imap_port: Number(m.imap_port),
        smtp_pass: m.smtp_pass || undefined, imap_pass: m.imap_pass || undefined });
      setMsg('Saved'); await load();
    } catch (e) { setErr((e as Error).message); }
  };
  const test = async () => {
    setMsg('Testing…'); setErr('');
    try {
      const r = await api('POST', `/api/projects/${id}/mailbox/test`);
      if (r.smtp === 'ok' && r.imap === 'ok') setMsg('Both logins work');
      else { setMsg(''); setErr(`Sending: ${r.smtp}. Receiving: ${r.imap}.`); }
    } catch (e) { setMsg(''); setErr((e as Error).message); }
  };
  const inp = (k: keyof typeof emptyBox, label: string, type = 'text', ph = '') => (
    <label className="f">{label}<input type={type} placeholder={ph} value={String(m[k])} onChange={(e) => setM({ ...m, [k]: e.target.value })} /></label>
  );
  const chk = (k: 'smtp_secure' | 'imap_secure' | 'enabled', label: string) => (
    <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={m[k]} onChange={(e) => setM({ ...m, [k]: e.target.checked })} /> {label}</label>
  );
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div><h2 style={{ margin: 0 }}>Project mailbox</h2><div className="muted">Emails to leads are sent from this address, and replies to it show up on the lead.</div></div>
      {info?.last_error && <div className="err">Last check failed: {info.last_error}</div>}
      {info?.last_checked_at && !info.last_error && <div className="muted">Last checked {new Date(info.last_checked_at).toLocaleString()}</div>}
      <div className="grid2">{inp('from_name', 'Sender name', 'text', 'Main St Motors')}{inp('email', 'Email address', 'email', 'sales@dealer.com')}</div>
      <strong style={{ fontSize: 14 }}>Sending (SMTP)</strong>
      <div className="grid2">{inp('smtp_host', 'Server', 'text', 'smtp.yourhost.com')}{inp('smtp_port', 'Port')}{inp('smtp_user', 'Username')}
        {inp('smtp_pass', info?.has_smtp_pass ? 'Password (saved, leave blank to keep)' : 'Password', 'password')}</div>
      {chk('smtp_secure', 'Use SSL (usually on for port 465, off for 587)')}
      <strong style={{ fontSize: 14 }}>Receiving (IMAP)</strong>
      <div className="grid2">{inp('imap_host', 'Server', 'text', 'imap.yourhost.com')}{inp('imap_port', 'Port')}{inp('imap_user', 'Username')}
        {inp('imap_pass', info?.has_imap_pass ? 'Password (saved, leave blank to keep)' : 'Password', 'password')}</div>
      {chk('imap_secure', 'Use SSL')}
      {chk('enabled', 'Mailbox on')}
      <div className="row">
        <button className="btn primary" onClick={save}>Save mailbox</button>
        {info && <button className="btn" onClick={test}>Test logins</button>}
        {info && <button className="btn" onClick={async () => { const r = await api('POST', `/api/projects/${id}/mailbox/check`); setMsg(`Checked: ${r.received} new`); load(); }}>Check for replies now</button>}
        <Saved msg={msg} err={err} />
      </div>
    </div>
  );
}

function GeneralTab({ project, members, reload }: { project: any; members: Member[]; reload: () => void }) {
  const { user, reload: reloadSession } = useSession();
  const nav = useNavigate();
  const [p, setP] = useState({ name: project.name, dealership: project.dealership, website: project.website, address: project.address });
  const [users, setUsers] = useState<User[]>([]);
  const [add, setAdd] = useState('');
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const admin = user.role === 'admin';
  useEffect(() => { if (admin) get('/api/users').then((r) => setUsers(r.users)); }, [admin]);
  const save = async () => {
    setMsg(''); setErr('');
    try { await api('PATCH', `/api/projects/${project.id}`, p); setMsg('Saved'); reload(); reloadSession(); } catch (e) { setErr((e as Error).message); }
  };
  const del = async () => {
    if (!confirm(`Delete project "${project.name}" with all its leads, emails and settings? This cannot be undone.`)) return;
    await api('DELETE', `/api/projects/${project.id}`); await reloadSession(); nav('/projects');
  };
  return (
    <>
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 style={{ margin: 0 }}>Project details</h2>
        <div className="grid2">
          {(['name', 'dealership', 'website', 'address'] as const).map((k) => (
            <label key={k} className="f">{k[0].toUpperCase() + k.slice(1)}<input value={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.value })} /></label>
          ))}
        </div>
        <div className="row"><button className="btn primary" onClick={save}>Save</button><Saved msg={msg} err={err} /></div>
      </div>
      <WeatherLocation projectId={project.id} />
      <div className="card">
        <h2>Lead intake link</h2>
        <div className="muted" style={{ marginBottom: 8 }}>Point your website form or lead provider at this address (POST, JSON or form fields). Keep it private.</div>
        <div className="row"><input readOnly value={project.intake_url} style={{ flex: 1 }} onFocus={(e) => e.target.select()} />
          <button className="btn" onClick={() => navigator.clipboard.writeText(project.intake_url)}>Copy</button></div>
      </div>
      <div className="card">
        <h2>Team</h2>
        {members.map((m) => (
          <div key={m.id} className="list-item">
            <div className="avatar">{m.name[0]?.toUpperCase()}</div>
            <div style={{ flex: 1 }}><div style={{ fontWeight: 600 }}>{m.name}</div><div className="muted">{m.email}</div></div>
            {admin ? (
              <>
                <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={m.in_rotation}
                  onChange={async (e) => { await api('PUT', `/api/projects/${project.id}/members/${m.id}`, { inRotation: e.target.checked }); reload(); }} /> Gets new leads</label>
                <button className="btn small danger" onClick={async () => { await api('DELETE', `/api/projects/${project.id}/members/${m.id}`); reload(); }}>Remove</button>
              </>
            ) : <span className="muted">{m.in_rotation ? 'Gets new leads' : ''}</span>}
          </div>
        ))}
        {admin && (
          <div className="row" style={{ marginTop: 12 }}>
            <select value={add} onChange={(e) => setAdd(e.target.value)}>
              <option value="">Add a member…</option>
              {users.filter((u) => !members.some((m) => m.id === u.id)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
            <button className="btn" disabled={!add} onClick={async () => { await api('PUT', `/api/projects/${project.id}/members/${add}`, { inRotation: true }); setAdd(''); reload(); }}>Add</button>
          </div>
        )}
      </div>
      {admin && <div className="card"><h2>Delete project</h2><button className="btn danger" onClick={del}>Delete this project</button></div>}
    </>
  );
}
