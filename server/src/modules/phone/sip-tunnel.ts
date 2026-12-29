import type { IncomingMessage, Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { TRY_PATH } from './agent-try.js';
import type { Pbx } from './pbx.js';

export const SIP_PATH = '/api/phone/sip-ws';

/**
 * Lets the browsers of logged-in people reach the phone system, which is not open to the internet itself.
 * The WebSocket request is passed on as it is, and from then on both sides are simply connected to each other.
 */
export function sipTunnel(server: Server, pbx: Pbx, allowed: (req: IncomingMessage) => Promise<boolean>): { close(): void } {
  const open = new Set<Socket>();
  server.on('upgrade', async (req: IncomingMessage, browser: Socket, head: Buffer) => {
    if (req.url?.split('?')[0] === TRY_PATH) return; // agent-try.ts answers that
    browser.on('error', () => browser.destroy());
    const no = (status: string) => browser.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (req.url?.split('?')[0] !== SIP_PATH) return no('404 Not Found');
    if (!await allowed(req).catch(() => false)) return no('403 Forbidden');
    if (!pbx.up) return no('503 Service Unavailable');
    const to = new URL(pbx.browserUrl);
    const phone = connect(Number(to.port), to.hostname, () => {
      const pass = ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol'].map((h) => `${h}: ${req.headers[h] ?? ''}\r\n`).join('');
      phone.write(`GET ${to.pathname} HTTP/1.1\r\nHost: ${to.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${pass}\r\n`);
      if (head.length) phone.write(head);
      phone.pipe(browser); browser.pipe(phone);
    });
    phone.on('error', () => browser.destroy());
    phone.on('close', () => browser.destroy()); browser.on('close', () => phone.destroy());
    browser.setTimeout(0); browser.setKeepAlive(true, 30_000);
    open.add(browser); browser.on('close', () => open.delete(browser));
  });
  return { close: () => { for (const s of open) s.destroy(); } };
}
