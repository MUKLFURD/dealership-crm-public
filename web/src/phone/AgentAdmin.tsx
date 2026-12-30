import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, get, workspaceHeader } from '../api';
import { useFileDrop } from '../lib/fileDrop';
import { useSession } from '../session';
import VariableHelp from '../components/VariableHelp';
import { tryTalk, type Said, type TryTalk } from './tryTalk';
import { clock, middle, seconds, showPhone } from './types';

type Mode = 'unanswered' | 'closed' | 'always';
interface Agent {
  id: string; name: string; active: boolean; instructions: string; opening: string; guide: string; mode: Mode; model: string; voice: string; pace: 'fast' | 'calm';
  tell_prices: boolean; transfer: boolean; projects: string[]; problems: string[]; speeds: { model: string; calls: number; typical: number; slow: number }[];
}
interface Data { agents: Agent[]; key: 'own' | 'settings' | null; models: string[]; voices: string[]; localVoices: string[]; local: { address: string; hasKey: boolean } | null }
interface Lesson { id: string; name: string; status: 'working' | 'ready' | 'failed'; transcript: string; error: string | null }
interface OldCall { id: string; started_at: string; seconds: number; direction: 'in' | 'out'; phone: string; user_name: string | null; project: string; used: boolean }

const MODES: [Mode, string, string][] = [
  ['unanswered', 'When nobody answers, or you are closed', 'Your team rings first. The AI takes the call instead of voicemail.'],
  ['closed', 'Only when you are closed', 'During business hours unanswered calls go to voicemail, as now.'],
  ['always', 'Every call, first', 'It can put the caller through to your team.'],
];
const MODEL_NAMES: Record<string, string> = { 'gpt-live-1.2': 'OpenAI GPT-Live 1.2 (answers soonest)', 'gpt-live-1.1': 'OpenAI GPT-Live 1.1', 'gpt-realtime-2.1': 'OpenAI GPT-Realtime 2.1', 'gpt-realtime-2.1-mini': 'OpenAI GPT-Realtime 2.1 mini (cheaper)', local: 'Your own computer' };
const VOICE_NOTES: Record<string, string> = { marin: ' (best quality)', cedar: ' (best quality)', aiden: ' (man, American)', ryan: ' (man)', serena: ' (woman, slight accent)', vivian: ' (woman, slight accent)' };
const EXAMPLE = 'Example:\nYou answer the phone for [dealership name]. Be friendly and short.\nFind out which car they are calling about, then their name.\nIf they want to visit, ask for a day and time.\nNever offer a discount.';

function Switch({ on, label, flip }: { on: boolean; label: string; flip: () => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch${on ? ' on' : ''}`} onClick={flip}><span /></button>;
}

/** Admin, AI phone agent: what it says and does, which calls it takes, and learning from the team's real calls. */
export default function AgentAdmin() {
  const [search, setSearch] = useSearchParams();
  const [d, setD] = useState<Data | null>(null);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState('');
  const load = () => get<Data>('/api/phone/agents').then(setD).catch((e) => setErr((e as Error).message));
  useEffect(() => { load(); }, []);
  if (!d) return err ? <div className="err">{err}</div> : null;
  const a = d.agents.find((x) => x.id === search.get('id')) ?? d.agents[0];
  const create = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('');
    try { const r = await api('POST', '/api/phone/agents', { name }); await load(); setSearch({ id: r.agent.id }); setAdding(false); setName(''); } catch (x) { setErr((x as Error).message); }
  };
  return (
    <>
      {(!a || adding) && (
        <form className="card ag-card" onSubmit={create} style={{ maxWidth: 620 }}>
          <div><h2>{a ? 'Another AI phone agent' : 'An AI agent that answers calls'}</h2><div className="muted">It becomes a member you assign to projects, like anyone on your team. It stays off until you turn it on.</div></div>
          <label className="f">Its name, which callers hear<input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Mia" /></label>
          <div className="row"><button className="btn primary" disabled={!name.trim()}>Add AI agent</button>{adding && <button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button>}{err && <span className="err">{err}</span>}</div>
        </form>
      )}
      {a && <Setup key={a.id} a={a} d={d} reload={load} pick={(id) => setSearch({ id })} add={() => setAdding(true)} />}
    </>
  );
}

function Setup({ a, d, reload, pick, add }: { a: Agent; d: Data; reload: () => Promise<unknown>; pick: (id: string) => void; add: () => void }) {
  const { projects } = useSession();
  const [text, setText] = useState({ instructions: a.instructions, opening: a.opening });
  const [guide, setGuide] = useState(a.guide);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const run = async (f: () => Promise<unknown>, done = 'Saved') => { setMsg(''); setErr(''); try { await f(); setMsg(done); await reload(); return true; } catch (e) { setErr((e as Error).message); return false; } };
  const save = (x: Partial<Agent>) => run(() => api('PATCH', `/api/phone/agents/${a.id}`, x));
  const textChanged = text.instructions !== a.instructions || text.opening !== a.opening;
  return (
    <>
      <div className="card row" style={{ gap: 14 }}>
        <div className="avatar">{a.name[0]?.toUpperCase()}</div>
        <div style={{ flex: 1, minWidth: 180 }}>
          {d.agents.length > 1 ? <select aria-label="AI agent" value={a.id} onChange={(e) => pick(e.target.value)}>{d.agents.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select> : <b>{a.name}</b>}
          <div className="muted">{a.active ? 'On. It takes calls the way you set below.' : 'Off. Callers do not hear it.'}</div>
        </div>
        <span className={err ? 'err' : 'ok'} role="status">{err || msg}</span>
        <button className="btn small" onClick={add}>Add another</button>
        <Switch on={a.active} label={`${a.name} is on`} flip={() => run(() => api('PATCH', `/api/users/${a.id}`, { active: !a.active }), a.active ? 'Turned off' : 'Turned on')} />
      </div>
      {a.problems.length > 0 && <div className="card ag-todo"><b>{a.active ? 'It cannot take every call yet' : 'Before you turn it on'}</b><ul>{a.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
      <div className="ag-cols">
        <div>
          <div className="card ag-card">
            <div><h2>What it should do</h2><div className="muted">Your own text. It already knows each project’s address, policies and cars for sale, and how to talk like a person on the phone.</div></div>
            <VariableHelp />
            <textarea aria-label="What it should do" rows={12} maxLength={20000} value={text.instructions} placeholder={EXAMPLE} onChange={(e) => setText({ ...text, instructions: e.target.value })} />
            <label className="f">First thing it says, after the project’s welcome message<input value={text.opening} maxLength={500} placeholder={`Hi, this is ${a.name}. Which car are you calling about?`} onChange={(e) => setText({ ...text, opening: e.target.value })} /></label>
            <div className="row"><button className="btn primary" disabled={!textChanged} onClick={() => save(text)}>Save text</button>{textChanged && <span className="muted">Not saved yet</span>}</div>
          </div>
          <Learn a={a} guide={guide} setGuide={setGuide} saveGuide={() => save({ guide })} />
        </div>
        <div>
          <Talk a={a} hasKey={a.model === 'local' ? !!d.local : !!d.key} unsaved={textChanged || guide !== a.guide} />
          <div className="card ag-card">
            <h2>When it picks up</h2>
            {MODES.map(([m, t, x]) => <label key={m} className="ag-pick"><input type="radio" name="mode" checked={a.mode === m} onChange={() => save({ mode: m })} /><span>{t}<div className="muted">{x}</div></span></label>)}
          </div>
          <div className="card ag-card">
            <div><h2>Projects</h2><div className="muted">It answers calls on the SIP numbers of these projects. Each project’s welcome message plays first and should say that an AI assistant answers and that the call is recorded.</div></div>
            {projects.map((p) => {
              const on = a.projects.includes(p.id);
              return <div key={p.id} className="row" style={{ justifyContent: 'space-between' }}><label className="ag-pick"><input type="checkbox" checked={on} onChange={() => run(() => api(on ? 'DELETE' : 'PUT', `/api/projects/${p.id}/members/${a.id}`, on ? undefined : { inRotation: false }))} /><span>{p.name}</span></label>
                <Link className="ag-link" to={`/projects/${p.id}?tab=phone`}>Welcome message</Link></div>;
            })}
          </div>
          <div className="card ag-card">
            <div><h2>What it may do</h2><div className="muted">It always writes down who called and what they want, as a lead, and marks the call for a call back.</div></div>
            <label className="ag-pick"><input type="checkbox" checked={a.tell_prices} onChange={() => save({ tell_prices: !a.tell_prices })} /><span>Tell the listed price of a car<div className="muted">Never a discount, a monthly payment or a trade-in value.</div></span></label>
            <label className="ag-pick"><input type="checkbox" checked={a.transfer} onChange={() => save({ transfer: !a.transfer })} /><span>Put callers through to your team<div className="muted">During business hours. If nobody answers, they get voicemail.</div></span></label>
          </div>
          <VoiceCard a={a} d={d} save={save} saveKey={(apiKey) => run(() => api('PUT', '/api/phone/agents-key', { apiKey }))} saveLocal={(address, key) => run(() => api('PUT', '/api/phone/agents-local', { address, key: key || undefined }))} />
        </div>
      </div>
    </>
  );
}

const modelName = (m: string) => (MODEL_NAMES[m] ?? m).replace(/ \(.*/, '').replace('OpenAI ', '');
const near = (ms: number) => (ms <= 50 ? 'That is as good as it gets.' : ms <= 110 ? 'That is fine.' : 'A server closer to OpenAI would take most of that off every answer.');

/** The computer with the graphics card that runs the voice AI (deploy/local-voice). */
function LocalCard({ local, save }: { local: Data['local']; save: (address: string, key: string) => Promise<boolean> }) {
  const [address, setAddress] = useState(local?.address ?? '');
  const [key, setKey] = useState('');
  const [state, setState] = useState('');
  const check = async () => {
    setState('Checking...');
    try { const { ms, calls } = await get<{ ms: number; calls: number }>('/api/phone/agents-local/check'); setState(`It is ready. ${ms} ms there and back, ${calls} call${calls === 1 ? '' : 's'} at a time.`); } catch (e) { setState((e as Error).message); }
  };
  return <>
    <div className="muted">Calls stay on your own computer and cost nothing per minute. It has to be on all the time. If it cannot be reached, or is already on another call, the call goes to your team and then to voicemail.</div>
    <label className="f">Address of that computer<input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="100.101.102.103" /></label>
    <label className="f">Its key<input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={local?.hasKey ? 'Saved. Type a new one to change it' : 'The installer shows it at the end'} /></label>
    <div className="row"><button className="btn primary" disabled={address.trim() === (local?.address ?? '') && !key.trim()} onClick={async () => { if (await save(address, key.trim())) { setKey(''); setState(''); } }}>Save</button>
      <button className="btn" disabled={!local} onClick={check}>Check the connection</button><span className="muted" role="status" style={{ flex: 1, minWidth: 160 }}>{state}</span></div>
  </>;
}

function VoiceCard({ a, d, save, saveKey, saveLocal }: { a: Agent; d: Data; save: (x: Partial<Agent>) => void; saveKey: (key: string) => Promise<boolean>; saveLocal: (address: string, key: string) => Promise<boolean> }) {
  const local = a.model === 'local';
  const [key, setKey] = useState('');
  const [open, setOpen] = useState(!d.key);
  const [far, setFar] = useState('');
  const measure = async () => { setFar('Measuring...'); try { const { ms } = await get<{ ms: number }>('/api/phone/agents-distance'); setFar(`${ms} ms from your server to OpenAI and back. ${near(ms)}`); } catch (e) { setFar((e as Error).message); } };
  const models = d.models.includes(a.model) ? d.models : [a.model, ...d.models];
  return (
    <div className="card ag-card">
      <div><h2>Voice and AI model</h2><div className="muted">Calls need an AI that listens and speaks: one from OpenAI, or one on your own computer with a strong graphics card.</div></div>
      <label className="f">Voice<select value={a.voice} onChange={(e) => save({ voice: e.target.value })}>{(local ? d.localVoices : d.voices).map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}{VOICE_NOTES[v]}</option>)}</select></label>
      <label className="f">Model<select value={a.model} onChange={(e) => { if (e.target.value !== 'other') return save({ model: e.target.value }); const m = prompt('The model name, the way OpenAI writes it')?.trim(); if (m) save({ model: m }); }}>
        {models.map((m) => <option key={m} value={m}>{MODEL_NAMES[m] ?? m}</option>)}<option value="other">Another OpenAI voice model...</option></select></label>
      <label className="f">How fast it answers<select value={a.pace} onChange={(e) => save({ pace: e.target.value as Agent['pace'] })}><option value="fast">Right away (may cut in when someone pauses)</option><option value="calm">Gives people more time to think</option></select></label>
      {a.speeds.length > 0 && <div><div className="muted">How long callers waited for an answer</div>{a.speeds.map((s) => <div key={s.model} className="ag-speed"><span>{modelName(s.model)}</span><b>{seconds(s.typical)}</b><span className="muted">9 in 10 within {seconds(s.slow)}, last {s.calls} call{s.calls === 1 ? '' : 's'}</span></div>)}</div>}
      {local ? <LocalCard key={d.local?.address} local={d.local} save={saveLocal} /> : <>
      {d.key && <div className="row"><button className="btn small" onClick={measure}>Check the distance to OpenAI</button><span className="muted" role="status" style={{ flex: 1, minWidth: 160 }}>{far}</span></div>}
      <div className="row"><span className={d.key ? 'muted' : 'err'} style={{ flex: 1 }}>{d.key === 'own' ? 'Uses the OpenAI key saved here.' : d.key ? 'Uses the OpenAI key from AI settings.' : 'No OpenAI key yet.'}</span>
        {!open && <button className="btn small" onClick={() => setOpen(true)}>{d.key === 'own' ? 'Change key' : 'Use another key'}</button>}</div>
      {open && <><label className="f">OpenAI API key<input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-..." /></label>
        <div className="row"><button className="btn primary" disabled={!key.trim()} onClick={async () => { if (await saveKey(key)) { setKey(''); setOpen(false); } }}>Save key</button>
          {d.key === 'own' && <button className="btn" onClick={async () => { if (await saveKey('')) setOpen(false); }}>Remove this key</button>}<span className="muted">Stored encrypted, never shown again.</span></div></>}
      </>}
    </div>
  );
}

const AUDIO = 'audio/*,.mp3,.m4a,.wav,.ogg,.webm,.flac';

/** Real calls become text, and the AI writes from them how this team handles a call. */
function Learn({ a, guide, setGuide, saveGuide }: { a: Agent; guide: string; setGuide: (g: string) => void; saveGuide: () => Promise<boolean> }) {
  const url = `/api/phone/agents/${a.id}`;
  const [d, setD] = useState<{ lessons: Lesson[]; calls: OldCall[] } | null>(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [open, setOpen] = useState('');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [note, setNote] = useState('');
  const load = () => get(`${url}/lessons`).then(setD).catch((e) => setErr((e as Error).message));
  useEffect(() => { load(); }, []);
  const working = !!d?.lessons.some((l) => l.status === 'working');
  useEffect(() => { if (!working) return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [working]);
  const run = async (what: string, f: () => Promise<unknown>) => { setErr(''); setNote(''); setBusy(what); try { await f(); await load(); } catch (e) { setErr((e as Error).message); } setBusy(''); };
  const upload = (files: File[]) => run('Uploading...', async () => {
    for (const x of files) {
      if (x.size > 25 * 1024 * 1024) throw new Error(`${x.name} is bigger than 25 MB. Save it as MP3 first.`);
      const f = new FormData();
      f.append('files', x, x.name);
      const r = await fetch(`${url}/lessons/files`, { method: 'POST', body: f, headers: workspaceHeader() });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'The upload did not work');
    }
  });
  const drop = useFileDrop({ className: 'card ag-card', label: 'Drop call recordings', accept: AUDIO, disabled: !!busy, onFiles: upload, onError: (m) => { if (m) setErr(m); } });
  const write = () => run('Reading the calls. This can take a minute or two...', async () => {
    const r = await api('POST', `${url}/guide`);
    setGuide(r.guide); setNote(`Written from ${r.calls} call${r.calls === 1 ? '' : 's'}. Read it, change what you like, then save.`);
  });
  const ready = d?.lessons.filter((l) => l.status === 'ready').length ?? 0;
  const calls = d?.calls.filter((c) => !c.used) ?? [];
  return (
    <div {...drop}>
      <div><h2>Learn from your calls</h2><div className="muted">Add calls that went well. The AI reads them and writes down how your team handles a call: the order, the questions, the phrases. The agent then follows that. Ten or more good calls work better than one.</div></div>
      <div className="row">
        <label className="btn with-icon" aria-disabled={!!busy} title="Pick recordings, or drag them here">Upload recordings<input type="file" hidden multiple accept={AUDIO} disabled={!!busy} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) upload(f); }} /></label>
        <button className="btn" onClick={() => setPicking(!picking)} aria-expanded={picking}>Pick calls from the CRM</button>
        <span className={err ? 'err' : 'muted'} role="status">{err || busy || note}</span>
      </div>
      {picking && (calls.length ? <>
        <div className="ag-lessons">{calls.map((c) => <label key={c.id} className="ag-pick"><input type="checkbox" checked={picked.includes(c.id)} onChange={() => setPicked(picked.includes(c.id) ? picked.filter((x) => x !== c.id) : [...picked, c.id])} />
          <span>{new Date(c.started_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}, {showPhone(c.phone)}, {clock(c.seconds)}<div className="muted">{[c.user_name, c.direction === 'in' ? 'incoming' : 'outgoing', c.project].filter(Boolean).join(', ')}</div></span></label>)}</div>
        <div><button className="btn primary" disabled={!picked.length || !!busy} onClick={() => run('Adding...', async () => { await api('POST', `${url}/lessons`, { callIds: picked.slice(0, 50) }); setPicked([]); setPicking(false); })}>Add {picked.length || ''} call{picked.length === 1 ? '' : 's'}</button></div>
      </> : <div className="muted">There are no recorded calls of 30 seconds or longer yet. You can upload recordings instead.</div>)}
      {!!d?.lessons.length && <div className="ag-lessons">{d.lessons.map((l) => (
        <div key={l.id}><div className="ag-lesson"><div>{l.name}<div className={l.status === 'failed' ? 'err' : 'muted'}>{l.status === 'working' ? 'Turning it into text...' : l.status === 'failed' ? l.error : 'Ready'}</div></div>
          {l.status === 'ready' && <button className="btn small" aria-expanded={open === l.id} onClick={() => setOpen(open === l.id ? '' : l.id)}>{open === l.id ? 'Hide text' : 'Read'}</button>}
          <button className="btn small" aria-label={`Remove ${l.name}`} onClick={() => run('', () => api('DELETE', `${url}/lessons/${l.id}`))}>Remove</button></div>
          {open === l.id && <div className="ag-text muted">{l.transcript}</div>}</div>))}</div>}
      <div className="row"><button className={`btn${guide ? '' : ' primary'}`} disabled={!ready || !!busy} onClick={() => { if (!guide || confirm('Write the guide again from these calls? It replaces the text in the box. Nothing changes for callers until you save.')) write(); }}>{guide ? 'Write the guide again' : 'Write the guide'}</button>
        <span className="muted">{ready ? `${ready} call${ready === 1 ? '' : 's'} ready` : 'Add calls first'}</span></div>
      {(guide || a.guide) && <><label className="f">How your team handles calls<textarea rows={16} maxLength={30000} value={guide} onChange={(e) => setGuide(e.target.value)} /></label>
        <div className="row"><button className="btn primary" disabled={guide === a.guide} onClick={async () => { if (await saveGuide()) setNote(''); }}>Save guide</button>{guide !== a.guide && <span className="muted">Not saved yet</span>}</div></>}
    </div>
  );
}

function Talk({ a, hasKey, unsaved }: { a: Agent; hasKey: boolean; unsaved: boolean }) {
  const { projects, projectId } = useSession();
  const [picked, setProject] = useState('');
  const project = picked || (a.projects[0] ?? projectId ?? projects[0]?.id ?? '');
  const [state, setState] = useState('');
  const [on, setOn] = useState(false);
  const [said, setSaid] = useState<Said[]>([]);
  const [waits, setWaits] = useState<number[]>([]);
  const talk = useRef<TryTalk | null>(null), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; talk.current?.stop(); }; }, []);
  const start = async () => {
    setOn(true); setSaid([]); setWaits([]); setState('Connecting...');
    try {
      const t = await tryTalk(a, project, { said: setSaid, state: setState, waited: (ms) => setWaits((w) => [...w, ms]), over: (why) => { talk.current = null; setOn(false); setState(why); } });
      if (here.current) talk.current = t; else t.stop();
    } catch (e) { setOn(false); setState((e as Error).message); }
  };
  return (
    <div className="card ag-card">
      <div><h2>Talk to it now</h2><div className="muted">With your microphone, without a phone call. It works while the agent is off, and nothing is saved.{a.model === 'local' ? '' : ' OpenAI charges for it like for a call.'}</div></div>
      {projects.length > 1 && <label className="f">As a caller of<select value={project} disabled={on} onChange={(e) => setProject(e.target.value)}>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      <div className="row">{on ? <button className="btn danger" onClick={() => talk.current?.stop()}>Hang up</button> : <button className="btn primary" disabled={!hasKey || !project} onClick={start}>Start talking</button>}
        <span className="muted" role="status">{state || (!hasKey ? (a.model === 'local' ? 'Save the address of your computer first' : 'Add an OpenAI key first') : unsaved ? 'It uses the last saved text' : '')}</span></div>
      {waits.length > 0 && <div className="ag-speed"><span>Last answer after</span><b>{seconds(waits.at(-1)!)}</b><span className="muted">typical {seconds(middle(waits))}. On a phone call the phone network adds a little.</span></div>}
      {said.length > 0 && <div className="ag-talk">{said.map((x) => <div key={x.id} className={x.who === 'caller' ? 'me' : ''}>{x.text}</div>)}</div>}
    </div>
  );
}
