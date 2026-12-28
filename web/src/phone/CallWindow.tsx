import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { MAX_LINES, usePhone, type Line } from './PhoneProvider';
import { Icon } from './icons';
import { clock, RESULT_CHOICES, RESULTS, showPhone } from './types';

function useTick(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => { if (!on) return; const t = setInterval(() => set((n) => n + 1), 1000); return () => clearInterval(t); }, [on]);
}
/** The call goes on while their lead opens behind the window. */
const GoToLead = ({ id }: { id: string | null }) => (id ? <Link className="ph-btn ph-lead" to={`/leads/${id}`}>Go to lead</Link> : null);
const talked = (l: Line) => (l.since ? clock((Date.now() - l.since) / 1000) : '');

/** The small phone on top of every page. Drag it by its top bar, or make it a button. */
export default function CallWindow() {
  const p = usePhone();
  const { lines, ringing, ended, error, news } = p;
  const [small, setSmall] = useState(false);
  const [pad, setPad] = useState(false);
  const [digits, setDigits] = useState('');
  const [shift, setShift] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  useTick(lines.length > 0);
  const ring = ringing[0]?.call;
  const cur = lines.find((l) => !l.held) ?? lines[0];
  const open = !!(ring || cur || ended || error);
  // a new call always shows itself
  useEffect(() => { if (ring) setSmall(false); }, [ring?.id]);
  useEffect(() => { setPad(false); setDigits(''); if (cur) setSmall(false); }, [cur?.call.id]);
  useEffect(() => { if (!open) setShift({ x: 0, y: 0 }); }, [open]);
  useEffect(() => { if (!news) return; const t = setTimeout(p.clearNews, 8000); return () => clearTimeout(t); }, [news]);

  const toast = news && (
    <div className="ph-news" role="status">
      <button className="ph-news-open" onClick={() => { p.openThread(news.threadId, news.projectId); p.clearNews(); }}><b>{news.name}</b><span>{news.body || (news.files > 1 ? 'Sent files' : 'Sent a file')}</span></button>
      <button className="ph-x" aria-label="Close" onClick={p.clearNews}>×</button>
    </div>
  );
  if (!open) return toast || null;
  if (small) {
    return (
      <>{toast}<button className={`ph-small${ring ? ' ringing' : ''}`} onClick={() => setSmall(false)}><Icon name="phone" size={17} />
        {ring ? `${ring.name} is calling` : cur ? `${cur.call.name} ${talked(cur) || 'ringing'}` : 'Call ended'}</button></>
    );
  }
  const move = {
    onPointerDown: (e: React.PointerEvent) => { if ((e.target as Element).closest('button')) return; drag.current = { x: e.clientX - shift.x, y: e.clientY - shift.y }; e.currentTarget.setPointerCapture(e.pointerId); },
    // it starts bottom right, so it can only go left and up, and never off the screen
    onPointerMove: (e: React.PointerEvent) => {
      if (!drag.current) return;
      setShift({ x: Math.min(0, Math.max(340 - innerWidth, e.clientX - drag.current.x)), y: Math.min(0, Math.max(300 - innerHeight, e.clientY - drag.current.y)) });
    },
    onPointerUp: () => { drag.current = null; },
  };
  const state = !cur ? '' : !cur.since ? (cur.call.direction === 'in' ? 'Connecting...' : cur.call.status === 'ringing' ? 'Ringing...' : 'Calling...')
    : cur.held ? 'On hold' : `${cur.call.direction === 'in' ? 'You answered' : cur.call.steps.some((s) => s.t.startsWith('Voicemail') || s.t.startsWith('A recorded')) ? 'A machine answered' : 'Connected'}${cur.muted ? '. They cannot hear you' : ''}`;
  return (
    <>
      {toast}
      <section className="ph-window" aria-label="Call window" style={{ transform: `translate(${shift.x}px, ${shift.y}px)` }}>
        <div className="ph-bar" {...move}>
          <span>{ring && !cur ? 'Incoming call' : cur ? `On ${cur.call.number_label}` : ended ? 'Call ended' : 'Call'}</span>
          <button className="ph-min" aria-label="Make smaller" title="Make smaller" onClick={() => setSmall(true)}><Icon name="down" /></button>
        </div>
        {error && <div className="ph-error" role="alert"><span>{error}</span><button className="ph-x" aria-label="Close" onClick={p.clearError}>×</button></div>}
        {ring && (
          <div className="ph-ring" role="alert">
            <div><div className="ph-name">{ring.name} is calling</div><div>{ring.name === showPhone(ring.phone) ? 'On' : `${showPhone(ring.phone)}, on`} {ring.number_label}</div>
              <div>{ring.lead_id ? ring.car || 'In your leads' : 'Not in your leads yet'}</div></div>
            <GoToLead id={ring.lead_id} />
            <div className="ph-row">
              <button className="ph-btn dark" onClick={() => p.answer(ring.id)}>Answer</button>
              <button className="ph-btn line" onClick={() => p.toVoicemail(ring.id)}>Voicemail</button>
              <button className="ph-btn line" disabled={ringing[0].silent} onClick={() => p.silence(ring.id)}>{ringing[0].silent ? 'Silenced' : 'Silence'}</button>
            </div>
            {ringing.length > 1 && <div>{ringing.length - 1} more calling</div>}
          </div>
        )}
        {cur && (
          <div className="ph-live">
            <div className="ph-who"><button title="Open calls and texts" onClick={() => p.openThread(cur.call.thread_id, cur.call.project_id)}>{cur.call.name}</button><span className="ph-clock">{talked(cur)}</span></div>
            <div className="ph-state">{state}</div>
            <GoToLead id={cur.call.lead_id} />
            <div className="ph-row">
              <button className={`ph-btn${cur.muted ? ' on' : ''}`} aria-pressed={cur.muted} disabled={!cur.leg} onClick={() => p.mute(cur.call.id, !cur.muted)}>{cur.muted ? 'Unmute' : 'Mute'}</button>
              <button className="ph-btn" disabled={!cur.leg || !cur.since} onClick={() => (cur.held ? p.talkTo(cur.call.id) : p.hold(cur.call.id, true))}>{cur.held ? 'Resume' : 'Hold'}</button>
              <button className="ph-btn icon" aria-label="Keypad" title="Keypad" aria-expanded={pad} disabled={!cur.since} onClick={() => setPad(!pad)}><Icon name="keypad" size={17} /></button>
              <button className="ph-btn red" onClick={() => p.hangup(cur.call.id)}>Hang up</button>
            </div>
            {pad && <><div className="ph-pad">{[...'123456789*0#'].map((k) => <button key={k} onClick={() => { setDigits((d) => (d + k).slice(-24)); p.keys(cur.call.id, k); }}>{k}</button>)}</div><div className="ph-digits">{digits}</div></>}
            <Note key={cur.call.id} id={cur.call.id} />
          </div>
        )}
        {cur && (
          <div className="ph-lines">{Array.from({ length: MAX_LINES }, (_, i) => {
            const l = lines[i];
            return l ? (
              <button key={i} className={l === cur && !l.held ? 'on' : 'held'} onClick={() => { if (l.held) p.talkTo(l.call.id); }}>
                <b>{l.call.name}</b><span>{!l.since ? 'Ringing' : l.held ? `On hold ${talked(l)}` : 'Talking'}</span></button>
            ) : <div key={i}><b>Line {i + 1}</b><span>Free</span></div>;
          })}</div>
        )}
        {!cur && !ring && ended && (
          <div className="ph-live">
            <div><div className="ph-name">{ended.name}</div><div className="ph-state">{ended.answered_at ? `Talked ${clock(ended.seconds)}` : 'Not answered'}</div></div>
            <GoToLead id={ended.lead_id} />
            <label className="f">What happened<select value={ended.result ?? ''} onChange={(e) => api('PATCH', `/api/phone/calls/${ended.id}`, { result: e.target.value }).catch(() => {})}>
              {!ended.result && <option value="">Working it out...</option>}{RESULT_CHOICES[ended.direction].map((r) => <option key={r} value={r}>{RESULTS[r].t}</option>)}</select></label>
            <Note key={ended.id} id={ended.id} start={ended.note} />
            <div className="ph-row"><button className="ph-btn" onClick={() => { p.openThread(ended.thread_id, ended.project_id); p.closeEnded(); }}>Open</button><button className="ph-btn white" onClick={p.closeEnded}>Done</button></div>
          </div>
        )}
      </section>
    </>
  );
}

/** What was typed on each call, so it carries over from the call to the form after it. */
const typed = new Map<string, string>();
/** Saved by itself a moment after typing stops, and when the call ends. */
function Note({ id, start = '' }: { id: string; start?: string }) {
  const [text, setText] = useState(typed.get(id) ?? start);
  const saved = useRef(text), latest = useRef(text);
  latest.current = text;
  typed.set(id, text);
  const save = () => { if (latest.current === saved.current) return; saved.current = latest.current; api('PATCH', `/api/phone/calls/${id}`, { note: latest.current }).catch(() => {}); };
  useEffect(() => { const t = setTimeout(save, 700); return () => clearTimeout(t); }, [text]);
  useEffect(() => save, []);
  return <input className="ph-note" aria-label="Note for this call" placeholder="Note for this call" value={text} maxLength={5000} onChange={(e) => setText(e.target.value)} />;
}
