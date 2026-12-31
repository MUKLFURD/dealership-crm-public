import { useState } from 'react';
import { formatPhone, fullName, when, type Lead, type LeadStatus } from '../api';
import { areaInfo, timeIn } from '../lib/areaCodes';
import { usePhone } from '../phone/PhoneProvider';
import { Icon } from '../phone/icons';
import { useServerNow } from './ClockStrip';
import { TodoChip } from './LeadWork';
import NameCell from './NameCell';
import NoteCell from './NoteCell';
import { StatusSelect } from './StatusPill';

const DAYS = [1, 2, 3, 4, 5] as const;
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/**
 * The leads list on a phone: a card for each lead with everything a row of the table has. Tapping a card opens the lead;
 * the message, comment and day 1 to 5 notes are under "Notes" and are edited in place, like in the table.
 */
export default function LeadCards({ leads, selected, following, saving, onSelect, onOpen, onStatus, onSent, onSeen, onTakeOff, saveField, addComment }: {
  leads: Lead[]; selected: string | null; following: boolean;
  /** The lead whose stage is being saved. */
  saving: string | null;
  onSelect: (id: string) => void; onOpen: (id: string) => void; onStatus: (lead: Lead, to: LeadStatus) => void; onSent: (lead: Lead, on: boolean) => void;
  /** Removes the Returning mark. */
  onSeen: (lead: Lead) => void;
  /** Takes the lead off today's follow-ups. */
  onTakeOff: (lead: Lead) => void;
  saveField: (lead: Lead, body: Record<string, unknown>, local: Partial<Lead>) => Promise<void>;
  addComment: (lead: Lead, text: string) => Promise<void>;
}) {
  const now = useServerNow();
  const phone = usePhone();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (!n.delete(id)) n.add(id); return n; });
  const canCall = !!phone.phone?.numbers.some((n) => n.mine);

  return (
    <div className="lead-cards">
      {leads.map((l) => {
        const area = areaInfo(l.phone), notes = DAYS.filter((n) => l[`day${n}_note`]).length, shown = open.has(l.id);
        return (
          <article key={l.id} data-lead={l.id} className={`lead-card row-${l.status}${l.returned_at ? ' row-returning' : ''}${selected === l.id ? ' row-sel' : ''}`}
            onClick={(e) => tap(e, l.id)}>
            <div className="lc-top">
              <div className="lc-name">{l.email_pinned && <span className="lead-flag" title="Pinned">📌</span>}{l.email_starred && <span className="lead-flag star" title="Starred">★</span>}
                <NameCell lead={l} save={(first_name, last_name) => saveField(l, { first_name, last_name }, { first_name, last_name })} />
                {l.email_unread && <span className="unread-dot" title="Unread email" />}</div>
              <span className="muted">{{ request: 'Request', email: 'Email', call: 'Call' }[l.channel] ?? 'Request'} · {day(l.created_at)}</span>
            </div>
            {l.vehicle_interest && <div>{l.vehicle_interest}</div>}
            {following && l.followup && <div><span className={`fu-why fu-${l.followup.level}`}>{l.followup.reason}</span></div>}
            {l.returned_at && <div><span className="returning-tag">Returning · new request {day(l.returned_at)}
              <button type="button" aria-label="Dismiss returning mark" onClick={() => onSeen(l)}>×</button></span></div>}
            {!shown && l.message?.trim() && <div className="msg-clip">{l.message}</div>}
            {!shown && l.last_comment && <div className="lc-comment"><b>Comment:</b> {l.last_comment.text}</div>}
            <div className="muted">{[formatPhone(l.phone), l.email].filter(Boolean).join(' · ')}{area && <> · {area.state} {timeIn(area.timeZone, now)}</>}</div>
            {(l.open_todos ?? 0) > 0 && <div><TodoChip n={l.open_todos!} due={l.next_due ?? null} /></div>}
            <div className="lc-foot">
              <StatusSelect status={l.status} disabled={saving === l.id} onChange={(to) => onStatus(l, to)} />
              <label className="lc-sent"><input type="checkbox" className="sent-box" checked={!!l.email_sent_at} aria-label={`First email sent to ${fullName(l)}`}
                onChange={(e) => onSent(l, e.target.checked)} />Sent</label>
              <button type="button" className={`btn small${shown ? ' on' : ''}`} aria-expanded={shown} onClick={() => toggle(l.id)}>Notes{notes > 0 && ` (${notes})`}</button>
              {following && <button type="button" className="btn small" aria-label={`Take ${fullName(l)} off today's follow-ups`} onClick={() => onTakeOff(l)}>Done today</button>}
              {l.phone && (canCall
                ? <button type="button" className="btn small ph-call" aria-label={`Call ${fullName(l)}`} onClick={() => phone.call(l.phone!)}><Icon name="phone" size={17} /></button>
                : <a className="btn small ph-call" aria-label={`Call ${fullName(l)}`} href={`tel:${l.phone}`}><Icon name="phone" size={17} /></a>)}
            </div>
            {shown && <div className="lc-notes">
              <div className="lc-note"><span>Message</span>
                <NoteCell value={l.message ?? ''} label={`Message from ${fullName(l)}`} placeholder="-" save={(v) => saveField(l, { message_edit: v }, { message: v, message_edit: v })} /></div>
              <div className="lc-note"><span>Comment{l.last_comment && <small>{when(l.last_comment.at)}</small>}</span>
                <NoteCell value={l.last_comment?.text ?? ''} label={`Comment for ${fullName(l)}`} placeholder="Add comment" keepOnEmpty save={(v) => addComment(l, v)} /></div>
              {DAYS.map((n) => {
                const at = l[`day${n}_note_at`];
                return <div key={n} className="lc-note"><span>Day {n}{at && <small>{day(at)}</small>}</span>
                  <NoteCell value={l[`day${n}_note`] ?? ''} label={`${fullName(l)}, day ${n} follow-up`} placeholder="Add note" save={(v) => saveField(l, { [`day${n}_note`]: v }, { [`day${n}_note`]: v })} /></div>;
              })}
            </div>}
          </article>
        );
      })}
    </div>
  );

  /** A tap anywhere that is not a control opens the lead. */
  function tap(e: React.MouseEvent, id: string) {
    onSelect(id);
    if (!(e.target as HTMLElement).closest('textarea, input, select, button, a, label, .lc-notes')) onOpen(id);
  }
}
