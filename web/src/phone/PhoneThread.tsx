import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, get, workspaceHeader } from '../api';
import { statusLabel } from '../components/StatusPill';
import type { LeadStatus } from '../api';
import { useFileDrop } from '../lib/fileDrop';
import { usePhone, usePhoneChanges } from './PhoneProvider';
import { Icon } from './icons';
import { clock, fileSize, RESULT_CHOICES, RESULTS, middle, seconds, showPhone, type PhoneCall, type PhoneFile, type PhoneText, type PhoneThread as Thread } from './types';

const EMOJI: [string, string][] = [['😀', 'Smile'], ['😊', 'Happy'], ['😂', 'Laugh'], ['😉', 'Wink'], ['😍', 'Love it'], ['🤔', 'Thinking'], ['😅', 'Oops'], ['👍', 'Thumbs up'], ['👋', 'Wave'], ['🙏', 'Thank you'], ['👏', 'Clap'], ['🤝', 'Handshake'], ['💪', 'Strong'], ['👌', 'OK'], ['🚗', 'Car'], ['🚙', 'SUV'], ['🛻', 'Pickup truck'], ['🔑', 'Key'], ['🔧', 'Wrench'], ['📍', 'Place'], ['📞', 'Phone'], ['📅', 'Date'], ['⏰', 'Time'], ['💵', 'Money'], ['📄', 'Paper'], ['✅', 'Done'], ['🎉', 'Party'], ['❤️', 'Heart']];
/** Unsent texts stay while you look at someone else. */
const drafts = new Map<string, string>();

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export function dayName(iso: string) {
  const d = new Date(iso), days = Math.round((new Date(new Date().toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {}) });
}

/** Everything with one person: calls and texts in order, and a box to write the next text. inLead: on the lead's own page. */
export default function PhoneThread({ id, inLead = false }: { id: string; inLead?: boolean }) {
  const [d, setD] = useState<{ thread: Thread; calls: PhoneCall[]; texts: PhoneText[] } | null>(null);
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef(0);
  const load = useCallback(() => get(`/api/phone/threads/${id}`).then((r) => {
    setD(r); setErr('');
    if (r.thread.unread && document.visibilityState === 'visible') api('POST', `/api/phone/threads/${id}/read`).catch(() => {});
  }).catch((e) => setErr((e as Error).message)), [id]);
  useEffect(() => { shown.current = 0; setD(null); load(); }, [load]);
  usePhoneChanges((e) => { if (e.threadId === id) load(); });
  useEffect(() => { const on = () => { if (document.visibilityState === 'visible') load(); }; document.addEventListener('visibilitychange', on); return () => document.removeEventListener('visibilitychange', on); }, [load]);
  const items = d ? [...d.calls.map((c) => ({ at: c.started_at, call: c, text: null })), ...d.texts.map((t) => ({ at: t.created_at, call: null, text: t }))].sort((a, b) => (a.at < b.at ? -1 : 1)) : [];
  // the newest is at the bottom; stay there when something new arrives
  useLayoutEffect(() => { if (items.length > shown.current && box.current) box.current.scrollTop = box.current.scrollHeight; shown.current = items.length; }, [items.length]);

  if (!d) return err ? <div className="err" style={{ padding: 18 }}>{err}</div> : null;
  let day = '';
  return (
    <div className={`pt${inLead ? ' in-lead' : ''}`}>
      <Head t={d.thread} inLead={inLead} reload={load} />
      <div className="pt-items" ref={box}>
        {items.map((x) => {
          const name = dayName(x.at), first = name !== day;
          day = name;
          return (
            <div key={x.call?.id ?? x.text!.id} className="pt-item">
              {first && <div className="pt-day"><span>{name}</span></div>}
              {x.call ? <CallBubble c={x.call} /> : <TextBubble t={x.text!} />}
            </div>
          );
        })}
        {!items.length && <div className="muted" style={{ margin: 'auto' }}>No calls or texts yet.</div>}
      </div>
      <Composer key={id} t={d.thread} />
    </div>
  );
}

function Head({ t, inLead, reload }: { t: Thread; inLead: boolean; reload: () => void }) {
  const phone = usePhone();
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [err, setErr] = useState('');
  const run = async (f: () => Promise<unknown>) => { setErr(''); try { await f(); } catch (e) { setErr((e as Error).message); } };
  const mute = (until: string | null) => run(async () => { setMenu(false); await api('PUT', `/api/phone/threads/${t.id}/mute`, { until }); reload(); });
  const later = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();
  const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); return d.toISOString(); };
  const hidden = t.phone === 'hidden';
  const askName = () => { const n = prompt('Their name')?.trim(); return n ? { first_name: n.split(/\s+/)[0], last_name: n.split(/\s+/).slice(1).join(' ') } : null; };
  const save = () => run(async () => {
    const who = t.known ? { first_name: t.name.split(' ')[0], last_name: t.name.split(' ').slice(1).join(' ') } : askName();
    if (who) { await api('POST', `/api/projects/${t.project_id}/contacts`, { ...who, phone: showPhone(t.phone) }); reload(); }
  });
  const addLead = () => run(async () => {
    const who = t.known ? { first_name: t.name.split(' ')[0], last_name: t.name.split(' ').slice(1).join(' ') } : askName();
    if (who) { const r = await api('POST', '/api/leads', { projectId: t.project_id, channel: 'call', ...who, phone: showPhone(t.phone) }); navigate(`/leads/${r.lead.id}`); }
  });
  const us = /^\+1\d{10}$/.test(t.phone);
  const sub = [t.car, t.state, t.stage && statusLabel(t.stage as LeadStatus)].filter(Boolean).join(', ');
  return (
    <>
      <div className="pt-head">
        <div className="pt-who"><div className="n">{t.name} {t.known && !hidden && <span>{showPhone(t.phone)}</span>}</div>
          <div className="muted">{t.lead_id ? sub : `${t.contact ? 'In your contacts' : 'Not in your leads yet'}${t.state ? `, ${t.state}` : ''}`}</div></div>
        {!hidden && <button className="btn ph-call" onClick={() => phone.call(t.phone)}><Icon name="phone" size={15} />Call</button>}
        <div className="pt-menu">
          <button className="btn with-icon" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="bell" size={15} />{t.muted ? 'Muted' : 'Mute'}</button>
          {menu && (
            <div className="pt-pop">
              {t.muted ? <button onClick={() => mute(null)}>Unmute</button> : <><button onClick={() => mute(later(1))}>For 1 hour</button><button onClick={() => mute(tomorrow())}>Until tomorrow</button><button onClick={() => mute('forever')}>Until I unmute</button></>}
              <div className="muted">Their calls go to voicemail without ringing, and their texts make no sound. Everything still shows here.</div>
            </div>
          )}
        </div>
        {!inLead && us && (t.contact ? <Link className="btn with-icon" to="/contacts">✓ In contacts</Link> : <button className="btn" onClick={save}>Save contact</button>)}
        {!inLead && us && (t.lead_id ? <Link className="btn primary go-lead" to={`/leads/${t.lead_id}`}>Go to lead</Link> : <button className="btn" onClick={addLead}>Add as lead</button>)}
      </div>
      {err && <div className="err" style={{ padding: '8px 18px' }}>{err}</div>}
      {t.muted && <div className="pt-note"><span>Muted {t.muted_until ? `until ${dayName(t.muted_until) === 'Today' ? '' : `${new Date(t.muted_until).toLocaleDateString([], { month: 'short', day: 'numeric' })}, `}${time(t.muted_until)}` : 'until you unmute'}. Calls go to voicemail and texts make no sound.</span><button className="btn small" onClick={() => mute(null)}>Unmute</button></div>}
      {t.call_back && !t.muted && <div className="pt-note"><span>Waiting for a call back.</span><button className="btn small" onClick={() => run(async () => { await api('PUT', `/api/phone/threads/${t.id}/call-back`, { on: false }); reload(); })}>Done</button></div>}
    </>
  );
}

function TextBubble({ t }: { t: PhoneText }) {
  const out = t.direction === 'out';
  const state = { sending: 'sending', sent: 'sent', delivered: 'delivered', failed: 'not delivered', received: '' }[t.status];
  return (
    <div className={`pt-text ${t.direction}`}>
      <div className="b">{t.files.map((f) => <FileView key={f.id} f={f} />)}{t.body}</div>
      <div className="m">{[t.user_name, time(t.created_at), `${out ? 'from' : 'to'} ${t.number_label}`, state].filter(Boolean).join(', ')}</div>
      {t.status === 'failed' && <div className="err">{t.error}</div>}
    </div>
  );
}
function FileView({ f }: { f: PhoneFile }) {
  const url = `/api/phone/files/${f.id}`;
  if (!f.ready) return <span className="pt-file"><Icon name="file" /><span>{f.name}<small>On its way...</small></span></span>;
  if (/^image\/(jpeg|png|gif|webp)$/.test(f.mime)) return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={f.name} /></a>;
  if (f.mime === 'video/mp4') return <video src={url} controls preload="metadata" />;
  return <a className="pt-file" href={url} target="_blank" rel="noreferrer"><Icon name="file" /><span>{f.name}<small>{fileSize(f.size)}</small></span></a>;
}

function CallBubble({ c }: { c: PhoneCall }) {
  const [open, setOpen] = useState(false);
  const [talk, setTalk] = useState(false);
  const [err, setErr] = useState('');
  const out = c.direction === 'out', missed = c.result === 'missed', live = c.status !== 'ended';
  const title = out ? 'Outgoing call' : c.result === 'left_voicemail' ? 'Voicemail' : missed ? 'Missed call' : 'Incoming call';
  const length = c.answered_at ? (live ? '' : clock(c.seconds)) : c.result === 'left_voicemail' && c.recording_seconds ? clock(c.recording_seconds) : '';
  const state = { starting: 'Calling...', ringing: 'Ringing...', active: 'On the phone now', voicemail: 'Leaving a voicemail...', ended: '' }[c.status];
  return (
    <article className={`pt-call ${c.direction}${missed ? ' missed' : ''}`} aria-label={title}>
      <div className="h"><Icon name={c.direction} size={18} /><div><strong>{title}</strong> <small>{time(c.started_at)}{length && `, ${length} long`}</small>
        <div><small>{[c.user_name, `${out ? 'from' : 'to'} ${c.number_label}`].filter(Boolean).join(', ')}{c.note ? `. Note: ${c.note}` : ''}</small></div></div></div>
      {live ? <span className="res r-live">{state}</span> : c.result && !missed && c.result !== 'left_voicemail' && <span className={`res r-${c.ai && c.result === 'answered' ? 'ai' : c.result}`}>{c.ai && c.result === 'answered' ? 'Answered by AI' : RESULTS[c.result].t}</span>}
      {c.has_recording ? <Player c={c} /> : c.recording_coming && <small>The recording is on its way...</small>}
      {c.transcript.length > 0 && <button className="more" aria-expanded={talk} onClick={() => setTalk(!talk)}>{talk ? 'Hide what was said' : 'What was said'}</button>}
      {talk && <div className="panel pt-said">{c.waits.length > 0 && <div className="muted">The AI typically answered after {seconds(middle(c.waits))}. The slowest took {seconds(Math.max(...c.waits))}.</div>}{c.transcript.map((x, i) => <div key={i}><b>{x.who === 'agent' ? 'AI' : 'Caller'}</b> {x.text}</div>)}</div>}
      <button className="more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide what happened' : 'What happened'}</button>
      {open && (
        <div className="panel">
          {c.steps.length > 0 && <ol>{c.steps.map((s, i) => <li key={i}><span>{clock(s.at)}</span>{s.t}</li>)}</ol>}
          {!live && <label className="f">Not right? Correct it<select value={c.result ?? ''} onChange={(e) => { setErr(''); api('PATCH', `/api/phone/calls/${c.id}`, { result: e.target.value }).catch((x) => setErr((x as Error).message)); }}>
            {RESULT_CHOICES[c.direction].map((r) => <option key={r} value={r}>{RESULTS[r].t}</option>)}</select></label>}
          {err && <div className="err">{err}</div>}
        </div>
      )}
    </article>
  );
}

let playing: HTMLAudioElement | null = null;
function Player({ c }: { c: PhoneCall }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const [quiet, setQuiet] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [menu, setMenu] = useState(false);
  const [err, setErr] = useState('');
  const total = c.recording_seconds || 1, url = `/api/phone/calls/${c.id}/recording`;
  const toggle = () => {
    const a = audio.current!;
    if (!a.paused) { a.pause(); return; }
    if (playing && playing !== a) playing.pause();
    playing = a;
    a.playbackRate = speed;
    a.play().catch(() => setErr('The recording could not be played'));
  };
  return (
    <>
      <audio ref={audio} src={url} preload="none" muted={quiet} onPlay={() => setOn(true)} onPause={() => setOn(false)} onEnded={() => { setOn(false); setAt(0); }} onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)} />
      <div className="player">
        <button aria-label={on ? 'Pause' : 'Play'} onClick={toggle}><Icon name={on ? 'pause' : 'play'} size={15} /></button>
        <span className="t">{clock(at)} / {clock(total)}</span>
        <input type="range" min={0} max={total} step={0.1} value={Math.min(at, total)} aria-label="Position in the recording" onChange={(e) => { const v = Number(e.target.value); setAt(v); audio.current!.currentTime = v; }} />
        <button aria-label="Sound" aria-pressed={!quiet} onClick={() => setQuiet(!quiet)}><Icon name={quiet ? 'mute' : 'volume'} /></button>
        <button aria-label="More" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="dots" /></button>
      </div>
      {menu && <div className="row" style={{ gap: 6 }}>{[1, 1.5, 2].map((k) => <button key={k} className={`btn small${speed === k ? ' on' : ''}`} onClick={() => { setSpeed(k); if (audio.current) audio.current.playbackRate = k; }}>{k}×</button>)}
        <a className="btn small with-icon" href={url} download={`call-${c.started_at.slice(0, 10)}`}>Download</a></div>}
      {err && <small>{err}</small>}
    </>
  );
}

const TEXT_FILES = 'image/*,video/mp4,application/pdf';

function Composer({ t }: { t: Thread }) {
  const { phone, from, setFrom } = usePhone();
  const [text, setText] = useState(drafts.get(t.id) ?? '');
  const [files, setFiles] = useState<PhoneFile[]>([]);
  const [emoji, setEmoji] = useState(false);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const write = (v: string) => { setText(v); drafts.set(t.id, v); };
  const drop = useFileDrop({ className: 'pt-compose', label: 'Drop pictures and files to attach them', accept: TEXT_FILES,
    disabled: !!busy || phone?.numbers.find((n) => n.id === from)?.kind === 'sip', onFiles: (f) => attach(f), onError: (m) => { if (m) setErr(m); } });
  if (!phone || t.phone === 'hidden') return null;
  const mine = phone.numbers.filter((n) => n.mine), number = mine.find((n) => n.id === from);
  if (!mine.length) return <div className="pt-none muted">{phone.numbers.length ? 'No phone number of this project is assigned to you, so you can only read here.' : 'This project has no phone number yet.'}</div>;
  const put = (e: string) => {
    const a = area.current, at = a?.selectionStart ?? text.length, end = a?.selectionEnd ?? at;
    write(text.slice(0, at) + e + text.slice(end)); setEmoji(false);
    requestAnimationFrame(() => { a?.focus(); a?.setSelectionRange(at + e.length, at + e.length); });
  };
  const attach = async (list: File[]) => {
    if (!list.length) return;
    setErr(''); setBusy('Uploading...');
    try {
      const f = new FormData();
      for (const x of list) f.append('files', x, x.name);
      const r = await fetch(`/api/projects/${t.project_id}/phone-files`, { method: 'POST', body: f, headers: workspaceHeader() });
      const b = await r.json().catch(() => null);
      if (!r.ok) throw new Error(b?.error ?? 'The upload did not work');
      setFiles((old) => [...old, ...b.files]);
    } catch (e) { setErr((e as Error).message); }
    setBusy('');
  };
  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy || (!text.trim() && !files.length)) return;
    setErr(''); setBusy('Sending...');
    try {
      await api('POST', `/api/phone/threads/${t.id}/texts`, { numberId: from, body: text, fileIds: files.map((f) => f.id) });
      write(''); setFiles([]); // a failed text shows in the conversation with the reason
    } catch (x) { setErr((x as Error).message); }
    setBusy('');
  };
  const sip = number?.kind === 'sip';
  return (
    <form {...drop} onSubmit={send} onPaste={(e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); attach(f); } }}>
      {t.opted_out && <div className="err">They texted STOP. Texts to them are blocked until they text START.</div>}
      {sip && <div className="muted">{number.label} is a SIP number. Texts only work from a Twilio number.</div>}
      {files.length > 0 && <div className="row">{files.map((f) => <span key={f.id} className="pt-chip">{f.mime.startsWith('image/') ? <img src={`/api/phone/files/${f.id}`} alt="" /> : <Icon name="file" />}{f.name}<button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((x) => x !== f))}>×</button></span>)}</div>}
      <div className="pt-write">
        <div className="l">
          <textarea ref={area} aria-label="Text message" placeholder="Write a text (Ctrl+Enter to send)" maxLength={1600} value={text} disabled={sip} onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
          <div className="row" style={{ gap: 8 }}><label className="muted row" style={{ gap: 6 }}>From<select value={from} onChange={(e) => setFrom(e.target.value)}>{mine.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}</select></label>
            <span className={err ? 'err' : 'muted'} role="status" style={{ flex: 1, textAlign: 'right' }}>{err || busy || `${text.length} / 1600`}</span></div>
        </div>
        <div className="r">
          <div className="pt-menu"><button type="button" className="btn" aria-label="Add emoji" title="Add emoji" aria-expanded={emoji} disabled={sip} onClick={() => setEmoji(!emoji)}><Icon name="smile" size={19} /></button>
            {emoji && <div className="pt-emoji">{EMOJI.map(([e, n]) => <button key={n} type="button" aria-label={n} title={n} onClick={() => put(e)}>{e}</button>)}</div>}</div>
          <label className="btn" title="Attach pictures and files, or drag them here"><Icon name="clip" size={18} /><input type="file" multiple accept={TEXT_FILES} aria-label="Attach pictures and files" disabled={sip}
            onChange={(e) => { attach([...(e.target.files ?? [])]); e.target.value = ''; }} /></label>
          <button className="btn primary" disabled={sip || !!busy || (!text.trim() && !files.length)}>Send</button>
        </div>
      </div>
    </form>
  );
}
