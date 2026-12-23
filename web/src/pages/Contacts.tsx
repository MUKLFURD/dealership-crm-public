import { useCallback, useEffect, useState } from 'react';
import { api, formatPhone, get } from '../api';
import { useSession } from '../session';
import CopyText from '../components/CopyText';

/** A saved contact: only how to reach the person, plus one comment that stays with them. */
export interface Contact {
  id: string; project_id: string; first_name: string; last_name: string; email: string | null; phone: string | null;
  comment: string; created_at: string; updated_at: string;
}

type Fields = { first_name: string; last_name: string; email: string; phone: string };
const blank: Fields = { first_name: '', last_name: '', email: '', phone: '' };
const nameOf = (c: Pick<Contact, 'first_name' | 'last_name'>) => [c.first_name, c.last_name].filter(Boolean).join(' ') || 'No name';

function ContactForm({ initial, onSave, onCancel, saveLabel }: { initial: Fields; onSave: (f: Fields) => Promise<void>; onCancel: () => void; saveLabel: string }) {
  const [f, setF] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true); setErr('');
    try { await onSave(f); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="row">
        <label className="f" style={{ flex: 1 }}>First name<input autoFocus value={f.first_name} onChange={set('first_name')} /></label>
        <label className="f" style={{ flex: 1 }}>Last name<input value={f.last_name} onChange={set('last_name')} /></label>
      </div>
      <label className="f">Email<input type="email" value={f.email} onChange={set('email')} /></label>
      <label className="f">Phone<input placeholder="(123) 456-7890" value={f.phone} onChange={set('phone')} /></label>
      {err && <div className="err">{err}</div>}
      <div className="row">
        <button className="btn primary" disabled={busy} onClick={save}>{saveLabel}</button>
        <button className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** The comment on a card. Saves when you click away from it. */
function Comment({ contact, onSaved }: { contact: Contact; onSaved: (c: Contact) => void }) {
  const [text, setText] = useState(contact.comment);
  const [state, setState] = useState<'' | 'saving' | 'saved' | string>('');
  useEffect(() => { setText(contact.comment); }, [contact.comment]);
  const save = async () => {
    if (text === contact.comment) return;
    setState('saving');
    try {
      const r = await api<{ contact: Contact }>('PATCH', `/api/contacts/${contact.id}`, { comment: text });
      onSaved(r.contact); setState('saved'); setTimeout(() => setState(''), 1500);
    } catch (e) { setState((e as Error).message); }
  };
  return (
    <label className="f" style={{ marginTop: 12 }}>
      <span className="row" style={{ justifyContent: 'space-between' }}>Comment
        {state === 'saving' ? <span className="muted">Saving…</span> : state === 'saved' ? <span className="ok">Saved</span> : state ? <span className="err">{state}</span> : null}
      </span>
      <textarea rows={3} placeholder="Add a comment about this contact" value={text} onChange={(e) => setText(e.target.value)} onBlur={save} />
    </label>
  );
}

function ContactCard({ contact, onChanged, onRemoved }: { contact: Contact; onChanged: (c: Contact) => void; onRemoved: () => void }) {
  const [editing, setEditing] = useState(false);
  const remove = async () => {
    if (!window.confirm(`Delete ${nameOf(contact)} from contacts?`)) return;
    await api('DELETE', `/api/contacts/${contact.id}`);
    onRemoved();
  };
  return (
    <div className="card contact-card">
      {editing ? (
        <ContactForm saveLabel="Save"
          initial={{ first_name: contact.first_name, last_name: contact.last_name, email: contact.email ?? '', phone: formatPhone(contact.phone) }}
          onCancel={() => setEditing(false)}
          onSave={async (f) => {
            const r = await api<{ contact: Contact }>('PATCH', `/api/contacts/${contact.id}`, { ...f, email: f.email || null, phone: f.phone || null });
            onChanged(r.contact); setEditing(false);
          }} />
      ) : (
        <>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap', marginBottom: 10 }}>
            <h2 style={{ margin: 0, overflowWrap: 'anywhere' }}>{nameOf(contact)}</h2>
            <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
              <button className="btn small" onClick={() => setEditing(true)}>Edit</button>
              <button className="btn small danger" onClick={remove}>Delete</button>
            </div>
          </div>
          <div className="ckv">
            <span className="k">Email</span><span className="v"><CopyText className="t" text={contact.email ?? ''}>{contact.email || '-'}</CopyText></span>
            <span className="k">Phone</span><span className="v"><CopyText className="t" text={formatPhone(contact.phone)}>{formatPhone(contact.phone) || '-'}</CopyText></span>
          </div>
        </>
      )}
      <Comment contact={contact} onSaved={onChanged} />
    </div>
  );
}

/** A page of its own for users, a tab in Admin for admins. */
export default function Contacts({ inAdmin = false }: { inAdmin?: boolean }) {
  const Title = inAdmin ? 'h2' : 'h1';
  const { projects, projectId } = useSession();
  const projectName = projects.find((p) => p.id === projectId)?.name ?? '';
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!projectId) return;
    try {
      const r = await get<{ contacts: Contact[] }>(`/api/projects/${projectId}/contacts${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`);
      setContacts(r.contacts); setError('');
    } catch (e) { setError((e as Error).message); }
  }, [projectId, q]);
  useEffect(() => { const t = setTimeout(load, q ? 200 : 0); return () => clearTimeout(t); }, [load, q]);

  if (!projectId) return <div className="empty">Pick a project first.</div>;
  return (
    <>
      <div className="head">
        <Title>Contacts</Title><span className="muted">{projectName}</span>
        <div className="grow" />
        <input type="search" placeholder="Search contacts" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 280 }} />
        {!adding && <button className="btn primary" onClick={() => setAdding(true)}>Add contact</button>}
      </div>
      {error && <div className="err">{error}</div>}
      {adding && (
        <div className="card" style={{ maxWidth: 520 }}>
          <h2>New contact</h2>
          <ContactForm saveLabel="Add" initial={blank} onCancel={() => setAdding(false)}
            onSave={async (f) => {
              await api('POST', `/api/projects/${projectId}/contacts`, { ...f, email: f.email || null, phone: f.phone || null });
              setAdding(false); await load();
            }} />
        </div>
      )}
      {contacts && contacts.length === 0 && !adding && (
        <div className="empty">{q ? 'No contacts match.' : 'No contacts yet. Add one here, or press "Save to contacts" on a lead.'}</div>
      )}
      <div className="contacts-grid">
        {contacts?.map((c) => (
          <ContactCard key={c.id} contact={c}
            onChanged={(n) => setContacts((list) => list?.map((x) => (x.id === n.id ? n : x)) ?? null)}
            onRemoved={() => setContacts((list) => list?.filter((x) => x.id !== c.id) ?? null)} />
        ))}
      </div>
    </>
  );
}
