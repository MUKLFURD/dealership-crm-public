/** Small fetch wrapper. Every page talks to the server only through this. */
export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/**
 * The workspace this tab is showing, sent with every request. If the general admin opens another one in a different tab,
 * the server refuses this tab's requests (409) instead of working in the wrong workspace, and the app says so.
 */
let shownWorkspace: string | null = null;
export const setShownWorkspace = (id: string | null) => { shownWorkspace = id; };
export const workspaceHeader = (): Record<string, string> => (shownWorkspace ? { 'x-workspace': shownWorkspace } : {});

export async function api<T = any>(method: string, url: string, body?: unknown, /** Give up after this many ms. */ timeout?: number,
  /** Finish the request even if the page is closed. */ keepalive = false): Promise<T> {
  const res = await fetch(url, {
    method, keepalive,
    signal: timeout ? AbortSignal.timeout(timeout) : undefined,
    credentials: 'same-origin',
    headers: { ...workspaceHeader(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (data?.code === 'workspace_changed') window.dispatchEvent(new Event('crm:workspace-changed'));
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const get = <T = any>(url: string, timeout?: number) => api<T>('GET', url, undefined, timeout);

export type Role = 'admin' | 'user';
export interface User { id: string; email: string; name: string; title: string; role: Role; active: boolean;
  /** The admin over every workspace, who can switch between them. */
  general: boolean;
  /** An AI phone agent. It never logs in. */
  ai: boolean;
}
export interface ProjectRef { id: string; name: string }
/** projects: only in the general admin's list of every workspace. */
export interface WorkspaceRef { id: string; name: string; projects?: ProjectRef[] }
/** Tells the project bar at the top to load again after its details were saved. */
export const projectInfoChanged = () => window.dispatchEvent(new Event('crm:project-info-changed'));
export type LeadStatus = 'new' | 'working' | 'potential' | 'deal' | 'sold' | 'lost';
export interface Lead {
  id: string; project_id: string; first_name: string; last_name: string; email: string | null; phone: string | null;
  status: LeadStatus; assigned_to: string | null; source: string; vehicle_interest: string; is_spam: boolean;
  created_at: string; last_activity_at: string;
  answered_phone_at: string | null; email_opened_at: string | null;
  /** 'YYYY-MM-DD' */
  pickup_date: string | null; delivery_date: string | null;
  /** How the lead came in. */
  channel: 'request' | 'email' | 'call';
  /** List view only: open to-dos and the soonest due date among them. */
  open_todos?: number; next_due?: string | null;
  postal_code: string;
  /** Latest inquiry message (or the hand-corrected one); only in the leads list. */
  message?: string | null;
  /** The customer's message as corrected in the leads list; null shows the latest inquiry. */
  message_edit: string | null;
  /** Notes typed straight into the leads list. */
  comment: string; day1_note: string; day2_note: string; day3_note: string; day4_note: string; day5_note: string;
  /** When each day note was last written; null while the note is empty. */
  day1_note_at: string | null; day2_note_at: string | null; day3_note_at: string | null; day4_note_at: string | null; day5_note_at: string | null;
  /** Set when an existing lead sent a new request; shown on top of the list, marked, until dismissed or emailed. */
  returned_at?: string | null;
  /** This user dragged it to its place in the leads table. */
  placed?: boolean;
  /** Only in the Follow-up list: why it is due today. level 0 is most urgent, 3 is a regular follow-up. */
  followup?: { level: 0 | 1 | 2 | 3; reason: string; done: number };
  /** Newest comment from the lead page; only in the leads list. */
  last_comment?: { id: number; text: string; at: string; by: string | null } | null;
  /** "Sent" tick: set when the first email goes out, or by hand. */
  email_sent_at: string | null;
  /** The email conversation, marked like in a mail client. */
  email_starred: boolean; email_pinned: boolean; email_unread: boolean; email_archived_at: string | null;
}
export interface LeadEvent { id: number; kind: string; body: Record<string, any>; user_id: string | null; created_at: string }
export interface Email {
  id: string; direction: 'in' | 'out'; from_addr: string; to_addrs: string; subject: string; text_body: string;
  sent_by: string | null; created_at: string;
  /** The email can tell us when it is opened (it has the tracking image); opened_at is the first time. */
  tracked?: boolean; opened_at?: string | null;
  attachments?: { filename: string; size: number; photoId?: string; uploadId?: string }[];
}
/** One conversation in the Mail list. key: the lead's id, or the address of someone who is not a lead. */
export interface MailThread {
  key: string; lead_id: string | null; addr: string; name: string; subject: string; snippet: string; direction: 'in' | 'out';
  /** Whether the email shown in the list (the latest, or the latest sent one under Sent) was opened, as on Email. */
  tracked: boolean; opened_at: string | null;
  last_at: string; count: number; has_files: boolean; unread: boolean; starred: boolean; pinned: boolean; archived: boolean;
}
export interface MailMessage {
  id: string; direction: 'in' | 'out'; from_name: string; from_addr: string; to_addrs: string; subject: string;
  text_body: string; html_body: string | null; files: { name: string; size: number }[]; created_at: string; can_download: boolean;
}
export interface Draft {
  id: string; kind: 'first' | 'reply' | 'followup'; status: 'generating' | 'ready' | 'failed' | 'sent' | 'discarded';
  subject: string; body: string; error: string | null; edited: boolean; model: string; created_at: string;
  photo_ids: string[]; prompt?: string;
  /** The email it answers or, for a follow-up, our last one. */
  reply_to_email_id: string | null;
  /** The body with its bold, headings and lists, for the editor. */
  body_html: string;
}
/** An email the user started and has not sent. The AI's own drafts are Draft. */
export interface SavedDraft {
  id: string; lead_id: string | null; thread_addr: string | null; ai_draft_id: string | null;
  name: string; to_addrs: string; subject: string; html: string; snippet: string; photo_ids: string[];
  uploads: { id: string; file_name: string; size_bytes: number }[]; files: { id: string; name: string; size: number }[]; updated_at: string;
}
export interface ScheduledEmail {
  id: string; subject: string; text_body: string; html_body: string | null; send_at: string;
  status: 'scheduled' | 'sending' | 'sent' | 'failed' | 'cancelled'; error: string | null; user_id: string | null;
}
export interface Member { id: string; name: string; email: string; ai: boolean; in_rotation: boolean }

export function formatPhone(d: string | null | undefined) {
  return d && d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d ?? '';
}
export const fullName = (l: Pick<Lead, 'first_name' | 'last_name'>) => [l.first_name, l.last_name].filter(Boolean).join(' ') || 'No name';
export function when(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * Difference between the server's clock and this computer's clock, in ms.
 * A computer with the wrong time or time zone setting would otherwise show wrong clocks.
 */
let clockSkew = 0;
export const serverNow = () => new Date(Date.now() + clockSkew);
export const clockSkewMs = () => clockSkew;
const skewListeners = new Set<() => void>();
export const onClockSync = (fn: () => void) => { skewListeners.add(fn); return () => { skewListeners.delete(fn); }; };

export async function syncClock() {
  try {
    const t0 = Date.now();
    const { now } = await get<{ now: string }>('/api/time');
    const t1 = Date.now();
    clockSkew = new Date(now).getTime() + (t1 - t0) / 2 - t1;
    skewListeners.forEach((fn) => fn());
  } catch { /* keep the last value */ }
}
