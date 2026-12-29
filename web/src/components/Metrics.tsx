import { type ReactNode, useEffect, useState } from 'react';
import { get } from '../api';
import { useSession } from '../session';
import { PeriodSelect, usePeriod } from '../lib/period';

/** Whose numbers: a project (null: all together) or a user (null: nobody). */
interface Keyed { project_id?: string | null; user_id?: string | null }
/** Leads received in the period and where they are now. */
interface Received extends Keyed { received: number; reached: number; answered_phone: number; potential: number; deal: number; sold: number; lost: number }
/** What happened in the period, whenever the lead came in. */
interface Deals extends Keyed { sold: number; active_deals: number; new_deals: number; lost: number; lost_deals: number; seconds_to_sell: number | null }
interface Emails extends Keyed { sent: number; received: number; other_sent: number; other_received: number; tracked: number; opened: number;
  leads_emailed: number; leads_replied: number; seconds_to_first: number | null }
interface Phone extends Keyed { calls_out: number; reached: number; calls_in: number; missed: number; talk_seconds: number; texts_out: number; texts_in: number }
interface Rows { deals: Deals[]; emails: Emails[]; phone: Phone[] }
interface Data { received: Received[]; projects: Rows; users: Rows; people: Person[] }
interface Person { id: string; name: string; active: boolean; ai: boolean }
type View = 'all' | 'project' | 'user';

const noReceived: Received = { received: 0, reached: 0, answered_phone: 0, potential: 0, deal: 0, sold: 0, lost: 0 };
const noDeals: Deals = { sold: 0, active_deals: 0, new_deals: 0, lost: 0, lost_deals: 0, seconds_to_sell: null };
const noEmails: Emails = { sent: 0, received: 0, other_sent: 0, other_received: 0, tracked: 0, opened: 0, leads_emailed: 0, leads_replied: 0, seconds_to_first: null };
const noPhone: Phone = { calls_out: 0, reached: 0, calls_in: 0, missed: 0, talk_seconds: 0, texts_out: 0, texts_in: 0 };

const num = (n: number) => n.toLocaleString('en-US');
const share = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '–');
const pct = (n: number, of: number) => (of ? ` (${share(n, of)})` : '');
/** 45 sec, 12 min, 3.5 hours, 6 days */
function duration(seconds: number | null): string {
  if (seconds === null) return '–';
  if (seconds < 59.5) return `${Math.round(seconds)} sec`;
  if (seconds < 3570) return `${Math.round(seconds / 60)} min`;
  const [n, unit] = seconds < 86_400 ? [seconds / 3600, 'hour'] : [seconds / 86_400, 'day'];
  const shown = n < 10 ? Math.round(n * 10) / 10 : Math.round(n);
  return `${num(shown)} ${unit}${shown === 1 ? '' : 's'}`;
}
/** Adds up the number fields of the rows. */
function sum<T extends object>(rows: T[], zero: T): T {
  const t = { ...zero } as Record<string, unknown>;
  for (const r of rows) for (const [k, v] of Object.entries(r)) if (typeof v === 'number') t[k] = (t[k] as number) + v;
  return t as T;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section><h3 className="stat-title">{title}</h3><div className="stats">{children}</div></section>;
}
function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="stat"><div className="stat-label">{label}</div><div className="stat-value">{value}</div>{note && <div className="muted">{note}</div>}</div>;
}

/** Admin numbers for the chosen period: everything together, per project and per user. */
export default function Metrics() {
  const { projects } = useSession();
  const [days] = usePeriod();
  const [view, setView] = useState<View>('all');
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let current = true;
    setData(null); setErr('');
    Promise.all([get(`/api/admin/metrics?days=${days}`), get(`/api/admin/metrics/email?days=${days}`), get(`/api/admin/metrics/phone?days=${days}`), get('/api/users')])
      .then(([l, e, p, u]) => {
        if (current) setData({ received: l.metrics, people: u.users, projects: { deals: l.deals, emails: e.metrics, phone: p.metrics }, users: { deals: l.dealsByUser, emails: e.users, phone: p.users } });
      })
      .catch((e) => { if (current) setErr((e as Error).message); });
    return () => { current = false; };
  }, [days]);

  const about = { all: 'All projects and users together.', project: 'The same numbers for each project.',
    user: "A sale counts for the lead's salesperson, or for whoever marked it if the lead has none. An answer counts for whoever wrote to them last." }[view];
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>Metrics</h2>
        <div className="row">
          <div className="view-toggle" role="group" aria-label="Numbers for">
            {([['all', 'Overview'], ['project', 'Per project'], ['user', 'Per user']] as const).map(([v, l]) =>
              <button key={v} className={view === v ? 'on' : ''} aria-pressed={view === v} onClick={() => setView(v)}>{l}</button>)}
          </div>
          <PeriodSelect />
        </div>
      </div>
      <div className="muted" style={{ marginTop: -12 }}>{about} Spam is not counted.</div>
      {err ? <div className="err">{err}</div> : !data ? <div className="muted">Loading…</div>
        : view === 'all' ? <Overview data={data} /> : view === 'project' ? <PerProject data={data} projects={projects} /> : <PerUser data={data} />}
    </div>
  );
}

/** Everything together, from the per-project rows. */
function totals(data: Data) {
  return {
    d: data.projects.deals.find((r) => r.project_id === null) ?? noDeals,
    e: data.projects.emails.find((r) => r.project_id === null) ?? noEmails,
    p: sum(data.projects.phone, noPhone),
  };
}

function Overview({ data }: { data: Data }) {
  const { d, e, p } = totals(data);
  const r = sum(data.received, noReceived);
  return (
    <>
      <Group title="Sales">
        <Stat label="Sold" value={num(d.sold)} />
        <Stat label="Active deals" value={num(d.active_deals)} note={`Right now. ${num(d.new_deals)} started in this period`} />
        <Stat label="Lost" value={num(d.lost)} note={`${num(d.lost_deals)} had been an ongoing deal`} />
        <Stat label="Win rate" value={share(d.sold, d.sold + d.lost)} note="Sold, out of sold and lost" />
        <Stat label="Time to sell" value={duration(d.seconds_to_sell)} note="Typical, from new lead to sold" />
      </Group>
      <Group title="New leads">
        <Stat label="Received" value={num(r.received)} />
        <Stat label="Reached" value={share(r.reached, r.received)} note={`${num(r.reached)} opened an email`} />
        <Stat label="Answered phone" value={share(r.answered_phone, r.received)} note={`${num(r.answered_phone)} picked up`} />
        <Stat label="Sold so far" value={share(r.sold, r.received)} note={`${num(r.sold)} of these new leads`} />
        <Stat label="Time to first email" value={duration(e.seconds_to_first)} note="Typical" />
      </Group>
      <Group title="Emails with leads">
        <Stat label="Sent" value={num(e.sent)} note={e.other_sent ? `and ${num(e.other_sent)} to people who aren't leads` : undefined} />
        <Stat label="Received" value={num(e.received)} note={e.other_received ? `and ${num(e.other_received)} from people who aren't leads` : undefined} />
        <Stat label="Opened" value={share(e.opened, e.tracked)} note={`${num(e.opened)} of ${num(e.tracked)} sent from the CRM`} />
        <Stat label="Leads who wrote back" value={share(e.leads_replied, e.leads_emailed)} note={`${num(e.leads_replied)} of ${num(e.leads_emailed)} we emailed`} />
      </Group>
      <Group title="Calls and texts">
        <Stat label="Calls made" value={num(p.calls_out)} note={`${num(p.reached)} reached a person`} />
        <Stat label="Calls received" value={num(p.calls_in)} note={`${num(p.missed)} missed`} />
        <Stat label="Time on calls" value={p.talk_seconds ? duration(p.talk_seconds) : '–'} />
        <Stat label="Texts sent" value={num(p.texts_out)} />
        <Stat label="Texts received" value={num(p.texts_in)} />
      </Group>
    </>
  );
}

interface Line { key: string; name: string; d: Deals; e: Emails; p: Phone; bold?: boolean }

function Table({ title, note, first, head, rows }: { title: string; note?: string; first: string; head: string[]; rows: { key: string; name: string; bold?: boolean; cells: ReactNode[] }[] }) {
  return (
    <section>
      <h3 className="stat-title">{title}</h3>
      {note && <div className="muted">{note}</div>}
      <div style={{ overflow: 'auto' }}>
        <table className="metrics">
          <thead><tr><th>{first}</th>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.key} style={r.bold ? { fontWeight: 700 } : undefined}><td>{r.name}</td>{r.cells.map((c, i) => <td key={i}>{c}</td>)}</tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}
const withPct = (n: number, of: number) => <>{num(n)}<span className="muted">{pct(n, of)}</span></>;

/** The overview's numbers as tables, a line for each project or user. */
function Tables({ first, lines }: { first: string; lines: Line[] }) {
  const rows = (cells: (l: Line) => ReactNode[]) => lines.map((l) => ({ key: l.key, name: l.name, bold: l.bold, cells: cells(l) }));
  return (
    <>
      <Table title="Sales" first={first} head={['Sold', 'Active deals now', 'Deals started', 'Lost', 'Win rate', 'Time to sell']}
        rows={rows(({ d }) => [num(d.sold), num(d.active_deals), num(d.new_deals), num(d.lost), share(d.sold, d.sold + d.lost), duration(d.seconds_to_sell)])} />
      <Table title="Emails with leads" first={first} head={['Sent', 'Received', 'Opened', 'Leads emailed', 'Wrote back', 'Time to first email']}
        rows={rows(({ e }) => [num(e.sent), num(e.received), withPct(e.opened, e.tracked), num(e.leads_emailed), withPct(e.leads_replied, e.leads_emailed), duration(e.seconds_to_first)])} />
      <Table title="Calls and texts" first={first} head={['Calls made', 'Calls received', 'Missed', 'Time on calls', 'Texts sent', 'Texts received']}
        rows={rows(({ p }) => [num(p.calls_out), num(p.calls_in), num(p.missed), p.talk_seconds ? duration(p.talk_seconds) : '–', num(p.texts_out), num(p.texts_in)])} />
    </>
  );
}

function PerProject({ data, projects }: { data: Data; projects: { id: string; name: string }[] }) {
  const find = <T extends Keyed>(rows: T[], id: string, zero: T) => rows.find((r) => r.project_id === id) ?? zero;
  const lines: Line[] = projects.map((x) => ({ key: x.id, name: x.name, d: find(data.projects.deals, x.id, noDeals), e: find(data.projects.emails, x.id, noEmails), p: find(data.projects.phone, x.id, noPhone) }));
  const leads = projects.map((x) => ({ key: x.id, name: x.name, bold: false, r: find(data.received, x.id, noReceived) }));
  if (projects.length > 1) {
    lines.push({ key: 'all', name: 'All projects', bold: true, ...totals(data) });
    leads.push({ key: 'all', name: 'All projects', bold: true, r: sum(data.received, noReceived) });
  }
  return (
    <>
      <Tables first="Project" lines={lines} />
      <Table title="New leads and where they are now" note="Only leads that came in during this period. Reached means they opened one of our emails."
        first="Project" head={['Received', 'Reached', 'Answered phone', 'Potential', 'Ongoing deal', 'Sold', 'Lost']}
        rows={leads.map(({ r, ...l }) => ({ ...l, cells: [num(r.received), withPct(r.reached, r.received), withPct(r.answered_phone, r.received), num(r.potential), num(r.deal), withPct(r.sold, r.received), num(r.lost)] }))} />
    </>
  );
}

function PerUser({ data }: { data: Data }) {
  const { deals, emails, phone } = data.users;
  const find = <T extends Keyed>(rows: T[], id: string | null, zero: T) => rows.find((r) => r.user_id === id) ?? zero;
  const line = (id: string | null, name: string): Line => ({ key: id ?? 'nobody', name, d: find(deals, id, noDeals), e: find(emails, id, noEmails), p: find(phone, id, noPhone) });
  const has = (l: Line) => [l.d.sold, l.d.active_deals, l.d.new_deals, l.d.lost, l.e.sent, l.e.received, l.p.calls_out, l.p.calls_in, l.p.texts_out, l.p.texts_in].some(Boolean);
  const known = new Set(data.people.map((u) => u.id));
  // someone who works here but is not in this admin's member list, such as the general admin
  const unknown = new Set([...deals, ...emails, ...phone].map((r) => r.user_id).filter((id): id is string => !!id && !known.has(id)));
  const lines = [
    ...data.people.map((u) => ({ u, l: line(u.id, u.ai ? `${u.name} (AI)` : u.name) })).filter(({ u, l }) => (u.active && !u.ai) || has(l)).map(({ l }) => l),
    ...[...unknown].map((id) => line(id, 'Someone else')).filter(has),
    ...[line(null, 'No user')].filter(has),
  ];
  return (
    <>
      <Tables first="User" lines={[...lines, { key: 'all', name: 'Everyone', bold: true, ...totals(data) }]} />
      {has(line(null, '')) && <div className="muted">No user: missed calls, emails sent from another mail app, leads who wrote before anyone wrote to them, and stages nobody in the CRM is linked to.</div>}
    </>
  );
}
