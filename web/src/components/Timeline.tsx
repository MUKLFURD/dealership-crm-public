import { when, type Email, type LeadEvent, type Member } from '../api';
import { statusLabel } from './StatusPill';
import { clock, RESULTS, type CallResult } from '../phone/types';

function describe(e: LeadEvent, members: Member[], events: LeadEvent[]): string {
  const name = (id: unknown) => members.find((m) => m.id === id)?.name ?? 'someone';
  switch (e.kind) {
    case 'inquiry': return `${e.body.note ?? 'Inquiry'}${e.body.source ? ` Source: ${e.body.source}.` : ''}`;
    case 'assigned': return e.body.userId ? `Assigned to ${name(e.body.userId)}${e.body.by === 'rotation' ? ' (rotation)' : ''}` : 'Unassigned';
    case 'status': return `Status: ${statusLabel(e.body.from)} → ${statusLabel(e.body.to)}${e.body.note ? `. ${e.body.note}` : ''}`;
    case 'note': return `Comment: ${e.body.text}`;
    case 'todo_added': return `To-do added: ${e.body.text}${e.body.due ? ` (due ${e.body.due})` : ''}`;
    case 'todo_done': return `To-do done: ${e.body.text}`;
    case 'todo_reopened': return `To-do reopened: ${e.body.text}`;
    case 'email_in': return `Email received: ${e.body.subject ?? ''}`;
    case 'email_out': return `Email sent: ${e.body.subject ?? ''}`;
    case 'email_scheduled': return `Email scheduled: ${e.body.subject ?? ''} (sends ${new Date(e.body.sendAt).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })})`;
    case 'email_unscheduled': return `Scheduled email cancelled: ${e.body.subject ?? ''}`;
    case 'spam': return e.body.isSpam ? 'Marked as spam' : 'Not spam';
    case 'email_opened': {
      const subject = events.find((x) => x.kind === 'email_out' && x.body.emailId === e.body.emailId)?.body.subject;
      return `Opened our email${subject ? `: ${subject}` : ''}`;
    }
    case 'call': return `${e.body.direction === 'out' ? 'Call to them' : 'Call from them'}: ${RESULTS[e.body.result as CallResult]?.t ?? 'ended'}${e.body.seconds ? `, talked ${clock(e.body.seconds)}` : ''}`;
    case 'text_in': return `Text received: ${e.body.text || 'a file'}`;
    case 'text_out': return `Text sent: ${e.body.text || 'a file'}`;
    case 'phone_answered': return e.body.answered ? 'Answered the phone' : 'Answered the phone: unmarked';
    case 'pickup_date': return e.body.date ? `Pick-up date set: ${e.body.date}` : 'Pick-up date cleared';
    case 'delivery_date': return e.body.date ? `Delivery date set: ${e.body.date}` : 'Delivery date cleared';
    default: return e.kind;
  }
}

export function EventList({ events, members }: { events: LeadEvent[]; members: Member[] }) {
  const byUser = (id: string | null) => (id ? members.find((m) => m.id === id)?.name : null);
  return (
    <div className="timeline">
      {[...events].reverse().map((e) => (
        <div key={e.id} className={`ev ${e.kind}`}>
          <div className="dot" />
          <div style={{ flex: 1 }}>
            <div style={{ whiteSpace: 'pre-wrap' }}>{describe(e, members, events)}</div>
            {e.kind === 'inquiry' && e.body.message && <div className="mail in" style={{ marginTop: 6 }}>{e.body.message}</div>}
            <div className="muted" style={{ fontSize: 12 }}>{when(e.created_at)}{byUser(e.user_id) ? ` · ${byUser(e.user_id)}` : ''}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmailThread({ emails, oldestFirst = false }: { emails: Email[]; oldestFirst?: boolean }) {
  if (!emails.length) return <div className="muted">No emails yet.</div>;
  const list = [...emails].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  return (
    <div className="timeline">
      {(oldestFirst ? list : list.reverse()).map((m) => (
        <div key={m.id} className={`mail ${m.direction}`}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong style={{ fontSize: 14 }}>{m.subject || '(no subject)'}</strong>
            <span className="muted">{when(m.created_at)}</span>
          </div>
          <div className="muted">{m.direction === 'in' ? `From ${m.from_addr}` : `To ${m.to_addrs}`}</div>
          <pre>{m.text_body}</pre>
          {m.attachments && m.attachments.length > 0 && (
            <div className="photos" style={{ marginTop: 8 }}>
              {m.attachments.map((a, i) => a.uploadId
                ? <div key={i} className="photo" title={a.filename}><img src={`/api/uploads/${a.uploadId}`} alt={a.filename} onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} /></div>
                : a.photoId
                ? <div key={i} className="photo" title={a.filename}><img src={`/api/car-photos/${a.photoId}?size=thumb`} alt={a.filename} onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} /></div>
                : <span key={i} className="muted">{a.filename}</span>)}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
