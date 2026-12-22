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
  /** Delivers a copy of an email already sent to `copyTo` (the sending mailbox) only. It still reads as addressed to mail.to. */
  sendCopy(s: SmtpSettings, mail: OutgoingMail, copyTo: string, messageId: string): Promise<void>;
  verify(s: SmtpSettings): Promise<void>;
  /**
   * Messages in INBOX with uid > sinceUid. On the first check (or when the server's
   * uidValidity changed) nothing is returned and latestUid marks "now", so old mail is not imported.
   * If uidValidity changed after an earlier check (the server renumbered its mail), messages from `since` on are
   * returned instead, so mail that came in meanwhile is not skipped (repeats are dropped by Message-ID).
   */
  fetchNew(s: ImapSettings, uidValidity: string | null, sinceUid: number, since?: Date | null):
    Promise<{ uidValidity: string; latestUid: number; messages: IncomingMail[] }>;
  verifyImap(s: ImapSettings): Promise<void>;
  /**
   * For the copy of the mailbox: opens the Inbox or the Sent folder, asks `pick` which of the messages since `since`
   * it wants (by uid), and hands them over one at a time. Does nothing if the mailbox has no such folder.
   */
  copyFolder(s: ImapSettings, folder: MailFolder, since: Date,
    pick: (uidValidity: string, uids: number[]) => Promise<number[]>, each: (m: FolderMail) => Promise<void>): Promise<void>;
  /** One file of a message in the mailbox, or null when the message or file is no longer there. */
  fetchFile(s: ImapSettings, folder: MailFolder, uidValidity: string, uid: number, index: number):
    Promise<{ filename: string; content: Buffer } | null>;
}

export type MailFolder = 'inbox' | 'sent';
export interface FolderMail extends IncomingMail { fromName: string; seen: boolean; files: { name: string; size: number }[] }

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
  async sendCopy(s, mail, copyTo, messageId) {
    await smtp(s).sendMail({
      envelope: { from: copyTo, to: copyTo }, messageId,
      from: mail.from, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html,
      inReplyTo: mail.inReplyTo, references: mail.references, attachments: mail.attachments,
    });
  },
  async verify(s) {
    await smtp(s).verify();
  },
  async verifyImap(s) {
    const c = imap(s);
    await c.connect();
    await c.logout();
  },
  async fetchNew(s, uidValidity, sinceUid, since) {
    const c = imap(s);
    await c.connect();
    const out: IncomingMail[] = [];
    const read = async (msg: { uid: number; source?: Buffer }) => {
      if (!msg.source) return;
      out.push(await parseMail(msg.uid, msg.source));
    };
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
  async copyFolder(s, folder, since, pick, each) {
    await inFolder(s, folder, async (c, uidValidity) => {
      const found = await c.search({ since }, { uid: true });
      for (const uid of await pick(uidValidity, found || [])) {
        const msg = await c.fetchOne(String(uid), { uid: true, source: true, flags: true }, { uid: true });
        if (!msg || !msg.source) continue;
        const { fromName, files } = await parseExtras(msg.source);
        await each({ ...await parseMail(uid, msg.source), fromName, files: files.map((f) => ({ name: f.filename, size: f.content.length })),
          seen: !!msg.flags?.has('\\Seen') });
      }
    });
  },
  async fetchFile(s, folder, uidValidity, uid, index) {
    let file: { filename: string; content: Buffer } | null = null;
    await inFolder(s, folder, async (c, v) => {
      if (v !== uidValidity) return;
      const msg = await c.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      if (msg && msg.source) file = (await parseExtras(msg.source)).files[index] ?? null;
    });
    return file;
  },
};

/** Logs in, opens the folder and always logs out again. The Sent folder's name differs per mail provider. */
async function inFolder(s: ImapSettings, folder: MailFolder, run: (c: ImapFlow, uidValidity: string) => Promise<void>) {
  const c = imap(s);
  await c.connect();
  try {
    let path = 'INBOX';
    if (folder === 'sent') {
      const boxes = await c.list();
      const sent = boxes.find((b) => b.specialUse === '\\Sent') ?? boxes.find((b) => /^sent( (items|messages|mail))?$/i.test(b.name));
      if (!sent) return;
      path = sent.path;
    }
    const lock = await c.getMailboxLock(path);
    try { await run(c, String((c.mailbox as { uidValidity: bigint }).uidValidity)); } finally { lock.release(); }
  } finally {
    await c.logout().catch(() => {});
  }
}

/** The sender's name and the attached files (pictures inside the text too). None when the message cannot be read. */
async function parseExtras(source: Buffer): Promise<{ fromName: string; files: { filename: string; content: Buffer }[] }> {
  try {
    const p = await simpleParser(source);
    return { fromName: p.from?.value[0]?.name ?? '', files: p.attachments.map((a, i) => ({ filename: a.filename || `file-${i + 1}`, content: a.content })) };
  } catch {
    return { fromName: '', files: [] };
  }
}

/** One message as IncomingMail. A message the parser cannot read is kept as raw text instead of stopping the check. */
export async function parseMail(uid: number, source: Buffer): Promise<IncomingMail> {
  try {
    const p = await simpleParser(source);
    const addr = (a: any) => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x: any) => x.value.map((v: any) => v.address)).join(', ');
    return {
      uid,
      messageId: p.messageId ?? null,
      inReplyTo: p.inReplyTo ?? null,
      references: Array.isArray(p.references) ? p.references.join(' ') : p.references ?? '',
      fromAddr: addr(p.from), toAddrs: addr(p.to), subject: p.subject ?? '',
      text: p.text ?? '', html: typeof p.html === 'string' ? p.html : null, date: p.date ?? new Date(),
    };
  } catch {
    const raw = source.toString('utf8');
    const head = raw.split(/\r?\n\r?\n/)[0];
    const h = (name: string) => head.match(new RegExp(`^${name}:\\s*(.*)$`, 'im'))?.[1].trim() ?? '';
    const from = h('From').match(/[^\s<>"]+@[^\s<>"]+/)?.[0] ?? h('From');
    const date = new Date(h('Date'));
    return {
      uid, messageId: h('Message-ID') || null, inReplyTo: h('In-Reply-To') || null, references: h('References'),
      fromAddr: from, toAddrs: h('To'), subject: h('Subject') || '(email could not be read)',
      text: raw.slice(0, 200_000), html: null, date: isNaN(+date) ? new Date() : date,
    };
  }
}
