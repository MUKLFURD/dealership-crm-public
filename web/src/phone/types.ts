import { formatPhone } from '../api';

export type CallResult = 'person' | 'voicemail' | 'robot' | 'hangup' | 'no_answer' | 'answered' | 'missed' | 'left_voicemail';
export interface PhoneCall {
  id: string; thread_id: string; project_id: string; phone: string; name: string; lead_id: string | null; car: string; stage: string;
  number_id: string | null; number_label: string; direction: 'in' | 'out'; user_id: string | null; user_name: string | null;
  status: 'starting' | 'ringing' | 'active' | 'voicemail' | 'ended'; result: CallResult | null; corrected: boolean; note: string; steps: { at: number; t: string }[];
  /** An AI agent talked to them. transcript: what was said. */
  ai: boolean; transcript: { who: 'caller' | 'agent'; text: string }[];
  /** How long the caller waited for each answer of the AI, in ms. */
  waits: number[];
  started_at: string; answered_at: string | null; seconds: number; has_recording: boolean; recording_seconds: number | null; recording_coming: boolean;
}
export interface PhoneText {
  id: string; number_label: string; direction: 'in' | 'out'; user_name: string | null; body: string; status: 'sending' | 'sent' | 'delivered' | 'failed' | 'received';
  error: string | null; created_at: string; files: PhoneFile[];
}
export interface PhoneFile { id: string; name: string; mime: string; size: number; ready: boolean }
export interface PhoneThread {
  id: string; project_id: string; phone: string; name: string; known: boolean; lead_id: string | null; car: string; stage: string; contact: boolean; state: string;
  unread: number; call_back: boolean; opted_out: boolean; muted: boolean; muted_until: string | null;
}
export interface ThreadRow extends PhoneThread {
  last: { kind: 'call' | 'text'; direction: 'in' | 'out'; result: CallResult | null; status: string; body: string; number_label: string; at: string };
}
export interface OpenHours { on: boolean; from: string; to: string }
export interface PhoneNumber {
  id: string; connection_id: string; project_id: string | null; phone: string; label: string; kind: 'twilio' | 'sip'; users: string[];
  record: boolean; notice: boolean; ring_rule: 'owner' | 'all'; ring_seconds: number; hours: OpenHours[] | null; time_zone: string;
}
/** A number as someone in the project sees it. mine: they can call and text from it. down: its SIP account is not signed in. */
export interface MyNumber extends PhoneNumber { mine: boolean; rings_me: boolean; down: boolean }
export type GreetingKind = 'welcome' | 'notice' | 'hold' | 'voicemail';
export interface Greeting { kind: GreetingKind; is_on: boolean; mode: 'file' | 'text' | 'music'; body: string; file_name: string | null; updated_at: string | null }
export interface ProjectPhone { numbers: MyNumber[]; people: { id: string; name: string }[]; greetings: Greeting[] }

/** t: in the conversation. s: in the list. */
export const RESULTS: Record<CallResult, { t: string; s: string }> = {
  person: { t: 'Answered by a person', s: 'Person answered' },
  voicemail: { t: 'Went to voicemail', s: 'Voicemail' },
  robot: { t: 'Answered by a robot', s: 'Robot answered' },
  hangup: { t: 'Picked up and hung up', s: 'Hung up' },
  no_answer: { t: 'No answer', s: 'No answer' },
  answered: { t: 'Answered', s: 'Answered' },
  missed: { t: 'Missed', s: 'Missed call' },
  left_voicemail: { t: 'Left a voicemail', s: 'Left a voicemail' },
};
/** What a result can be corrected to. */
export const RESULT_CHOICES: Record<'in' | 'out', CallResult[]> = {
  out: ['person', 'voicemail', 'robot', 'hangup', 'no_answer'], in: ['answered', 'robot', 'hangup', 'missed', 'left_voicemail'],
};

/** (555) 123-4567 for a US number stored as +15551234567; other countries as they are. */
export const showPhone = (e164: string) => (e164 === 'hidden' ? 'Hidden number' : /^\+1\d{10}$/.test(e164) ? formatPhone(e164.slice(2)) : e164);
export const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds)), m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
};
export const fileSize = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
/** The one in the middle, so a single slow answer does not change the picture. */
export const middle = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)];
