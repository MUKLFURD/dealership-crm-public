import { useState } from 'react';
import { api, when, type LeadEvent, type Member } from '../api';
import { shortDate } from './LeadBoard';
import { useSession } from '../session';

export interface Todo { id: string; text: string; due_date: string | null; done_at: string | null; done_by: string | null; created_by: string | null; created_at: string }

const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** 'Today' / 'Tomorrow' / 'Dec 24', and whether it is overdue. */
export function dueLabel(due: string) {
  const t = todayStr();
  const tomorrow = new Date(Date.now() + 86_400_000);
  const tm = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  return { text: due === t ? 'Today' : due === tm ? 'Tomorrow' : shortDate(due), late: due < t, today: due === t };
}

function useNames(members: Member[]) {
  const { user } = useSession();
  return (id: string | null) => (!id ? '' : id === user.id ? 'You' : members.find((m) => m.id === id)?.name ?? 'Admin');
}

/** To-do list on a lead: things someone on the team still needs to do. */
export function LeadTodos({ leadId, todos, members, onChanged }: { leadId: string; todos: Todo[]; members: Member[]; onChanged: () => void }) {
  const [text, setText] = useState('');
  const [due, setDue] = useState('');
  const [err, setErr] = useState('');
  const [showDone, setShowDone] = useState(false);
  const name = useNames(members);
  const run = async (f: () => Promise<unknown>) => { setErr(''); try { await f(); onChanged(); } catch (e) { setErr((e as Error).message); } };
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    run(async () => { await api('POST', `/api/leads/${leadId}/todos`, { text, due_date: due || null }); setText(''); setDue(''); });
  };
  const open = todos.filter((t) => !t.done_at);
  const done = todos.filter((t) => t.done_at);
  return (
    <div className="card">
      <div className="row"><h2 style={{ margin: 0 }}>To do</h2>{open.length > 0 && <span className="todo-count">{open.length}</span>}</div>
      <div className="todo-list">
        {open.length === 0 && <div className="muted">Nothing to do yet.</div>}
        {open.map((t) => {
          const d = t.due_date ? dueLabel(t.due_date) : null;
          return (
            <div key={t.id} className="todo">
              <input type="checkbox" checked={false} onChange={() => run(() => api('PATCH', `/api/todos/${t.id}`, { done: true }))} title="Mark done" />
              <div className="grow">
                <div>{t.text}</div>
                <div className="muted" style={{ fontSize: 12 }}>
                  {d && <span className={d.late ? 'err' : d.today ? 'due-today' : ''} style={{ fontWeight: 600 }}>{d.late ? 'Overdue · ' : 'Due '}{d.text}</span>}
                  {d && ' · '}{name(t.created_by)}, {when(t.created_at)}
                </div>
              </div>
              <button className="icon-btn" title="Delete" onClick={() => run(() => api('DELETE', `/api/todos/${t.id}`))}>✕</button>
            </div>
          );
        })}
      </div>
      <form className="todo-add" onSubmit={add}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a to-do, e.g. Send trade-in photos" maxLength={500} />
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} title="Due date (optional)" style={{ width: 150 }} />
        <button className="btn" disabled={!text.trim()}>Add</button>
      </form>
      {err && <div className="err">{err}</div>}
      {done.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <button className="link-btn muted" onClick={() => setShowDone(!showDone)}>{showDone ? 'Hide' : 'Show'} done ({done.length})</button>
          {showDone && done.map((t) => (
            <div key={t.id} className="todo done">
              <input type="checkbox" checked onChange={() => run(() => api('PATCH', `/api/todos/${t.id}`, { done: false }))} title="Not done" />
              <div className="grow"><div>{t.text}</div><div className="muted" style={{ fontSize: 12 }}>Done by {name(t.done_by)}, {when(t.done_at!)}</div></div>
              <button className="icon-btn" title="Delete" onClick={() => run(() => api('DELETE', `/api/todos/${t.id}`))}>✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Comments on a lead. Only the team and admins see them, never the customer. */
export function LeadComments({ leadId, events, members, onChanged }: { leadId: string; events: LeadEvent[]; members: Member[]; onChanged: () => void }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const name = useNames(members);
  const notes = events.filter((e) => e.kind === 'note').sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
  const save = async () => {
    if (!text.trim()) return;
    setErr('');
    try { await api('POST', `/api/leads/${leadId}/notes`, { text }); setText(''); onChanged(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="card">
      <h2>Comments</h2>
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="What happened, what they said... Only your team and admins see comments." />
      <div className="row" style={{ marginTop: 8 }}><button className="btn" onClick={save} disabled={!text.trim()}>Add comment</button>{err && <span className="err">{err}</span>}</div>
      {notes.length > 0 && (
        <div className="comments">
          {notes.map((n) => (
            <div key={n.id} className="comment">
              <div className="muted" style={{ fontSize: 12 }}><b style={{ color: 'var(--text)' }}>{name(n.user_id)}</b> · {when(n.created_at)}</div>
              <div className="comment-text">{n.body.text}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** "2 to do · due Today" under a lead's name in lists. */
export function TodoChip({ n, due }: { n: number; due: string | null }) {
  const d = due ? dueLabel(due) : null;
  return <div className={`todo-chip${d?.late ? ' late' : ''}`}>{n} to do{d ? ` · ${d.late ? 'overdue' : `due ${d.text}`}` : ''}</div>;
}
