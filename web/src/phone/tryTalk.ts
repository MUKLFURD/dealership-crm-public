import { api } from '../api';
import micWorklet from './mic.worklet.js?url&no-inline';
import { stopwatch } from './stopwatch';

export interface Said { id: string; who: 'caller' | 'agent'; text: string }
export interface TryTalk { stop(): void }
interface On { said(list: Said[]): void; state(text: string): void; waited(ms: number): void; over(why: string): void }
type Send = (m: object) => void;
const TRANSFERRED = 'It put you through to a person. On a real call your team’s phones ring now.';

/** Talks to an AI agent with this computer's microphone. The browser speaks with OpenAI directly, and never gets the real key. */
export async function tryTalk(agent: { id: string; model: string }, projectId: string, on: On): Promise<TryTalk> {
  const live = agent.model.startsWith('gpt-live'), local = agent.model === 'local';
  const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    .catch(() => { throw new Error('The browser may not use your microphone. Allow it next to the address, then try again.'); });
  if (local) return lineTalk(mic, agent.id, projectId, on);
  const peer = new RTCPeerConnection(), speaker = new Audio(), watch = stopwatch(mic, on.waited);
  let over = false, leaving = '', bye: ReturnType<typeof setTimeout> | undefined;
  const close = () => { over = true; clearTimeout(bye); mic.getTracks().forEach((t) => t.stop()); watch.stop(); peer.close(); speaker.srcObject = null; };
  const stop = (why = '') => { if (!over) { close(); on.over(why); } };
  /** Its last words are still to be heard. */
  const leave = (name: string, ms: number) => {
    leaving = name === 'end_call' ? 'It said goodbye and hung up.' : TRANSFERRED;
    clearTimeout(bye);
    bye = setTimeout(() => { if (leaving) stop(leaving); }, ms);
  };
  const tool = async (name: string, args: string): Promise<string> => (await api('POST', `/api/phone/agents/${agent.id}/try/tool`, { projectId, name, args: JSON.parse(args || '{}') })
    .catch((x) => ({ output: `That did not work: ${(x as Error).message}` }))).output;
  const o = { on, stop, leave, tool, isOver: () => over, stay: () => { leaving = ''; clearTimeout(bye); }, spokeLast: () => { if (leaving) stop(leaving); } };
  try {
    speaker.autoplay = true;
    peer.ontrack = (e) => { speaker.srcObject = e.streams[0]; watch.answers(e.streams[0]); };
    peer.onconnectionstatechange = () => { if (['failed', 'disconnected'].includes(peer.connectionState)) stop('The connection was lost'); };
    mic.getTracks().forEach((t) => peer.addTrack(t, mic));
    const news = peer.createDataChannel('oai-events');
    const send: Send = (m) => { if (news.readyState === 'open') news.send(JSON.stringify(m)); };
    let opening = '';
    const { open, message } = (live ? liveTalk : realtimeTalk)(send, () => opening, o);
    news.onopen = () => { on.state('Talk now, as if you were a caller'); open(); };
    news.onmessage = (e) => { if (!over) void message(JSON.parse(e.data)); };
    await peer.setLocalDescription(await peer.createOffer());
    const url = `/api/phone/agents/${agent.id}/try`;
    let answer: string;
    if (live) {
      // the whole offer goes in one go, so it has to hold all the ways to reach this computer
      if (peer.iceGatheringState !== 'complete') await new Promise<void>((ok) => { peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') ok(); }; setTimeout(ok, 1500); });
      const r = await api<{ answer: string; opening: string }>('POST', url, { projectId, offer: peer.localDescription!.sdp });
      ({ answer, opening } = r);
    } else {
      const s = await api<{ secret: string; opening: string }>('POST', url, { projectId });
      opening = s.opening;
      const r = await fetch('https://api.openai.com/v1/realtime/calls', { method: 'POST', body: peer.localDescription!.sdp, headers: { authorization: `Bearer ${s.secret}`, 'content-type': 'application/sdp' } });
      if (!r.ok) throw new Error(`OpenAI did not take the call (${r.status})`);
      answer = await r.text();
    }
    await peer.setRemoteDescription({ type: 'answer', sdp: answer });
  } catch (e) { close(); throw e; }
  return { stop: () => stop() };
}

/** Sound the phone system would bring: 8000 samples a second, in pieces of 20 ms behind a head of 3 bytes. */
const RATE = 8000, PIECE = 160;
/**
 * An AI on the dealership's own computer, which only the CRM can reach. The CRM talks to it like on a real call, and this page
 * is the phone: it sends the microphone and plays what comes back. So it sounds like it will on the phone.
 */
async function lineTalk(mic: MediaStream, id: string, projectId: string, on: On): Promise<TryTalk> {
  const ctx = new AudioContext();
  let ws: WebSocket | null = null, over = false, next = 0;
  const close = () => { over = true; mic.getTracks().forEach((t) => t.stop()); void ctx.close(); ws?.close(); };
  const stop = (why = '') => { if (!over) { close(); on.over(why); } };
  try {
    await ctx.audioWorklet.addModule(micWorklet);
    const { line } = await api<{ line: string }>('POST', `/api/phone/agents/${id}/try`, { projectId });
    if (over) return { stop };
    ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}${line}`);
    ws.binaryType = 'arraybuffer';
    ws.onclose = () => stop('The connection was lost');
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return play(e.data);
      const m = JSON.parse(e.data);
      if (m.ready) on.state('Talk now, as if you were a caller');
      if (m.said) on.said(m.said.map((x: Omit<Said, 'id'>, i: number) => ({ ...x, id: String(i) })));
      if (m.waited) on.waited(m.waited);
      if (m.over) stop(m.over === 'hangup' ? 'It said goodbye and hung up.' : m.over === 'transfer' ? TRANSFERRED : m.why || 'The AI stopped');
    };
    const ear = new AudioWorkletNode(ctx, 'mic', { numberOfOutputs: 0, processorOptions: { rate: RATE, piece: PIECE } });
    ear.port.onmessage = (e: MessageEvent<Int16Array>) => {
      if (ws?.readyState !== WebSocket.OPEN) return;
      const b = new Uint8Array(3 + e.data.byteLength);
      b.set([0x10, e.data.byteLength >> 8, e.data.byteLength & 0xff]);
      b.set(new Uint8Array(e.data.buffer), 3);
      ws.send(b);
    };
    ctx.createMediaStreamSource(mic).connect(ear);
    await ctx.resume();
  } catch (e) { close(); throw e; }
  function play(data: ArrayBuffer) {
    if (over || data.byteLength <= 3) return;
    const pcm = new Int16Array(data.slice(3)), sound = ctx.createBuffer(1, pcm.length, RATE), to = sound.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) to[i] = pcm[i] / 32768;
    const s = ctx.createBufferSource();
    s.buffer = sound; s.connect(ctx.destination);
    // a little in hand, so a late piece is not heard; and not more and more of it when the network was slow for a moment
    if (next < ctx.currentTime + 0.01) next = ctx.currentTime + 0.06;
    if (next > ctx.currentTime + 0.3) return;
    s.start(next);
    next += sound.duration;
  }
  return { stop: () => stop() };
}

interface Tools { on: On; stop(why: string): void; leave(name: string, ms: number): void; tool(name: string, args: string): Promise<string>; isOver(): boolean; stay(): void; spokeLast(): void }
const LEAVES = ['end_call', 'transfer_to_person'];

/** GPT-Realtime: they take turns. */
function realtimeTalk(send: Send, opening: () => string, o: Tools) {
  let items: Said[] = [], busy = false;
  const item = (id: string, who: Said['who'], text = '') => {
    const old = items.find((x) => x.id === id);
    items = old ? items.map((x) => (x === old ? { ...x, text: text || x.text } : x)) : [...items, { id, who, text }];
    o.on.said(items.filter((x) => x.text));
  };
  return {
    open() { send({ type: 'response.create', response: { instructions: opening() } }); },
    async message(m: any) {
      if (m.type === 'response.output_item.added' && m.item.type === 'message') item(m.item.id, 'agent');
      if (m.type === 'response.output_audio_transcript.done') item(m.item_id, 'agent', m.transcript);
      if (m.type === 'input_audio_buffer.committed') item(m.item_id, 'caller');
      if (m.type === 'conversation.item.input_audio_transcription.completed') item(m.item_id, 'caller', m.transcript);
      if (m.type === 'response.created') busy = true;
      if (m.type === 'output_audio_buffer.stopped') o.spokeLast();
      if (m.type === 'input_audio_buffer.speech_started') o.stay();
      if (m.type === 'error') o.on.state(m.error?.message ?? 'OpenAI reported a problem');
      if (m.type !== 'response.done') return;
      busy = false;
      if (m.response.status === 'failed') { o.stop(m.response.status_details?.error?.message ?? 'The AI could not answer'); return; }
      const output = m.response.output as { type: string; name: string; call_id: string; arguments: string }[], spoke = output.some((x) => x.type === 'message');
      let reply = false;
      for (const c of output.filter((x) => x.type === 'function_call')) {
        if (LEAVES.includes(c.name)) { o.leave(c.name, 8000); continue; }
        const text = await o.tool(c.name, c.arguments);
        send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: c.call_id, output: text } });
        if (c.name !== 'wait_for_caller' && !(spoke && text === 'Saved.')) reply = true;
      }
      if (reply && !busy && !o.isOver()) send({ type: 'response.create' });
    },
  };
}

/** GPT-Live: it listens while it speaks, and a second model uses the tools. */
function liveTalk(send: Send, opening: () => string, o: Tools) {
  let parts: (Said & { until: number })[] = [], begun = false, asked = false, thinking = false, leaves = '';
  const work = new Set<string>();
  const begin = () => { if (!begun) { begun = true; send({ type: 'session.instructions.append', delegation_id: null, content: opening() }); } };
  const goOn = () => { if (asked && !thinking && !work.size && !o.isOver()) { asked = false; send({ type: 'response.create' }); } };
  const result = (id: string, output: string) => { send({ type: 'response.item.create', item: { type: 'function_call_output', call_id: id, output } }); work.delete(id); goOn(); };
  const wrote = (who: Said['who'], m: any) => {
    const last = parts.at(-1), before = parts.at(-2);
    const old = last?.who === who ? last : before?.who === who && m.start_ms - before.until < 1000 ? before : null;
    parts = old ? parts.map((x) => (x === old ? { ...x, text: x.text + m.delta, until: m.end_ms } : x)) : [...parts, { id: String(parts.length), who, text: m.delta, until: m.end_ms }];
    o.on.said(parts.filter((x) => x.text.trim()));
  };
  return {
    // it says when it is ready, but maybe before this channel was open
    open() { setTimeout(begin, 1500); },
    async message(m: any) {
      if (m.type === 'session.started') begin();
      if (m.type === 'session.output_transcript.delta') { wrote('agent', m); if (leaves) o.leave(leaves, 2500); }
      if (m.type === 'session.input_transcript.delta') {
        wrote('caller', m);
        if (leaves === 'end_call') { leaves = ''; o.stay(); for (const id of [...work]) result(id, 'Not ended: the caller is talking again. Listen and go on. If they only said goodbye too, use end_call again.'); }
      }
      if (m.type === 'error') o.on.state(m.error?.message ?? 'OpenAI reported a problem');
      if (m.type === 'session.closed') o.stop('OpenAI ended the conversation');
      if (m.type !== 'response.event') return;
      const e = m.event;
      if (e.type === 'response.created') { thinking = true; asked = false; }
      if (e.type === 'response.output_item.done' && e.item.type === 'function_call') {
        asked = true; work.add(e.item.call_id);
        if (LEAVES.includes(e.item.name)) { leaves = e.item.name; o.leave(leaves, 2500); } else result(e.item.call_id, await o.tool(e.item.name, e.item.arguments));
      }
      if (e.type === 'response.completed' || e.type === 'response.incomplete') { thinking = false; goOn(); }
      if (e.type === 'response.failed') { thinking = asked = false; o.on.state(e.response?.error?.message ?? 'The AI could not use its tools'); }
    },
  };
}
