import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, get, when } from '../api';
import { useSession } from '../session';

type Step = { type: 'search'; query: string } | { type: 'open'; url: string } | { type: 'note'; text: string } | { type: 'crm'; text: string };
interface Msg {
  id: string; role: 'user' | 'assistant'; content: string; steps: Step[]; error: string | null; created_at: string;
  images: string[]; pending?: boolean; localPics?: string[];
}
interface Pic { url: string; data: string }
interface Chat { id: string; title: string; instructions: string; updated_at: string }

const MAX_PICS = 4;
const MAX_SIDE = 1600;

/** Shrinks a picture to at most 1600px on its long side and turns it into a JPEG, so uploads stay small. */
async function toJpeg(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL('image/jpeg', 0.85);
}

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

/**
 * The AI helper: private chats for the logged-in user. Each chat keeps its own history and can have notes on what it's for.
 * It can search the web; only admins' helpers can read CRM data.
 */
export default function Helper() {
  const { user } = useSession();
  const isAdmin = user.role === 'admin';
  const { chatId } = useParams<{ chatId?: string }>();
  const navigate = useNavigate();
  const [chats, setChats] = useState<Chat[] | null>(null);
  const chat = chats?.find((c) => c.id === chatId) ?? null;
  const current = useRef(chatId);
  current.current = chatId;
  const [notesOpen, setNotesOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [msgs, setMsgs] = useState<Msg[] | null>(null);
  const [text, setText] = useState('');
  const [pics, setPics] = useState<Pic[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  /** The chat waiting for an answer, if any. */
  const [busyChat, setBusyChat] = useState<string | null>(null);
  const busy = busyChat !== null && busyChat === (chatId ?? 'new');
  /** The message being answered, so Stop can name it to the server. */
  const run = useRef<{ token: string; chatId: string | null; stopped: boolean } | null>(null);
  const [stopping, setStopping] = useState(false);
  const [err, setErr] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const loadChats = () => get('/api/assistant/chats').then((r) => setChats(r.chats)).catch((e) => setErr(e.message));
  useEffect(() => { loadChats(); }, []);
  useEffect(() => {
    setErr(''); setNotesOpen(false);
    if (!chatId) { setMsgs([]); return; }
    if (busyChat === chatId) return;
    setMsgs(null);
    get(`/api/assistant/chats/${chatId}/messages`).then((r) => { if (current.current === chatId) setMsgs(r.messages); })
      .catch((e) => setErr(e.message));
    inputRef.current?.focus();
  }, [chatId]);
  useEffect(() => { setNotes(chat?.instructions ?? ''); }, [chat?.id, chat?.instructions]);

  /** The chat to write to: the open one, or a new one made now. */
  const ensureChat = async (instructions?: string): Promise<string> => {
    if (chatId) return chatId;
    const r = await api<{ chat: Chat }>('POST', '/api/assistant/chats', { instructions });
    setChats((c) => [r.chat, ...(c ?? [])]);
    current.current = r.chat.id;
    setBusyChat((b) => (b === 'new' ? r.chat.id : b));
    navigate(`/helper/${r.chat.id}`, { replace: true });
    return r.chat.id;
  };
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [msgs, busy]);

  const addFiles = async (files: Iterable<File>) => {
    const images = [...files].filter((f) => f.type.startsWith('image/'));
    if (!images.length) return;
    setErr('');
    const room = MAX_PICS - pics.length;
    if (images.length > room) setErr(`Up to ${MAX_PICS} pictures per message.`);
    const added: Pic[] = [];
    for (const f of images.slice(0, Math.max(0, room))) {
      try { const data = await toJpeg(f); added.push({ url: data, data }); }
      catch { setErr(`Couldn't read ${f.name || 'that picture'}. Try a JPEG or PNG.`); }
    }
    setPics((p) => [...p, ...added].slice(0, MAX_PICS));
    inputRef.current?.focus();
  };

  const send = async (content = text) => {
    content = content.trim();
    const sending = pics;
    if ((!content && !sending.length) || busyChat) return;
    setErr(''); setBusyChat(chatId ?? 'new'); setText(''); setPics([]);
    const temp: Msg = { id: 'pending', role: 'user', content, steps: [], error: null, created_at: new Date().toISOString(), pending: true,
      images: [], localPics: sending.map((p) => p.url) };
    setMsgs((m) => [...(m ?? []), temp]);
    const me = { token: Math.random().toString(36).slice(2) + Date.now().toString(36), chatId: chatId ?? null, stopped: false };
    run.current = me;
    let id = chatId;
    /** Stopped: the message comes back out of the chat and into the box, to change and send again. */
    const takeBack = () => {
      if (current.current !== id) return;
      setMsgs((m) => (m ?? []).filter((x) => x.id !== 'pending'));
      setText(content); setPics(sending);
    };
    try {
      id = await ensureChat();
      me.chatId = id;
      setBusyChat(id);
      if (me.stopped) { takeBack(); return; }
      const r = await api<{ question: Msg; answer: Msg; chat: Chat; stopped?: false } | { stopped: true; chat: Chat }>(
        'POST', `/api/assistant/chats/${id}/messages`,
        { content, images: sending.map((p) => p.data.replace(/^data:[^,]*,/, '')), token: me.token });
      setChats((c) => [r.chat, ...(c ?? []).filter((x) => x.id !== r.chat.id)]);
      if (r.stopped) { takeBack(); return; }
      // If they moved to another chat meanwhile, the answer is saved and shows when they come back.
      if (current.current === id) setMsgs((m) => [...(m ?? []).filter((x) => x.id !== 'pending'), r.question, r.answer]);
    } catch (e) {
      if (current.current === id) {
        setMsgs((m) => (m ?? []).filter((x) => x.id !== 'pending'));
        setText(content); setPics(sending);
        setErr((e as Error).message);
      }
    } finally {
      if (run.current === me) run.current = null;
      setBusyChat(null);
      inputRef.current?.focus();
    }
  };

  /** Cancels the answer being worked on. The server stops asking the AI, and the message comes back into the box. */
  const stop = async () => {
    const me = run.current;
    if (!me || me.stopped) return;
    me.stopped = true;
    setStopping(true);
    try {
      if (me.chatId) await api('POST', `/api/assistant/chats/${me.chatId}/stop`, { token: me.token });
    } catch (e) { setErr((e as Error).message); }
    finally { setStopping(false); }
  };

  const rename = async () => {
    if (!chat) return;
    const title = prompt('Name this chat', chat.title);
    if (title == null || !title.trim()) return;
    try { const r = await api<{ chat: Chat }>('PATCH', `/api/assistant/chats/${chat.id}`, { title }); setChats((c) => (c ?? []).map((x) => x.id === chat.id ? r.chat : x)); }
    catch (e) { setErr((e as Error).message); }
  };
  const remove = async () => {
    if (!chat || !confirm(`Delete "${chat.title || 'this chat'}"? Its messages and pictures can't be brought back.`)) return;
    try { await api('DELETE', `/api/assistant/chats/${chat.id}`); setChats((c) => (c ?? []).filter((x) => x.id !== chat.id)); navigate('/helper'); }
    catch (e) { setErr((e as Error).message); }
  };
  const saveNotes = async () => {
    try {
      if (chat) {
        const r = await api<{ chat: Chat }>('PATCH', `/api/assistant/chats/${chat.id}`, { instructions: notes });
        setChats((c) => (c ?? []).map((x) => x.id === chat.id ? r.chat : x));
      } else {
        await ensureChat(notes);
      }
      setNotesOpen(false);
    } catch (e) { setErr((e as Error).message); }
  };

  return (
    <div className="helper">
      <div className="head">
        <h1>AI helper</h1>
        <span className="muted">{isAdmin ? 'Private to you. It can search the web and read (not change) CRM data.' : 'Private to you. It can search the web, but it can\'t see anything in the CRM.'}</span>
      </div>
      <div className="helper-body">
      <aside className="chat-list card">
        <button className="btn primary" onClick={() => navigate('/helper')}>+ New chat</button>
        {chats?.map((c) => (
          <button key={c.id} className={`chat-item${c.id === chatId ? ' on' : ''}`} onClick={() => navigate(`/helper/${c.id}`)}>
            <span className="t">{c.title || 'New chat'}{busyChat === c.id && ' …'}</span>
            <span className="muted">{c.instructions ? '📝 ' : ''}{when(c.updated_at)}</span>
          </button>
        ))}
        {chats && !chats.length && <div className="muted" style={{ padding: 6 }}>Your chats show up here. Keep one per task, like trade-ins or a tricky customer.</div>}
      </aside>
      <div className={`chat card${dragging ? ' dragging' : ''}`}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
        onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}>
        <div className="chat-head">
          <div className="t">{chat ? chat.title || 'New chat' : 'New chat'}</div>
          <button className={`btn small${chat?.instructions ? ' on' : ''}`} onClick={() => setNotesOpen((o) => !o)}
            title="Tell the AI what this chat is for. It reads these notes before every answer.">📝 Notes</button>
          {chat && <button className="btn small" onClick={rename}>Rename</button>}
          {chat && <button className="btn small danger" onClick={remove} disabled={busy}>Delete</button>}
        </div>
        {notesOpen && (
          <div className="chat-notes">
            <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} autoFocus
              placeholder="What is this chat for? For example: Help me price trade-ins. Ask for year, miles and condition, and answer in a short list." />
            <div className="row">
              <button className="btn small primary" onClick={saveNotes}>Save notes</button>
              <button className="btn small" onClick={() => { setNotes(chat?.instructions ?? ''); setNotesOpen(false); }}>Cancel</button>
              <span className="muted">The AI reads these before every answer in this chat.</span>
            </div>
          </div>
        )}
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
        {pics.length > 0 && (
          <div className="chat-pics">
            {pics.map((p, i) => (
              <div key={i} className="photo"><img src={p.url} alt="" />
                <button className="photo-x" title="Remove" onClick={() => setPics((x) => x.filter((_, j) => j !== i))}>×</button></div>
            ))}
          </div>
        )}
        <div className="chat-input">
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
          <button className="btn attach" title="Add pictures" onClick={() => fileRef.current?.click()} disabled={busy || pics.length >= MAX_PICS}>📎</button>
          <textarea ref={inputRef} rows={2} value={text} placeholder="Message the AI helper, or paste a picture"
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.some((f) => f.type.startsWith('image/'))) { e.preventDefault(); addFiles(files); } }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
              else if (e.key === 'Escape' && busy) { e.preventDefault(); stop(); }
            }} />
          {busy
            ? <button className="btn stop" onClick={stop} disabled={stopping} title="Stop this answer (Esc). Your message comes back into the box.">
              <span className="stop-square" />{stopping ? 'Stopping…' : 'Stop'}</button>
            : <button className="btn primary" onClick={() => send()} disabled={!text.trim() && !pics.length}>Send</button>}
        </div>
        <div className="muted" style={{ fontSize: 12 }}>Enter to send, Shift+Enter for a new line, Esc to stop an answer. Paste, drop or 📎 to add pictures. The AI can be wrong, so check anything important.</div>
        {err && <div className="err">{err}</div>}
      </div>
      </div>
    </div>
  );
}

function Bubble({ m }: { m: Msg }) {
  if (m.role === 'user') {
    const srcs = m.localPics ?? m.images.map((id) => `/api/assistant/images/${id}`);
    return (
      <div className="bubble mine">
        {srcs.length > 0 && <div className="bubble-pics">{srcs.map((src) => <a key={src} href={src} target="_blank" rel="noreferrer"><img src={src} alt="Pasted picture" /></a>)}</div>}
        {m.content}
        <div className="bubble-time">{m.pending ? 'Sending…' : when(m.created_at)}</div>
      </div>
    );
  }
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
