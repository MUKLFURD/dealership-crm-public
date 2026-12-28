import { useSyncExternalStore } from 'react';
import { api, type Draft } from '../api';

/**
 * "Write / Change with AI" requests. They are kept here, outside the email editor, so one goes on when the user opens
 * another email or another page. The editor picks its email up from here when it is opened again.
 */
export interface Upload { id: string; file_name: string; size_bytes: number }
/** An email as it stands in the editor. */
export interface EditorEmail {
  subject: string; html: string; photoIds: string[]; uploads: Upload[];
  /** The AI draft being edited, if any. */
  draftId: string | null;
  /** What the user typed for the AI. */
  instructions: string;
}
export interface AiJob {
  id: number; leadId: string;
  /** The customer's email being answered. A newer one makes this job's email out of date. */
  replyToId: string | null;
  status: 'writing' | 'ready' | 'failed';
  /** The email to show: as the user left it, and the AI's version once it is ready. */
  email: EditorEmail;
  /** The AI's new draft, once it is ready. */
  draft: Draft | null;
  error: string;
  /** The user has had the result in front of them. */
  seen: boolean;
}

/** The latest job of each lead, until its email is sent, scheduled or discarded. Replaced on every change. */
let jobs: ReadonlyMap<string, AiJob> = new Map();
let lastId = 0;
const listeners = new Set<() => void>();
const set = (leadId: string, job: AiJob | null) => {
  const next = new Map(jobs);
  if (job) next.set(leadId, job); else next.delete(leadId);
  jobs = next;
  listeners.forEach((f) => f());
};
/** Changes a job, unless it was replaced or cleared in the meantime. */
const patch = (job: Pick<AiJob, 'id' | 'leadId'>, change: (j: AiJob) => Partial<AiJob>) => {
  const j = jobs.get(job.leadId);
  if (j?.id === job.id) set(j.leadId, { ...j, ...change(j) });
};

const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const useAiJobs = () => useSyncExternalStore(subscribe, () => jobs);

/** Asks the AI for a new version of this email. Returns at once; the result arrives in the job. */
export function startAiJob(leadId: string, replyToId: string | null, email: EditorEmail, request: Record<string, unknown>): AiJob {
  const job: AiJob = { id: ++lastId, leadId, replyToId, status: 'writing', email, draft: null, error: '', seen: false };
  set(leadId, job);
  api<{ draft: Draft }>('POST', `/api/leads/${leadId}/drafts`, request).then(({ draft }) => {
    if (draft.status !== 'ready') throw new Error(draft.error ?? 'The AI could not write a draft');
    patch(job, (j) => ({ status: 'ready', draft, email: { ...j.email, subject: draft.subject, html: draft.body_html, draftId: draft.id,
      photoIds: request.photoIds ? j.email.photoIds : draft.photo_ids, instructions: '' } }));
  }).catch((e) => patch(job, () => ({ status: 'failed', error: (e as Error).message })));
  return job;
}
export const markSeen = (job: AiJob) => { if (!job.seen) patch(job, () => ({ seen: true })); };
/** The user leaves the email: keep it as they left it. */
export const keepEmail = (job: Pick<AiJob, 'id' | 'leadId'>, email: EditorEmail) => patch(job, () => ({ email }));
export const clearAiJob = (leadId: string) => { if (jobs.has(leadId)) set(leadId, null); };
export const clearAiJobs = () => { jobs = new Map(); listeners.forEach((f) => f()); };

/** The job whose email belongs in this editor: same customer email, and the server has no newer draft. */
export function jobFor(all: ReadonlyMap<string, AiJob>, leadId: string, replyToId: string | null, draft?: Draft | null): AiJob | null {
  const j = all.get(leadId);
  if (!j || j.replyToId !== replyToId) return null;
  return j.draft && draft && draft.created_at > j.draft.created_at ? null : j;
}
