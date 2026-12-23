import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, get } from '../api';
import { useSession } from '../session';
import { showPhone, type PhoneNumber } from './types';

interface SipAccount { server: string; proxy: string; username: string; domain: string; login: string; transport: 'udp' | 'tcp' | 'tls'; dialAs: '1' | '+1' | '10'; prefix: string }
/** status.ok null: still signing in. */
interface Connection { id: string; kind: 'twilio' | 'sip'; label: string; account: string | null; sip: SipAccount | null; status: { ok: boolean | null; text: string } | null }
interface Person { id: string; name: string; projects: string[] | null }
interface Data { connections: Connection[]; numbers: PhoneNumber[]; people: Person[]; reachable: boolean }
interface TwilioNumber { sid: string; phone: string; name: string; canText: boolean; inCrm: boolean; usedBy: string }
const changed = () => window.dispatchEvent(new Event('crm:numbers-changed'));

/** Admin, Phone numbers: the phone accounts of this workspace, and which project and people have each number. */
export default function PhoneAdmin() {
  const { projects } = useSession();
  const [d, setD] = useState<Data | null>(null);
  const [form, setForm] = useState<'twilio' | 'sip' | null>(null);
  const [edit, setEdit] = useState<Connection | null>(null);
  const [adding, setAdding] = useState<{ c: Connection; how: 'have' | 'buy' | 'sip' } | null>(null);
  const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => get<Data>('/api/phone/connections').then(setD).catch((e) => setErr((e as Error).message));
  useEffect(() => { load(); window.addEventListener('crm:numbers-changed', load); return () => window.removeEventListener('crm:numbers-changed', load); }, []);
  const waiting = !!d?.connections.some((c) => c.status?.ok === null);
  useEffect(() => { if (!waiting) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [waiting]);
  if (!d) return err ? <div className="err">{err}</div> : null;
  const run = async (f: () => Promise<unknown>, done: string) => { setErr(''); setMsg(''); try { await f(); setMsg(done); } catch (e) { setErr((e as Error).message); } changed(); };
  const assign = (n: PhoneNumber, x: object) => run(() => api('PUT', `/api/phone/numbers/${n.id}/assign`, x), 'Saved');
  const label = (c: Connection) => (c.kind === 'twilio' ? 'Twilio' : 'SIP');
  const disconnect = (c: Connection) => {
    const n = d.numbers.filter((x) => x.connection_id === c.id).length;
    if (confirm(`Disconnect ${c.label}?${n ? ` Its ${n === 1 ? 'number stops' : `${n} numbers stop`} working in the CRM.${c.kind === 'twilio' ? ' In Twilio they go back to how they were set up before.' : ''} Calls and texts stay in the timelines.` : ''}`)) run(() => api('DELETE', `/api/phone/connections/${c.id}`), `${c.label} disconnected`);
  };
  const remove = (n: PhoneNumber) => {
    if (confirm(`Take ${showPhone(n.phone)} out of the CRM?${n.kind === 'twilio' ? ' You keep the number in Twilio, and it goes back to how it was set up before.' : ''} Its calls and texts stay in the timelines.`)) run(() => api('DELETE', `/api/phone/numbers/${n.id}`), `${showPhone(n.phone)} is out of the CRM`);
  };
  const release = (n: PhoneNumber) => {
    if (prompt(`This gives up ${showPhone(n.phone)} for good. Customers can no longer reach you on it, and you may not get it back.\n\nType the last 4 digits of the number to go on.`) === n.phone.slice(-4)) run(() => api('DELETE', `/api/phone/numbers/${n.id}?release=1`), `${showPhone(n.phone)} was given up`);
  };
  return (
    <>
      {!d.reachable && <div className="card pa-warn">The CRM is not on a public https address, so Twilio cannot reach it. Calls and texts through Twilio only work once it is.</div>}
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div><h2 style={{ margin: 0 }}>Phone connections</h2><div className="muted">Where your numbers live. You can have more than one, Twilio and SIP side by side.</div></div>
          <div className="row"><button className="btn" onClick={() => { setEdit(null); setForm('twilio'); }}>Connect Twilio</button><button className="btn" onClick={() => { setEdit(null); setForm('sip'); }}>Connect SIP</button></div>
        </div>
        {form && <ConnectForm key={form} kind={form} close={() => setForm(null)} done={(c) => { setForm(null); setMsg(c.status && !c.status.ok ? '' : `${c.label} is connected. Now add a number below.`); setAdding({ c, how: c.kind === 'twilio' ? 'have' : 'sip' }); load(); }} />}
        {edit && <ConnectForm key={edit.id} kind={edit.kind} old={edit} close={() => setEdit(null)} done={() => { setEdit(null); setMsg('Saved'); changed(); }} />}
        <div style={{ marginTop: 8 }}>
          {d.connections.map((c) => (
            <div key={c.id} className="list-item">
              <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 600 }}>{c.label} <span className="pill pa-kind">{label(c)}</span></div><div className="muted">{c.sip ? `${c.sip.username || 'No username'} at ${c.sip.server}` : `Account ${c.account}`}</div>
                {c.status && <div className={c.status.ok === null ? 'muted' : c.status.ok ? 'ok' : 'err'} role="status">{c.status.text}{c.status.ok === null ? '...' : ''}</div>}</div>
              {c.kind === 'twilio' ? <><button className="btn small" onClick={() => setAdding({ c, how: 'have' })}>Add a number I have</button><button className="btn small" onClick={() => setAdding({ c, how: 'buy' })}>Buy a number</button></>
                : <button className="btn small" onClick={() => setAdding({ c, how: 'sip' })}>Add a number</button>}
              <button className="btn small" onClick={() => { setForm(null); setEdit(c); }}>Edit</button>
              <button className="btn small danger" onClick={() => disconnect(c)}>Disconnect</button>
            </div>
          ))}
          {!d.connections.length && !form && <div className="muted" style={{ padding: '10px 0' }}>Nothing connected yet.</div>}
        </div>
      </div>
      {adding && <AddNumber key={adding.c.id + adding.how} c={adding.c} how={adding.how} people={d.people} close={() => setAdding(null)} done={(m) => { setMsg(m); changed(); }} />}
      {err && <div className="err">{err}</div>}{msg && <div className="ok">{msg}</div>}
      <div className="card" style={{ overflowX: 'auto', padding: 0 }}>
        <table className="pa-table">
          <thead><tr><th>Number</th><th>Name</th><th>Project</th><th>Assigned to</th><th aria-label="Actions" /></tr></thead>
          <tbody>
            {d.numbers.map((n) => {
              const c = d.connections.find((x) => x.id === n.connection_id), inProject = (p: Person) => !p.projects || (!!n.project_id && p.projects.includes(n.project_id));
              return (
                <tr key={n.id}>
                  <td className="nowrap"><b>{showPhone(n.phone)}</b><div className="muted">{c?.label}{n.kind === 'sip' ? ', no texts' : ''}</div></td>
                  <td><input aria-label="Name" defaultValue={n.label} key={n.label} maxLength={60} style={{ width: 150 }} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== n.label) run(() => api('PATCH', `/api/phone/numbers/${n.id}`, { label: v }), 'Saved'); }} /></td>
                  <td><select aria-label="Project" value={n.project_id ?? ''} onChange={(e) => assign(n, { projectId: e.target.value })}>{!n.project_id && <option value="">Pick a project</option>}{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                    {!n.project_id && <div className="err">Calls are turned away until you pick one</div>}</td>
                  <td><div className="row" style={{ gap: 6 }}>
                    {n.users.map((u) => { const p = d.people.find((x) => x.id === u); return <span key={u} className={`pa-chip${p && inProject(p) ? '' : ' off'}`} title={p && inProject(p) ? undefined : 'Not in this project, so it does not ring for them'}>{p?.name ?? 'Turned off'}<button aria-label={`Remove ${p?.name ?? 'person'}`} onClick={() => assign(n, { userIds: n.users.filter((x) => x !== u) })}>×</button></span>; })}
                    <select aria-label="Assign to" value="" style={{ width: 110, height: 32, fontSize: 13 }} onChange={(e) => assign(n, { userIds: [...n.users, e.target.value] })}><option value="">Assign to</option>{d.people.filter((p) => !n.users.includes(p.id) && inProject(p)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                  </div></td>
                  <td><div className="row" style={{ gap: 6, flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
                    {n.project_id && <Link className="btn small with-icon" to={`/projects/${n.project_id}?tab=phone&number=${n.id}`}>Settings</Link>}
                    <button className="btn small" onClick={() => remove(n)}>Remove</button>
                    {n.kind === 'twilio' && <button className="btn small danger" onClick={() => release(n)}>Give up</button>}</div></td>
                </tr>
              );
            })}
            {!d.numbers.length && <tr><td colSpan={5} className="muted">No numbers in the CRM yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="muted">A number can have more than one person, and a call to it rings all of them. Who can be picked depends on the project: add people to it in Project settings, General.</div>
    </>
  );
}

/** Connects a new account, or changes one (old). */
function ConnectForm({ kind, old, close, done }: { kind: 'twilio' | 'sip'; old?: Connection; close: () => void; done: (c: Connection) => void }) {
  const [f, setF] = useState({ label: old?.label ?? '', accountSid: '', authToken: '' });
  const [sip, setSip] = useState({ server: '', proxy: '', username: '', domain: '', login: '', transport: 'udp', dialAs: '1', prefix: '', ...old?.sip, password: '' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const put = (k: keyof typeof sip) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setSip({ ...sip, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const r = old ? await api('PATCH', `/api/phone/connections/${old.id}`, { label: f.label, ...(kind === 'sip' ? { sip } : f.authToken ? { authToken: f.authToken } : {}) })
        : await api('POST', '/api/phone/connections', { kind, label: f.label, ...(kind === 'sip' ? sip : { accountSid: f.accountSid, authToken: f.authToken }) });
      done(r.connection);
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <form className="pa-form" onSubmit={save} autoComplete="off">
      {kind === 'twilio' ? (
        <>
          <div className="muted">Open the <a href="https://console.twilio.com" target="_blank" rel="noreferrer">Twilio Console</a>. The Account SID and the Auth Token are on its home page, under Account Info. The CRM sets up everything else in Twilio by itself, and stores the token encrypted.</div>
          <div className="grid2">{!old && <label className="f">Account SID<input value={f.accountSid} onChange={set('accountSid')} placeholder="AC..." required /></label>}
            <label className="f">{old ? 'New Auth Token (leave empty to keep the one saved)' : 'Auth Token'}<input type="password" autoComplete="new-password" value={f.authToken} onChange={set('authToken')} required={!old} /></label>
            <label className="f">Name{old ? '' : ' (optional)'}<input value={f.label} onChange={set('label')} placeholder="Twilio" maxLength={60} /></label></div>
        </>
      ) : (
        <>
          <div className="muted">The same as the account in MicroSIP: type here what you have there. The password is stored encrypted.</div>
          <div className="pa-sip">
            <label>Account name<input value={f.label} onChange={set('label')} maxLength={60} /></label>
            <label>SIP server<input value={sip.server} onChange={put('server')} onBlur={() => { if (!sip.domain) setSip({ ...sip, domain: sip.server.trim() }); }} autoCapitalize="none" spellCheck={false} /></label>
            <label>SIP proxy<input value={sip.proxy} onChange={put('proxy')} autoCapitalize="none" spellCheck={false} /></label>
            <label>Username*<input value={sip.username} onChange={put('username')} autoCapitalize="none" spellCheck={false} autoComplete="off" required /></label>
            <label>Domain*<input value={sip.domain} onChange={put('domain')} autoCapitalize="none" spellCheck={false} aria-describedby="sip-domain" required /></label>
            <div className="muted" id="sip-domain">An IP address or a name from your provider. If they gave you only a SIP server, it is the same.</div>
            <label>Login<input value={sip.login} onChange={put('login')} placeholder="Same as the username" autoCapitalize="none" spellCheck={false} autoComplete="off" /></label>
            <label>Password<input type="password" autoComplete="new-password" value={sip.password} onChange={put('password')} placeholder={old ? 'Unchanged' : ''} /></label>
          </div>
          <details className="pa-more"><summary>More options</summary>
            <div className="grid2">
              <label className="f">Transport<select value={sip.transport} onChange={put('transport')}><option value="udp">UDP (most providers)</option><option value="tcp">TCP</option><option value="tls">TLS</option></select></label>
              <label className="f">How numbers are dialed<select value={sip.dialAs} onChange={put('dialAs')}><option value="1">1 512 555 0100 (most providers)</option><option value="+1">+1 512 555 0100</option><option value="10">512 555 0100</option></select></label>
              <label className="f">Dialing prefix<input value={sip.prefix} onChange={put('prefix')} maxLength={10} /></label>
            </div></details>
          <div className="muted">SIP numbers can call and be called, with recording, greetings, hold and voicemail. Texts only work with Twilio.</div>
        </>
      )}
      <div className="row"><button className="btn primary" disabled={busy}>{busy ? (kind === 'sip' ? 'Signing in...' : 'Connecting...') : old ? 'Save' : 'Connect'}</button><button type="button" className="btn" onClick={close}>Cancel</button>{err && <span className="err">{err}</span>}</div>
    </form>
  );
}

function AddNumber({ c, how, people, close, done }: { c: Connection; how: 'have' | 'buy' | 'sip'; people: Person[]; close: () => void; done: (msg: string) => void }) {
  const { projects, projectId } = useSession();
  const [have, setHave] = useState<TwilioNumber[] | null>(null);
  const [area, setArea] = useState('');
  const [found, setFound] = useState<{ price: { amount: string; currency: string } | null; numbers: { phone: string; city: string }[] } | null>(null);
  const [pick, setPick] = useState('');
  // at many providers the SIP username is the phone number
  const [f, setF] = useState({ label: '', projectId: projectId ?? '', userIds: [] as string[], phone: how === 'sip' && /^\+?1?\d{10}$/.test(c.sip?.username ?? '') ? c.sip!.username : '' });
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const loadHave = () => get<{ numbers: TwilioNumber[] }>(`/api/phone/connections/${c.id}/numbers`).then((r) => setHave(r.numbers)).catch((e) => setErr((e as Error).message));
  useEffect(() => { if (how === 'have') loadHave(); }, []);
  useEffect(() => {
    if (how !== 'buy' || area.length !== 3) { setFound(null); return; }
    let off = false;
    setPick(''); setErr(''); setBusy('Looking...');
    get(`/api/phone/connections/${c.id}/search?area=${area}`).then((r) => { if (!off) setFound(r); }).catch((e) => { if (!off) setErr((e as Error).message); }).finally(() => { if (!off) setBusy(''); });
    return () => { off = true; };
  }, [area]);
  const chosen = have?.find((n) => n.sid === pick);
  const price = found?.price ? `${found.price.currency === 'USD' ? '$' : `${found.price.currency} `}${Number(found.price.amount).toFixed(2)} a month` : null;
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(''); setBusy('Saving...');
    const own = { projectId: f.projectId, label: f.label, userIds: f.userIds };
    try {
      const r = await api('POST', `/api/phone/connections/${c.id}/numbers`, how === 'have' ? { from: 'twilio', sid: pick, ...own } : how === 'buy' ? { from: 'buy', phone: pick, ...own } : { from: 'sip', phone: f.phone, ...own });
      done(`${showPhone(r.number.phone)} is ready in the CRM.`);
      setPick(''); setF({ ...f, label: '', phone: '' });
      if (how === 'have') loadHave(); else if (how === 'buy') { setArea(''); setFound(null); }
    } catch (x) { setErr((x as Error).message); }
    setBusy('');
  };
  const team = people.filter((p) => !p.projects || p.projects.includes(f.projectId));
  const ready = how === 'sip' || !!pick;
  return (
    <form className="card pa-add" onSubmit={save} autoComplete="off">
      <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{how === 'buy' ? 'Buy a number' : how === 'have' ? `Numbers in ${c.label}` : `Add a number from ${c.label}`}</h2><button type="button" className="btn small" onClick={close}>Close</button></div>
      {how === 'have' && (have === null ? !err && <div className="muted">Loading...</div> : (
        <>
          {!have.length && <div className="muted">There are no numbers in this Twilio account yet. You can buy one instead.</div>}
          <div className="pa-pick">{have.map((n) => (
            <button type="button" key={n.sid} disabled={n.inCrm} aria-pressed={pick === n.sid} className={pick === n.sid ? 'on' : ''} onClick={() => { setPick(n.sid); setF({ ...f, label: n.name && n.name !== n.phone && !/^\(?\d/.test(n.name) ? n.name : '' }); }}>
              <b>{showPhone(n.phone)}</b><span>{n.inCrm ? 'In the CRM already' : n.usedBy ? `Used by ${n.usedBy}` : n.name && !/^\+?\(?\d/.test(n.name) ? n.name : 'Not used yet'}</span></button>
          ))}</div>
          {chosen?.usedBy && <div className="pa-warn"><b>This number works with {chosen.usedBy} today.</b> Once it is in the CRM, new calls and texts to it come here and no longer go there. Take it out of the CRM and it goes back.</div>}
        </>
      ))}
      {how === 'buy' && (
        <>
          <div className="row"><label className="f">Area code<input inputMode="numeric" maxLength={3} placeholder="512" value={area} style={{ width: 110 }} onChange={(e) => setArea(e.target.value.replace(/\D/g, ''))} autoFocus /></label>
            <span className="muted" style={{ alignSelf: 'end', paddingBottom: 10 }}>{busy === 'Looking...' ? busy : found && !found.numbers.length ? 'No numbers free with this area code. Try one nearby.' : found ? 'All of these can call and text.' : 'Customers pick up local numbers more often.'}</span></div>
          {found && <div className="pa-pick">{found.numbers.map((n) => <button type="button" key={n.phone} aria-pressed={pick === n.phone} className={pick === n.phone ? 'on' : ''} onClick={() => setPick(n.phone)}><b>{showPhone(n.phone)}</b><span>{n.city}</span></button>)}</div>}
        </>
      )}
      {how === 'sip' && <div className="grid2"><label className="f">Phone number your provider gave you<input type="tel" placeholder="(512) 555-0100" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required /></label></div>}
      {ready && (
        <>
          <div className="grid2"><label className="f">Name it<input placeholder="Main line" maxLength={60} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></label>
            <label className="f">Project<select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value, userIds: [] })} required>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label></div>
          <div><div className="muted" style={{ marginBottom: 6 }}>Who gets it</div><div className="row" style={{ gap: 14 }}>{team.map((p) => <label key={p.id} className="row" style={{ gap: 6, fontSize: 14 }}><input type="checkbox" className="tick" checked={f.userIds.includes(p.id)} onChange={(e) => setF({ ...f, userIds: e.target.checked ? [...f.userIds, p.id] : f.userIds.filter((x) => x !== p.id) })} />{p.name}</label>)}</div></div>
          <div className="row"><button className="btn primary" disabled={!!busy || !f.projectId}>{how === 'buy' ? `Buy ${showPhone(pick)}${price ? ` for ${price}` : ''}` : 'Add to the CRM'}</button>{how === 'buy' && <span className="muted">Twilio charges your account right away. Texting in the US also needs an approved A2P campaign in Twilio.</span>}</div>
        </>
      )}
      {err && <div className="err">{err}</div>}
    </form>
  );
}
