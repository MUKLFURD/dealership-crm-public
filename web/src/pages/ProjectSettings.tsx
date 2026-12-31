import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, get, projectInfoChanged, type Member, type User } from '../api';
import { airportLabel, type Airport } from '../components/ProjectBar';
import { useSession } from '../session';
import { tabInView } from '../lib/smallScreen';
import TemplateEditor from '../components/TemplateEditor';
import VariableHelp from '../components/VariableHelp';
import CarPhotos, { type Photo } from '../components/CarPhotos';
import PhoneSettings from '../phone/PhoneSettings';

type Tab = 'guide' | 'templates' | 'policies' | 'signature' | 'cars' | 'mailbox' | 'phone' | 'general';
const TABS: [Tab, string][] = [['guide', 'AI instructions'], ['templates', 'Templates'], ['policies', 'Policies'], ['signature', 'Signature'], ['cars', 'Cars'], ['mailbox', 'Mailbox'], ['phone', 'Phone'], ['general', 'General']];

export default function ProjectSettings() {
  const { id } = useParams() as { id: string };
  const { projectId, setProjectId } = useSession();
  useEffect(() => { if (id !== projectId) setProjectId(id); }, [id]);
  const [project, setProject] = useState<any>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [search] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => (TABS.some(([t]) => t === search.get('tab')) ? search.get('tab') as Tab : 'guide'));
  const load = () => get(`/api/projects/${id}`).then((r) => { setProject(r.project); setMembers(r.members); });
  useEffect(() => { load(); }, [id]);
  if (!project || project.id !== id) return null;
  return (
    // key: every tab starts fresh when you switch to another project
    <div key={id} style={{ display: 'contents' }}>
      <div className="head"><h1>{project.name}</h1><span className="muted">{project.dealership}</span></div>
      <div className="tabs">{TABS.map(([t, l]) => <button key={t} ref={tab === t ? tabInView : undefined} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{l}</button>)}</div>
      {tab === 'guide' && <GuideTab id={id} />}
      {tab === 'templates' && <TemplateEditor listUrl={`/api/projects/${id}/templates`} restoreUrl={`/api/projects/${id}/templates/restore-defaults`}
        help="Starts with the default templates. Edit or delete them here; it only changes this project. Defaults you haven't edited update when the admin changes them." />}
      {tab === 'policies' && <PoliciesTab id={id} />}
      {tab === 'signature' && <SignatureTab id={id} />}
      {tab === 'cars' && <CarsTab id={id} />}
      {tab === 'mailbox' && <MailboxTab id={id} />}
      {tab === 'phone' && <PhoneSettings id={id} />}
      {tab === 'general' && <GeneralTab project={project} members={members} reload={load} />}
    </div>
  );
}

function Saved({ msg, err }: { msg: string; err: string }) {
  return err ? <span className="err">{err}</span> : msg ? <span className="ok">{msg}</span> : null;
}

function GuideTab({ id }: { id: string }) {
  const { user } = useSession();
  const [g, setG] = useState<{ guide: string; auto_first_draft: boolean; auto_reply_draft: boolean; auto_followup_draft: boolean } | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { get(`/api/projects/${id}/ai-guide`).then((r) => setG(r.guide)); }, [id]);
  if (!g) return null;
  const save = async () => {
    setMsg(''); setErr('');
    try { await api('PUT', `/api/projects/${id}/ai-guide`, g); setMsg('Saved'); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <>
    {user.role === 'admin' && <GlobalInstructions />}
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div><h2 style={{ margin: 0 }}>AI email guide for this project</h2>
        <div className="muted">Everything the AI should know when it writes for this project: tone, hours, offers you are allowed to mention, what to always or never say, how to push for an appointment. Put the phone number and hours here; the AI uses them wherever the instructions or templates ask.</div></div>
      <VariableHelp />
      <textarea rows={16} value={g.guide} onChange={(e) => setG({ ...g, guide: e.target.value })}
        placeholder={'Example:\n- Friendly and short, no pressure.\n- We are open Mon-Sat 9am-7pm, closed Sunday.\n- Always offer a test drive and ask for a day and time.\n- Never quote a monthly payment; say finance will go over options.\n- Sign off with the salesperson\'s first name only.'} />
      <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={g.auto_first_draft} onChange={(e) => setG({ ...g, auto_first_draft: e.target.checked })} /> Write a first-email draft for every new lead</label>
      <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={g.auto_reply_draft} onChange={(e) => setG({ ...g, auto_reply_draft: e.target.checked })} /> Write a reply draft when a customer emails back</label>
      <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={g.auto_followup_draft} onChange={(e) => setG({ ...g, auto_followup_draft: e.target.checked })} /> Write a follow-up email for leads without a phone number, 2 days after our last email (up to 3)</label>
      <div className="muted">Drafts are never sent by themselves. Someone always reviews and clicks Send.</div>
      <div className="row"><button className="btn primary" onClick={save}>Save guide</button><Saved msg={msg} err={err} /></div>
    </div>
    </>
  );
}

function GlobalInstructions() {
  const [text, setText] = useState<string | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { get('/api/ai/global-instructions').then((r) => setText(r.instructions)); }, []);
  if (text === null) return null;
  const save = async () => {
    setMsg(''); setErr('');
    try { await api('PUT', '/api/ai/global-instructions', { instructions: text }); setMsg('Saved for all projects'); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div><h2 style={{ margin: 0 }}>Instructions for all projects</h2>
        <div className="muted">The AI follows these in every project of this workspace, and they win if this project's guide says something different. Use [variables] for anything that changes per project or lead, like [dealership name] or [customer first name]. They fill in by themselves.</div>
        <div className="muted">How the AI sells comes from the <Link to="/admin/sales">sales library</Link>.</div></div>
      <VariableHelp />
      <textarea rows={10} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={'Example:\n- Invite [customer first name] to visit [dealership name] at [dealership street address], [dealership city].\n- Mention the [year] [car] and its price, [price].\n- Always give our phone number, [dealership phone].'} />
      <div className="row"><button className="btn primary" onClick={save}>Save for all projects</button><Saved msg={msg} err={err} /></div>
    </div>
  );
}

interface SigOption { style: string; label: string; html: string; lines: string; default_lines: string; edited: boolean }

function SignatureTab({ id }: { id: string }) {
  const [d, setD] = useState<{ style: string; body: string; html_body: string; custom_format: 'text' | 'html'; options: SigOption[]; custom_html: string } | null>(null);
  const [style, setStyle] = useState('simple');
  const [body, setBody] = useState('');
  const [htmlBody, setHtmlBody] = useState('');
  const [format, setFormat] = useState<'text' | 'html'>('text');
  const [customPreview, setCustomPreview] = useState('');
  const [lines, setLines] = useState<Record<string, string>>({});
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const apply = (r: any) => {
    setD(r); setStyle(r.style); setBody(r.body); setHtmlBody(r.html_body ?? ''); setFormat(r.custom_format ?? 'text');
    setCustomPreview(r.custom_html); setEditing(null);
    setLines(Object.fromEntries(r.options.map((o: SigOption) => [o.style, o.lines])));
    setPreviews(Object.fromEntries(r.options.map((o: SigOption) => [o.style, o.html])));
  };
  useEffect(() => { get(`/api/projects/${id}/signature`).then(apply); }, [id]);
  // live preview of the one being edited
  useEffect(() => {
    if (!editing) return;
    const t = setTimeout(() => {
      api('POST', `/api/projects/${id}/signature/preview`, { style: editing, lines: lines[editing] ?? '' })
        .then((r) => setPreviews((p) => ({ ...p, [editing]: r.html }))).catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [editing, lines, id]);
  // live preview of the custom one, as text lines or HTML
  useEffect(() => {
    if (!d) return;
    const t = setTimeout(() => {
      api('POST', `/api/projects/${id}/signature/preview`, { style: 'custom', format, lines: format === 'html' ? htmlBody : body })
        .then((r) => setCustomPreview(r.html)).catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [d, format, body, htmlBody, id]);
  if (!d) return null;
  const changed = d.options.filter((o) => (lines[o.style] ?? '') !== o.lines);
  const customChanged = body !== d.body || htmlBody !== (d.html_body ?? '') || format !== (d.custom_format ?? 'text');
  const save = async () => {
    setMsg(''); setErr('');
    const edits = Object.fromEntries(changed.map((o) => [o.style, lines[o.style] ?? '']));
    try { apply(await api('PUT', `/api/projects/${id}/signature`, { style, body, edits, html_body: htmlBody, custom_format: format })); setMsg('Saved'); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div><h2 style={{ margin: 0 }}>Signature</h2>
        <div className="muted">Added under every email sent from this project. The ready-made ones use only this project's details: dealership, phone,
          website, address and disclaimer (General tab), and the sender name and email from the Mailbox tab. The sender's title is added if set in Admin → Members.
          Click Edit on any of them to change its lines; a line whose [variables] are all empty is left out.</div></div>
      <div className="sig-grid">
        {d.options.map((o) => {
          const isEditing = editing === o.style;
          const isEdited = (lines[o.style] ?? '').trim() !== o.default_lines.trim();
          return (
            <div key={o.style} className={`sig-option${style === o.style ? ' on' : ''}`}>
              <div className="row">
                <label className="row" style={{ cursor: 'pointer' }}><input type="radio" name="sig" style={{ height: 'auto' }} checked={style === o.style} onChange={() => setStyle(o.style)} /> <b>{o.label}</b></label>
                {isEdited && <span className="muted" style={{ fontSize: 12 }}>edited</span>}
                <div className="grow" />
                <button type="button" className="btn small" onClick={() => { setEditing(isEditing ? null : o.style); setStyle(o.style); }}>{isEditing ? 'Done' : 'Edit'}</button>
              </div>
              <div className="sig-preview" dangerouslySetInnerHTML={{ __html: previews[o.style] ?? o.html }} />
              {isEditing && (
                <>
                  <textarea rows={8} value={lines[o.style] ?? ''} onChange={(e) => setLines({ ...lines, [o.style]: e.target.value })} style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }} />
                  <div className="row muted" style={{ fontSize: 12 }}>One line each. Use [variables]; "---" draws a divider.
                    <div className="grow" />{isEdited && <button type="button" className="btn small" onClick={() => setLines({ ...lines, [o.style]: o.default_lines })}>Reset to default</button>}</div>
                </>
              )}
            </div>
          );
        })}
        <div className={`sig-option${style === 'custom' ? ' on' : ''}`}>
          <div className="row">
            <label className="row" style={{ cursor: 'pointer' }}><input type="radio" name="sig" style={{ height: 'auto' }} checked={style === 'custom'} onChange={() => setStyle('custom')} /> <b>Write my own</b></label>
            <div className="grow" />
            <div className="sig-format" role="group" aria-label="Signature format">
              {(['text', 'html'] as const).map((f) => (
                <button key={f} type="button" className={`btn small${format === f ? ' on' : ''}`} aria-pressed={format === f}
                  onClick={() => { setFormat(f); setStyle('custom'); }}>{f === 'text' ? 'Text' : 'HTML'}</button>
              ))}
            </div>
          </div>
          {(style === 'custom' || (format === 'html' ? htmlBody : body).trim()) && customPreview
            && <div className="sig-preview" dangerouslySetInnerHTML={{ __html: customPreview }} />}
          {format === 'text'
            ? <textarea rows={5} value={body} onChange={(e) => { setBody(e.target.value); setStyle('custom'); }}
                placeholder={'[salesperson name], [salesperson title]\n[dealership name]\n[dealership phone]'} />
            : <>
                <textarea rows={10} value={htmlBody} onChange={(e) => { setHtmlBody(e.target.value); setStyle('custom'); }} spellCheck={false}
                  style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}
                  placeholder={'<table cellpadding="0" cellspacing="0">\n  <tr>\n    <td style="padding-right:12px"><img src="https://yoursite.com/logo.png" width="80" alt="[dealership name]"></td>\n    <td>\n      <b>[salesperson name]</b><br>\n      [dealership name]<br>\n      <a href="tel:[dealership phone]">[dealership phone]</a> · <a href="[dealership website]">[dealership website]</a>\n    </td>\n  </tr>\n</table>'} />
                <div className="muted" style={{ fontSize: 12 }}>Paste or write HTML; [variables] work here too. Tables, links, images (https links) and inline
                  styles are kept. Scripts, forms, iframes and anything that could run code are removed before sending, as the preview shows.
                  The plain-text part of the email is made from it.</div>
              </>}
        </div>
      </div>
      {(editing || (style === 'custom' && format === 'html')) && <VariableHelp />}
      <div className="row"><button className="btn primary" onClick={save}>Save signature</button><Saved msg={msg} err={err} />
        {(changed.length > 0 || customChanged) && <span className="muted">Unsaved changes</span>}</div>
    </div>
  );
}

const POLICIES: [string, string, string][] = [
  ['shipping', 'Shipping policy', 'Do you ship? Where, how much, how long?'],
  ['trade_in', 'Trade-in policy', 'Do you take trade-ins? Any rules?'],
  ['financing_options', 'Financing options', 'Banks, credit unions, in-house...'],
  ['outside_financing', 'Outside financing policy', 'Can customers bring their own lender?'],
  ['in_house_financing', 'In-house financing policy', 'Buy here pay here terms, if any'],
  ['min_down_payment', 'Minimum down payment', 'e.g. $1,000 or 10%'],
  ['term_options', 'Financing term options', 'e.g. 36, 48, 60, 72 months'],
  ['apr', 'Financing APR', 'e.g. from 4.9% with approved credit'],
  ['financing_conditions', 'Financing conditions', 'Credit check, proof of income...'],
  ['additional', 'Additional business policies', 'Returns, holds, deposits, documentation fees...'],
];

function PoliciesTab({ id }: { id: string }) {
  const [p, setP] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { get(`/api/projects/${id}/policies`).then((r) => setP(r.policies)); }, [id]);
  if (!p) return null;
  const save = async () => {
    setMsg(''); setErr('');
    try { setP((await api('PUT', `/api/projects/${id}/policies`, p)).policies); setMsg('Saved'); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div><h2 style={{ margin: 0 }}>Policies</h2>
        <div className="muted">Only confirmed facts. These fill the policy and financing [variables], and the AI may quote them. Leave a box empty if it doesn't apply: the AI then leaves that part out.</div></div>
      <div className="grid2">
        {POLICIES.map(([k, label, ph]) => (
          <label key={k} className="f">{label}<textarea rows={2} value={p[k] ?? ''} placeholder={ph} onChange={(e) => setP({ ...p, [k]: e.target.value })} /></label>
        ))}
      </div>
      <div className="row"><button className="btn primary" onClick={save}>Save policies</button><Saved msg={msg} err={err} /></div>
    </div>
  );
}

interface Car { id: string; year: number | null; make: string; model: string; trim: string; price: string | null; mileage: number | null; stock_number: string; vin: string; color: string; notes: string; available: boolean;
  listing_url: string; interior_color: string; engine: string; transmission: string; drivetrain: string; location: string;
  condition: string; history: string; details: string; warranty: string;
  power_steering: boolean; power_brakes: boolean; disc_brakes: boolean; air_conditioning: boolean }
const EQUIPMENT = [['power_steering', 'Power steering'], ['power_brakes', 'Power brakes'], ['disc_brakes', 'Disc brakes'], ['air_conditioning', 'A/C']] as const;
const emptyCar = { year: '', make: '', model: '', trim: '', price: '', mileage: '', stock_number: '', vin: '', color: '', notes: '', available: true,
  listing_url: '', interior_color: '', engine: '', transmission: '', drivetrain: '', location: '', condition: '', history: '', details: '', warranty: '',
  power_steering: false, power_brakes: false, disc_brakes: false, air_conditioning: false };
const CAR_TEXT = ['vin', 'listing_url', 'interior_color', 'engine', 'transmission', 'drivetrain', 'location', 'condition', 'history', 'details', 'warranty'] as const;

function CarsTab({ id }: { id: string }) {
  const [cars, setCars] = useState<Car[]>([]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [form, setForm] = useState<(typeof emptyCar & { id?: string }) | null>(null);
  const [err, setErr] = useState('');
  const loadPhotos = () => get(`/api/projects/${id}/car-photos`).then((r) => setPhotos(r.photos));
  const load = () => Promise.all([get(`/api/projects/${id}/cars`).then((r) => setCars(r.cars)), loadPhotos()]);
  useEffect(() => { load(); }, [id]);
  const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(/[,$]/g, '')));
  const save = async () => {
    if (!form) return;
    setErr('');
    const body = { year: num(String(form.year)), make: form.make, model: form.model, trim: form.trim, price: num(String(form.price)),
      mileage: num(String(form.mileage)), stock_number: form.stock_number, color: form.color, notes: form.notes, available: form.available,
      ...Object.fromEntries(CAR_TEXT.map((k) => [k, form[k]])), ...Object.fromEntries(EQUIPMENT.map(([k]) => [k, form[k]])) };
    try {
      if (form.id) await api('PATCH', `/api/cars/${form.id}`, body); else await api('POST', `/api/projects/${id}/cars`, body);
      setForm(null); await load();
    } catch (e) { setErr((e as Error).message); }
  };
  const edit = (c: Car) => setForm({ id: c.id, year: c.year?.toString() ?? '', make: c.make, model: c.model, trim: c.trim, price: c.price ?? '',
    mileage: c.mileage?.toString() ?? '', stock_number: c.stock_number, color: c.color, notes: c.notes, available: c.available,
    ...Object.fromEntries(CAR_TEXT.map((k) => [k, c[k] ?? ''])) as Record<(typeof CAR_TEXT)[number], string>,
    ...Object.fromEntries(EQUIPMENT.map(([k]) => [k, !!c[k]])) as Record<(typeof EQUIPMENT)[number][0], boolean> });
  const field = (k: keyof typeof emptyCar, label: string) => (
    <label className="f">{label}<input value={String(form![k])} onChange={(e) => setForm({ ...form!, [k]: e.target.value })} /></label>
  );
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div><h2 style={{ margin: 0 }}>Cars</h2><div className="muted">The AI only mentions cars marked available, with the prices you enter here. Photos are attached to the first email when a lead asks about that car. Every car is also saved in the car library.</div></div>
        <div className="row"><Link className="btn" style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }} to={`/library?to=${id}`}>Add from library</Link>
          <button className="btn" onClick={() => setForm({ ...emptyCar })}>Add car</button></div>
      </div>
      {form && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: '14px 0', padding: 14, background: '#f9fafb', borderRadius: 10 }}>
          <div className="grid2">{field('year', 'Year')}{field('make', 'Make')}{field('model', 'Model')}{field('trim', 'Trim')}
            {field('price', 'Price ($)')}{field('mileage', 'Mileage')}{field('stock_number', 'Stock #')}{field('vin', 'VIN')}
            {field('color', 'Exterior color')}{field('interior_color', 'Interior color')}{field('engine', 'Engine')}{field('transmission', 'Transmission')}
            {field('drivetrain', 'Drivetrain')}{field('location', 'Vehicle location')}</div>
          {field('listing_url', 'Listing URL')}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: '#374151' }}>Equipment
            <div className="row" style={{ gap: 18, flexWrap: 'wrap' }}>
              {EQUIPMENT.map(([k, label]) => (
                <label key={k} className="row" style={{ gap: 6, fontWeight: 400 }}><input type="checkbox" style={{ height: 'auto' }} checked={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.checked })} /> {label}</label>
              ))}
            </div>
          </div>
          <div className="grid2">
            {(['condition', 'history', 'details', 'warranty'] as const).map((k) => (
              <label key={k} className="f">{{ condition: 'Verified condition', history: 'Verified vehicle history', details: 'Verified vehicle details', warranty: 'Confirmed warranty information' }[k]}
                <textarea rows={2} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></label>
            ))}
          </div>
          <label className="f">Notes for the AI<textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="One owner, new tires, clean history" /></label>
          <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={form.available} onChange={(e) => setForm({ ...form, available: e.target.checked })} /> Available</label>
          {err && <div className="err">{err}</div>}
          <div className="row"><button className="btn primary" onClick={save}>Save car</button><button className="btn" onClick={() => setForm(null)}>Cancel</button></div>
        </div>
      )}
      <table className="stack" style={{ marginTop: 8 }}>
        <thead><tr><th>Car</th><th>Price</th><th>Miles</th><th>Stock</th><th>Status</th><th /></tr></thead>
        <tbody>
          {cars.map((c) => [
            <tr key={c.id}>
              <td style={{ fontWeight: 600 }}>{[c.year, c.make, c.model, c.trim].filter(Boolean).join(' ')}</td>
              <td data-label="Price">{c.price ? `$${Number(c.price).toLocaleString('en-US')}` : '-'}</td>
              <td data-label="Miles">{c.mileage?.toLocaleString('en-US') ?? '-'}</td><td data-label="Stock">{c.stock_number || '-'}</td>
              <td data-label="Status">{c.available ? <span className="pill s-sold">Available</span> : <span className="pill s-lost">Sold</span>}</td>
              <td style={{ whiteSpace: 'nowrap' }}><button className="btn small" onClick={() => edit(c)}>Edit</button>{' '}
                <button className="btn small danger" onClick={async () => { if (confirm('Delete this car and its photos from this project? It stays in the car library.')) { await api('DELETE', `/api/cars/${c.id}`); load(); } }}>Delete</button></td>
            </tr>,
            <tr key={c.id + '-p'}><td colSpan={6} style={{ paddingTop: 0 }}>
              <CarPhotos carId={c.id} photos={photos.filter((p) => p.car_id === c.id)} onChange={loadPhotos} />
            </td></tr>,
          ])}
          {cars.length === 0 && <tr><td colSpan={6} className="muted">No cars yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

const emptyBox = { from_name: '', email: '', smtp_host: '', smtp_port: 587, smtp_secure: false, smtp_user: '', smtp_pass: '',
  imap_host: '', imap_port: 993, imap_secure: true, imap_user: '', imap_pass: '', enabled: true };

function MailboxTab({ id }: { id: string }) {
  const [m, setM] = useState<typeof emptyBox | null>(null);
  const [info, setInfo] = useState<any>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const load = () => get(`/api/projects/${id}/mailbox`).then((r) => {
    setInfo(r.mailbox);
    setM(r.mailbox ? { ...emptyBox, ...r.mailbox, smtp_pass: '', imap_pass: '' } : { ...emptyBox });
  });
  useEffect(() => { load(); }, [id]);
  if (!m) return null;
  const save = async () => {
    setMsg(''); setErr('');
    try {
      await api('PUT', `/api/projects/${id}/mailbox`, { ...m, smtp_port: Number(m.smtp_port), imap_port: Number(m.imap_port),
        smtp_pass: m.smtp_pass || undefined, imap_pass: m.imap_pass || undefined });
      setMsg('Saved'); projectInfoChanged(); await load();
    } catch (e) { setErr((e as Error).message); }
  };
  const test = async () => {
    setMsg('Testing…'); setErr('');
    try {
      const r = await api('POST', `/api/projects/${id}/mailbox/test`);
      if (r.smtp === 'ok' && r.imap === 'ok') setMsg('Both logins work');
      else { setMsg(''); setErr(`Sending: ${r.smtp}. Receiving: ${r.imap}.`); }
    } catch (e) { setMsg(''); setErr((e as Error).message); }
  };
  const inp = (k: keyof typeof emptyBox, label: string, type = 'text', ph = '') => (
    <label className="f">{label}<input type={type} placeholder={ph} value={String(m[k])} onChange={(e) => setM({ ...m, [k]: e.target.value })} /></label>
  );
  const chk = (k: 'smtp_secure' | 'imap_secure' | 'enabled', label: string) => (
    <label className="row muted"><input type="checkbox" style={{ height: 'auto' }} checked={m[k]} onChange={(e) => setM({ ...m, [k]: e.target.checked })} /> {label}</label>
  );
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div><h2 style={{ margin: 0 }}>Project mailbox</h2><div className="muted">Emails to leads are sent from this address, and replies to it show up on the lead.</div></div>
      {info?.last_error && <div className="err">Last check failed: {info.last_error}</div>}
      {info?.last_checked_at && !info.last_error && <div className="muted">Last checked {new Date(info.last_checked_at).toLocaleString()}</div>}
      <div className="grid2">{inp('from_name', 'Sender name', 'text', 'Main St Motors')}{inp('email', 'Email address', 'email', 'sales@dealer.com')}</div>
      <strong style={{ fontSize: 14 }}>Sending (SMTP)</strong>
      <div className="grid2">{inp('smtp_host', 'Server', 'text', 'smtp.yourhost.com')}{inp('smtp_port', 'Port')}{inp('smtp_user', 'Username')}
        {inp('smtp_pass', info?.has_smtp_pass ? 'Password (saved, leave blank to keep)' : 'Password', 'password')}</div>
      {chk('smtp_secure', 'Use SSL (usually on for port 465, off for 587)')}
      <strong style={{ fontSize: 14 }}>Receiving (IMAP)</strong>
      <div className="grid2">{inp('imap_host', 'Server', 'text', 'imap.yourhost.com')}{inp('imap_port', 'Port')}{inp('imap_user', 'Username')}
        {inp('imap_pass', info?.has_imap_pass ? 'Password (saved, leave blank to keep)' : 'Password', 'password')}</div>
      {chk('imap_secure', 'Use SSL')}
      {chk('enabled', 'Mailbox on')}
      <div className="row">
        <button className="btn primary" onClick={save}>Save mailbox</button>
        {info && <button className="btn" onClick={test}>Test logins</button>}
        {info && <button className="btn" onClick={async () => { const r = await api('POST', `/api/projects/${id}/mailbox/check`); setMsg(`Checked: ${r.received} new`); load(); }}>Check for replies now</button>}
        <Saved msg={msg} err={err} />
      </div>
    </div>
  );
}

const PROJECT_FIELDS: [string, string][] = [['name', 'Project name'], ['dealership', 'Dealership name'], ['phone', 'Dealership phone'], ['website', 'Website'],
  ['street', 'Street address'], ['city', 'City'], ['region', 'State or region'], ['postal_code', 'Postal code'], ['country', 'Country'], ['ceo_name', 'CEO name'], ['airport', 'Closest airport'], ['disclaimer', 'Email disclaimer']];

function GeneralTab({ project, members, reload }: { project: any; members: Member[]; reload: () => void }) {
  const { user, reload: reloadSession } = useSession();
  const nav = useNavigate();
  const [p, setP] = useState(Object.fromEntries(PROJECT_FIELDS.map(([k]) => [k, project[k] ?? ''])) as Record<string, string>);
  const [users, setUsers] = useState<User[]>([]);
  const [add, setAdd] = useState('');
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const admin = user.role === 'admin';
  const [closest, setClosest] = useState<Airport | null>(null);
  useEffect(() => { get(`/api/projects/${project.id}/closest-airport`).then((r) => setClosest(r.airport)).catch(() => {}); }, [project.id, project.address]);
  useEffect(() => { if (admin) get('/api/users').then((r) => setUsers(r.users)); }, [admin]);
  const save = async () => {
    setMsg(''); setErr('');
    try { await api('PATCH', `/api/projects/${project.id}`, p); setMsg('Saved'); projectInfoChanged(); reload(); reloadSession(); } catch (e) { setErr((e as Error).message); }
  };
  const del = async () => {
    if (!confirm(`Delete project "${project.name}" with all its leads, emails and settings? This cannot be undone.`)) return;
    await api('DELETE', `/api/projects/${project.id}`); await reloadSession(); nav('/projects');
  };
  return (
    <>
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 style={{ margin: 0 }}>Project details</h2>
        <div className="grid2">
          {PROJECT_FIELDS.filter(([k]) => k !== 'disclaimer').map(([k, label]) => (
            <label key={k} className="f">{label}<input value={p[k]} placeholder={k !== 'airport' ? undefined : closest ? airportLabel(closest) : 'Found from the address when empty'}
              onChange={(e) => setP({ ...p, [k]: e.target.value })} /></label>
          ))}
        </div>
        <label className="f">Email disclaimer<textarea rows={2} value={p.disclaimer} placeholder="Shown in small print under the signature, e.g. Prices exclude tax, title and fees."
          onChange={(e) => setP({ ...p, disclaimer: e.target.value })} /></label>
        <div className="row"><button className="btn primary" onClick={save}>Save</button><Saved msg={msg} err={err} /></div>
      </div>
      <div className="card">
        <h2>Lead intake link</h2>
        <div className="muted" style={{ marginBottom: 8 }}>Point your website form or lead provider at this address (POST, JSON or form fields). Keep it private.</div>
        <div className="row"><input readOnly value={project.intake_url} style={{ flex: 1 }} onFocus={(e) => e.target.select()} />
          <button className="btn" onClick={() => navigator.clipboard.writeText(project.intake_url)}>Copy</button></div>
      </div>
      <div className="card">
        <h2>Team</h2>
        {members.map((m) => (
          <div key={m.id} className="list-item">
            <div className="avatar">{m.name[0]?.toUpperCase()}</div>
            <div style={{ flex: 1 }}><div style={{ fontWeight: 600 }}>{m.name}{m.ai && <span className="ai-tag">AI</span>}</div><div className="muted">{m.ai ? 'Answers phone calls' : m.email}</div></div>
            {admin && <button className="btn small danger" onClick={async () => { await api('DELETE', `/api/projects/${project.id}/members/${m.id}`); reload(); }}>Remove</button>}
          </div>
        ))}
        {admin && (
          <div className="row" style={{ marginTop: 12 }}>
            <select value={add} onChange={(e) => setAdd(e.target.value)}>
              <option value="">Add a member…</option>
              {users.filter((u) => !members.some((m) => m.id === u.id)).map((u) => <option key={u.id} value={u.id}>{u.name}{u.ai ? ' (AI phone agent)' : ''}</option>)}
            </select>
            <button className="btn" disabled={!add} onClick={async () => { await api('PUT', `/api/projects/${project.id}/members/${add}`, {}); setAdd(''); reload(); }}>Add</button>
          </div>
        )}
      </div>
      {admin && <div className="card"><h2>Delete project</h2><button className="btn danger" onClick={del}>Delete this project</button></div>}
    </>
  );
}
