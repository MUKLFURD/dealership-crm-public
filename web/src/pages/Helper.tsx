import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, get, when } from '../api';
import { useSession } from '../session';

type Step = { type: 'search'; query: string } | { type: 'open'; url: string } | { type: 'note'; text: string } | { type: 'crm'; text: string };
interface Msg { id: string; role: 'user' | 'assistant'; content: string; steps: Step[]; error: string | null; created_at: string; pending?: boolean }

const ADMIN_SUGGESTIONS = [
  'Which open deals have had no activity this week?',
  'How did each project do in the last 30 days?',
  'What are the open recalls for a 2019 Honda CR-V?',
];
const SUGGESTIONS = [
  'What are the open recalls for a 2019 Honda CR-V?',
  'Compare the 2025 Toyota RAV4 and Honda CR-V trims',
  'Write a friendly text to a customer who missed their test drive',
];

/** The AI helper: a private chat for the logged-in user. It can search the web but can't see anything in the CRM. */
export default function Helper() {
  const { user } = useSession();
  const isAdmin = user.role === 'admin';
  const [msgs, setMsgs] = useState<Msg[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { get('/api/assistant/messages').then((r) => setMsgs(r.messages)).catch((e) => setErr(e.message)); }, []);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [msgs, busy]);

  const send = async (content = text) => {
    content = content.trim();
    if (!content || busy) return;
    setErr(''); setBusy(true); setText('');
    const temp: Msg = { id: 'pending', role: 'user', content, steps: [], error: null, created_at: new Date().toISOString(), pending: true };
    setMsgs((m) => [...(m ?? []), temp]);
    try {
      const r = await api<{ question: Msg; answer: Msg }>('POST', '/api/assistant/messages', { content });
      setMsgs((m) => [...(m ?? []).filter((x) => x.id !== 'pending'), r.question, r.answer]);
    } catch (e) {
      setMsgs((m) => (m ?? []).filter((x) => x.id !== 'pending'));
      setText(content);
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const clear = async () => {
    if (!confirm('Clear this chat? The AI forgets the conversation and it can\'t be brought back.')) return;
    try { await api('DELETE', '/api/assistant/messages'); setMsgs([]); } catch (e) { setErr((e as Error).message); }
  };

  return (
    <div className="helper">
      <div className="head">
        <h1>AI helper</h1>
        <span className="muted">{isAdmin ? 'Private to you. It can search the web and read (not change) CRM data.' : 'Private to you. It can search the web, but it can\'t see anything in the CRM.'}</span>
        <span className="grow" />
        {!!msgs?.length && <button className="btn small" onClick={clear} disabled={busy}>Clear chat</button>}
      </div>
      <div className="chat card">
        <div className="chat-log">
          {msgs && !msgs.length && (
            <div className="chat-empty">
              <div style={{ fontWeight: 600, fontSize: 16 }}>Hi {user.name.split(' ')[0]}, what can I look up for you?</div>
              <div className="muted">{isAdmin ? 'Ask about your leads, deals and numbers, or about cars, prices, recalls and specs.' : 'Ask about cars, prices, recalls, specs, or get help writing something. Paste in any details it needs.'}</div>
              <div className="chat-suggest">
                {(isAdmin ? ADMIN_SUGGESTIONS : SUGGESTIONS).map((s) => <button key={s} className="btn small" onClick={() => send(s)}>{s}</button>)}
              </div>
            </div>
          )}
          {msgs?.map((m) => <Bubble key={m.id} m={m} />)}
          {busy && <div className="bubble ai thinking"><span className="dots"><i /><i /><i /></span> {isAdmin ? 'Thinking and looking things up…' : 'Thinking and searching the web…'}</div>}
          <div ref={endRef} />
        </div>
        <div className="chat-input">
          <textarea ref={inputRef} rows={2} value={text} placeholder="Message the AI helper"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          <button className="btn primary" onClick={() => send()} disabled={busy || !text.trim()}>Send</button>
        </div>
        <div className="muted" style={{ fontSize: 12 }}>Enter to send, Shift+Enter for a new line. The AI can be wrong, so check anything important.</div>
        {err && <div className="err">{err}</div>}
      </div>
    </div>
  );
}

function Bubble({ m }: { m: Msg }) {
  if (m.role === 'user') return <div className="bubble me">{m.content}<div className="bubble-time">{m.pending ? 'Sending…' : when(m.created_at)}</div></div>;
  return (
    <div className="bubble ai">
      {m.steps.length > 0 && (
        <div className="steps">
          {m.steps.map((s, i) => (
            <span key={i} className="step">
              {s.type === 'search' ? <>🔎 Searched “{s.query}”</>
                : s.type === 'open' ? <>📄 Read <a href={s.url} target="_blank" rel="noreferrer noopener">{host(s.url)}</a></>
                : s.type === 'crm' ? <>🗂️ {s.text}</>
                : <>⚠️ {s.text}</>}
            </span>
          ))}
        </div>
      )}
      {m.error ? <div className="err">The AI couldn't answer: {m.error}</div> : <Rich text={m.content} />}
      <div className="bubble-time">{when(m.created_at)}</div>
    </div>
  );
}

function host(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

/** Renders the little Markdown the AI uses: paragraphs, lists, headings, **bold**, `code` and links. No HTML is ever injected. */
function Rich({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r/g, '').split('\n');
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = () => { if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join('\n'))}</p>); para = []; };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, i) => <li key={i}>{inline(it)}</li>);
    blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    list = null;
  };
  for (const line of lines) {
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const num = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (bullet || num) {
      flushPara();
      const ordered = !!num && !bullet;
      if (list && list.ordered !== ordered) flushList();
      if (!list) list = { ordered, items: [] };
      list.items.push((bullet ?? num)![1]);
    } else if (heading) {
      flushPara(); flushList();
      blocks.push(<p key={blocks.length}><strong>{inline(heading[1])}</strong></p>);
    } else if (!line.trim()) {
      flushPara(); flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara(); flushList();
  return <div className="rich">{blocks}</div>;
}

function inline(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(<Fragment key={out.length}>{s.slice(last, m.index)}</Fragment>);
    if (m[1]) out.push(<a key={out.length} href={m[2]} target="_blank" rel="noreferrer noopener">{m[1]}</a>);
    else if (m[3]) out.push(<strong key={out.length}>{m[3]}</strong>);
    else if (m[4]) out.push(<code key={out.length}>{m[4]}</code>);
    else if (m[5]) out.push(<a key={out.length} href={m[5]} target="_blank" rel="noreferrer noopener">{host(m[5])}</a>);
    last = re.lastIndex;
  }
  if (last < s.length) out.push(<Fragment key={out.length}>{s.slice(last)}</Fragment>);
  return out;
}
