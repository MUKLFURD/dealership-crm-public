/**
 * In-process event bus. Modules talk to each other through these events
 * instead of reading each other's tables.
 */
export interface EventMap {
  'workspace.created': { workspaceId: string };
  'project.created': { projectId: string; ownerId: string };
  'project.deleted': { projectId: string };
  'inquiry.received': { inquiryId: string; projectId: string };
  'lead.created': { leadId: string; projectId: string; inquiryId: string | null };
  'lead.repeat': { leadId: string; projectId: string; inquiryId: string | null };
  'lead.deleted': { leadId: string; projectId: string };
  'lead.assigned': { leadId: string; projectId: string; userId: string };
  'lead.status_changed': { leadId: string; projectId: string; from: string; to: string };
  'lead.spam_changed': { leadId: string; projectId: string; isSpam: boolean };
  'email.received': { emailId: string; leadId: string; projectId: string };
  'email.sent': { emailId: string; leadId: string; projectId: string };
  'draft.ready': { draftId: string; leadId: string; projectId: string; kind: string };
}

export type EventName = keyof EventMap;
type Handler<K extends EventName> = (payload: EventMap[K]) => Promise<void> | void;

export class EventBus {
  private handlers = new Map<EventName, Handler<any>[]>();
  private pending = new Set<Promise<void>>();
  constructor(private log: (msg: string, err: unknown) => void = (m, e) => console.error(m, e)) {}

  on<K extends EventName>(name: K, handler: Handler<K>): void {
    const list = this.handlers.get(name) ?? [];
    list.push(handler);
    this.handlers.set(name, list);
  }

  /** Runs every handler in order. A failing handler is logged and does not stop the others. */
  emit<K extends EventName>(name: K, payload: EventMap[K]): Promise<void> {
    const run = (async () => {
      for (const h of this.handlers.get(name) ?? []) {
        try {
          await h(payload);
        } catch (err) {
          this.log(`Handler for ${name} failed`, err);
        }
      }
    })();
    this.pending.add(run);
    run.finally(() => this.pending.delete(run));
    return run;
  }

  /** Resolves once every event emitted so far, and any they triggered, has finished. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }
}
