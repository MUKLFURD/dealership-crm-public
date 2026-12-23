import { api } from '../api';
import type { Call } from '@twilio/voice-sdk';
import type { RTCSession } from 'jssip';

/** Our side of one call: the browser's microphone and speaker, whichever way the call travels. */
export interface Leg {
  mute(on: boolean): void; hold(on: boolean): Promise<void>; keys(digits: string): Promise<void>; hangup(): Promise<void>;
  /** The call is over: let go of the microphone. */
  close(): void;
}
export type Connect = { kind: 'twilio'; token: string } | { kind: 'sip'; token: string; password: string };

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
    close: end,
  };
}

/** On a SIP account: the browser joins the call on the CRM's own phone system, the server does everything else. */
export async function sipLeg(callId: string, c: Extract<Connect, { kind: 'sip' }>, gone: () => void): Promise<Leg> {
  const JsSIP = await import('jssip');
  const ua = new JsSIP.UA({ sockets: [new JsSIP.WebSocketInterface(`${location.origin.replace(/^http/, 'ws')}/api/phone/sip-ws`)], uri: 'sip:browser@crm.invalid', password: c.password, register: false });
  const speaker = new Audio();
  speaker.autoplay = true;
  let over = false;
  const end = () => { if (over) return; over = true; speaker.srcObject = null; ua.stop(); gone(); };
  const session = await new Promise<RTCSession>((ok, fail) => {
    let s: RTCSession | null = null;
    const no = (why: string) => { if (over) return; over = true; clearTimeout(timer); ua.stop(); fail(new Error(why)); };
    const timer = setTimeout(() => no(s?.isEstablished() ? 'The sound could not be connected. A firewall or VPN on this computer, or the firewall of your CRM server, blocks UDP ports 10000 to 10039.' : 'The CRM’s phone system did not answer. Try again in a minute.'), 12_000);
    ua.on('disconnected', () => { if (!s) no('The CRM’s phone system cannot be reached right now. Try again in a minute.'); });
    ua.on('connected', () => {
      if (s || over) return;
      s = ua.call(`sip:${c.token}@crm.invalid`, {
        mediaConstraints: { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } as any, video: false },
        eventHandlers: {
          peerconnection: ({ peerconnection: pc }: { peerconnection: RTCPeerConnection }) => {
            pc.addEventListener('track', (e) => { speaker.srcObject = new MediaStream([e.track]); speaker.play().catch(() => {}); });
            pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'connected' && !over) { clearTimeout(timer); ok(s!); } });
          },
          failed: () => no('The CRM’s phone system did not take the call. Try again.'),
          ended: () => no('The call was cut off before it started'),
        } as any,
      });
    });
    ua.start();
  });
  session.on('ended', end); session.on('failed', end);
  // one after the other, so fast typing keeps its order
  let typed: Promise<unknown> = Promise.resolve();
  return {
    mute: (on) => (on ? session.mute({ audio: true }) : session.unmute({ audio: true })),
    hold: (on) => api('POST', `/api/phone/calls/${callId}/hold`, { on }),
    keys: (digits) => { const sent = typed.then(() => api('POST', `/api/phone/calls/${callId}/keys`, { digits })); typed = sent.catch(() => {}); return sent; },
    hangup: async () => { try { await api('POST', `/api/phone/calls/${callId}/hangup`); } finally { end(); } },
    close: end,
  };
}
