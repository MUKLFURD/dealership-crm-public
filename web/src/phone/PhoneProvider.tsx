import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, get } from '../api';
import { useSession } from '../session';
import { needMicrophone, sipLeg, twilioLeg, type Connect, type Leg } from './legs';
import { ringIn, textSound } from './sound';
import CallWindow from './CallWindow';
import type { PhoneCall, ProjectPhone } from './types';

export const MAX_LINES = 3;
/** One of our calls. since: when we started talking, by this computer's clock. */
export interface Line { call: PhoneCall; leg: Leg | null; muted: boolean; held: boolean; since: number | null }
export interface Ringing { call: PhoneCall; silent: boolean }
export interface News { threadId: string; projectId: string; name: string; body: string; files: number }

interface Phone {
  lines: Line[]; ringing: Ringing[]; error: string; news: News | null;
  /** The call that just ended, until its small form is closed. */
  ended: PhoneCall | null;
  ringMe: boolean; setRingMe: (on: boolean) => Promise<void>;
  /** The numbers of the project on screen. null while loading. */
  phone: ProjectPhone | null; reloadPhone: () => void;
  /** The number we call and text from in this project; changing it is remembered in this browser. */
  from: string; setFrom: (id: string) => void;
  call: (to: string, from?: string) => Promise<void>; answer: (id: string) => Promise<void>; toVoicemail: (id: string) => Promise<void>; silence: (id: string) => void;
  hangup: (id: string) => void; mute: (id: string, on: boolean) => void; hold: (id: string, on: boolean) => Promise<void>; talkTo: (id: string) => Promise<void>; keys: (id: string, digits: string) => void;
  closeEnded: () => void; clearError: () => void; clearNews: () => void; openThread: (threadId: string, projectId?: string) => void;
}
const PhoneContext = createContext<Phone | null>(null);
export function usePhone(): Phone {
  const p = useContext(PhoneContext);
  if (!p) throw new Error('No phone');
  return p;
}
/** Something changed in a conversation: a call, a text, a mute. */
export function usePhoneChanges(run: (e: { projectId: string; threadId: string }) => void) {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const on = (e: Event) => latest.current((e as CustomEvent).detail);
    window.addEventListener('crm:phone-changed', on);
    return () => window.removeEventListener('crm:phone-changed', on);
  }, []);
}

/** Keeps the phone alive on every page: what rings, up to three calls, and the small window on top of everything. */
export function PhoneProvider({ children }: { children: ReactNode }) {
  const { projectId, setProjectId, user } = useSession();
  const navigate = useNavigate();
  const [lines, setLines] = useState<Line[]>([]);
  const [ringing, setRinging] = useState<Ringing[]>([]);
  const [ended, setEnded] = useState<PhoneCall | null>(null);
  const [error, setError] = useState('');
  const [news, setNews] = useState<News | null>(null);
  const [ringMe, setRingMeState] = useState(true);
  const [phone, setPhone] = useState<ProjectPhone | null>(null);
  const [from, setFromState] = useState('');
  // the handlers below run outside React's drawing, so they read the newest state here
  const now = useRef({ lines, ringing });
  now.current = { lines, ringing };

  const patch = useCallback((id: string, x: Partial<Line> | ((l: Line) => Partial<Line>)) =>
    setLines((all) => all.map((l) => (l.call.id === id ? { ...l, ...(typeof x === 'function' ? x(l) : x) } : l))), []);

  // ---- the project's numbers ----
  const reloadPhone = useCallback(() => {
    if (!projectId) { setPhone(null); return; }
    get<ProjectPhone>(`/api/projects/${projectId}/phone`).then((p) => {
      setPhone(p);
      const mine = p.numbers.filter((n) => n.mine), saved = localStorage.getItem(`crm_phone_${projectId}`);
      setFromState((mine.find((n) => n.id === saved) ?? mine.find((n) => n.rings_me) ?? mine[0])?.id ?? '');
    }).catch(() => setPhone({ numbers: [], people: [], greetings: [] }));
  }, [projectId]);
  useEffect(() => { setPhone(null); reloadPhone(); }, [reloadPhone]);
  useEffect(() => { window.addEventListener('crm:numbers-changed', reloadPhone); return () => window.removeEventListener('crm:numbers-changed', reloadPhone); }, [reloadPhone]);
  const setFrom = (id: string) => { setFromState(id); if (projectId) localStorage.setItem(`crm_phone_${projectId}`, id); };

  // ---- news from the server ----
  const update = useCallback((c: PhoneCall) => {
    const mine = now.current.lines.find((l) => l.call.id === c.id);
    if (!mine) { setEnded((e) => (e?.id === c.id ? c : e)); return; }
    if (c.status === 'ended') { mine.leg?.close(); setLines((all) => all.filter((l) => l.call.id !== c.id)); setEnded(c); return; }
    patch(c.id, (l) => ({ call: { ...c, note: l.call.note }, since: c.status === 'active' ? l.since ?? Date.now() : null }));
  }, [patch]);
  const refresh = useCallback(async () => {
    const me = await get<{ ringMe: boolean; ringing: PhoneCall[] }>('/api/phone/me');
    setRingMeState(me.ringMe);
    setRinging((old) => me.ringing.filter((c) => !now.current.lines.some((l) => l.call.id === c.id)).map((call) => old.find((r) => r.call.id === call.id) ?? { call, silent: false }));
    for (const l of now.current.lines) get<{ call: PhoneCall }>(`/api/phone/calls/${l.call.id}`).then((r) => update(r.call)).catch(() => {});
    return me;
  }, [update]);

  useEffect(() => {
    const es = new EventSource('/api/phone/events');
    const on = (name: string, f: (d: any) => void) => es.addEventListener(name, (e) => f(JSON.parse((e as MessageEvent).data)));
    // also after the connection was lost for a moment: whatever happened meanwhile is fetched
    es.onopen = () => { refresh().catch(() => {}); };
    on('ring', (c: PhoneCall) => {
      if (now.current.lines.some((l) => l.call.id === c.id)) return;
      setRinging((r) => [...r.filter((x) => x.call.id !== c.id), { call: c, silent: false }]);
      notify(`${c.name} is calling`, `On ${c.number_label}`);
    });
    on('ring_stop', ({ callId }) => setRinging((r) => r.filter((x) => x.call.id !== callId)));
    on('call', update);
    on('call_failed', ({ callId, error }) => { if (now.current.lines.some((l) => l.call.id === callId)) setError(error); });
    on('text', (n: News) => { if (!(document.hasFocus() && window.location.pathname === `/calls/${n.threadId}`)) setNews(n); textSound(); notify(`Text from ${n.name}`, n.body || 'Sent a file'); });
    // a SIP account signed in, or no longer is
    on('numbers', () => window.dispatchEvent(new Event('crm:numbers-changed')));
    on('changed', (detail) => window.dispatchEvent(new CustomEvent('crm:phone-changed', { detail })));
    return () => es.close();
  }, [refresh, update]);

  // ---- ringing sound, and a warning before a call is cut off by leaving ----
  const loud = ringing.some((r) => !r.silent) && !lines.some((l) => l.since && !l.held);
  useEffect(() => (loud ? ringIn() : undefined), [loud]);
  useEffect(() => {
    if (!lines.length) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [lines.length > 0]);

  // ---- calls ----
  const holdOthers = async (except: string) => {
    for (const l of now.current.lines) {
      if (l.call.id === except || l.held || !l.leg || !l.since) continue;
      patch(l.call.id, { held: true });
      await l.leg.hold(true).catch(() => patch(l.call.id, { held: false }));
    }
  };
  /** Our side fell away. Usually the server says the call ended within a second; if not, make sure it has. */
  const gone = (id: string) => {
    patch(id, { leg: null });
    const check = async (last: boolean) => {
      if (!now.current.lines.some((l) => l.call.id === id)) return;
      const r = await get<{ call: PhoneCall }>(`/api/phone/calls/${id}`).catch(() => null);
      if (r) update(r.call);
      if (last && r?.call.status !== 'ended') { await api('POST', `/api/phone/calls/${id}/hangup`).catch(() => {}); setLines((all) => all.filter((l) => l.call.id !== id)); }
    };
    setTimeout(() => check(false), 2500);
    setTimeout(() => check(true), 9000);
  };
  const connect = async (call: PhoneCall, c: Connect) => {
    setEnded(null); setNews(null);
    setLines((all) => [...all, { call, leg: null, muted: false, held: false, since: null }]);
    try {
      const over = () => gone(call.id);
      const leg = c.kind === 'twilio' ? await twilioLeg(call.id, c.token, over) : await sipLeg(call.id, c, over);
      // hung up before the sound was ready
      if (!now.current.lines.some((l) => l.call.id === call.id)) { leg.hangup().catch(() => {}); return; }
      patch(call.id, { leg });
    } catch (e) {
      if (!now.current.lines.some((l) => l.call.id === call.id)) return; // it was hung up meanwhile
      setLines((all) => all.filter((l) => l.call.id !== call.id));
      api('POST', `/api/phone/calls/${call.id}/hangup`).catch(() => {});
      throw e;
    }
  };
  const guard = async (job: () => Promise<void>) => { setError(''); try { await job(); } catch (e) { setError((e as Error).message || 'The call did not work'); } };
  const starting = useRef(false);

  const value: Phone = {
    lines, ringing, ended, error, news, ringMe, phone, reloadPhone, from, setFrom,
    setRingMe: async (on) => {
      setRingMeState(on);
      if (on && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
      await api('PUT', '/api/phone/me', { ringMe: on });
    },
    call: (to, numberId) => guard(async () => {
      if (starting.current) return;
      const n = numberId ?? from;
      if (!n) throw new Error(phone?.numbers.length ? 'No phone number of this project is assigned to you. An admin can do that in Admin, Phone numbers.' : 'This project has no phone number yet. An admin can add one in Admin, Phone numbers.');
      if (now.current.lines.length >= MAX_LINES) throw new Error('All 3 lines are in use. End a call first.');
      starting.current = true;
      try {
        await needMicrophone();
        await holdOthers('');
        const r = await api<{ call: PhoneCall; connect: Connect }>('POST', '/api/phone/calls', { numberId: n, phone: to });
        await connect(r.call, r.connect);
      } finally { starting.current = false; }
    }),
    answer: (id) => guard(async () => {
      if (now.current.lines.length >= MAX_LINES) throw new Error('All 3 lines are in use. End a call first.');
      await needMicrophone();
      const r = await api<{ call: PhoneCall; connect: Connect }>('POST', `/api/phone/calls/${id}/answer`).catch((e) => { setRinging((all) => all.filter((x) => x.call.id !== id)); throw e; });
      setRinging((all) => all.filter((x) => x.call.id !== id));
      await holdOthers(id);
      await connect(r.call, r.connect);
    }),
    toVoicemail: (id) => guard(async () => {
      setRinging((all) => all.filter((x) => x.call.id !== id));
      await api('POST', `/api/phone/calls/${id}/voicemail`);
    }),
    silence: (id) => setRinging((all) => all.map((x) => (x.call.id === id ? { ...x, silent: true } : x))),
    hangup: (id) => guard(async () => {
      const l = now.current.lines.find((x) => x.call.id === id);
      if (!l) return;
      if (l.leg) await l.leg.hangup(); else await api('POST', `/api/phone/calls/${id}/hangup`);
      gone(id);
    }),
    mute: (id, on) => { now.current.lines.find((l) => l.call.id === id)?.leg?.mute(on); patch(id, { muted: on }); },
    hold: (id, on) => guard(async () => {
      patch(id, { held: on });
      try { await now.current.lines.find((l) => l.call.id === id)?.leg?.hold(on); } catch (e) { patch(id, { held: !on }); throw e; }
    }),
    talkTo: (id) => guard(async () => {
      await holdOthers(id);
      patch(id, { held: false });
      try { await now.current.lines.find((l) => l.call.id === id)?.leg?.hold(false); } catch (e) { patch(id, { held: true }); throw e; }
    }),
    keys: (id, digits) => { now.current.lines.find((l) => l.call.id === id)?.leg?.keys(digits).catch((e) => setError((e as Error).message)); },
    closeEnded: () => setEnded(null), clearError: () => setError(''), clearNews: () => setNews(null),
    openThread: (threadId, project) => { if (project && project !== projectId) setProjectId(project); navigate(`/calls/${threadId}`); },
  };
  const window_ = useMemo(() => <CallWindow />, []);
  return <PhoneContext.Provider value={value}>{children}{window_}</PhoneContext.Provider>;
}

/** Shows on the computer when the CRM is not the window in front. */
function notify(title: string, body: string) {
  if (document.hasFocus() || !('Notification' in window) || Notification.permission !== 'granted') return;
  try { const n = new Notification(title, { body, tag: 'crm-phone' }); n.onclick = () => { window.focus(); n.close(); }; } catch { /* some phones do not allow this */ }
}
