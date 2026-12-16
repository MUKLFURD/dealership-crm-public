import type { LeadStatus } from '../api';
const LABEL: Record<LeadStatus, string> = { new: 'New', working: 'Working', appointment: 'Appointment', sold: 'Sold', lost: 'Lost' };
export const STATUSES = Object.keys(LABEL) as LeadStatus[];
export const statusLabel = (s: LeadStatus) => LABEL[s];
export default function StatusPill({ status }: { status: LeadStatus }) {
  return <span className={`pill s-${status}`}>{LABEL[status]}</span>;
}
