import { api, get, workspaceHeader } from '../api';
import { holdMusic, ringOut } from './sound';
import type { ProjectPhone } from './types';
import type { Call } from '@twilio/voice-sdk';
import type { RTCSession, UA } from 'jssip';

/** Our side of one call: the browser's microphone and speaker, whichever way the call travels. */
export interface Leg { mute(on: boolean): void; hold(on: boolean): Promise<void>; keys(digits: string): Promise<void>; hangup(): Promise<void> }
export type Connect = { kind: 'twilio'; token: string } | { kind: 'sip'; numberId: string; record: boolean; notice: boolean };

/** Asks for the microphone before anyone's phone rings, so a refusal costs nothing. */
export async function needMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Calls need a secure (https) address and a browser such as Chrome, Edge, Safari or Firefox.');
  try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); }
  catch (e) {
    throw new Error((e as Error).name === 'NotFoundError' ? 'No microphone was found. Plug one in and try again.'
      : 'The browser blocked the microphone. Click the icon next to the address, allow the microphone, and try again.');
  }
}

/** Through Twilio: the browser only joins the call, the server does everything else. */
export async function twilioLeg(callId: string, token: string, gone: () => void): Promise<Leg> {
  const { Device } = await import('@twilio/voice-sdk');
  // each call has its own Device, because one Device can only hold one call
  const device = new Device(token, { logLevel: 'error', codecPreferences: ['opus', 'pcmu'] as any });
  device.audio?.outgoing(false); device.audio?.disconnect(false);
  let over = false;
  const end = () => { if (over) return; over = true; device.destroy(); gone(); };
  device.on('error', () => {});
  const call = await new Promise<Call>((ok, fail) => {
    const no = (why: string) => { if (over) return; over = true; clearTimeout(timer); device.destroy(); fail(new Error(why)); };
    // when the network blocks Twilio its kit goes on trying forever without saying so
    const timer = setTimeout(() => no('This computer could not connect to Twilio. A firewall, VPN or ad blocker may be in the way.'), 15_000);
    device.connect({ params: { callId } }).then((c) => {
      if (over) { c.disconnect(); return; }
      c.on('accept', () => { clearTimeout(timer); ok(c); });
      c.on('disconnect', () => no('The call was cut off before it started'));
      c.on('error', () => { if (c.status() === 'closed') no('Twilio did not accept the call. Check the Twilio connection in Admin, Phone numbers.'); });
    }).catch((e) => no((e as Error).message || 'The call could not be started'));
  });
  call.on('disconnect', end); call.on('cancel', end); call.on('reject', end); call.on('error', () => { if (call.status() === 'closed') end(); });
  // Twilio plays one set of tones at a time and a new one cuts it off, so fast typing goes out in groups
  let typed = '', sending = false;
  const sendTyped = async () => {
    if (sending) return;
    sending = true;
    try {
      while (typed && !over) {
        await new Promise((r) => setTimeout(r, 350));
        const digits = typed.slice(0, 20);
        typed = typed.slice(20);
        await api('POST', `/api/phone/calls/${callId}/keys`, { digits });
        await new Promise((r) => setTimeout(r, 400 + digits.length * 250));
      }
    } finally { sending = false; }
  };
  return {
    mute: (on) => call.mute(on),
    hold: (on) => api('POST', `/api/phone/calls/${callId}/hold`, { on }),
    keys: (digits) => { typed += digits; return sendTyped(); },
    hangup: async () => { try { await api('POST', `/api/phone/calls/${callId}/hangup`); } finally { call.disconnect(); end(); } },
  };
}

// ---- SIP ----
export interface SipLogin { numberId: string; server: string; domain: string; username: string; password: string }
export interface SipLine { login: SipLogin; ua: UA; ready: boolean }

/** Signs in to the provider. onCall: someone calls the number. */
export async function sipLine(login: SipLogin, onReady: (ready: boolean) => void, onCall: (session: RTCSession, from: string, key: string) => void): Promise<SipLine> {
  const JsSIP = await import('jssip');
  const ua = new JsSIP.UA({ sockets: [new JsSIP.WebSocketInterface(login.server)], uri: `sip:${login.username}@${login.domain}`, password: login.password, register: true });
  const line: SipLine = { login, ua, ready: false };
  const ready = (on: boolean) => { line.ready = on; onReady(on); };
  ua.on('registered', () => ready(true)); ua.on('unregistered', () => ready(false)); ua.on('registrationFailed', () => ready(false)); ua.on('disconnected', () => ready(false));
  ua.on('newRTCSession', (e: any) => { if (e.originator === 'remote') onCall(e.session, e.request.from.uri.user ?? '', e.request.call_id); });
  ua.start();
  return line;
}

const WHY: Record<string, string> = { Busy: 'The line was busy', Rejected: 'They declined the call', 'Not Found': 'This phone number does not exist', Unavailable: 'Their phone is off or out of reach', 'Authentication Error': 'The provider did not accept the SIP login', 'WebRTC Error': 'The sound could not be connected' };

/**
 * Through a SIP provider: everything happens in this browser. The microphone goes through a mixer, so the customer can also
 * hear the recording notice and the hold audio, and the recording has both sides.
 */
export async function sipLeg(callId: string, projectId: string, c: Extract<Connect, { kind: 'sip' }>, start: { ua: UA; to: string; domain: string } | { session: RTCSession }, on: { gone: () => void; warn: (text: string) => void }): Promise<Leg> {
  const news = (event: string, x: object = {}) => api('POST', `/api/phone/calls/${callId}/sip`, { event, ...x }).catch(() => {});
  const greetings = (await get<ProjectPhone>(`/api/projects/${projectId}/phone`)).greetings;
  const ctx = new AudioContext();
  const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const micGain = ctx.createGain(), toThem = ctx.createMediaStreamDestination(), tape = ctx.createMediaStreamDestination();
  ctx.createMediaStreamSource(mic).connect(micGain).connect(toThem);
  micGain.connect(tape);
  const speaker = new Audio();
  speaker.autoplay = true;
  let muted = false, held = false, over = false, holdSound: AudioBufferSourceNode | null = null, quiet: (() => void) | null = null;
  const talk = () => { micGain.gain.value = muted || held ? 0 : 1; speaker.muted = held; };

  /** The project's own audio, or null when it is off or only a typed message, which needs Twilio's computer voice. */
  const clip = async (kind: 'hold' | 'notice'): Promise<AudioBuffer | null> => {
    const g = greetings.find((x) => x.kind === kind);
    if (!g?.is_on) return null;
    if (g.mode === 'music') return holdMusic(ctx);
    if (g.mode !== 'file') return null;
    const r = await fetch(`/api/projects/${projectId}/greetings/${kind}/audio`, { headers: workspaceHeader() });
    return r.ok ? ctx.decodeAudioData(await r.arrayBuffer()) : null;
  };
  const play = (buf: AudioBuffer, loop: boolean) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = loop; s.connect(toThem); s.connect(tape); s.start(); return s; };

  let recorder: MediaRecorder | null = null, startedAt = 0;
  const parts: Blob[] = [];
  const upload = async () => {
    const seconds = Math.round((Date.now() - startedAt) / 1000), type = recorder!.mimeType.split(';')[0];
    if (!parts.length || seconds < 1) return;
    const f = new FormData();
    f.append('file', new Blob(parts, { type }), 'call');
    const send = () => fetch(`/api/phone/calls/${callId}/sip-recording?seconds=${seconds}`, { method: 'POST', body: f, headers: workspaceHeader() }).then((r) => { if (!r.ok) throw new Error(); });
    await send().catch(() => new Promise((r) => setTimeout(r, 3000)).then(send)).catch(() => on.warn('The recording of this call could not be saved'));
  };
  const answered = async () => {
    quiet?.(); quiet = null;
    news('answered');
    if (!c.record) return;
    const notice = c.notice ? await clip('notice').catch(() => null) : null;
    // recording without telling them is not allowed in many states
    if (c.notice && !notice) { on.warn('Not recorded: upload your recording notice as audio in Project settings, Phone'); return; }
    if (over) return;
    recorder = new MediaRecorder(tape.stream);
    recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    recorder.onstop = () => { upload().finally(() => ctx.close()); };
    startedAt = Date.now();
    recorder.start(1000);
    if (notice) { play(notice, false); news('notice'); }
  };
  const finish = (e?: { originator: string; cause?: string }) => {
    if (over) return;
    over = true;
    quiet?.(); speaker.srcObject = null;
    mic.getTracks().forEach((t) => t.stop());
    news('ended', { by: e?.originator === 'local' ? 'us' : 'them', reason: e?.cause ? WHY[e.cause] : undefined });
    if (recorder && recorder.state !== 'inactive') recorder.stop(); else ctx.close();
    on.gone();
  };

  const heard = new WeakSet<MediaStreamTrack>();
  const listen = (pc: RTCPeerConnection) => pc.addEventListener('track', (e) => {
    if (e.track.kind !== 'audio' || heard.has(e.track)) return;
    heard.add(e.track);
    const theirs = new MediaStream([e.track]);
    speaker.srcObject = theirs;
    speaker.play().catch(() => {});
    ctx.createMediaStreamSource(theirs).connect(tape);
  });
  const media = { mediaStream: toThem.stream, mediaConstraints: { audio: true, video: false } };
  let session: RTCSession;
  const wire = (s: RTCSession) => {
    s.on('peerconnection', (e: any) => listen(e.peerconnection));
    s.on('progress', (e: any) => { if (e.originator !== 'remote') return; news('ringing'); if (!e.response?.body) quiet ??= ringOut(); });
    s.on('accepted', () => { answered(); });
    s.on('ended', (e: any) => finish(e)); s.on('failed', (e: any) => finish(e));
  };
  if ('session' in start) {
    session = start.session;
    wire(session);
    session.answer(media);
  } else {
    session = start.ua.call(`sip:${start.to}@${start.domain}`, { ...media, eventHandlers: { peerconnection: (e: any) => listen(e.peerconnection) } } as any);
    wire(session);
  }
  return {
    mute: (x) => { muted = x; talk(); },
    hold: async (x) => {
      held = x; talk();
      news(x ? 'hold' : 'resume');
      holdSound?.stop(); holdSound = null;
      if (x) { const b = await clip('hold').catch(() => null); if (b && held && !over) holdSound = play(b, true); }
    },
    keys: async (digits) => { session.sendDTMF(digits, { transportType: 'RFC2833' as any, duration: 120, interToneGap: 80 }); },
    hangup: async () => { try { session.terminate(); } catch { /* it just ended */ } finish({ originator: 'local' }); },
  };
}
