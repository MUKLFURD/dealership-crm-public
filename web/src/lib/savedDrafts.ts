import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, get, type SavedDraft } from '../api';

/**
 * Emails being written are saved on the server while the user types, so they can be finished later (Mail > Drafts).
 * Everything about one draft is sent in order, also after its editor is closed, so an old save never undoes a newer one.
 * Every change sends the window event "crm:drafts-changed".
 */
export interface DraftBody {
  leadId?: string | null; threadAddr?: string | null; aiDraftId?: string | null; to?: string; subject: string; html: string;
  photoIds?: string[]; uploads?: SavedDraft['uploads'];
}

const queues = new Map<string, Promise<unknown>>();
/** Sent or deleted: a save that comes late must not bring them back. */
const gone = new Set<string>();
const inOrder = <T,>(id: string, f: () => Promise<T>): Promise<T> => {
  const before = queues.get(id);
  // nothing before it: start at once (the page may be closing)
  const run = before ? before.then(f, f) : f();
  queues.set(id, run);
  run.then(() => window.dispatchEvent(new Event('crm:drafts-changed')), () => {}).finally(() => { if (queues.get(id) === run) queues.delete(id); });
  return run;
};
const url = (projectId: string, id: string) => `/api/projects/${projectId}/mail/drafts/${id}`;
const TIMEOUT = 20_000;
/** Browsers refuse larger requests from a page that is closing. */
const KEEPALIVE_CHARS = 15_000;

/** Tries again when the connection drops or the server is restarting. */
async function again(f: () => Promise<unknown>) {
  for (const ms of [2000, 5000]) {
    try { return await f(); } catch (e) { if (e instanceof ApiError && e.status < 500) throw e; }
    await new Promise((r) => setTimeout(r, ms));
  }
  return f();
}

export const saveDraft = (projectId: string, id: string, body: DraftBody): Promise<unknown> => (gone.has(id) ? Promise.resolve()
  : inOrder(id, async () => (gone.has(id) ? undefined
    : again(() => api('PUT', url(projectId, id), body, TIMEOUT, body.html.length < KEEPALIVE_CHARS)))));
export const removeDraft = (projectId: string, id: string): Promise<unknown> => {
  gone.add(id);
  return inOrder(id, () => again(() => api('DELETE', url(projectId, id), undefined, TIMEOUT, true)));
};
/** The user's drafts in this project, newest first, with everything saved so far. */
export async function loadDrafts(projectId: string): Promise<SavedDraft[]> {
  await Promise.allSettled([...queues.values()]);
  return (await get<{ drafts: SavedDraft[] }>(`/api/projects/${projectId}/mail/drafts`, TIMEOUT)).drafts;
}

const SAVE_MS = 1500;
const RETRY_MS = 15_000;

/**
 * Saves the email in an editor. Call touch() on every change the user makes; snapshot gives the email as it stands,
 * or null when there is nothing worth keeping (then the draft is deleted).
 */
export function useDraftSaving(projectId: string, startId: string | null, isSaved: boolean, snapshot: () => DraftBody | null) {
  const id = useRef('');
  if (!id.current) id.current = startId ?? crypto.randomUUID();
  const [status, setStatus] = useState<'' | 'saving' | 'saved' | 'failed'>(isSaved ? 'saved' : '');
  const snap = useRef(snapshot);
  snap.current = snapshot;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dirty = useRef(false);
  const mounted = useRef(true);

  const later = (ms: number) => { timer.current ??= setTimeout(() => { flush().catch(() => {}); }, ms); };
  const stopTimer = () => { clearTimeout(timer.current); timer.current = undefined; };
  /** Saves what has not been saved yet. */
  const flush = async () => {
    stopTimer();
    if (!dirty.current) return;
    dirty.current = false;
    const body = snap.current();
    if (!body) return remove();
    const draftId = id.current;
    setStatus('saving');
    try {
      await saveDraft(projectId, draftId, body);
      if (draftId === id.current) setStatus('saved');
    } catch (e) {
      if (draftId === id.current) {
        setStatus('failed'); dirty.current = true;
        if (mounted.current) later(RETRY_MS);
      }
      throw e;
    }
  };
  const touch = () => { dirty.current = true; later(SAVE_MS); };
  /** Sent, or the user does not want it. What is typed after this is a new draft. */
  const remove = () => {
    stopTimer(); dirty.current = false; setStatus('');
    const old = id.current;
    id.current = crypto.randomUUID();
    removeDraft(projectId, old).catch(() => {});
  };

  const flushRef = useRef(flush);
  flushRef.current = flush;
  // leaving the email (the editor is still there in a layout effect's cleanup), or closing the page
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; flushRef.current().catch(() => {}); };
  }, []);
  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden') flushRef.current().catch(() => {}); };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  return { id, status, touch, flush, remove };
}
