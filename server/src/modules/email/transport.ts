import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

export interface SmtpSettings { host: string; port: number; secure: boolean; user: string; pass: string }
export interface ImapSettings { host: string; port: number; secure: boolean; user: string; pass: string }

export interface OutgoingMail {
  from: string; to: string; subject: string; text: string;
  /** Hidden copy, e.g. the project's own mailbox so sent emails show up there too. */
  bcc?: string;
  /** HTML version, used for open tracking. The text part is always sent too. */
  html?: string;
  inReplyTo?: string; references?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

export interface IncomingMail {
  uid: number; messageId: string | null; inReplyTo: string | null; references: string;
  fromAddr: string; toAddrs: string; subject: string; text: string; html: string | null; date: Date;
}

/** The only place that talks to mail servers. Tests swap in a fake. */
export interface MailTransport {
  send(s: SmtpSettings, mail: OutgoingMail): Promise<{ messageId: string }>;
  verify(s: SmtpSettings): Promise<void>;
  /**
   * Messages in INBOX with uid > sinceUid. On the first check (or when the server's
   * uidValidity changed) nothing is returned and latestUid marks "now", so old mail is not imported.
   */
  fetchNew(s: ImapSettings, uidValidity: string | null, sinceUid: number):
    Promise<{ uidValidity: string; latestUid: number; messages: IncomingMail[] }>;
  verifyImap(s: ImapSettings): Promise<void>;
}

const smtp = (s: SmtpSettings) => nodemailer.createTransport({
  host: s.host, port: s.port, secure: s.secure, auth: { user: s.user, pass: s.pass },
});
const imap = (s: ImapSettings) => new ImapFlow({
  host: s.host, port: s.port, secure: s.secure, auth: { user: s.user, pass: s.pass }, logger: false,
});

export const realTransport: MailTransport = {
  async send(s, mail) {
    const info = await smtp(s).sendMail({
      from: mail.from, to: mail.to, bcc: mail.bcc, subject: mail.subject, text: mail.text, html: mail.html,
      inReplyTo: mail.inReplyTo, references: mail.references, attachments: mail.attachments,
    });
    return { messageId: info.messageId };
  },
  async verify(s) {
    await smtp(s).verify();
  },
  async verifyImap(s) {
    const c = imap(s);
    await c.connect();
    await c.logout();
  },
  async fetchNew(s, uidValidity, sinceUid) {
    const c = imap(s);
    await c.connect();
    const out: IncomingMail[] = [];
    try {
      const lock = await c.getMailboxLock('INBOX');
      try {
        const mb = c.mailbox as { uidValidity: bigint; uidNext: number };
        const v = String(mb.uidValidity);
        if (v !== uidValidity) return { uidValidity: v, latestUid: mb.uidNext - 1, messages: [] };
        const from = sinceUid + 1;
        let latestUid = sinceUid;
        if (from < mb.uidNext) {
          for await (const msg of c.fetch(`${from}:*`, { uid: true, source: true }, { uid: true })) {
            if (msg.uid < from || !msg.source) continue;
            latestUid = Math.max(latestUid, msg.uid);
            const p = await simpleParser(msg.source);
            const addr = (a: any) => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x: any) => x.value.map((v: any) => v.address)).join(', ');
            out.push({
              uid: msg.uid,
              messageId: p.messageId ?? null,
              inReplyTo: p.inReplyTo ?? null,
              references: Array.isArray(p.references) ? p.references.join(' ') : p.references ?? '',
              fromAddr: addr(p.from), toAddrs: addr(p.to), subject: p.subject ?? '',
              text: p.text ?? '', html: typeof p.html === 'string' ? p.html : null, date: p.date ?? new Date(),
            });
          }
        }
        return { uidValidity: v, latestUid, messages: out };
      } finally {
        lock.release();
      }
    } finally {
      await c.logout().catch(() => {});
    }
  },
};
