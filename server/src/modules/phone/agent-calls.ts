import type { Sql } from '../../db.js';
import type { Agent, AgentService } from './agents.js';
import { LineServer, type Line } from './agent-line.js';
import { connectOpenAi, talkWith, type Said, type Talk, type VoiceConnect } from './agent-talk.js';
import type { CallRow } from './service.js';

/** What the phone side does when a talk ends. */
export type TalkOver = (callId: string, how: 'hangup' | 'transfer' | 'failed', why?: string) => void;
interface Running { agent: Agent; talk: Talk; line: Line | null; ready: Promise<void> }

/** The calls AI agents are on right now: connects each one's sound with its AI, and keeps what was said. */
export class AgentCalls {
  private running = new Map<string, Running>();
  private saving: Promise<unknown> = Promise.resolve();
  readonly lines: LineServer;

  constructor(private sql: Sql, private agents: AgentService, private over: TalkOver, private log: (msg: string, err: unknown) => void, port: number, private connect: VoiceConnect = connectOpenAi) {
    this.lines = new LineServer(port, log);
  }
  async idle() { await this.saving; }

  /** Gets the AI on the line. Called early, so it is there when the welcome message ends. Fails when it cannot be reached. */
  prepare(c: CallRow, agent: Agent, o: { open: boolean; timeZone: string }): Promise<void> {
    const there = this.running.get(c.id);
    if (there) return there.ready;
    const r = { agent, line: null } as unknown as Running;
    this.running.set(c.id, r);
    r.ready = (async () => {
      const setup = await this.agents.setup(agent, c.project_id, { call: c, ...o });
      r.talk = talkWith(setup, this.connect, {
        tool: (name, args) => this.agents.runTool(agent, c.project_id, c, name, args),
        transcript: (said) => this.save(c.id, r, said),
        over: (how, why) => this.over(c.id, how, why),
        log: this.log,
      });
      // hung up while this was being prepared
      if (this.running.get(c.id) !== r) throw new Error('The call ended');
      await r.talk.prepare();
    })();
    r.ready.catch(() => { if (this.running.get(c.id) === r) this.running.delete(c.id); });
    return r.ready;
  }
  private save(callId: string, r: Running, said: Said[]) {
    const waits = [...r.line?.watch.waits ?? []];
    this.saving = this.saving.then(() => this.sql`update phone_calls set transcript = ${this.sql.json(said as any)}, agent_waits = ${waits}, agent_model = ${r.agent.model} where id = ${callId}`).catch((e) => this.log('saving what was said failed', e));
  }
  agentOf(callId: string): Agent | null { return this.running.get(callId)?.agent ?? null; }

  /** The word with which the phone system brings this call's sound, and the port it has to go to. */
  async line(callId: string): Promise<{ word: string; port: number } | null> {
    const port = await this.lines.listen(), r = this.running.get(callId);
    if (!r) return null;
    return { port, word: this.lines.expect((line) => { r.line = line; }, {
      heard: (ulaw) => r.talk.heard(ulaw),
      closed: () => { if (this.running.get(callId) === r) this.over(callId, 'failed', 'The sound to the AI agent was cut off'); },
    }) };
  }
  /** Caller and AI are connected. */
  async begin(callId: string) {
    const r = this.running.get(callId);
    if (!r) return;
    // the sound connection and the news about it come separately
    for (let i = 0; i < 100 && !r.line; i++) await new Promise((ok) => setTimeout(ok, 20));
    if (this.running.get(callId) !== r) return;
    if (r.line) r.talk.begin(r.line); else this.over(callId, 'failed', 'The sound did not reach the AI agent');
  }
  /** The agent is not on this call any more. */
  drop(callId: string) {
    const r = this.running.get(callId);
    if (!r) return;
    this.running.delete(callId);
    r.talk?.stop();
    if (r.line) this.save(callId, r, r.talk.said());
    r.line?.close();
  }
  close() { for (const id of [...this.running.keys()]) this.drop(id); this.lines.close(); }
}
