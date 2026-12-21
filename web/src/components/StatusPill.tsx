import type { LeadStatus } from '../api';
const LABEL: Record<LeadStatus, string> = { new: 'New', working: 'Working', potential: 'Potential', deal: 'Ongoing deal', sold: 'Sold', lost: 'Lost' };
export const STATUSES = Object.keys(LABEL) as LeadStatus[];
export const statusLabel = (s: LeadStatus) => LABEL[s] ?? s;
export default function StatusPill({ status }: { status: LeadStatus }) {
  return <span className={`pill s-${status}`}>{LABEL[status]}</span>;
}

/** A stage pill that is also a dropdown: pick a stage to change it right where the lead is listed. */
export function StatusSelect({ status, onChange, disabled }: { status: LeadStatus; onChange: (s: LeadStatus) => void; disabled?: boolean }) {
  return (
    <select className={`pill pill-select s-${status}`} value={status} disabled={disabled} title="Change stage"
      onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.value as LeadStatus)}>
      {STATUSES.map((s) => <option key={s} value={s} className={`opt-${s}`}>{LABEL[s]}</option>)}
    </select>
  );
}
