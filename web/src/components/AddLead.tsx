import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, get, type Lead } from '../api';

interface Car { id: string; year: number | null; make: string; model: string; trim: string; color: string; stock_number: string; available: boolean }
const OTHER = 'other';
const carName = (c: Car) => [c.year, c.make, c.model, c.trim].filter(Boolean).join(' ');

/** The car as saved on the lead. Cars with the same name also get their color, or stock number when the color is the same too. */
function carLabel(c: Car, cars: Car[]): string {
  const same = cars.filter((x) => x.id !== c.id && carName(x) === carName(c));
  if (!same.length) return carName(c);
  const extra = c.color && !same.some((x) => x.color.toLowerCase() === c.color.toLowerCase()) ? c.color : c.stock_number || c.color;
  return extra ? `${carName(c)} (${extra})` : carName(c);
}

/** Picks one of the project's cars, or "Other" to type one that isn't on the list. Without cars it's a plain text box. */
function VehiclePick({ projectId, value, onChange }: { projectId: string; value: string; onChange: (v: string) => void }) {
  const [cars, setCars] = useState<Car[] | null>(null);
  const [picked, setPicked] = useState('');
  useEffect(() => {
    let live = true;
    setCars(null); setPicked(''); onChange('');
    get<{ cars: Car[] }>(`/api/projects/${projectId}/cars`).then((r) => live && setCars(r.cars.filter(carName)), () => live && setCars([]));
    return () => { live = false; };
  }, [projectId]);

  const typed = <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="2021 Toyota RAV4" aria-label="Vehicle" autoFocus={picked === OTHER} />;
  if (cars && !cars.length) return <label className="f">Vehicle{typed}</label>;
  const options = (list: Car[]) => list.map((c) => <option key={c.id} value={c.id}>{carLabel(c, cars!)}</option>);
  const sold = cars?.filter((c) => !c.available) ?? [];
  const pick = (id: string) => {
    const car = cars?.find((c) => c.id === id);
    setPicked(id);
    onChange(car ? carLabel(car, cars!) : '');
  };
  return (
    <div className="vehicle-pick">
      <label className="f">Vehicle
        <select value={picked} disabled={!cars} onChange={(e) => pick(e.target.value)}>
          <option value="">{cars ? 'Choose a car' : 'Loading cars…'}</option>
          {options(cars?.filter((c) => c.available) ?? [])}
          {sold.length > 0 && <optgroup label="Sold">{options(sold)}</optgroup>}
          <option value={OTHER}>Other (type it in)</option>
        </select></label>
      {picked === OTHER && typed}
    </div>
  );
}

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
        <VehiclePick projectId={projectId} value={f.vehicle_interest} onChange={(v) => setF((x) => ({ ...x, vehicle_interest: v }))} />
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
