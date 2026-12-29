import type { Line } from './agent-line.js';
import { LOCAL, withPhoneSound } from './agent-local.js';

/** A connection to a voice AI: messages both ways. */
export interface VoiceSocket { send(message: Record<string, unknown>): void; close(): void }
export interface VoiceEvents { message(m: any): void; closed(why: string): void }
export type VoiceConnect = (o: { apiKey: string; model: string; address?: string }, on: VoiceEvents) => Promise<VoiceSocket>;

/** OpenAI's voice models: GPT-Live, which listens while it speaks, and GPT-Realtime, which takes turns. */
export const isLive = (model: string) => model.startsWith('gpt-live');
export const openAiAt = (address: string): VoiceConnect => (o, on) => new Promise((ok, fail) => {
  // Node's WebSocket takes headers, which the browser's (that the types describe) does not
  const ws = new (WebSocket as any)(`${address}${isLive(o.model) ? '/live/sessions' : `/realtime?model=${encodeURIComponent(o.model)}`}`, { headers: o.apiKey ? { authorization: `Bearer ${o.apiKey}` } : {} }) as WebSocket;
  const who = whoIs(o);
  let open = false;
  const over = (why: string) => { if (open) on.closed(why); else fail(new Error(why)); };
  const late = setTimeout(() => { ws.close(); over(`${cap(who)} did not answer in time`); }, 8000);
  ws.onopen = () => { clearTimeout(late); open = true; ok({ send: (m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); }, close: () => ws.close() }); };
  ws.onmessage = (m) => on.message(JSON.parse(String(m.data)));
  ws.onclose = (e) => { clearTimeout(late); over(e.reason || (open ? `The connection to ${who} ended` : o.address ? 'The AI computer cannot be reached. Check that it is on, and its address and key' : 'OpenAI refused the connection. Check the API key and the model')); };
  ws.onerror = () => {}; // onclose follows
});
export const connectOpenAi = openAiAt('wss://api.openai.com/v1');
/** address: where the dealership's own computer is, when that runs the AI. */
const whoIs = (o: { address?: string }) => (o.address ? 'the AI computer' : 'OpenAI');
const cap = (t: string) => t[0].toUpperCase() + t.slice(1);
export const connectVoice: VoiceConnect = (o, on) => (o.address ? withPhoneSound(openAiAt(`${o.address}/v1`)) : connectOpenAi)(o, on);

export interface TalkTool { name: string; description: string; parameters: Record<string, unknown> }
/** backend: what the model that uses the tools is told, with GPT-Live, where the voice has none. */
export interface TalkSetup { apiKey: string; address?: string; model: string; voice: string; pace: 'fast' | 'calm'; instructions: string; backend: string; opening: string; tools: TalkTool[] }
export interface Said { who: 'caller' | 'agent'; text: string }
export interface TalkListener {
  /** Runs a tool and returns what the AI gets to know. */
  tool(name: string, args: Record<string, unknown>): Promise<string>;
  transcript(said: Said[]): void;
  /** hangup: it said goodbye. transfer: a person has to take over. failed: the AI is gone. */
  over(how: 'hangup' | 'transfer' | 'failed', why?: string): void;
  log(msg: string, err: unknown): void;
}

/** What save_caller says when all is well. */
export const SAVED = 'Saved.';
/** Quiet for this long after it spoke: it asks if they are still there. After the second time it hangs up. */
const QUIET_S = 14;
const WRAP_UP_MIN = 20, LONGEST_MIN = 23;

/** What both a phone call and trying it out in the browser start with. */
export function sessionOf(s: Omit<TalkSetup, 'apiKey' | 'opening'>, phone: boolean) {
  // Our own computer finds the end of a turn by its own means, and knows no other kind of sound than its own.
  if (s.model === LOCAL) {
    return {
      type: 'realtime', instructions: s.instructions, output_modalities: ['audio'],
      audio: { input: { turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true, ...(s.pace === 'calm' ? { silence_duration_ms: 500 } : {}) } }, output: { voice: s.voice } },
      tools: s.tools.map((t) => ({ type: 'function', ...t })), tool_choice: 'auto',
    };
  }
  const format = phone ? { format: { type: 'audio/pcmu' } } : {};
  return {
    type: 'realtime', model: s.model, instructions: s.instructions, output_modalities: ['audio'],
    audio: {
      input: {
        ...format, noise_reduction: { type: 'near_field' }, transcription: { model: 'gpt-transcribe' },
        // waits for the end of a thought instead of any pause
        turn_detection: { type: 'semantic_vad', eagerness: s.pace === 'fast' ? 'high' : 'medium', create_response: true, interrupt_response: true },
      },
      output: { ...format, voice: s.voice },
    },
    // models before 2 do not think first
    ...(/^gpt-realtime-[2-9]/.test(s.model) ? { reasoning: { effort: s.pace === 'fast' ? 'minimal' : 'low' } } : {}),
    tools: s.tools.map((t) => ({ type: 'function', ...t })), tool_choice: 'auto',
  };
}
export const openingLine = (opening: string) => (opening.trim()
  ? `The caller has just heard the company's recorded welcome message. Start now, naturally, with exactly these words: "${opening.trim()}"`
  : 'The caller has just heard the company\'s recorded welcome message, so do not welcome them again. Say your name and ask how you can help, in one short sentence.');

/** One conversation between a caller and the AI. How it goes back and forth depends on the kind of model. */
export abstract class Talk {
  protected socket: VoiceSocket | null = null;
  protected line: Line | null = null;
  protected leaving: { how: 'hangup' | 'transfer'; callId: string } | null = null;
  protected finished = false;
  protected begun = false;
  protected lastSound = Date.now();
  protected callerTalks = false;
  protected nudges = 0;
  private startedAt = 0;
  private wrapped = false;
  private timer: NodeJS.Timeout | null = null;
  protected ready!: { ok: () => void; fail: (e: Error) => void };

  constructor(protected s: TalkSetup, private connect: VoiceConnect, protected l: TalkListener) {}

  protected abstract hello(): Record<string, unknown>;
  protected abstract message(m: any): void;
  /** Its first words. */
  protected abstract open(): void;
  /** Makes it say something nobody asked for. */
  protected abstract tell(what: string): void;
  protected abstract get busy(): boolean;
  protected abstract hear(ulaw: Buffer): void;
  /** Ends the connection. What the caller said last may still come in as text. */
  protected abstract hangUp(socket: VoiceSocket): void;

  /** Connects while the caller still hears the welcome message, so it can speak right after it. */
  async prepare() {
    const ready = new Promise<void>((ok, fail) => { this.ready = { ok, fail }; });
    ready.catch(() => {});
    this.socket = await this.connect({ apiKey: this.s.apiKey, model: this.s.model, address: this.s.address }, { message: (m) => this.message(m), closed: (why) => { this.ready.fail(new Error(why)); this.fail(why); } });
    if (this.finished) { this.socket.close(); throw new Error('The call ended'); }
    this.socket.send(this.hello());
    const late = setTimeout(() => this.ready.fail(new Error(`${cap(whoIs(this.s))} did not answer in time`)), 8000);
    try { await ready; } catch (e) { this.stop(); throw e; } finally { clearTimeout(late); }
  }
  /** The caller can hear it now. */
  begin(line: Line) {
    if (this.begun || this.finished) return;
    this.begun = true;
    this.line = line;
    this.startedAt = this.lastSound = Date.now();
    this.open();
    this.timer = setInterval(() => this.everySecond(), 1000);
  }
  heard(ulaw: Buffer) { if (this.begun && !this.finished) this.hear(ulaw); }

  private everySecond() {
    if (this.finished) return;
    const now = Date.now(), minutes = (now - this.startedAt) / 60_000;
    if (minutes > LONGEST_MIN) return this.end('hangup');
    if (minutes > WRAP_UP_MIN && !this.wrapped) {
      this.wrapped = true;
      this.tell('This call has taken long. Politely say that a colleague will call them back to go on, say goodbye, and end the call.');
    }
    if (this.line?.speaking || this.busy || this.callerTalks || this.leaving) this.lastSound = now;
    else if (now - this.lastSound > QUIET_S * 1000) {
      this.lastSound = now;
      if (++this.nudges > 2) return this.end('hangup');
      this.tell(this.nudges === 1 ? 'The caller has been quiet for a while. Ask in a few words if they are still there. If they asked you to wait, just stay quiet, with wait_for_caller if you have it.' : 'Still nothing. Say that you will let them go and that they can call back any time.');
    }
  }
  protected async runTool(name: string, args: string): Promise<string> {
    let a: Record<string, unknown> = {};
    try { a = JSON.parse(args || '{}'); } catch { /* the tool says what is missing */ }
    return this.l.tool(name, a).catch((e) => { this.l.log(`the tool ${name} failed`, e); return 'That did not work. Say that you cannot check it right now.'; });
  }
  abstract said(): Said[];

  protected end(how: 'hangup' | 'transfer') { if (!this.finished) { this.l.over(how); this.stop(); } }
  protected fail(why: string) { if (!this.finished) { this.stop(); this.l.over('failed', why); } }
  /** The call is over or someone else has it. */
  stop() {
    if (this.finished) return;
    this.finished = true;
    if (this.timer) clearInterval(this.timer);
    if (this.socket) this.hangUp(this.socket);
  }
}
const NOT_ENDED = 'Not ended: the caller is talking again. Listen and go on. If they only said goodbye too, use end_call again.';

/** GPT-Realtime: they take turns, and the AI uses the tools itself. */
export class RealtimeTalk extends Talk {
  private items: { id: string; who: Said['who']; text: string; waiting: boolean }[] = [];
  /** An answer is being made right now. */
  protected busy = false;
  private askAgain = false;
  /** An answer was asked for, and has not begun. */
  private asking = false;
  private failures = 0;
  /** Its first words, made while the welcome message still plays. */
  private early: { item: string; sound: Buffer }[] = [];

  protected hello() { return { type: 'session.update', session: sessionOf(this.s, true) }; }
  protected open() { for (const e of this.early.splice(0)) this.line!.play(e.item, e.sound); if (this.items.length) this.l.transcript(this.said()); }
  protected tell(what: string) { this.answer(what); }
  protected hear(ulaw: Buffer) { this.socket?.send({ type: 'input_audio_buffer.append', audio: ulaw.toString('base64') }); }
  protected hangUp(socket: VoiceSocket) {
    if (this.items.some((i) => i.waiting && i.who === 'caller')) setTimeout(() => socket.close(), 4000).unref(); else socket.close();
  }

  private answer(instructions?: string) {
    if (this.busy) { this.askAgain = true; return; }
    this.busy = this.asking = true;
    this.socket?.send({ type: 'response.create', ...(instructions ? { response: { instructions: `${this.s.instructions}\n\n# Right now\n${instructions}` } } : {}) });
  }
  private result(callId: string, output: string) { this.socket?.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output } }); }

  private item(id: string, who: Said['who']) {
    let i = this.items.find((x) => x.id === id);
    if (!i) { i = { id, who, text: '', waiting: true }; this.items.push(i); }
    return i;
  }
  said(): Said[] { return this.items.filter((i) => i.text).map(({ who, text }) => ({ who, text })); }
  private write(id: string, who: Said['who'], text: string) {
    const i = this.item(id, who);
    i.waiting = false;
    if (i.text.endsWith('…')) return; // cut off before its text was complete
    i.text = text.trim();
    if (this.begun) this.l.transcript(this.said());
  }

  protected message(m: any) {
    switch (m.type) {
      case 'session.updated': this.ready.ok(); if (!this.finished) this.answer(openingLine(this.s.opening)); break;
      case 'response.created': this.busy = true; this.asking = false; break;
      case 'response.output_item.added': if (m.item?.type === 'message') this.item(m.item.id, 'agent'); break;
      case 'response.output_audio.delta': {
        if (this.finished) break;
        const sound = Buffer.from(m.delta, 'base64');
        if (this.line) this.line.play(m.item_id, sound); else this.early.push({ item: m.item_id, sound });
        break;
      }
      case 'response.output_audio_transcript.done': this.write(m.item_id, 'agent', m.transcript ?? ''); break;
      case 'input_audio_buffer.speech_started': this.interrupted(); break;
      case 'input_audio_buffer.speech_stopped': this.callerTalks = false; this.lastSound = Date.now(); break;
      case 'input_audio_buffer.committed': this.item(m.item_id, 'caller'); break;
      case 'conversation.item.input_audio_transcription.completed': this.write(m.item_id, 'caller', m.transcript ?? ''); break;
      case 'conversation.item.input_audio_transcription.failed': this.write(m.item_id, 'caller', '(could not be written down)'); break;
      case 'response.done': this.answered(m.response).catch((e) => { this.l.log('an AI answer went wrong', e); this.fail('The AI agent stopped working'); }); break;
      case 'error':
        this.l.log('the voice AI reported a problem', new Error(m.error?.message ?? 'unknown'));
        // before the call starts it means the settings are wrong, such as a voice that does not exist
        this.ready.fail(new Error(m.error?.type === 'session_limit_reached' ? 'The AI computer is already on as many calls as it can take' : m.error?.message ?? `${cap(whoIs(this.s))} refused the settings`));
        // the answer that was asked for will not come, unless it is refused because another one is on its way
        if (this.asking) { this.asking = false; if (![m.error?.code, m.error?.type].includes('conversation_already_has_active_response')) this.busy = false; }
    }
  }
  private interrupted() {
    this.callerTalks = true;
    this.nudges = 0;
    const cut = this.line?.clear();
    if (cut) {
      this.socket?.send({ type: 'conversation.item.truncate', item_id: cut.item, content_index: 0, audio_end_ms: cut.ms });
      const i = this.items.find((x) => x.id === cut.item);
      if (i && !i.waiting) { i.text = `${i.text.replace(/[.?!,…]$/, '')}…`; this.l.transcript(this.said()); }
    }
    // it was saying goodbye, but they are not done
    if (this.leaving?.how === 'hangup') { this.result(this.leaving.callId, NOT_ENDED); this.leaving = null; }
  }
  private async answered(r: any) {
    this.busy = false;
    if (this.finished) return;
    const again = this.askAgain;
    this.askAgain = false;
    if (r?.status === 'failed') {
      const why = r.status_details?.error?.message ?? 'The AI could not answer';
      if (++this.failures >= 2) return this.fail(why);
      this.l.log('the voice AI could not answer', new Error(why));
      return this.answer();
    }
    if (r?.status === 'completed') this.failures = 0;
    const spoke = (r?.output ?? []).some((o: any) => o.type === 'message');
    let reply = again;
    for (const c of (r?.output ?? []).filter((o: any) => o.type === 'function_call' && o.status !== 'incomplete')) {
      if (c.name === 'end_call' || c.name === 'transfer_to_person') {
        const leaving = { how: c.name === 'end_call' ? 'hangup' as const : 'transfer' as const, callId: c.call_id };
        this.leaving = leaving;
        if (leaving.how === 'transfer') await this.runTool(c.name, c.arguments);
        void this.line?.said().then(() => { if (this.leaving === leaving) this.end(leaving.how); });
        return;
      }
      const out = await this.runTool(c.name, c.arguments);
      this.result(c.call_id, out);
      // it answered and wrote something down in one go: there is nothing more to say
      if (c.name !== 'wait_for_caller' && !(spoke && out === SAVED)) reply = true;
    }
    if (reply && !this.finished) this.answer();
  }
}

/** The quiet after its last word that means it is done. GPT-Live does not say so itself. */
const DONE_MS = 800;
/** What GPT-Live is started with. Its voice has no tools: it hands work to a second model, which does, and talks on meanwhile. */
export function liveSessionOf(s: Omit<TalkSetup, 'apiKey' | 'opening'>, phone: boolean) {
  return {
    model: s.model, instructions: s.instructions, audio: { ...(phone ? { format: { type: 'audio/pcmu', rate: 8000 } } : {}), output: { voice: s.voice } },
    // the first two versions do not have this setting
    ...(/^gpt-live-1(\.1)?($|-)/.test(s.model) ? {} : { speech_eagerness: s.pace === 'fast' ? 'high' : 'medium' }),
    delegation: {
      type: 'responses', acknowledgement_delay_ms: 1500, // most work is writing something down, which nobody has to hear about
      responses: { model: 'gpt-6-luna', instructions: s.backend, reasoning: { effort: 'none' }, tools: s.tools.filter((t) => t.name !== 'wait_for_caller').map((t) => ({ type: 'function', ...t })), tool_choice: 'auto' },
    },
  };
}
export const liveOpening = (opening: string) => (opening.trim()
  ? `The caller is on the line now and has just heard the company's recorded welcome message. Speak first. Say the following exactly, without an introduction, then listen: <say>${opening.trim()}</say>`
  : 'The caller is on the line now and has just heard the company\'s recorded welcome message, so do not welcome them again. Speak first: say your name and ask how you can help, in one short sentence. Then listen.');

/** GPT-Live: it listens all the time, also while it speaks, and decides by itself when to talk and when to stop. */
export class LiveTalk extends Talk {
  private parts: { who: Said['who']; text: string; until: number }[] = [];
  private lastCaller = 0;
  private work = new Set<string>();
  /** The answer being made by the model with the tools has asked for tools, and is waiting for what they say. */
  private asked = false;
  private thinking = false;
  private writing: NodeJS.Timeout | null = null;
  private leaveTimer: NodeJS.Timeout | null = null;

  protected hello() { return { type: 'session.start', session: liveSessionOf(this.s, true) }; }
  protected open() { this.tell(liveOpening(this.s.opening)); }
  protected tell(content: string) { this.socket?.send({ type: 'session.instructions.append', delegation_id: null, content }); }
  protected hear(ulaw: Buffer) {
    this.socket?.send({ type: 'session.input_audio.append', audio: ulaw.toString('base64') });
    this.callerTalks = Date.now() - this.lastCaller < 1500;
  }
  protected get busy() { return this.work.size > 0 || this.thinking || (this.line?.quietMs ?? 0) < 1000; }
  protected hangUp(socket: VoiceSocket) {
    if (this.leaveTimer) clearInterval(this.leaveTimer);
    socket.send({ type: 'session.close' });
    setTimeout(() => socket.close(), 4000).unref(); // it closes sooner itself when it is done
  }

  said(): Said[] { return this.parts.map(({ who, text }) => ({ who, text: text.trim() })).filter((p) => p.text); }
  /** The text comes in pieces of a word or two, from both at once. */
  private wrote(who: Said['who'], m: any) {
    const text = String(m.delta ?? ''), last = this.parts.at(-1), before = this.parts.at(-2);
    // an "mm-hm" in between does not break up a sentence
    const on = last?.who === who ? last : before?.who === who && (m.start_ms ?? 0) - before.until < 1000 ? before : null;
    if (on) { on.text += text; on.until = m.end_ms ?? 0; } else this.parts.push({ who, text, until: m.end_ms ?? 0 });
    if (this.finished) this.l.transcript(this.said());
    else this.writing ??= setTimeout(() => { this.writing = null; this.l.transcript(this.said()); }, 500);
  }

  protected message(m: any) {
    switch (m.type) {
      case 'session.started': this.ready.ok(); break;
      case 'session.output_audio.delta': if (!this.finished) this.line?.stream(Buffer.from(m.delta, 'base64')); break;
      case 'session.output_transcript.delta': if (this.begun) this.wrote('agent', m); break;
      case 'session.input_transcript.delta':
        this.lastCaller = Date.now();
        this.nudges = 0;
        this.wrote('caller', m);
        // it was saying goodbye, but they are not done
        if (this.leaving?.how === 'hangup') { const { callId } = this.leaving; this.stay(); this.result(callId, NOT_ENDED); }
        break;
      case 'response.event': this.worked(m.event); break;
      case 'session.closed':
        this.socket?.close();
        this.fail(m.reason === 'content' ? 'OpenAI ended the conversation because of its safety rules' : 'OpenAI ended the conversation');
        break;
      case 'error':
        this.l.log('the voice AI reported a problem', new Error(m.error?.message ?? 'unknown'));
        this.ready.fail(new Error(m.error?.message ?? 'OpenAI refused the settings'));
    }
  }
  /** News of the model that uses the tools. */
  private worked(e: any) {
    if (this.finished) return;
    if (e?.type === 'response.created') { this.thinking = true; this.asked = false; }
    if (e?.type === 'response.output_item.done' && e.item?.type === 'function_call') {
      this.asked = true;
      this.work.add(e.item.call_id);
      void this.use(e.item);
    }
    if (e?.type === 'response.completed' || e?.type === 'response.incomplete') { this.thinking = false; this.goOn(); }
    if (e?.type === 'response.failed') {
      this.thinking = this.asked = false;
      this.l.log('the voice AI could not use its tools', new Error(e.response?.error?.message ?? 'unknown'));
      this.tell('What you just asked for did not work. If the caller is waiting for it, say that you cannot check it right now and that someone will call them back.');
    }
  }
  private async use(c: { name: string; call_id: string; arguments: string }) {
    const leave = c.name === 'end_call' ? 'hangup' : c.name === 'transfer_to_person' ? 'transfer' : null;
    if (leave !== 'hangup') { const out = await this.runTool(c.name, c.arguments); if (!leave) return this.result(c.call_id, out); }
    if (this.finished) return;
    this.stay();
    this.leaving = { how: leave!, callId: c.call_id };
    // its last words are often still on their way
    const since = Date.now();
    this.leaveTimer = setInterval(() => {
      const waited = Date.now() - since;
      if ((waited > 1500 && (this.line?.quietMs ?? 0) > DONE_MS) || waited > 12_000) { this.stay(); this.end(leave!); }
    }, 100);
  }
  private stay() { if (this.leaveTimer) clearInterval(this.leaveTimer); this.leaveTimer = null; this.leaving = null; }
  private result(callId: string, output: string) {
    if (this.finished) return;
    this.socket?.send({ type: 'response.item.create', item: { type: 'function_call_output', call_id: callId, output } });
    this.work.delete(callId);
    this.goOn();
  }
  /** Everything it asked for is there. */
  private goOn() {
    if (this.finished || !this.asked || this.thinking || this.work.size) return;
    this.asked = false;
    this.socket?.send({ type: 'response.create' });
  }
  stop() {
    if (this.writing) { clearTimeout(this.writing); this.writing = null; this.l.transcript(this.said()); }
    super.stop();
  }
}
export const talkWith = (s: TalkSetup, connect: VoiceConnect, l: TalkListener): Talk => (isLive(s.model) ? new LiveTalk(s, connect, l) : new RealtimeTalk(s, connect, l));
