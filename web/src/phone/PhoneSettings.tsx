import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, get, when, workspaceHeader } from '../api';
import { useSession } from '../session';
import { toPhoneWav } from './sound';
import { showPhone, type Greeting, type GreetingKind, type MyNumber, type OpenHours, type ProjectPhone } from './types';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ZONES = [['America/New_York', 'Eastern'], ['America/Chicago', 'Central'], ['America/Denver', 'Mountain'], ['America/Phoenix', 'Arizona'], ['America/Los_Angeles', 'Pacific'], ['America/Anchorage', 'Alaska'], ['Pacific/Honolulu', 'Hawaii']];
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const timeName = (t: string) => { const h = Number(t.slice(0, 2)); return `${h % 12 || 12}:${t.slice(3)} ${h < 12 ? 'AM' : 'PM'}`; };
const changed = () => window.dispatchEvent(new Event('crm:numbers-changed'));

/** Project settings, Phone: how this project's numbers behave, and what its callers hear. */
export default function PhoneSettings({ id }: { id: string }) {
  const { user } = useSession();
  const [search] = useSearchParams();
  const [d, setD] = useState<ProjectPhone | null>(null);
  const [cur, setCur] = useState(search.get('number') ?? '');
  const [err, setErr] = useState('');
  const load = () => get<ProjectPhone>(`/api/projects/${id}/phone`).then(setD).catch((e) => setErr((e as Error).message));
  useEffect(() => { load(); }, [id]);
  if (!d) return err ? <div className="err">{err}</div> : null;
  const n = d.numbers.find((x) => x.id === cur) ?? d.numbers[0];
  return (
    <>
      {n ? (
        <div className="ps-grid">
          <div className="card ps-list">
            {d.numbers.map((x) => <button key={x.id} className={x === n ? 'on' : ''} aria-pressed={x === n} onClick={() => setCur(x.id)}><b>{x.label}</b><span>{showPhone(x.phone)}</span></button>)}
            {user.role === 'admin' && <Link to="/admin/phone">Add or assign numbers</Link>}
          </div>
          <NumberSettings key={n.id} n={n} people={d.people} reload={() => { load(); changed(); }} />
        </div>
      ) : <div className="card muted">This project has no phone number yet. {user.role === 'admin' ? <Link to="/admin/phone">Set up phone numbers</Link> : 'An admin can add one in Admin, Phone numbers.'} You can already prepare the greetings below.</div>}
      <Greetings id={id} list={d.greetings} numbers={d.numbers} onChange={(greetings) => { setD({ ...d, greetings }); changed(); }} />
    </>
  );
}

function Switch({ on, label, flip }: { on: boolean; label: string; flip: () => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch${on ? ' on' : ''}`} onClick={flip}><span /></button>;
}
function Row({ t, d, children }: { t: string; d: string; children?: React.ReactNode }) {
  return <div className="ps-row"><div><b>{t}</b><div className="muted">{d}</div></div>{children}</div>;
}

type Tab = 'general' | 'users' | 'hours' | 'flow' | 'recording';
const TABS: [Tab, string][] = [['general', 'General'], ['users', 'Users'], ['hours', 'Business hours'], ['flow', 'Call flow'], ['recording', 'Recording']];

/** Every change is saved right away. */
function NumberSettings({ n, people, reload }: { n: MyNumber; people: { id: string; name: string }[]; reload: () => void }) {
  const { user } = useSession();
  const [tab, setTab] = useState<Tab>('general');
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const [hours, setHours] = useState<OpenHours[] | null>(n.hours);
  const save = async (x: object) => { setMsg(''); setErr(''); try { await api('PATCH', `/api/phone/numbers/${n.id}`, x); setMsg('Saved'); reload(); } catch (e) { setErr((e as Error).message.replace(/^hours\.(\d)[^:]*/, (_, i) => DAYS[Number(i)])); } };
  const saveHours = (h: OpenHours[] | null) => { setHours(h); save({ hours: h }); };
  const day = (i: number, x: Partial<OpenHours>) => saveHours(hours!.map((d, j) => (j === i ? { ...d, ...x } : d)));
  const sip = n.kind === 'sip';
  return (
    <div className="card ps-card">
      <div className="tabs">{TABS.map(([t, l]) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => { setTab(t); setMsg(''); setErr(''); }}>{l}</button>)}<div style={{ flex: 1 }} /><span className={err ? 'err' : 'ok'} role="status" style={{ alignSelf: 'center' }}>{err || msg}</span></div>
      {tab === 'general' && (
        <>
          <Row t="Name" d="How your team sees this number in the CRM."><input aria-label="Name" defaultValue={n.label} maxLength={60} style={{ width: 220 }} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== n.label) save({ label: v }); }} /></Row>
          <Row t="Texts" d={sip ? 'SIP numbers cannot text. Use a Twilio number for texts.' : 'Texts to US numbers need an approved A2P campaign with this number in it. That is done in Twilio; until then the phone companies block them.'} />
          <Row t="Time zone" d="For business hours."><select aria-label="Time zone" value={n.time_zone} onChange={(e) => save({ time_zone: e.target.value })}>{!ZONES.some(([z]) => z === n.time_zone) && <option value={n.time_zone}>{n.time_zone}</option>}{ZONES.map(([z, l]) => <option key={z} value={z}>{l}</option>)}</select></Row>
        </>
      )}
      {tab === 'users' && (
        <>
          <Row t="Who has this number" d="They can call and text from it, and it rings for them.">{user.role === 'admin' && <Link className="btn small with-icon" to="/admin/phone">Change</Link>}</Row>
          {n.users.map((u) => <div key={u} className="list-item"><div className="avatar">{people.find((p) => p.id === u)?.name[0]?.toUpperCase()}</div>{people.find((p) => p.id === u)?.name}</div>)}
          {!n.users.length && <div className="err">Nobody has this number yet, so calls to it go straight to voicemail.</div>}
        </>
      )}
      {tab === 'hours' && (
        <>
          <Row t="Only ring during business hours" d={hours ? `Outside these hours calls go ${sip ? 'to your provider’s voicemail' : 'straight to voicemail'}. ${ZONES.find(([z]) => z === n.time_zone)?.[1] ?? n.time_zone} time.` : 'Off. It rings at any time of day.'}>
            <Switch on={!!hours} label="Business hours" flip={() => saveHours(hours ? null : DAYS.map((d) => ({ on: d !== 'Sunday', from: '09:00', to: '18:00' })))} /></Row>
          {hours?.map((h, i) => (
            <div key={i} className="ps-day"><label className="row" style={{ gap: 10 }}><input type="checkbox" className="tick" checked={h.on} onChange={(e) => day(i, { on: e.target.checked })} />{DAYS[i]}</label>
              {h.on ? <><select aria-label={`${DAYS[i]} from`} value={h.from} onChange={(e) => day(i, { from: e.target.value })}>{TIMES.map((t) => <option key={t} value={t}>{timeName(t)}</option>)}</select><span className="muted">to</span>
                <select aria-label={`${DAYS[i]} until`} value={h.to} onChange={(e) => day(i, { to: e.target.value })}>{TIMES.map((t) => <option key={t} value={t}>{timeName(t)}</option>)}</select></> : <span className="muted">Closed</span>}</div>
          ))}
        </>
      )}
      {tab === 'flow' && (
        <>
          <Row t="1. Greeting" d={sip ? 'Your SIP provider answers first, so the welcome message is set up there.' : 'The welcome message plays first, then the recording notice. You change them below.'} />
          <div className="ps-row col"><b>2. Who rings</b>
            {([['owner', 'Their salesperson first, then everyone', 'The person who has that lead gets 15 seconds, then the others ring too.'], ['all', 'Everyone at once', 'The first to answer gets the call.']] as const).map(([k, t, d]) => (
              <label key={k} className="ps-radio"><input type="radio" name={`ring-${n.id}`} checked={n.ring_rule === k} onChange={() => save({ ring_rule: k })} /><span>{t}<span className="muted">{d}</span></span></label>))}</div>
          {!sip && <Row t="3. How long it rings" d="Then the call goes to voicemail."><select aria-label="How long it rings" value={n.ring_seconds} onChange={(e) => save({ ring_seconds: Number(e.target.value) })}>{[...new Set([15, 25, 40, 60, n.ring_seconds])].sort((a, b) => a - b).map((s) => <option key={s} value={s}>{s} seconds</option>)}</select></Row>}
          <Row t={sip ? '3. If nobody answers' : '4. If nobody answers'} d={sip ? 'Your SIP provider decides, usually its own voicemail.' : 'The voicemail message plays, and they can leave a message of up to 3 minutes.'} />
        </>
      )}
      {tab === 'recording' && (
        <>
          <Row t="Record calls" d="Every call to and from this number is recorded and saved in the conversation."><Switch on={n.record} label="Record calls" flip={() => save({ record: !n.record })} /></Row>
          {n.record && <Row t="Recording notice" d="Plays your “this call is recorded” message: before it rings when they call, and right after they pick up when you call."><Switch on={n.notice} label="Recording notice" flip={() => save({ notice: !n.notice })} /></Row>}
          {n.record && !n.notice && <div className="pa-warn">Customers are not told they are recorded. California, Florida, Illinois and other states require you to tell them.</div>}
        </>
      )}
    </div>
  );
}

const GREETINGS: [GreetingKind, string, string, string][] = [
  ['welcome', 'Welcome message', 'Plays as soon as a customer calls.', 'Callers go straight to ringing.'],
  ['notice', 'Recording notice', 'Tells the customer the call is recorded, on calls that are.', 'Customers are not told. California, Florida, Illinois and other states require it.'],
  ['hold', 'Hold', 'Plays when you put someone on hold.', 'The customer hears silence while on hold.'],
  ['voicemail', 'Voicemail', 'Plays when nobody answers, you are closed, or the person is muted. Then they can leave a message.', 'Without it there is no voicemail: the call just ends.'],
];

function Greetings({ id, list, numbers, onChange }: { id: string; list: Greeting[]; numbers: MyNumber[]; onChange: (g: Greeting[]) => void }) {
  const sip = numbers.some((n) => n.kind === 'sip');
  return (
    <>
      <div><h2 style={{ margin: 0 }}>Greetings and hold</h2><div className="muted">Only for this project. Everyone in it can change them.</div></div>
      {sip && <div className="pa-warn">On SIP numbers only your own uploaded audio plays, and only the recording notice and hold (the ready-made music works too). The welcome message and voicemail are set up at your SIP provider. Without an uploaded recording notice, calls on SIP numbers with the notice on are not recorded.</div>}
      <div className="ps-greetings">{GREETINGS.map(([kind, title, about, off]) => <GreetingCard key={kind} id={id} g={list.find((x) => x.kind === kind)!} title={title} about={about} off={off} onChange={onChange} />)}</div>
    </>
  );
}

function GreetingCard({ id, g, title, about, off, onChange }: { id: string; g: Greeting; title: string; about: string; off: string; onChange: (g: Greeting[]) => void }) {
  const [mode, setMode] = useState(g.mode);
  const [body, setBody] = useState(g.body);
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const url = `/api/projects/${id}/greetings/${g.kind}`;
  const run = async (what: string, f: () => Promise<{ greetings: Greeting[] }>) => { setErr(''); setMsg(''); setBusy(what); try { onChange((await f()).greetings); setMsg('Saved'); } catch (e) { setErr((e as Error).message); } setBusy(''); };
  const save = (x: object) => run('Saving...', () => api('PUT', url, x));
  const upload = (file: File) => run('Uploading...', async () => {
    const f = new FormData();
    f.append('file', await toPhoneWav(file), file.name);
    const r = await fetch(`${url}/audio`, { method: 'POST', body: f, headers: workspaceHeader() });
    const b = await r.json().catch(() => null);
    if (!r.ok) throw new Error(b?.error ?? 'The upload did not work');
    return b;
  });
  const modes: [Greeting['mode'], string][] = [...(g.kind === 'hold' ? [['music', 'Ready-made music'] as [Greeting['mode'], string]] : []), ['file', 'My own audio'], ['text', 'Type a message']];
  // your own audio is chosen by uploading it, unless there is one already
  const pick = (m: Greeting['mode']) => { setMode(m); setErr(''); if (m !== g.mode && (m !== 'file' || g.file_name)) save({ mode: m, ...(m === 'text' ? { body } : {}) }); };
  return (
    <section className="card ps-greeting">
      <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}><div style={{ flex: 1 }}><h2 style={{ margin: 0 }}>{title}</h2><div className="muted">{about}</div></div><Switch on={g.is_on} label={title} flip={() => save({ is_on: !g.is_on })} /></div>
      {g.is_on ? (
        <>
          <div className="row" style={{ gap: 8 }}>{modes.map(([m, l]) => <button key={m} type="button" className={`btn small ps-mode${mode === m ? ' on' : ''}`} aria-pressed={mode === m} onClick={() => pick(m)}>{l}</button>)}</div>
          {mode === 'file' && (
            <div className="ps-file">
              <span><b>{g.file_name ?? 'No audio yet'}</b><span className="muted">{g.file_name ? 'This is how it sounds on the phone.' : 'MP3, WAV or a voice memo from your phone. The change happens once it is uploaded.'}</span></span>
              {g.file_name && <audio controls preload="none" src={`${url}/audio?v=${encodeURIComponent(g.updated_at ?? '')}`} />}
              <label className="btn">{g.file_name ? 'Replace' : 'Upload audio'}<input type="file" accept="audio/*,.mp3,.wav,.m4a" aria-label={`Upload audio for ${title}`} disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f); }} /></label>
            </div>
          )}
          {mode === 'text' && <label className="f">A computer voice reads this<textarea rows={3} maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} onBlur={() => { if (body.trim() !== g.body) save({ mode: 'text', body }); }} /></label>}
          {mode === 'music' && <div className="muted">Calm music, the same in every project.</div>}
        </>
      ) : <div className="muted">{off}</div>}
      <div className={err ? 'err' : 'muted'} role="status">{err || busy || msg || (g.updated_at ? `Changed ${when(g.updated_at)}` : '')}</div>
    </section>
  );
}
