import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, get } from '../api';
import { useSession } from '../session';
import { usePhone, usePhoneChanges } from '../phone/PhoneProvider';
import PhoneThread, { dayName } from '../phone/PhoneThread';
import { Icon } from '../phone/icons';
import { RESULTS, showPhone, type ThreadRow } from '../phone/types';

type View = 'all' | 'call_back' | 'voicemail' | 'unread' | 'muted';
const VIEWS: [View, string][] = [['all', 'All'], ['call_back', 'Call back'], ['voicemail', 'Voicemail'], ['unread', 'Unread'], ['muted', 'Muted']];

function lastText({ last }: ThreadRow) {
  if (last.kind === 'text') return `${last.direction === 'out' ? 'You: ' : ''}${last.body || 'Sent a file'}`;
  if (last.result) return RESULTS[last.result].s;
  return { ringing: last.direction === 'in' ? 'Calling now' : 'Ringing', active: 'On the phone now', voicemail: 'Leaving a voicemail' }[last.status] ?? 'Calling';
}

/** Like Mail: everyone we called or texted on the left, the conversation with one of them on the right. */
export default function Calls() {
  const { projectId, user } = useSession();
  const { threadId } = useParams();
  const navigate = useNavigate();
  const phone = usePhone();
  const [rows, setRows] = useState<ThreadRow[] | null>(null);
  const [view, setView] = useState<View>('all');
  const [q, setQ] = useState('');
  const [numberId, setNumberId] = useState('');
  const [dial, setDial] = useState('');
  const [err, setErr] = useState('');
  const asked = useRef(0);
  const load = useCallback(() => {
    if (!projectId) return;
    const qs = new URLSearchParams({ projectId, view });
    if (q.trim()) qs.set('q', q.trim());
    if (numberId) qs.set('numberId', numberId);
    const n = ++asked.current;
    get<{ threads: ThreadRow[] }>(`/api/phone/threads?${qs}`).then((r) => { if (n === asked.current) { setRows(r.threads); setErr(''); } }).catch((e) => setErr((e as Error).message));
  }, [projectId, view, q, numberId]);
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load]);
  usePhoneChanges((e) => { if (e.projectId === projectId) load(); });
  // the newest conversation opens by itself, like in Mail (on a phone the list comes first)
  useEffect(() => { if (!threadId && rows?.length && view === 'all' && !q && innerWidth > 1000) navigate(`/calls/${rows[0].id}`, { replace: true }); }, [threadId, rows]);

  const ready = phone.phone, numbers = ready?.numbers ?? [], mine = numbers.filter((n) => n.mine);
  const call = (e: React.FormEvent) => { e.preventDefault(); if (dial.trim()) phone.call(dial.trim()).then(() => setDial('')); };
  const text = async () => {
    setErr('');
    try { const r = await api<{ id: string }>('POST', '/api/phone/threads', { projectId, phone: dial }); setDial(''); navigate(`/calls/${r.id}`); }
    catch (e) { setErr((e as Error).message); }
  };
  const down = numbers.filter((n) => n.down);
  return (
    <div className="mail-page calls-page">
      <div className="head">
        <h1>Calls</h1>
        <label className="row muted" style={{ gap: 6 }}><input type="checkbox" className="tick" checked={phone.ringMe} onChange={(e) => phone.setRingMe(e.target.checked).catch((x) => setErr((x as Error).message))} />Ring me for calls</label>
        <div className="grow" />
        {err && <span className="err">{err}</span>}
        {mine.length > 0 && (
          <form className="row" style={{ gap: 8 }} onSubmit={call}>
            {mine.length > 1 && <label className="muted row" style={{ gap: 6 }}>From<select value={phone.from} onChange={(e) => phone.setFrom(e.target.value)}>{mine.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}</select></label>}
            <input type="tel" aria-label="Number to call or text" placeholder="Type a number" value={dial} onChange={(e) => setDial(e.target.value)} style={{ width: 170 }} />
            <button className="btn primary with-icon" disabled={!dial.trim()}><Icon name="phone" size={15} />Call</button>
            <button type="button" className="btn" disabled={!dial.trim()} onClick={text}>Text</button>
          </form>
        )}
        {projectId && <Link className="btn with-icon" to={`/projects/${projectId}?tab=phone`}>Greetings and hold</Link>}
      </div>
      {down.length > 0 && <div className="pt-note"><span>The SIP account of {down.map((n) => n.label).join(', ')} is not signed in, so calls to and from it do not work right now. {user.role === 'admin' ? <Link to="/admin/phone">See why</Link> : 'An admin can see why in Admin, Phone numbers.'}</span></div>}
      {ready && !numbers.length ? (
        <div className="empty" style={{ margin: 'auto', maxWidth: 520 }}>
          <h2>This project has no phone number yet</h2>
          <p>{user.role === 'admin' ? 'Connect Twilio or a SIP provider first, then bring in a number you have or buy one, and pick who gets it.' : 'An admin can connect one in Admin, Phone numbers.'}</p>
          {user.role === 'admin' && <Link className="btn primary with-icon" to="/admin/phone">Set up phone numbers</Link>}
        </div>
      ) : (
        <div className={`mail-panes${threadId ? ' picked' : ''}`}>
          <section className="mail-list" aria-label="All calls">
            <div className="mail-tools">
              <input aria-label="Search calls" placeholder="Search name or number" value={q} onChange={(e) => setQ(e.target.value)} />
              {numbers.length > 1 && <select aria-label="Which number" value={numberId} onChange={(e) => setNumberId(e.target.value)}><option value="">All our numbers</option>{numbers.map((n) => <option key={n.id} value={n.id}>{n.label}, {showPhone(n.phone)}</option>)}</select>}
              <div className="mail-views">{VIEWS.map(([v, l]) => <button key={v} className={view === v ? 'on' : ''} aria-pressed={view === v} onClick={() => setView(v)}>{l}</button>)}</div>
            </div>
            <div className="mail-rows">
              {rows?.map((r) => (
                <button key={r.id} className={`queue-item call-row${r.id === threadId ? ' on' : ''}${r.unread ? ' unread' : ''}`} onClick={() => navigate(`/calls/${r.id}`)}>
                  <span className={`ic c-${r.last.result ?? r.last.kind}`}><Icon name={r.last.direction} size={17} /></span>
                  <span className="body">
                    <span className="ml"><span className="t">{r.name}</span><span className="d">{dayName(r.last.at) === 'Today' ? new Date(r.last.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : dayName(r.last.at)}</span></span>
                    <span className="ml sub"><span className={`t c-${r.last.result ?? r.last.kind}`}>{lastText(r)}</span>{r.unread > 0 && <span className="count">{r.unread}</span>}{r.muted && <span className="d">Muted</span>}</span>
                    <span className="ml snip"><span className="t">{r.last.number_label}</span></span>
                  </span>
                </button>
              ))}
              {rows && !rows.length && <div className="queue-none muted" style={{ padding: '20px 12px' }}>{q || view !== 'all' || numberId ? 'Nothing here.' : 'No calls or texts yet.'}</div>}
            </div>
          </section>
          <section className="calls-main" aria-label="Calls and texts">
            {threadId && <button className="link-btn calls-back" onClick={() => navigate('/calls')}>← All calls</button>}
            {threadId ? <PhoneThread key={threadId} id={threadId} /> : <div className="empty" style={{ margin: 'auto' }}>Pick someone on the left, or type a number above.</div>}
          </section>
        </div>
      )}
    </div>
  );
}

export const callsWaiting = (projectId: string) => get<{ waiting: number }>(`/api/phone/waiting?projectId=${projectId}`).then((r) => r.waiting);
