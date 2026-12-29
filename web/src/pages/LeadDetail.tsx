import { useCallback, useEffect, useState } from 'react';
import { useSession } from '../session';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { when, api, formatPhone, fullName, get, type Email, type Lead, type LeadEvent, type Member, type LeadStatus } from '../api';
import { STATUSES, statusLabel } from '../components/StatusPill';
import Conversation from '../components/Conversation';
import { EventList } from '../components/Timeline';
import { LeadTodos, LeadComments, type Todo } from '../components/LeadWork';
import { areaInfo, timeIn } from '../lib/areaCodes';
import { useServerNow } from '../components/ClockStrip';
import CopyText, { copyToClipboard } from '../components/CopyText';
import WhyLost from '../components/WhyLost';
import VehiclePick from '../components/VehiclePick';
import SaveToContacts from '../components/SaveToContacts';
import PhoneThread from '../phone/PhoneThread';
import { usePhone, usePhoneChanges } from '../phone/PhoneProvider';
import { Icon } from '../phone/icons';

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className={`copy${done ? ' done' : ''}`} title="Copy" aria-label="Copy"
      onClick={async () => { await copyToClipboard(text); setDone(true); setTimeout(() => setDone(false), 1200); }}>
      {done
        ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
        : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>}
    </button>
  );
}

/** One row of the contact card: label on the left (right-aligned), optional copy button, value. */
function Row({ label, value, copy }: { label: string; value: string; copy?: boolean }) {
  return (
    <>
      <span className="k">{label}</span>
      <span className="v">{copy && value ? <CopyButton text={value} /> : <span style={{ width: 22, flex: 'none' }} />}{(() => {
        const shown = value.includes('@') ? <>{value.split('@')[0]}@<wbr />{value.split('@').slice(1).join('@')}</> : value || '-';
        return copy && value ? <CopyText className="t" text={value}>{shown}</CopyText> : <span className="t" title={value}>{shown}</span>;
      })()}</span>
    </>
  );
}

function LocalTime({ tz }: { tz: string }) {
  const now = useServerNow();
  return <>{timeIn(tz, now)}</>;
}

type Tab = 'overview' | 'email' | 'phone';

export default function LeadDetail() {
  const { id } = useParams();
  const [search] = useSearchParams();
  const { projectId, setProjectId } = useSession();
  const phone = usePhone();
  const [lead, setLead] = useState<Lead | null>(null);
  const [events, setEvents] = useState<LeadEvent[]>([]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [emails, setEmails] = useState<Email[]>([]);
  const [tab, setTab] = useState<Tab>('overview');
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<Partial<Lead> | null>(null);
  /** True while the popup asks why the lead is lost. */
  const [losing, setLosing] = useState(false);

  const load = useCallback(async () => {
    const [d, e] = await Promise.all([get(`/api/leads/${id}`), get(`/api/leads/${id}/emails`)]);
    setLead(d.lead); setEvents(d.timeline); setTodos(d.todos ?? []); setMembers(d.members); setEmails(e.emails);
  }, [id]);
  useEffect(() => { load().catch((e) => setError(e.message)); }, [load]);
  usePhoneChanges((e) => { if (e.projectId === lead?.project_id) load().catch(() => {}); });
  useEffect(() => { if (lead && lead.project_id !== projectId) setProjectId(lead.project_id); }, [lead?.project_id]);

  const patch = async (p: Record<string, unknown>) => {
    setError('');
    try { await api('PATCH', `/api/leads/${id}`, p); await load(); return true; }
    catch (e) { setError((e as Error).message); return false; }
  };

  if (!lead) return error ? <div className="err">{error}</div> : null;
  const area = areaInfo(lead.phone);
  const lastMessage = [...events].reverse().find((e) => e.kind === 'inquiry' && String(e.body.message ?? '').trim())?.body.message as string | undefined;

  return (
    <>
      <div className="head">
        <Link to="/leads" className="muted">← Leads</Link>
      </div>
      {search.get('existing') && <div className="card" style={{ background: '#eff6ff', borderColor: '#bfdbfe' }}>This customer was already a lead with the same email or phone, so the new details were added here instead of creating a second lead.</div>}
      <div className="head">
        <div className="avatar" style={{ width: 44, height: 44, borderRadius: 22, fontSize: 17 }}>{(lead.first_name || '?')[0].toUpperCase()}</div>
        <div>
          <LeadName lead={lead} save={(first_name, last_name) => patch({ first_name, last_name })} />
          <div className="muted">{lead.vehicle_interest || 'No vehicle yet'}{lead.source ? ` · ${lead.source}` : ''}</div>
        </div>
        <div className="grow" />
        <select className={`stage-select s-${lead.status}`} value={lead.status} onChange={(e) => (e.target.value === 'lost' ? setLosing(true) : patch({ status: e.target.value as LeadStatus }))}>
          {STATUSES.map((s) => <option key={s} value={s} className={`opt-${s}`}>{statusLabel(s)}</option>)}
        </select>
        <select value={lead.assigned_to ?? ''} onChange={(e) => patch({ assigned_to: e.target.value || null })}>
          <option value="">Unassigned</option>
          {members.filter((m) => !m.ai).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        {lead.phone && phone.phone?.numbers.some((n) => n.mine) && <button className="btn ph-call" onClick={() => phone.call(lead.phone!)}><Icon name="phone" size={15} />Call</button>}
        <button className={`btn${lead.answered_phone_at ? ' on' : ''}`} onClick={() => patch({ answered_phone: !lead.answered_phone_at })}
          title={lead.answered_phone_at ? `Marked ${when(lead.answered_phone_at)}. Click to unmark.` : 'Mark that the customer picked up the phone'}>
          {lead.answered_phone_at ? '📞 Answered the phone' : 'Answered the phone?'}
        </button>
        <button className="btn" onClick={() => patch({ is_spam: !lead.is_spam })}>{lead.is_spam ? 'Not spam' : 'Mark spam'}</button>
      </div>
      {error && <div className="err">{error}</div>}
      {losing && <WhyLost lead={lead} onClose={() => setLosing(false)}
        save={async (lost_reason) => { setError(''); await api('PATCH', `/api/leads/${lead.id}`, { status: 'lost', lost_reason }); load().catch((e) => setError(e.message)); }} />}

      <div className="tabs">
        {(['overview', 'email', 'phone'] as Tab[]).map((t) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {t === 'overview' ? 'Overview' : t === 'email' ? `Email${emails.length ? ` (${emails.length})` : ''}` : 'Calls and texts'}
          </button>
        ))}
      </div>

      <div className="lead-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0 }}>
          {tab === 'phone' ? (
            <LeadPhone lead={lead} />
          ) : (
            <>
              {tab === 'email' ? <Conversation key={lead.id} lead={lead} emails={emails} members={members} onChanged={load} /> : (
                <div className="card">
                  <h2>Timeline</h2>
                  <EventList events={events} members={members} />
                </div>
              )}
            </>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <h2 style={{ margin: 0 }}>Contact</h2>
              {!edit && <div className="row" style={{ gap: 6 }}><SaveToContacts lead={lead} />
                <button className="btn small" onClick={() => setEdit({ ...lead, phone: formatPhone(lead.phone) })}>Edit</button></div>}
            </div>
            {edit ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <label className="f">First name<input value={edit.first_name ?? ''} onChange={(e) => setEdit({ ...edit, first_name: e.target.value })} /></label>
                <label className="f">Last name<input value={edit.last_name ?? ''} onChange={(e) => setEdit({ ...edit, last_name: e.target.value })} /></label>
                <label className="f">Email<input value={edit.email ?? ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></label>
                <label className="f">Phone<input placeholder="(123) 456-7890" value={edit.phone ?? ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></label>
                <VehiclePick projectId={lead.project_id} value={edit.vehicle_interest ?? ''} onChange={(v) => setEdit((x) => x && { ...x, vehicle_interest: v })} />
                <label className="f">Destination ZIP<input value={edit.postal_code ?? ''} onChange={(e) => setEdit({ ...edit, postal_code: e.target.value })} /></label>
                <div className="row">
                  <button className="btn primary" onClick={async () => {
                    const ok = await patch({ first_name: edit.first_name, last_name: edit.last_name, email: edit.email || null, phone: edit.phone || null, vehicle_interest: edit.vehicle_interest, postal_code: edit.postal_code ?? '' });
                    if (ok) setEdit(null);
                  }}>Save</button>
                  <button className="btn" onClick={() => setEdit(null)}>Cancel</button>
                </div>
              </div>
            ) : (
              <div className="ckv">
                <Row label="Email" value={lead.email ?? ''} copy />
                <Row label="Phone" value={formatPhone(lead.phone)} copy />
                {area && <><span className="k">State</span><span className="v"><span style={{ width: 22, flex: 'none' }} /><span className="t">{area.stateName} <span className="muted">|</span> <LocalTime tz={area.timeZone} /></span></span></>}
                <Row label="Vehicle" value={lead.vehicle_interest} copy />
                {lastMessage && <><span className="k">Message</span><span className="v"><span style={{ width: 22, flex: 'none' }} /><span className="t lead-msg">{lastMessage}</span></span></>}
                {lead.postal_code && <Row label="Destination ZIP" value={lead.postal_code} copy />}
                <Row label="Email opened" value={lead.email_opened_at ? when(lead.email_opened_at) : 'Not yet'} />
                <Row label="Source" value={lead.source} />
                <Row label="Created" value={new Date(lead.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} />
              </div>
            )}
          </div>
          {lead.status === 'sold' && (
            <div className="card">
              <h2>Sale</h2>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <label className="f">Pick-up date<input type="date" value={lead.pickup_date ?? ''} onChange={(e) => patch({ pickup_date: e.target.value })} /></label>
                <label className="f">Delivery date<input type="date" value={lead.delivery_date ?? ''} onChange={(e) => patch({ delivery_date: e.target.value })} /></label>
                {!lead.pickup_date && <div className="err">Add the pick-up date so it shows in Needs attention.</div>}
              </div>
            </div>
          )}
          <LeadComments leadId={lead.id} events={events} members={members} onChanged={load} />
          <LeadTodos leadId={lead.id} todos={todos} members={members} onChanged={load} />
        </div>
      </div>
    </>
  );
}

/** The lead's calls and texts, the same conversation as on the Calls page. */
function LeadPhone({ lead }: { lead: Lead }) {
  const [thread, setThread] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    setThread(''); setErr('');
    if (lead.phone) api<{ id: string }>('POST', '/api/phone/threads', { projectId: lead.project_id, phone: lead.phone }).then((r) => setThread(r.id)).catch((e) => setErr((e as Error).message));
  }, [lead.project_id, lead.phone]);
  if (!lead.phone) return <div className="card muted">Add a phone number to this lead to call or text them.</div>;
  if (err) return <div className="err">{err}</div>;
  return thread ? <PhoneThread id={thread} inLead /> : null;
}

/** The lead's name; click it to change the first and last name. Enter saves, Escape cancels. */
function LeadName({ lead, save }: { lead: Lead; save: (first: string, last: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [busy, setBusy] = useState(false);
  const start = () => { setFirst(lead.first_name); setLast(lead.last_name); setEditing(true); };
  const done = async () => {
    if (!first.trim()) return;
    if (first.trim() === lead.first_name && last.trim() === lead.last_name) { setEditing(false); return; }
    setBusy(true);
    if (await save(first.trim(), last.trim())) setEditing(false);
    setBusy(false);
  };
  if (!editing) {
    return <h1><button type="button" className="name-edit" onClick={start} title="Click to change the name">{fullName(lead)}</button></h1>;
  }
  const keys = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); done(); } if (e.key === 'Escape') setEditing(false); };
  return (
    <form className="row" onSubmit={(e) => { e.preventDefault(); done(); }}>
      <input autoFocus aria-label="First name" placeholder="First name" value={first} onChange={(e) => setFirst(e.target.value)} onKeyDown={keys} style={{ width: 150 }} />
      <input aria-label="Last name" placeholder="Last name" value={last} onChange={(e) => setLast(e.target.value)} onKeyDown={keys} style={{ width: 170 }} />
      <button className="btn primary small" disabled={busy || !first.trim()}>Save</button>
      <button type="button" className="btn small" onClick={() => setEditing(false)}>Cancel</button>
    </form>
  );
}
