import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, formatPhone, fullName, when, type Lead, type LeadStatus } from '../api';
import { STATUSES, statusLabel } from './StatusPill';
import { areaInfo } from '../lib/areaCodes';
import { useSmallScreen } from '../lib/smallScreen';

/** Lost leads are left off the board; they stay in the List view. */
const BOARD_STATUSES = STATUSES.filter((s) => s !== 'lost');

/** Board view: one column per open stage. Drag a card to another column to change its stage. */
export default function LeadBoard({ leads, onChanged }: { leads: Lead[]; onChanged: () => void }) {
  const nav = useNavigate();
  const small = useSmallScreen();
  const [moved, setMoved] = useState<Record<string, LeadStatus>>({});
  const [over, setOver] = useState<LeadStatus | null>(null);
  const [err, setErr] = useState('');
  const statusOf = (l: Lead) => moved[l.id] ?? l.status;

  const drop = async (id: string, to: LeadStatus) => {
    setOver(null);
    const lead = leads.find((l) => l.id === id);
    if (!lead || statusOf(lead) === to) return;
    setMoved((m) => ({ ...m, [id]: to }));
    setErr('');
    try { await api('PATCH', `/api/leads/${id}`, { status: to }); onChanged(); }
    catch (e) { setMoved((m) => { const n = { ...m }; delete n[id]; return n; }); setErr((e as Error).message); }
  };

  return (
    <>
      {err && <div className="err">{err}</div>}
      <div className="board">
        {BOARD_STATUSES.map((st) => {
          const col = leads.filter((l) => statusOf(l) === st);
          return (
            <div key={st} className={`board-col${over === st ? ' over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setOver(st); }} onDragLeave={() => setOver((o) => (o === st ? null : o))}
              onDrop={(e) => { e.preventDefault(); drop(e.dataTransfer.getData('text/plain'), st); }}>
              <div className="board-head"><span className={`pill s-${st}`}>{statusLabel(st)}</span><span className="muted">{col.length}</span></div>
              {col.map((l) => {
                const area = areaInfo(l.phone);
                return (
                  <div key={l.id} className="board-card" draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', l.id)}
                    onClick={() => nav(`/leads/${l.id}`)}>
                    <div style={{ fontWeight: 600 }}>{fullName(l)}{area && <span className="muted" style={{ fontWeight: 400 }}> · {area.state}</span>}</div>
                    {l.vehicle_interest && <div>{l.vehicle_interest}</div>}
                    {l.message?.trim() && <div className="msg-clip muted">{l.message}</div>}
                    <div className="muted" style={{ fontSize: 12 }}>{l.phone ? formatPhone(l.phone) : l.email}</div>
                    {st === 'sold' && (l.pickup_date || l.delivery_date
                      ? <div className="board-dates">{l.pickup_date && <span>Pick-up {shortDate(l.pickup_date)}</span>}{l.delivery_date && <span>Delivery {shortDate(l.delivery_date)}</span>}</div>
                      : <div className="err" style={{ fontSize: 12 }}>No pick-up date yet</div>)}
                    {/* cards cannot be dragged with a finger */}
                    {small && <select className="board-move" aria-label={`Stage of ${fullName(l)}`} value={st} onClick={(e) => e.stopPropagation()} onChange={(e) => drop(l.id, e.target.value as LeadStatus)}>
                      {BOARD_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}</select>}
                    <div className="board-foot">
                      {l.email_opened_at && <span title={`Opened ${when(l.email_opened_at)}`}>👁 Opened</span>}
                      {l.answered_phone_at && <span>📞 Answered</span>}
                      <span className="muted" style={{ marginLeft: 'auto' }}>{when(l.last_activity_at)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </>
  );
}

/** '2026-12-24' -> 'Dec 24' (no time zone shift). */
export function shortDate(d: string) {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}
