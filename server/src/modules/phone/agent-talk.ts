import type { Line } from './agent-line.js';

/** A connection to a voice AI: messages both ways. */
export interface VoiceSocket { send(message: Record<string, unknown>): void; close(): void }
export interface VoiceEvents { message(m: any): void; closed(why: string): void }
export type VoiceConnect = (o: { apiKey: string; model: string }, on: VoiceEvents) => Promise<VoiceSocket>;

/** OpenAI's Realtime API: one model that listens and speaks by itself. */
export const realtimeAt = (address: string): VoiceConnect => (o, on) => new Promise((ok, fail) => {
  // Node's WebSocket takes headers, which the browser's (that the types describe) does not
  const ws = new (WebSocket as any)(`${address}?model=${encodeURIComponent(o.model)}`, { headers: { authorization: `Bearer ${o.apiKey}` } }) as WebSocket;
  let open = false;
  const over = (why: string) => { if (open) on.closed(why); else fail(new Error(why)); };
  const late = setTimeout(() => { ws.close(); over('OpenAI did not answer in time'); }, 8000);
  ws.onopen = () => { clearTimeout(late); open = true; ok({ send: (m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); }, close: () => ws.close() }); };
  ws.onmessage = (m) => on.message(JSON.parse(String(m.data)));
  ws.onclose = (e) => { clearTimeout(late); over(e.reason || (open ? 'The connection to OpenAI ended' : 'OpenAI refused the connection. Check the API key and the model')); };
  ws.onerror = () => {}; // onclose follows
});
export const connectOpenAi = realtimeAt('wss://api.openai.com/v1/realtime');

export interface TalkTool { name: string; description: string; parameters: Record<string, unknown> }
export interface TalkSetup { apiKey: string; model: string; voice: string; instructions: string; opening: string; tools: TalkTool[] }
export interface Said { who: 'caller' | 'agent'; text: string }
export interface TalkListener {
  /** Runs a tool and returns what the AI gets to know. */
  tool(name: string, args: Record<string, unknown>): Promise<string>;
  transcript(said: Said[]): void;
  /** hangup: it said goodbye. transfer: a person has to take over. failed: the AI is gone. */
  over(how: 'hangup' | 'transfer' | 'failed', why?: string): void;
  log(msg: string, err: unknown): void;
}

/** Quiet for this long after it spoke: it asks if they are still there. After the second time it hangs up. */
const QUIET_S = 14;
const WRAP_UP_MIN = 20, LONGEST_MIN = 23;

/** What both a phone call and trying it out in the browser start with. */
export function sessionOf(s: Omit<TalkSetup, 'apiKey' | 'opening'>, phone: boolean) {
  const format = phone ? { format: { type: 'audio/pcmu' } } : {};
  return {
    type: 'realtime', model: s.model, instructions: s.instructions, output_modalities: ['audio'],
    audio: {
      input: {
        ...format, noise_reduction: { type: 'near_field' }, transcription: { model: 'gpt-transcribe' },
        // waits for the end of a thought instead of any pause, but answers quickly once it is there
        turn_detection: { type: 'semantic_vad', eagerness: 'high', create_response: true, interrupt_response: true },
      },
      output: { ...format, voice: s.voice },
    },
    // models before 2 do not think first
    ...(/^gpt-realtime-[2-9]/.test(s.model) ? { reasoning: { effort: 'low' } } : {}),
    tools: s.tools.map((t) => ({ type: 'function', ...t })), tool_choice: 'auto',
  };
}
export const openingLine = (opening: string) => (opening.trim()
  ? `The caller has just heard the company's recorded welcome message. Start now, naturally, with exactly these words: "${opening.trim()}"`
  : 'The caller has just heard the company\'s recorded welcome message, so do not welcome them again. Say your name and ask how you can help, in one short sentence.');

/** One conversation between a caller and the AI. */
export class Talk {
  private socket: VoiceSocket | null = null;
  private line: Line | null = null;
  private items: { id: string; who: Said['who']; text: string; waiting: boolean }[] = [];
  /** An answer is being made right now. */
  private busy = false;
  private askAgain = false;
  private leaving: { how: 'hangup' | 'transfer'; callId: string } | null = null;
  private finished = false;
  private begun = false;
  /** Why the AI was gone before the caller could hear it. */
  private broken = '';
  private failures = 0;
  private lastSound = Date.now();
  private callerTalks = false;
  private nudges = 0;
  private startedAt = 0;
  private wrapped = false;
  private timer: NodeJS.Timeout | null = null;
  private ready!: { ok: () => void; fail: (e: Error) => void };

  constructor(private s: TalkSetup, private connect: VoiceConnect, private l: TalkListener) {}

  /** Connects while the caller still hears the welcome message, so it can speak right after it. */
  async prepare() {
    const ready = new Promise<void>((ok, fail) => { this.ready = { ok, fail }; });
    ready.catch(() => {});
    this.socket = await this.connect({ apiKey: this.s.apiKey, model: this.s.model }, { message: (m) => this.message(m), closed: (why) => { this.ready.fail(new Error(why)); this.fail(why); } });
    if (this.finished) { this.socket.close(); throw new Error('The call ended'); }
    this.socket.send({ type: 'session.update', session: sessionOf(this.s, true) });
    const late = setTimeout(() => this.ready.fail(new Error('OpenAI did not answer in time')), 8000);
    try { await ready; } catch (e) { this.stop(); throw e; } finally { clearTimeout(late); }
  }
  /** The caller can hear it now. */
  begin(line: Line) {
    if (this.begun) return;
    this.begun = true;
    if (this.finished) { if (this.broken) this.l.over('failed', this.broken); return; }
    this.line = line;
    this.startedAt = this.lastSound = Date.now();
    this.answer(openingLine(this.s.opening));
    this.timer = setInterval(() => this.everySecond(), 1000);
  }
  heard(ulaw: Buffer) { if (this.begun && !this.finished) this.socket?.send({ type: 'input_audio_buffer.append', audio: ulaw.toString('base64') }); }

  private everySecond() {
    if (this.finished) return;
    const now = Date.now(), minutes = (now - this.startedAt) / 60_000;
    if (minutes > LONGEST_MIN) return this.end('hangup');
    if (minutes > WRAP_UP_MIN && !this.wrapped) {
      this.wrapped = true;
      this.answer('This call has taken long. Politely say that a colleague will call them back to go on, say goodbye, and use end_call.');
    }
    if (this.line?.speaking || this.busy || this.callerTalks || this.leaving) this.lastSound = now;
    else if (now - this.lastSound > QUIET_S * 1000) {
      this.lastSound = now;
      if (++this.nudges > 2) return this.end('hangup');
      this.answer(this.nudges === 1 ? 'The caller has been quiet for a while. Ask in a few words if they are still there. If they asked you to wait, just stay quiet with wait_for_caller.' : 'Still nothing. Say that you will let them go and that they can call back any time.');
    }
  }
  private answer(instructions?: string) {
    if (this.busy) { this.askAgain = true; return; }
    this.busy = true;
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
    this.l.transcript(this.said());
  }

  private message(m: any) {
    switch (m.type) {
      case 'session.updated': this.ready.ok(); break;
      case 'response.created': this.busy = true; break;
      case 'response.output_item.added': if (m.item?.type === 'message') this.item(m.item.id, 'agent'); break;
      case 'response.output_audio.delta': if (!this.finished) this.line?.play(m.item_id, Buffer.from(m.delta, 'base64')); break;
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
        this.ready.fail(new Error(m.error?.message ?? 'OpenAI refused the settings'));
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
    if (this.leaving?.how === 'hangup') { this.result(this.leaving.callId, 'Not ended: the caller is talking again. Listen and go on.'); this.leaving = null; }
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
    let reply = again;
    for (const c of (r?.output ?? []).filter((o: any) => o.type === 'function_call' && o.status !== 'incomplete')) {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(c.arguments || '{}'); } catch { /* the tool says what is missing */ }
      if (c.name === 'end_call' || c.name === 'transfer_to_person') {
        const leaving = { how: c.name === 'end_call' ? 'hangup' as const : 'transfer' as const, callId: c.call_id };
        this.leaving = leaving;
        if (leaving.how === 'transfer') await this.l.tool(c.name, args);
        void this.line?.said().then(() => { if (this.leaving === leaving) this.end(leaving.how); });
        return;
      }
      const out = await this.l.tool(c.name, args).catch((e) => { this.l.log(`the tool ${c.name} failed`, e); return 'That did not work. Say that you cannot check it right now.'; });
      this.result(c.call_id, out);
      if (c.name !== 'wait_for_caller') reply = true;
    }
    if (reply && !this.finished) this.answer();
  }

  private end(how: 'hangup' | 'transfer') { if (!this.finished) { this.l.over(how); this.stop(); } }
  private fail(why: string) { if (!this.finished) { this.stop(); this.l.over('failed', why); } }
  /** The call is over or someone else has it. What the caller said last may still come in as text. */
  stop() {
    if (this.finished) return;
    this.finished = true;
    if (this.timer) clearInterval(this.timer);
    const socket = this.socket;
    const close = () => socket?.close();
    if (this.items.some((i) => i.waiting && i.who === 'caller')) setTimeout(close, 4000).unref(); else close();
  }
}
