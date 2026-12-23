import type { ServerResponse } from 'node:http';
import type { User } from '../core/service.js';

interface Client { user: User; res: ServerResponse; beat: NodeJS.Timeout }

/** Pushes phone news to the open CRM tabs: a ringing call, a call that changed, a new text. */
export class LiveHub {
  private clients = new Set<Client>();

  add(user: User, res: ServerResponse) {
    // no-transform: a proxy that compresses would hold the news back
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 2000\n\n');
    const c: Client = { user, res, beat: setInterval(() => res.write(': \n\n'), 25_000) };
    this.clients.add(c);
    res.on('close', () => { clearInterval(c.beat); this.clients.delete(c); });
  }

  /** To every open tab of these people. */
  toUsers(userIds: string[], event: string, data: unknown) {
    for (const c of this.clients) if (userIds.includes(c.user.id)) this.write(c, event, data);
  }

  /** To every open tab of the people `allowed` says yes to. */
  async toEach(allowed: (user: User) => Promise<boolean>, event: string, data: unknown) {
    const answers = new Map<string, Promise<boolean>>();
    for (const c of [...this.clients]) {
      // the general admin can have different workspaces open in different logins
      const key = `${c.user.id}:${c.user.workspace_id}`;
      if (!answers.has(key)) answers.set(key, allowed(c.user));
      if (await answers.get(key)) this.write(c, event, data);
    }
  }

  private write(c: Client, event: string, data: unknown) { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }

  /** So the server can stop: these requests never end by themselves. */
  closeAll() { for (const c of this.clients) c.res.end(); }
}
