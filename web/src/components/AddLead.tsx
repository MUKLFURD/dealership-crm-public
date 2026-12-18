import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Lead } from '../api';

/** Form to add a lead by hand, from an email or a phone call. Opens the lead when saved. */
export default function AddLead({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const nav = useNavigate();
  const [f, setF] = useState({ channel: 'call' as 'email' | 'call', first_name: '', last_name: '', email: '', phone: '', vehicle_interest: '', postal_code: '', message: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (!f.first_name.trim()) return setErr('Add a first name.');
    if (!f.email.trim() && !f.phone.trim()) return setErr('Add an email or a phone number.');
    setBusy(true);
    try {
      const r = await api<{ lead: Lead; created: boolean }>('POST', '/api/leads', { projectId, ...f, email: f.email.trim() || null, phone: f.phone.trim() || null });
      nav(`/leads/${r.lead.id}${r.created ? '' : '?existing=1'}`);
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };

  return (
    <form className="card add-lead" onSubmit={save}>
      <div className="row"><h2 style={{ margin: 0 }}>Add a lead</h2><div className="grow" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button></div>
      <div className="row">
        <span className="muted">Came in by</span>
        <div className="view-toggle">
          <button type="button" className={f.channel === 'call' ? 'on' : ''} onClick={() => setF({ ...f, channel: 'call' })}>📞 Phone call</button>
          <button type="button" className={f.channel === 'email' ? 'on' : ''} onClick={() => setF({ ...f, channel: 'email' })}>✉️ Email</button>
        </div>
      </div>
      <div className="grid2">
        <label className="f">First name<input value={f.first_name} onChange={set('first_name')} autoFocus /></label>
        <label className="f">Last name<input value={f.last_name} onChange={set('last_name')} /></label>
        <label className="f">Phone<input value={f.phone} onChange={set('phone')} placeholder="(214) 555-0100" /></label>
        <label className="f">Email<input type="email" value={f.email} onChange={set('email')} placeholder="name@example.com" /></label>
        <label className="f">Vehicle<input value={f.vehicle_interest} onChange={set('vehicle_interest')} placeholder="2021 Toyota RAV4" /></label>
        <label className="f">Destination ZIP<input value={f.postal_code} onChange={set('postal_code')} /></label>
      </div>
      <label className="f">{f.channel === 'call' ? 'What they said on the call' : 'Their email'}
        <textarea rows={4} value={f.message} onChange={set('message')} placeholder={f.channel === 'call' ? 'Asked if the RAV4 is still available and about financing.' : 'Paste the customer\'s email here.'} /></label>
      {err && <div className="err">{err}</div>}
      <div className="row"><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Add lead'}</button>
        <span className="muted">It's assigned to you, and the AI drafts a first email like it does for web leads.</span></div>
    </form>
  );
}
