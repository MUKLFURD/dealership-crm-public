import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, get, when } from '../api';
import { useSession } from '../session';
import { PeriodSelect, usePeriod } from '../lib/period';

interface Contact { firstName?: string; lastName?: string; email?: string | null; phone?: string | null; vehicleInterest?: string; message?: string; postalCode?: string; source?: string }
interface Inquiry {
  id: string; received_at: string; source: string; lead_id: string | null; error: string | null;
  status: 'lead' | 'no_contact' | 'failed' | 'dismissed' | 'lead_deleted';
  contact: Contact; payload: Record<string, unknown>; raw_body: string | null; content_type: string;
}
interface UnmatchedEmail { id: string; from_addr: string; subject: string; text_body: string; created_at: string }

const WHY: Record<Inquiry['status'], string> = {
  no_contact: 'No email or phone in it',
  failed: 'Could not be saved as a lead yet (tried again every minute)',
  lead_deleted: 'Its lead was deleted',
  dismissed: 'Marked not a lead',
  lead: 'Lead',
};

/** Number for the menu badge: inquiries and emails that reached the CRM but are not a lead. */
export async function notInLeadsCount(projectId: string): Promise<number> {
  const [i, e] = await Promise.all([
    get<{ inquiries: unknown[] }>(`/api/projects/${projectId}/inquiries`),
    get<{ emails: unknown[] }>(`/api/projects/${projectId}/unmatched-emails`),
  ]);
  return i.inquiries.length + e.emails.length;
}
const changed = () => window.dispatchEvent(new Event('crm:review-changed'));

const nameOf = (c: Contact) => [c.firstName, c.lastName].filter(Boolean).join(' ');

/** Fix the details and make a lead. */
function MakeLead({ initial, onSave, onCancel }: { initial: Contact; onSave: (c: Record<string, string>) => Promise<void>; onCancel: () => void }) {
  const [f, setF] = useState({
    first_name: initial.firstName ?? '', last_name: initial.lastName ?? '', email: initial.email ?? '', phone: initial.phone ?? '',
    vehicle_interest: initial.vehicleInterest ?? '', message: initial.message ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true); setErr('');
    try { await onSave(f); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8, background: '#f9fafb' }}>
      <div className="row">
        <label className="f" style={{ flex: 1 }}>First name<input value={f.first_name} onChange={set('first_name')} /></label>
        <label className="f" style={{ flex: 1 }}>Last name<input value={f.last_name} onChange={set('last_name')} /></label>
      </div>
      <div className="row">
        <label className="f" style={{ flex: 1 }}>Email<input value={f.email} onChange={set('email')} /></label>
        <label className="f" style={{ flex: 1 }}>Phone<input value={f.phone} onChange={set('phone')} /></label>
      </div>
      <label className="f">Vehicle<input value={f.vehicle_interest} onChange={set('vehicle_interest')} /></label>
      <label className="f">Message<textarea rows={3} value={f.message} onChange={set('message')} /></label>
      {err && <div className="err">{err}</div>}
      <div className="row">
        <button className="btn primary small" disabled={busy} onClick={save}>Make lead</button>
        <button className="btn small" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** What the sender sent, exactly. */
function Raw({ i }: { i: Inquiry }) {
  return (
    <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, background: '#f9fafb', border: '1px solid var(--line)', borderRadius: 8, padding: 10, maxHeight: 300, overflow: 'auto', marginTop: 8 }}>
      {i.raw_body?.trim() ? i.raw_body : JSON.stringify(i.payload, null, 2)}
    </pre>
  );
}

/**
 * Everything that reached the CRM but did not become a lead, so no lead goes missing without anyone seeing it:
 * website or provider inquiries without an email or phone (or that failed), and emails from people who are not leads.
 * Also the log of every inquiry received, to compare with another system.
 */
export default function NotInLeads() {
  const { projectId, projects } = useSession();
  const nav = useNavigate();
  const [tab, setTab] = useState<'review' | 'log'>('review');
  const [inq, setInq] = useState<Inquiry[] | null>(null);
  const [mails, setMails] = useState<UnmatchedEmail[] | null>(null);
  const [log, setLog] = useState<Inquiry[] | null>(null);
  const [days] = usePeriod();
  const [open, setOpen] = useState<string | null>(null);
  const [raw, setRaw] = useState<string | null>(null);
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    if (!projectId) return;
    get<{ inquiries: Inquiry[] }>(`/api/projects/${projectId}/inquiries`).then((r) => setInq(r.inquiries), (e) => setErr(e.message));
    get<{ emails: UnmatchedEmail[] }>(`/api/projects/${projectId}/unmatched-emails`).then((r) => setMails(r.emails), (e) => setErr(e.message));
  }, [projectId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!projectId || tab !== 'log') return;
    setLog(null);
    get<{ inquiries: Inquiry[] }>(`/api/projects/${projectId}/inquiries?view=all&days=${days}`).then((r) => setLog(r.inquiries), (e) => setErr(e.message));
  }, [projectId, tab, days]);

  const act = async (fn: () => Promise<{ leadId?: string } | unknown>, goTo = false) => {
    setErr('');
    try {
      const r = await fn() as { leadId?: string };
      setOpen(null); load(); changed();
      if (goTo && r?.leadId) nav(`/leads/${r.leadId}`);
    } catch (e) { setErr((e as Error).message); throw e; }
  };

  if (!projectId) return <div className="empty">Pick a project first.</div>;
  const projectName = projects.find((p) => p.id === projectId)?.name ?? '';
  const total = (inq?.length ?? 0) + (mails?.length ?? 0);

  return (
    <>
      <div className="head"><h1>Not in leads</h1><span className="muted">{projectName}</span></div>
      <div className="muted">Everything that reached the CRM but did not become a lead. Make a lead from it, or mark it as not a lead.</div>
      <div className="tabs">
        <button className={tab === 'review' ? 'on' : ''} onClick={() => setTab('review')}>To check{total > 0 ? ` (${total})` : ''}</button>
        <button className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>Every inquiry received</button>
      </div>
      {err && <div className="err">{err}</div>}

      {tab === 'review' && (
        <>
          <div className="card"><h2>Inquiries that did not become a lead</h2>
            {inq && inq.length === 0 ? <div className="muted">None. Every inquiry from the website and lead providers is a lead.</div> : (
              <table className="stack">
                <thead><tr><th>Received</th><th>What came in</th><th>Why it is not a lead</th><th /></tr></thead>
                <tbody>
                  {inq?.map((i) => (
                    <tr key={i.id}>
                      <td data-label="Received" className="muted nowrap">{when(i.received_at)}{i.source && <div>{i.source}</div>}</td>
                      <td style={{ minWidth: 260 }}>
                        <div style={{ fontWeight: 600 }}>{nameOf(i.contact) || <span className="muted">No name</span>}</div>
                        {i.contact.message && <div className="muted msg-clip" title={i.contact.message}>{i.contact.message}</div>}
                        {raw === i.id && <Raw i={i} />}
                        {open === i.id && <MakeLead initial={i.contact} onCancel={() => setOpen(null)}
                          onSave={(c) => act(() => api('POST', `/api/inquiries/${i.id}/lead`, c), true).then(() => {})} />}
                      </td>
                      <td data-label="Why">{WHY[i.status]}{i.error && <div className="muted" style={{ fontSize: 12 }}>{i.error}</div>}</td>
                      <td className="nowrap" style={{ textAlign: 'right', verticalAlign: 'top' }}>
                        <span className="row" style={{ justifyContent: 'flex-end' }}>
                          <button className="btn small" onClick={() => setRaw(raw === i.id ? null : i.id)}>{raw === i.id ? 'Hide' : 'What was sent'}</button>
                          <button className="btn small" onClick={() => setOpen(open === i.id ? null : i.id)}>Make lead</button>
                          <button className="btn small" onClick={() => act(() => api('POST', `/api/inquiries/${i.id}/dismiss`)).catch(() => {})}>Not a lead</button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card"><h2>Emails from people who are not leads</h2>
            <div className="muted" style={{ marginBottom: 8 }}>New customers who wrote to the project mailbox, and lead-provider emails the CRM could not read. Last 90 days.</div>
            {mails && mails.length === 0 ? <div className="muted">None.</div> : (
              <table className="stack">
                <thead><tr><th>Received</th><th>From</th><th>Email</th><th /></tr></thead>
                <tbody>
                  {mails?.map((m) => (
                    <tr key={m.id}>
                      <td data-label="Received" className="muted nowrap">{when(m.created_at)}</td>
                      <td data-label="From">{m.from_addr}</td>
                      <td style={{ minWidth: 260 }}>
                        <div style={{ fontWeight: 600 }}>{m.subject || '(no subject)'}</div>
                        <div className="muted msg-clip" title={m.text_body}>{m.text_body}</div>
                        {open === m.id && <MakeLead initial={{ email: m.from_addr.split(',')[0].trim(), message: m.text_body.slice(0, 2000) }}
                          onCancel={() => setOpen(null)}
                          onSave={(c) => act(() => api('POST', `/api/emails/${m.id}/lead`, c), true).then(() => {})} />}
                      </td>
                      <td className="nowrap" style={{ textAlign: 'right', verticalAlign: 'top' }}>
                        <span className="row" style={{ justifyContent: 'flex-end' }}>
                          <button className="btn small" onClick={() => setOpen(open === m.id ? null : m.id)}>Make lead</button>
                          <button className="btn small" onClick={() => act(() => api('POST', `/api/emails/${m.id}/not-a-lead`)).catch(() => {})}>Not a lead</button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {tab === 'log' && (
        <div className="card">
          <div className="row" style={{ marginBottom: 10 }}>
            <span className="muted">Every inquiry the website and lead providers sent, newest first. Use it to compare with another system.</span>
            <div className="grow" style={{ flex: 1 }} />
            <PeriodSelect />
            {log && <span className="muted">{log.length}</span>}
          </div>
          {log && log.length === 0 ? <div className="muted">No inquiries in this time.</div> : (
            <table className="stack">
              <thead><tr><th>Received</th><th>Name</th><th>Email / phone</th><th>Source</th><th>Result</th></tr></thead>
              <tbody>
                {log?.map((i) => (
                  <tr key={i.id}>
                    <td data-label="Received" className="muted nowrap">{new Date(i.received_at).toLocaleString()}</td>
                    <td data-label="Name">{nameOf(i.contact) || <span className="muted">-</span>}</td>
                    <td data-label="Contact">{i.contact.email}{i.contact.email && i.contact.phone ? <br /> : null}{i.contact.phone}</td>
                    <td data-label="Source">{i.source || <span className="muted">-</span>}</td>
                    <td data-label="Result">{i.lead_id ? <Link to={`/leads/${i.lead_id}`}>Open lead</Link> : <span className={i.status === 'dismissed' ? 'muted' : 'err'}>{WHY[i.status]}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </>
  );
}
