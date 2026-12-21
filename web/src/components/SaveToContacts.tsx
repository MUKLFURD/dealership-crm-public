import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, get, type Lead } from '../api';

/** On a lead's contact card: copies the name, email and phone into the project's contacts book, or says it is already there. */
export default function SaveToContacts({ lead }: { lead: Lead }) {
  const [saved, setSaved] = useState<boolean | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const qs = new URLSearchParams();
    if (lead.email) qs.set('email', lead.email);
    if (lead.phone) qs.set('phone', lead.phone);
    if (!qs.size) { setSaved(false); return; }
    get<{ contact: unknown }>(`/api/projects/${lead.project_id}/contacts/match?${qs}`).then((r) => setSaved(!!r.contact)).catch(() => setSaved(false));
  }, [lead.project_id, lead.email, lead.phone]);
  if (saved === null) return null;
  if (saved) return <Link className="btn small" to="/contacts" style={{ display: 'inline-flex', alignItems: 'center' }} title="This person is in the contacts book">✓ In contacts</Link>;
  return (
    <>{err && <span className="err">{err}</span>}<button className="btn small" title={'Save the name, email and phone to the contacts book'}
      onClick={async () => {
        try {
          await api('POST', `/api/projects/${lead.project_id}/contacts`,
            { first_name: lead.first_name, last_name: lead.last_name, email: lead.email, phone: lead.phone });
          setSaved(true);
        } catch (e) { setErr((e as Error).message); }
      }}>Save to contacts</button></>
  );
}
