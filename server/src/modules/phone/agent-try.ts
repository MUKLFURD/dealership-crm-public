import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Socket } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import type { User } from '../core/service.js';
import { Line } from './agent-line.js';
import { connectVoice, talkWith, type Talk, type VoiceConnect } from './agent-talk.js';
import type { AgentService } from './agents.js';

export const TRY_PATH = '/api/phone/agents-try';

/**
 * Trying out an agent that runs on the dealership's own computer. The browser cannot reach that computer, so the CRM talks to it exactly
 * like on a real call, and the browser takes the place of the phone system: the same pieces of sound, over a WebSocket. Texts in between
 * tell the page what was said, how long it took, and how it ended.
 */
export class AgentTries {
  private expected = new Map<string, (ws: WebSocket) => void>();
  private open = new Set<WebSocket>();
  constructor(private agents: AgentService, private log: (msg: string, err: unknown) => void, private connect: VoiceConnect = connectVoice) {}

  /** The word that lets this one browser in, once. */
  async expect(admin: User, id: string, projectId: string): Promise<string> {
    const { agent, setup } = await this.agents.trySetup(admin, id, projectId), word = randomUUID();
    this.expected.set(word, (ws) => {
      let talk: Talk | null = null, line: Line | null = null, told = 0;
      const tell = (m: object) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
      const over = (how: string, why = '') => { tell({ over: how, why }); talk?.stop(); line?.close(); ws.close(); };
      talk = talkWith(setup, this.connect, {
        tool: (name, args) => this.agents.runTool(agent, projectId, null, name, args),
        transcript: (said) => { tell({ said }); const w = line?.watch.waits ?? []; for (; told < w.length; told++) tell({ waited: w[told] }); },
        over, log: this.log,
      });
      ws.on('close', () => { talk?.stop(); line?.close(); });
      ws.on('error', () => ws.terminate());
      talk.prepare().then(() => {
        if (ws.readyState !== ws.OPEN) return talk?.stop();
        line = new Line({ get writable() { return ws.readyState === ws.OPEN; }, write: (b) => ws.send(b), destroy: () => ws.close() }, { heard: (ulaw) => talk?.heard(ulaw), closed: () => {} });
        ws.on('message', (d: Buffer, binary) => { if (binary && d.length > 3) line?.receive(d[0], d.subarray(3)); });
        tell({ ready: true });
        talk?.begin(line);
      }, (e) => over('failed', (e as Error).message));
    });
    setTimeout(() => this.expected.delete(word), 30_000).unref();
    return word;
  }

  /** alone: nobody else answers WebSocket requests on this server. */
  listen(server: Server, alone: boolean) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
      const u = new URL(req.url ?? '/', 'http://x');
      if (u.pathname !== TRY_PATH) { if (alone) socket.destroy(); return; }
      const word = u.searchParams.get('word') ?? '', start = this.expected.get(word);
      if (!start) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      this.expected.delete(word);
      wss.handleUpgrade(req, socket, head, (ws) => { this.open.add(ws); ws.on('close', () => this.open.delete(ws)); start(ws); });
    });
  }
  close() { for (const ws of this.open) ws.terminate(); }
}
