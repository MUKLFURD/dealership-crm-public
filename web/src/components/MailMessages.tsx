import { useEffect, useRef, useState } from 'react';
import { when, type MailMessage } from '../api';
import { markQuoted, snippetOf } from '../lib/quoted';
import EmailText, { HistoryButton } from './EmailText';

const kb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Files of one email, downloaded from the mailbox when clicked. */
export function MailFiles({ id, files, canDownload = true }: { id: string; files: { name: string; size: number }[]; canDownload?: boolean }) {
  if (!files.length) return null;
  return (
    <div className="mail-files">
      {files.map((f, i) => canDownload
        ? <a key={i} className="mail-file" href={`/api/mail/${id}/files/${i}`} download>📎 {f.name} <span className="muted">{kb(f.size)}</span></a>
        : <span key={i} className="mail-file">📎 {f.name} <span className="muted">{kb(f.size)}</span></span>)}
    </div>
  );
}

/**
 * An email's own HTML, walled off from the CRM: no scripts, no forms, and nothing loaded from the internet
 * (so senders cannot see that it was opened). Links open in a new tab. Earlier emails quoted in it start hidden.
 */
function HtmlBody({ html, subject }: { html: string; subject: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const [quoted, setQuoted] = useState(false);
  const [history, setHistory] = useState(false);
  const fit = () => {
    const d = ref.current?.contentDocument;
    if (d?.body) setHeight(Math.min(20000, Math.max(d.body.scrollHeight, d.body.offsetHeight) + 18));
  };
  useEffect(() => { window.addEventListener('resize', fit); return () => window.removeEventListener('resize', fit); }, []);
  const loaded = () => {
    const d = ref.current?.contentDocument;
    if (d?.body) setQuoted(markQuoted(d, subject));
    setHistory(false);
    fit();
  };
  const toggle = () => { ref.current?.contentDocument?.documentElement.classList.toggle('history', !history); setHistory(!history); fit(); };
  const doc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`
    + `<base target="_blank"><style>body{margin:0;font:14px/1.5 Arial,Helvetica,sans-serif;color:#111827;overflow-wrap:anywhere}img{max-width:100%}img:not([src^="data:"]){display:none}html:not(.history) [data-quoted]{display:none!important}</style>${html}`;
  return <><iframe ref={ref} className="mail-frame" title="Email" style={{ height }} onLoad={loaded} srcDoc={doc} referrerPolicy="no-referrer"
    sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" />
    {quoted && <HistoryButton open={history} onClick={toggle} />}</>;
}

/** Copied emails, oldest first: one-line rows that open on click. The newest starts open when openLast is set. */
export default function MailMessages({ messages, openLast = false }: { messages: MailMessage[]; openLast?: boolean }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(openLast && messages.length ? [messages.at(-1)!.id] : []));
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const who = (m: MailMessage) => (m.direction === 'out' ? 'me' : m.from_name || m.from_addr);
  return (
    <>
      {messages.map((m) => open.has(m.id) ? (
        <div key={m.id} className={`msg-open ${m.direction}`}>
          <div className="msg-head" onClick={() => toggle(m.id)}>
            <div className={`avatar${m.direction === 'out' ? ' me' : ''}`}>{who(m)[0]?.toUpperCase()}</div>
            <div className="who">
              <b>{who(m)}</b> <span className="muted">&lt;{m.from_addr}&gt;</span>
              <div className="muted">To: {m.to_addrs}</div>
              <div>{m.subject || '(no subject)'}</div>
            </div>
            <div className="msg-meta"><span>{when(m.created_at)}</span></div>
          </div>
          {m.html_body ? <HtmlBody html={m.html_body} subject={m.subject} /> : <EmailText text={m.text_body} subject={m.subject} />}
          <MailFiles id={m.id} files={m.files} canDownload={m.can_download} />
        </div>
      ) : (
        <button key={m.id} className={`msg-row ${m.direction}`} onClick={() => toggle(m.id)}>
          <b>{who(m)}</b>
          <span className="snip">{m.subject ? `${m.subject} · ` : ''}{snippetOf(m.text_body, m.subject)}</span>
          {m.files.length > 0 && <span className="d">📎</span>}
          <span className="d">{new Date(m.created_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
        </button>
      ))}
    </>
  );
}
