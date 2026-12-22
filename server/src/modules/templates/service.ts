import type { Sql } from '../../db.js';
import type { EventBus } from '../../shared/events.js';
import { notFound } from '../../shared/errors.js';
import { STARTER_TEMPLATES } from './starters.js';

export interface Template {
  id: string; project_id: string | null; /** set on default templates only */ workspace_id: string | null; name: string; subject: string; body: string;
  copied_from: string | null; customized: boolean; updated_at: Date;
}

export interface ProjectSignature { style: string; body: string; edits: Record<string, string>; html_body: string; custom_format: 'text' | 'html' }

/** Whose templates: a project's own, or a workspace's defaults. */
export type TemplateOwner = { projectId: string } | { workspaceId: string };

/** Templates (each workspace's defaults and per project) and the one signature each project has. */
export class TemplatesService {
  constructor(private sql: Sql, events: EventBus) {
    events.on('workspace.created', async ({ workspaceId }) => {
      await this.sql`insert into templates ${this.sql(STARTER_TEMPLATES.map((t) => ({ ...t, workspace_id: workspaceId })))}`;
    });
    events.on('project.created', ({ projectId }) => this.copyBasicsInto(projectId));
  }

  async copyBasicsInto(projectId: string) {
    await this.sql`insert into templates (project_id, name, subject, body, copied_from)
      select ${projectId}, name, subject, body, id from templates
      where workspace_id = (select workspace_id from projects where id = ${projectId})`;
  }

  list(owner: TemplateOwner): Promise<Template[]> {
    return 'projectId' in owner
      ? this.sql<Template[]>`select * from templates where project_id = ${owner.projectId} order by name`
      : this.sql<Template[]>`select * from templates where workspace_id = ${owner.workspaceId} order by name`;
  }

  async get(id: string): Promise<Template | null> {
    const [t] = await this.sql<Template[]>`select * from templates where id = ${id}`;
    return t ?? null;
  }

  async create(owner: TemplateOwner, userId: string, t: { name: string; subject: string; body: string }) {
    const [r] = await this.sql<Template[]>`insert into templates (project_id, workspace_id, name, subject, body, updated_by)
      values (${'projectId' in owner ? owner.projectId : null}, ${'workspaceId' in owner ? owner.workspaceId : null}, ${t.name}, ${t.subject}, ${t.body}, ${userId}) returning *`;
    return r;
  }

  async update(id: string, userId: string, t: { name?: string; subject?: string; body?: string }) {
    const [r] = await this.sql<Template[]>`update templates set
        name = coalesce(${t.name ?? null}, name), subject = coalesce(${t.subject ?? null}, subject),
        body = coalesce(${t.body ?? null}, body), updated_by = ${userId}, updated_at = now(),
        customized = (project_id is not null)
      where id = ${id} returning *`;
    if (!r) throw notFound('Template not found');
    // A default changed: project copies nobody edited follow it.
    if (r.project_id === null) {
      await this.sql`update templates set name = ${r.name}, subject = ${r.subject}, body = ${r.body}, updated_at = now()
        where copied_from = ${r.id} and not customized`;
    }
    return r;
  }

  /** Puts a project's templates back to the current defaults: edited copies are reset, deleted ones come back, the project's own extra templates stay. */
  async restoreDefaults(projectId: string) {
    await this.sql.begin(async (tx) => {
      await tx`delete from templates where project_id = ${projectId} and copied_from is not null`;
      await tx`insert into templates (project_id, name, subject, body, copied_from)
        select ${projectId}, name, subject, body, id from templates
      where workspace_id = (select workspace_id from projects where id = ${projectId})`;
    });
    return this.list({ projectId });
  }

  /** Deleting a project's copy removes it from that project only. */
  async remove(id: string) {
    const t = await this.get(id);
    await this.sql`delete from templates where id = ${id}`;
    // A deleted default is no longer copied into new projects; untouched copies of it go too.
    if (t && t.project_id === null) await this.sql`delete from templates where copied_from = ${id} and not customized`;
  }

  /**
   * style: one of the ready-made signatures, or 'custom' (body). A project with none uses 'simple'.
   * edits: the project's own lines for any ready-made style (missing = that style's default lines).
   * A custom signature is either lines of text (body) or HTML (html_body); custom_format ('text' or 'html') picks one.
   */
  async signature(projectId: string): Promise<ProjectSignature> {
    const [r] = await this.sql<ProjectSignature[]>`
      select style, body, edits, html_body, custom_format from project_signatures where project_id = ${projectId}`;
    return r ?? { style: 'simple', body: '', edits: {}, html_body: '', custom_format: 'text' };
  }

  async setSignature(projectId: string, userId: string, sig: ProjectSignature) {
    await this.sql`insert into project_signatures (project_id, style, body, edits, html_body, custom_format, updated_by)
      values (${projectId}, ${sig.style}, ${sig.body}, ${this.sql.json(sig.edits)}, ${sig.html_body}, ${sig.custom_format}, ${userId})
      on conflict (project_id) do update set style = excluded.style, body = excluded.body, edits = excluded.edits,
        html_body = excluded.html_body, custom_format = excluded.custom_format, updated_by = excluded.updated_by, updated_at = now()`;
  }
}
