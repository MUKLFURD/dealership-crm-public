import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, get } from '../api';
import { useSession } from '../session';

interface LibraryPhoto { id: string; file_name: string }
interface LibraryCar {
  id: string; year: number | null; make: string; model: string; trim: string; price: string | null; mileage: number | null;
  stock_number: string; vin: string; color: string; interior_color: string; engine: string; transmission: string; drivetrain: string;
  location: string; listing_url: string; condition: string; history: string; details: string; warranty: string; notes: string;
  power_steering: boolean; power_brakes: boolean; disc_brakes: boolean; air_conditioning: boolean;
  available: boolean; created_by: string | null; created_at: string;
  photos: LibraryPhoto[]; projects: { project_id: string; project_name: string; car_id: string }[];
}

const libThumb = (id: string) => `/api/library-photos/${id}?size=thumb`;
const libPhoto = (id: string) => `/api/library-photos/${id}`;
const carName = (c: LibraryCar) => [c.year, c.make, c.model, c.trim].filter(Boolean).join(' ') || 'Unnamed car';
const money = (v: string | null) => (v ? `$${Number(v).toLocaleString('en-US')}` : '');

/** Every car ever added to a project, with its details and photos. Pick cars and assign them to a project.
 *  A page of its own for users, a tab in Admin for admins. */
export default function CarLibrary({ inAdmin = false }: { inAdmin?: boolean }) {
  const Title = inAdmin ? 'h2' : 'h1';
  const { user, projects, projectId } = useSession();
  const [search] = useSearchParams();
  const [cars, setCars] = useState<LibraryCar[] | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState(() => (projects.some((p) => p.id === search.get('to')) ? search.get('to')! : projectId ?? ''));
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => get('/api/library/cars').then((r) => setCars(r.cars));
  useEffect(() => { load(); }, []);

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!cars) return [];
    if (!words.length) return cars;
    return cars.filter((c) => {
      const hay = [carName(c), c.stock_number, c.vin, c.color, ...c.projects.map((p) => p.project_name)].join(' ').toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [cars, q]);

  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const targetName = projects.find((p) => p.id === target)?.name ?? '';
  const inTarget = (c: LibraryCar) => c.projects.some((p) => p.project_id === target);

  const assign = async () => {
    if (!target || !picked.size) return;
    setBusy(true); setErr(''); setMsg('');
    try {
      const r = await api('POST', '/api/library/assign', { projectId: target, carIds: [...picked] });
      const n = r.added.length;
      setMsg(`${n} car${n === 1 ? '' : 's'} added to ${targetName}${r.skipped ? ` (${r.skipped} already there)` : ''}.`);
      setPicked(new Set());
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const remove = async (c: LibraryCar) => {
    const where = c.projects.length ? ` It stays in ${c.projects.map((p) => p.project_name).join(', ')}.` : '';
    if (!confirm(`Remove the ${carName(c)} from the library?${where}`)) return;
    try { await api('DELETE', `/api/library/cars/${c.id}`); setPicked((s) => { const n = new Set(s); n.delete(c.id); return n; }); await load(); }
    catch (e) { setErr((e as Error).message); }
  };

  return (
    <>
      <div className="head">
        <Title>Car library</Title>
        <span className="muted">{cars ? `${cars.length} car${cars.length === 1 ? '' : 's'}` : ''}</span>
        <div className="grow" />
        <input className="lib-search" placeholder="Search make, model, stock #, VIN…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="muted" style={{ marginTop: -6 }}>Every car added to a project is saved here with its details and photos. Tick cars and assign them to another project.</div>

      <div className="card lib-bar">
        <span style={{ fontWeight: 600 }}>{picked.size} selected</span>
        <label className="row muted">Assign to
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="" disabled>Pick a project</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <button className="btn primary" disabled={!picked.size || !target || busy} onClick={assign}>{busy ? 'Adding…' : 'Assign'}</button>
        {picked.size > 0 && <button className="btn small" onClick={() => setPicked(new Set())}>Clear</button>}
        <div className="grow" />
        {msg && <span className="ok">{msg} {target && <Link to={`/projects/${target}?tab=cars`}>Open its cars</Link>}</span>}
        {err && <span className="err">{err}</span>}
      </div>

      {cars && cars.length === 0 && <div className="empty">No cars yet. Cars you add in a project's Cars tab show up here.</div>}
      {cars && cars.length > 0 && shown.length === 0 && <div className="empty">No cars match “{q}”.</div>}

      <div className="lib-grid">
        {shown.map((c) => {
          const on = picked.has(c.id);
          const already = !!target && inTarget(c);
          return (
            <div key={c.id} className={`card lib-car${on ? ' on' : ''}`}>
              <div className="lib-cover" onClick={() => toggle(c.id)}>
                {c.photos[0] ? <img src={libThumb(c.photos[0].id)} alt={carName(c)} loading="lazy" /> : <div className="lib-nophoto">No photos</div>}
                <input type="checkbox" className="lib-check" checked={on} onChange={() => toggle(c.id)} onClick={(e) => e.stopPropagation()} aria-label={`Select ${carName(c)}`} />
                {c.photos.length > 1 && <span className="lib-count">{c.photos.length} photos</span>}
              </div>
              <div style={{ fontWeight: 600 }}>{carName(c)}</div>
              <div className="muted">{[money(c.price), c.mileage != null ? `${c.mileage.toLocaleString('en-US')} mi` : '', c.color].filter(Boolean).join(' · ') || '\u00a0'}</div>
              <div className="muted">{[c.stock_number && `Stock ${c.stock_number}`, c.vin && `VIN ${c.vin}`].filter(Boolean).join(' · ') || '\u00a0'}</div>
              <div className="lib-projects">
                {c.projects.length ? c.projects.map((p) => <Link key={p.car_id} className="lib-chip" to={`/projects/${p.project_id}?tab=cars`}>{p.project_name}</Link>)
                  : <span className="muted">Not in any project</span>}
                {already && <span className="muted">· already in {targetName}</span>}
              </div>
              <div className="row" style={{ marginTop: 'auto' }}>
                <button className="btn small" onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? 'Hide details' : 'Details'}</button>
                {(user.role === 'admin' || c.created_by === user.id) && <button className="btn small danger" onClick={() => remove(c)}>Remove</button>}
              </div>
              {open === c.id && <Details car={c} />}
            </div>
          );
        })}
      </div>
    </>
  );
}

function Details({ car: c }: { car: LibraryCar }) {
  const rows: [string, string][] = ([
    ['Interior', c.interior_color], ['Engine', c.engine], ['Transmission', c.transmission], ['Drivetrain', c.drivetrain],
    ['Location', c.location], ['Condition', c.condition], ['History', c.history], ['Details', c.details], ['Warranty', c.warranty],
    ['Equipment', ([['power_steering', 'Power steering'], ['power_brakes', 'Power brakes'], ['disc_brakes', 'Disc brakes'], ['air_conditioning', 'A/C']] as const)
      .filter(([k]) => c[k]).map(([, label]) => label).join(', ')],
    ['Notes', c.notes],
  ] as [string, string][]).filter(([, v]) => v && v.trim());
  return (
    <div className="lib-details">
      {c.photos.length > 0 && (
        <div className="photos">
          {c.photos.map((p) => (
            <div key={p.id} className="photo"><a href={libPhoto(p.id)} target="_blank" rel="noreferrer"><img src={libThumb(p.id)} alt={p.file_name} loading="lazy" /></a></div>
          ))}
        </div>
      )}
      {rows.map(([k, v]) => <div key={k}><span className="muted">{k}: </span>{v}</div>)}
      {c.listing_url && <div><a href={c.listing_url} target="_blank" rel="noreferrer">Listing</a></div>}
      {!rows.length && !c.listing_url && !c.photos.length && <div className="muted">No more details.</div>}
    </div>
  );
}
