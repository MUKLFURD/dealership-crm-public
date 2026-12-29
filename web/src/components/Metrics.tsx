import { type ReactNode, useEffect, useState } from 'react';
import { get } from '../api';
import { useSession } from '../session';
import { PeriodSelect, usePeriod } from '../lib/period';

/** Leads received in the period and where they are now. */
interface Received { project_id: string; received: number; reached: number; answered_phone: number; potential: number; deal: number; sold: number; lost: number }
/** What happened in the period, whenever the lead came in. project_id null: all projects together. */
interface Deals { project_id: string | null; sold: number; active_deals: number; new_deals: number; lost: number; lost_deals: number; seconds_to_sell: number | null }
interface Emails { project_id: string | null; sent: number; received: number; other_sent: number; other_received: number; tracked: number; opened: number;
  leads_emailed: number; leads_replied: number; seconds_to_first: number | null }
interface Phone { project_id: string; calls_out: number; reached: number; calls_in: number; missed: number; talk_seconds: number; texts_out: number; texts_in: number }
interface Data { received: Received[]; deals: Deals[]; emails: Emails[]; phone: Phone[] }

const noReceived: Received = { project_id: '', received: 0, reached: 0, answered_phone: 0, potential: 0, deal: 0, sold: 0, lost: 0 };
const noDeals: Deals = { project_id: null, sold: 0, active_deals: 0, new_deals: 0, lost: 0, lost_deals: 0, seconds_to_sell: null };
const noEmails: Emails = { project_id: null, sent: 0, received: 0, other_sent: 0, other_received: 0, tracked: 0, opened: 0, leads_emailed: 0, leads_replied: 0, seconds_to_first: null };
const noPhone: Phone = { project_id: '', calls_out: 0, reached: 0, calls_in: 0, missed: 0, talk_seconds: 0, texts_out: 0, texts_in: 0 };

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

/** Admin numbers for the chosen period: all projects together, then each project. */
export default function Metrics() {
  const { projects } = useSession();
  const [days] = usePeriod();
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let current = true;
    setData(null); setErr('');
    Promise.all([get(`/api/admin/metrics?days=${days}`), get(`/api/admin/metrics/email?days=${days}`), get(`/api/admin/metrics/phone?days=${days}`)])
      .then(([l, e, p]) => { if (current) setData({ received: l.metrics, deals: l.deals, emails: e.metrics, phone: p.metrics }); })
      .catch((e) => { if (current) setErr((e as Error).message); });
    return () => { current = false; };
  }, [days]);

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div><h2 style={{ margin: 0 }}>Metrics</h2>
          <div className="muted">{projects.length > 1 ? 'All projects together, then each project. ' : ''}Spam is not counted.</div></div>
        <PeriodSelect />
      </div>
      {err ? <div className="err">{err}</div> : data ? <Numbers data={data} projects={projects} /> : <div className="muted">Loading…</div>}
    </div>
  );
}

function Numbers({ data, projects }: { data: Data; projects: { id: string; name: string }[] }) {
  const d = data.deals.find((r) => r.project_id === null) ?? noDeals;
  const e = data.emails.find((r) => r.project_id === null) ?? noEmails;
  const p = sum(data.phone, noPhone);
  const of = <T extends { project_id: string | null }>(rows: T[], id: string, zero: T) => rows.find((r) => r.project_id === id) ?? zero;
  const received = projects.map((x) => ({ name: x.name, r: of(data.received, x.id, noReceived) }));
  const receivedLine = (r: Received, name: string, bold = false) => (
    <tr key={name} style={bold ? { fontWeight: 700 } : undefined}>
      <td>{name}</td><td>{num(r.received)}</td><td>{num(r.reached)}<span className="muted">{pct(r.reached, r.received)}</span></td>
      <td>{num(r.answered_phone)}<span className="muted">{pct(r.answered_phone, r.received)}</span></td>
      <td>{num(r.potential)}</td><td>{num(r.deal)}</td><td>{num(r.sold)}<span className="muted">{pct(r.sold, r.received)}</span></td><td>{num(r.lost)}</td>
    </tr>
  );
  return (
    <>
      <Group title="Sales">
        <Stat label="Sold" value={num(d.sold)} />
        <Stat label="Active deals" value={num(d.active_deals)} note={`Right now. ${num(d.new_deals)} started in this period`} />
        <Stat label="Lost" value={num(d.lost)} note={`${num(d.lost_deals)} had been an ongoing deal`} />
        <Stat label="Win rate" value={share(d.sold, d.sold + d.lost)} note="Sold, out of sold and lost" />
        <Stat label="Time to sell" value={duration(d.seconds_to_sell)} note="Typical, from new lead to sold" />
      </Group>
      <Group title="Emails with leads">
        <Stat label="Sent" value={num(e.sent)} note={e.other_sent ? `and ${num(e.other_sent)} to people who aren't leads` : undefined} />
        <Stat label="Received" value={num(e.received)} note={e.other_received ? `and ${num(e.other_received)} from people who aren't leads` : undefined} />
        <Stat label="Opened" value={share(e.opened, e.tracked)} note={`${num(e.opened)} of ${num(e.tracked)} sent from the CRM`} />
        <Stat label="Leads who wrote back" value={share(e.leads_replied, e.leads_emailed)} note={`${num(e.leads_replied)} of ${num(e.leads_emailed)} we emailed`} />
        <Stat label="Time to first email" value={duration(e.seconds_to_first)} note="Typical, for new leads" />
      </Group>
      <Group title="Calls and texts">
        <Stat label="Calls made" value={num(p.calls_out)} note={`${num(p.reached)} reached a person`} />
        <Stat label="Calls received" value={num(p.calls_in)} note={`${num(p.missed)} missed`} />
        <Stat label="Time on calls" value={p.talk_seconds ? duration(p.talk_seconds) : '–'} />
        <Stat label="Texts sent" value={num(p.texts_out)} />
        <Stat label="Texts received" value={num(p.texts_in)} />
      </Group>
      {projects.length > 1 && (
        <section>
          <h3 className="stat-title">By project</h3>
          <div style={{ overflow: 'auto' }}>
            <table>
              <thead><tr><th>Project</th><th>Sold</th><th>Active deals</th><th>Lost</th><th>Emails sent</th><th>Emails received</th><th>Calls made</th><th>Calls received</th></tr></thead>
              <tbody>{projects.map((x) => {
                const pd = of(data.deals, x.id, noDeals), pe = of(data.emails, x.id, noEmails), pp = of(data.phone, x.id, noPhone);
                return <tr key={x.id}><td>{x.name}</td>{[pd.sold, pd.active_deals, pd.lost, pe.sent, pe.received, pp.calls_out, pp.calls_in].map((n, i) => <td key={i}>{num(n)}</td>)}</tr>;
              })}</tbody>
            </table>
          </div>
        </section>
      )}
      <section>
        <h3 className="stat-title">New leads and where they are now</h3>
        <div className="muted">Only leads that came in during this period. Reached means they opened one of our emails.</div>
        <div style={{ overflow: 'auto' }}>
          <table>
            <thead><tr><th>Project</th><th>Received</th><th>Reached</th><th>Answered phone</th><th>Potential</th><th>Ongoing deal</th><th>Sold</th><th>Lost</th></tr></thead>
            <tbody>
              {received.map((x) => receivedLine(x.r, x.name))}
              {received.length > 1 && receivedLine(sum(received.map((x) => x.r), noReceived), 'All projects', true)}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
