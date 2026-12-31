import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fullName, formatPhone, get, when, type LeadStatus } from '../api';
import { useSession } from '../session';
import { shortDate } from '../components/LeadBoard';

interface Row {
  id: string; project_id: string; first_name: string; last_name: string; phone: string | null; email: string | null;
  vehicle_interest: string; status: LeadStatus; pickup_date: string | null; delivery_date: string | null; last_activity_at: string;
  last_event?: { kind: string; body: Record<string, any>; at: string } | null;
}
interface TodoRow extends Row { todo_id: string; todo_text: string; due_date: string }
interface Data { today: string; tomorrow: string; pickups: Row[]; deliveries: Row[]; upcoming: Row[]; soldNoDate: Row[]; deals: Row[]; todosDue: TodoRow[] }

export const attentionCount = (d: Data) => d.pickups.length + d.deliveries.length + d.soldNoDate.length + (d.todosDue?.length ?? 0);

const EVENT: Record<string, string> = {
  email_out: 'Email sent', email_in: 'Customer emailed', email_opened: 'Opened our email', note: 'Note added',
  status: 'Stage changed', phone_answered: 'Answered the phone', assigned: 'Assigned', inquiry: 'New inquiry',
  pickup_date: 'Pick-up date set', delivery_date: 'Delivery date set',
};

/** What needs attention across the projects you can see: all of them for admins, your own for users. */
export default function Attention() {
  const { projects, user } = useSession();
  const isAdmin = user.role === 'admin';
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => get<Data>('/api/attention').then(setD, (e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const remove = async (id: string) => {
    setBusy(true); setErr('');
    try { await api('DELETE', `/api/leads/${id}`); setConfirm(null); await load(); window.dispatchEvent(new Event('crm:attention-changed')); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const project = (id: string) => projects.find((p) => p.id === id)?.name ?? '';
  const day = (date: string | null) => (!d || !date ? '' : date === d.today ? 'Today' : date === d.tomorrow ? 'Tomorrow' : shortDate(date));

  const table = (section: string, rows: Row[], cols: 'pickup' | 'delivery' | 'sold' | 'deal', empty: string) => rows.length === 0
    ? <div className="muted">{empty}</div>
    : (
      <table className="stack">
        <thead><tr><th>Customer</th><th>Project</th><th>Vehicle</th>
          {cols === 'pickup' && <th>Pick-up</th>}{cols === 'delivery' && <th>Delivery</th>}
          {cols === 'sold' && <><th>Pick-up</th><th>Delivery</th></>}
          {cols === 'deal' && <><th>Latest activity</th><th>When</th></>}<th /></tr></thead>
        <tbody>
          {rows.map((l) => (
            <tr key={l.id}>
              <td><Link to={`/leads/${l.id}`} style={{ fontWeight: 600 }}>{fullName(l)}</Link><div className="muted">{l.phone ? formatPhone(l.phone) : l.email}</div></td>
              <td data-label="Project">{project(l.project_id)}</td>
              <td data-label="Vehicle">{l.vehicle_interest || <span className="muted">-</span>}</td>
              {cols === 'pickup' && <td data-label="Pick-up"><b>{day(l.pickup_date)}</b></td>}
              {cols === 'delivery' && <td data-label="Delivery"><b>{day(l.delivery_date)}</b></td>}
              {cols === 'sold' && <><td data-label="Pick-up">{day(l.pickup_date) || <span className="muted">-</span>}</td><td data-label="Delivery">{day(l.delivery_date) || <span className="muted">-</span>}</td></>}
              {cols === 'deal' && <><td data-label="Latest">{l.last_event ? EVENT[l.last_event.kind] ?? l.last_event.kind : '-'}{l.last_event?.kind === 'note' && <div className="muted msg-clip">{l.last_event.body.text}</div>}</td><td data-label="When" className="muted nowrap">{when(l.last_activity_at)}</td></>}
              <td className="nowrap" style={{ textAlign: 'right' }}>
                {isAdmin && (confirm === `${section}:${l.id}`
                  ? <span className="row" style={{ justifyContent: 'flex-end' }}><span className="err" style={{ fontSize: 13 }}>Delete for good?</span>
                      <button className="btn small danger" disabled={busy} onClick={() => remove(l.id)}>Yes, delete</button>
                      <button className="btn small" disabled={busy} onClick={() => setConfirm(null)}>No</button></span>
                  : <button className="btn small" title="Delete this lead" onClick={() => setConfirm(`${section}:${l.id}`)}>Delete</button>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );

  return (
    <>
      <div className="head"><h1>Needs attention</h1><span className="muted">{isAdmin ? 'All projects' : 'Your projects'}</span></div>
      {err && <div className="err">{err}</div>}
      {d && (
        <>
          <div className="card"><h2>To-dos due today or overdue</h2>
            {!d.todosDue?.length ? <div className="muted">Nothing due.</div> : (
              <table className="stack">
                <thead><tr><th>To do</th><th>Customer</th><th>Project</th><th>Due</th><th /></tr></thead>
                <tbody>{d.todosDue.map((t) => (
                  <tr key={t.todo_id}>
                    <td style={{ fontWeight: 600 }}>{t.todo_text}</td>
                    <td data-label="Customer"><Link to={`/leads/${t.id}`}>{fullName(t)}</Link><div className="muted">{t.phone ? formatPhone(t.phone) : t.email}</div></td>
                    <td data-label="Project">{project(t.project_id)}</td>
                    <td data-label="Due" className={t.due_date < d.today ? 'err' : ''} style={{ fontWeight: 600 }}>{t.due_date < d.today ? `Overdue (${shortDate(t.due_date)})` : 'Today'}</td>
                    <td style={{ textAlign: 'right' }}><button className="btn small" onClick={async () => { await api('PATCH', `/api/todos/${t.todo_id}`, { done: true }); await load(); window.dispatchEvent(new Event('crm:attention-changed')); }}>Mark done</button></td>
                  </tr>))}</tbody>
              </table>)}
          </div>
          <div className="card"><h2>Pick-ups today and tomorrow</h2>{table('pickups', d.pickups, 'pickup', 'No pick-ups today or tomorrow.')}</div>
          <div className="card"><h2>Deliveries today and tomorrow</h2>{table('deliveries', d.deliveries, 'delivery', 'No deliveries today or tomorrow.')}</div>
          <div className="card"><h2>Sold, no pick-up date yet</h2>{table('soldNoDate', d.soldNoDate, 'sold', 'Every sold lead has a pick-up date.')}</div>
          <div className="card"><h2>Ongoing deals</h2><div className="muted" style={{ marginBottom: 8 }}>Most recent activity first.</div>{table('deals', d.deals, 'deal', 'No ongoing deals.')}</div>
          <div className="card"><h2>Upcoming pick-ups</h2>{table('upcoming', d.upcoming, 'sold', 'No pick-ups after tomorrow.')}</div>
          <div className="muted">Today and tomorrow are US Eastern dates.</div>
        </>
      )}
    </>
  );
}
