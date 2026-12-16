import type { Sql } from '../../db.js';
import type { EventBus } from '../../shared/events.js';
import type { SecretBox } from '../../shared/crypto.js';
import type { CoreService, User } from '../core/service.js';
import type { LeadsService, Lead } from '../leads/service.js';
import { MAX_ATTACHMENT_BYTES, type EmailService } from '../email/service.js';
import type { TemplatesService } from '../templates/service.js';
import { InventoryService } from '../inventory/service.js';
import { makeProvider, type LlmProvider, type ProviderName, DEFAULT_MODELS } from './providers.js';
import { buildUserPrompt, SYSTEM_PROMPT } from './prompt.js';
import { BUILT_IN_VARS, fillVariables, findVariables } from './variables.js';
import { badRequest, notFound } from '../../shared/errors.js';

export interface AiSettings { provider: ProviderName; model: string; apiKeyEnc: string | null; baseUrl?: string }
export interface Draft {
  id: string; project_id: string; lead_id: string; kind: 'first' | 'reply'; reply_to_email_id: string | null;
  status: 'generating' | 'ready' | 'failed' | 'sent' | 'discarded'; subject: string; body: string;
  instructions: string; provider: string; model: string; error: string | null; edited: boolean;
  sent_email_id: string | null; created_by: string | null; created_at: Date; updated_at: Date;
  photo_ids: string[];
}
export interface Guide { guide: string; auto_first_draft: boolean; auto_reply_draft: boolean }

type ProviderFactory = (s: { provider: ProviderName; model: string; apiKey: string; baseUrl?: string }) => LlmProvider;

/** AI drafts: writes first emails and replies from the project's guide. Never sends anything by itself. */
export class AiService {
  private pending = new Set<Promise<unknown>>();

  constructor(
    private sql: Sql, events: EventBus, private box: SecretBox,
    private core: CoreService, private leads: LeadsService, private email: EmailService,
    private templates: TemplatesService, private inventory: InventoryService,
    private providerFactory: ProviderFactory = (s) => makeProvider(s.provider, s.apiKey, s.model, s.baseUrl),
  ) {
    events.on('lead.created', async ({ leadId, projectId }) => {
      const g = await this.guide(projectId);
      if (g.auto_first_draft) await this.autoDraft(leadId, 'first', null);
    });
    events.on('email.received', async ({ leadId, projectId, emailId }) => {
      const g = await this.guide(projectId);
      if (g.auto_reply_draft) await this.autoDraft(leadId, 'reply', emailId);
    });
  }

  /** Resolves when background drafts are done (used by tests and graceful shutdown). */
  async idle() {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  // ---- settings (admin) ----
  async settings(): Promise<AiSettings> {
    return (await this.core.getSetting<AiSettings>('ai')) ?? { provider: 'claude', model: DEFAULT_MODELS.claude, apiKeyEnc: null };
  }

  async publicSettings() {
    const s = await this.settings();
    return { provider: s.provider, model: s.model, base_url: s.baseUrl ?? '', has_api_key: !!s.apiKeyEnc };
  }

  async saveSettings(input: { provider: ProviderName; model?: string; apiKey?: string; baseUrl?: string }) {
    const cur = await this.settings();
    let baseUrl = '';
    if (input.provider === 'custom') {
      baseUrl = (input.baseUrl ?? cur.baseUrl ?? '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
      if (!/^https?:\/\/[^\s]+$/.test(baseUrl)) throw badRequest('Enter the AI link, starting with https://');
    }
    const endpointChanged = input.provider !== cur.provider || baseUrl !== (cur.baseUrl ?? '');
    if (endpointChanged && !input.apiKey) throw badRequest('Paste the API key for this provider');
    const model = input.model?.trim() || (input.provider !== cur.provider ? DEFAULT_MODELS[input.provider] : cur.model);
    if (!model) throw badRequest('Enter a model name');
    await this.core.setSetting('ai', {
      provider: input.provider, model, baseUrl: baseUrl || undefined,
      apiKeyEnc: input.apiKey ? this.box.encrypt(input.apiKey.trim()) : cur.apiKeyEnc,
    } satisfies AiSettings);
    return this.publicSettings();
  }

  private async provider(): Promise<LlmProvider> {
    const s = await this.settings();
    if (!s.apiKeyEnc) throw badRequest('An admin needs to add an AI API key in Admin settings');
    return this.providerFactory({ provider: s.provider, model: s.model, apiKey: this.box.decrypt(s.apiKeyEnc), baseUrl: s.baseUrl });
  }

  async testProvider() {
    const provider = await this.provider();
    try {
      const out = await provider.draft({ system: SYSTEM_PROMPT, user: '# Task\nThis is a settings test. Write a two-sentence email thanking a customer named Sam for their interest in a used sedan.' });
      return { ok: true, subject: out.subject, body: out.body };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  // ---- global instructions (every project; any user can read and change them) ----
  async globalInstructions(): Promise<string> {
    return (await this.core.getSetting<string>('ai_global_instructions')) ?? '';
  }

  async saveGlobalInstructions(text: string) {
    await this.core.setSetting('ai_global_instructions', text);
    return text;
  }

  // ---- project variables ----
  /** Default values for every project, set by an admin. */
  async defaultVariables(): Promise<Record<string, string>> {
    return (await this.core.getSetting<Record<string, string>>('ai_default_variables')) ?? {};
  }

  async saveDefaultVariables(values: Record<string, string>) {
    const clean: Record<string, string> = {};
    for (const [raw, value] of Object.entries(values)) {
      const name = raw.trim().toLowerCase();
      if (!/^[a-z][a-z0-9_]*$/.test(name)) throw badRequest(`"${raw}" is not a valid variable name`);
      if (name in BUILT_IN_VARS) throw badRequest(`{{${name}}} is filled in automatically`);
      if (value.trim()) clean[name] = value;
    }
    await this.core.setSetting('ai_default_variables', clean);
    return this.defaultVariablesView();
  }

  async defaultVariablesView() {
    const [defaults, global, basics] = await Promise.all([this.defaultVariables(), this.globalInstructions(), this.templates.list(null)]);
    const used = findVariables(global, ...basics.flatMap((t) => [t.subject, t.body]));
    const names = [...new Set([...used, ...Object.keys(defaults)])].filter((n) => !(n in BUILT_IN_VARS)).sort();
    return { variables: names.map((name) => ({ name, value: defaults[name] ?? '', used: used.includes(name) })) };
  }

  /** Values the AI gets for this project: the project's own value, else the default. */
  async variableValues(projectId: string): Promise<Record<string, string>> {
    const rows = await this.sql<{ name: string; value: string }[]>`select name, value from project_variables where project_id = ${projectId}`;
    return { ...(await this.defaultVariables()), ...Object.fromEntries(rows.map((r) => [r.name, r.value])) };
  }

  private async projectOwnValues(projectId: string): Promise<Record<string, string>> {
    const rows = await this.sql<{ name: string; value: string }[]>`select name, value from project_variables where project_id = ${projectId}`;
    return Object.fromEntries(rows.map((r) => [r.name, r.value]));
  }

  /** Every {{variable}} used in the global instructions, this project's guide and its templates, with this project's value. */
  async variables(projectId: string) {
    const [global, guide, templates, values, defaults] = await Promise.all([
      this.globalInstructions(), this.guide(projectId), this.templates.list(projectId), this.projectOwnValues(projectId), this.defaultVariables(),
    ]);
    const used = findVariables(global, guide.guide, ...templates.flatMap((t) => [t.subject, t.body]));
    const names = [...new Set([...used, ...Object.keys(values), ...Object.keys(defaults)])].filter((n) => !(n in BUILT_IN_VARS)).sort();
    return {
      // value = this project's own value ('' = uses the default)
      variables: names.map((name) => ({ name, value: values[name] ?? '', default: defaults[name] ?? '', used: used.includes(name) })),
      built_in: Object.entries(BUILT_IN_VARS).map(([name, description]) => ({ name, description })),
    };
  }

  async saveVariables(projectId: string, values: Record<string, string>) {
    await this.sql.begin(async (tx) => {
      for (const [raw, value] of Object.entries(values)) {
        const name = raw.trim().toLowerCase();
        if (!/^[a-z][a-z0-9_]*$/.test(name)) throw badRequest(`"${raw}" is not a valid variable name`);
        if (value.trim() === '') await tx`delete from project_variables where project_id = ${projectId} and name = ${name}`;
        else await tx`insert into project_variables (project_id, name, value) values (${projectId}, ${name}, ${value})
          on conflict (project_id, name) do update set value = excluded.value, updated_at = now()`;
      }
    });
    return this.variables(projectId);
  }

  // ---- guide (per project) ----
  async guide(projectId: string): Promise<Guide> {
    const [g] = await this.sql<Guide[]>`select guide, auto_first_draft, auto_reply_draft from project_ai_guides where project_id = ${projectId}`;
    return g ?? { guide: '', auto_first_draft: true, auto_reply_draft: true };
  }

  async saveGuide(projectId: string, userId: string, g: Partial<Guide>) {
    const cur = await this.guide(projectId);
    const next = { ...cur, ...Object.fromEntries(Object.entries(g).filter(([, v]) => v !== undefined)) } as Guide;
    await this.sql`insert into project_ai_guides (project_id, guide, auto_first_draft, auto_reply_draft, updated_by)
      values (${projectId}, ${next.guide}, ${next.auto_first_draft}, ${next.auto_reply_draft}, ${userId})
      on conflict (project_id) do update set guide = excluded.guide, auto_first_draft = excluded.auto_first_draft,
        auto_reply_draft = excluded.auto_reply_draft, updated_by = excluded.updated_by, updated_at = now()`;
    return next;
  }

  // ---- drafts ----
  async listForLead(leadId: string): Promise<Draft[]> {
    return this.sql<Draft[]>`select * from ai_drafts where lead_id = ${leadId} and status <> 'discarded'
      order by created_at desc`;
  }

  async get(id: string): Promise<Draft | null> {
    const [d] = await this.sql<Draft[]>`select * from ai_drafts where id = ${id}`;
    return d ?? null;
  }

  async getForUser(user: User, id: string): Promise<{ draft: Draft; lead: Lead }> {
    const draft = await this.get(id);
    if (!draft) throw notFound('Draft not found');
    const lead = await this.leads.getForUser(user, draft.lead_id);
    return { draft, lead };
  }

  /** Background draft after a new lead or an incoming email. Skips quietly when email or AI is not set up. */
  private async autoDraft(leadId: string, kind: 'first' | 'reply', replyToEmailId: string | null) {
    const lead = await this.leads.get(leadId);
    if (!lead?.email || lead.is_spam) return;
    if (!(await this.email.isReady(lead.project_id))) return;
    if (!(await this.settings()).apiKeyEnc) return;
    const draft = await this.createRow(lead, kind, replyToEmailId, '', null);
    const run = this.fill(draft.id, lead, kind, replyToEmailId, '', null);
    this.pending.add(run);
    run.finally(() => this.pending.delete(run));
  }

  /** A user asks for a draft (or a new version). Waits for the AI and returns the finished draft. */
  async requestDraft(user: User, leadId: string, opts: { kind?: 'first' | 'reply'; instructions?: string }) {
    const lead = await this.leads.getForUser(user, leadId);
    if (!lead.email) throw badRequest('This lead has no email address');
    await this.provider(); // fail fast if no key
    const emails = await this.email.forLead(leadId);
    const lastIn = [...emails].reverse().find((e) => e.direction === 'in') ?? null;
    const kind = opts.kind ?? (lastIn ? 'reply' : 'first');
    const replyTo = kind === 'reply' ? lastIn?.id ?? null : null;
    const draft = await this.createRow(lead, kind, replyTo, opts.instructions ?? '', user.id);
    await this.fill(draft.id, lead, kind, replyTo, opts.instructions ?? '', user);
    return (await this.get(draft.id))!;
  }

  private async createRow(lead: Lead, kind: 'first' | 'reply', replyTo: string | null, instructions: string, userId: string | null) {
    // A new draft replaces older unedited ones for the same lead.
    await this.sql`update ai_drafts set status = 'discarded', updated_at = now()
      where lead_id = ${lead.id} and status in ('ready', 'failed') and not edited`;
    const photoIds = kind === 'first' ? await this.photosFor(lead) : [];
    const [d] = await this.sql<Draft[]>`insert into ai_drafts (project_id, lead_id, kind, reply_to_email_id, instructions, created_by, photo_ids)
      values (${lead.project_id}, ${lead.id}, ${kind}, ${replyTo}, ${instructions}, ${userId}, ${photoIds}::uuid[]) returning *`;
    return d;
  }

  /** Photos of the car the lead asked about, up to the email size limit. */
  private async photosFor(lead: Lead): Promise<string[]> {
    const car = await this.inventory.matchCar(lead.project_id, lead.vehicle_interest);
    if (!car) return [];
    const ids: string[] = [];
    let bytes = 0;
    for (const p of await this.inventory.photos(car.id)) {
      if (bytes + p.size_bytes > MAX_ATTACHMENT_BYTES) break;
      bytes += p.size_bytes;
      ids.push(p.id);
    }
    return ids;
  }

  private async fill(draftId: string, lead: Lead, kind: 'first' | 'reply', replyToEmailId: string | null,
    instructions: string, user: User | null) {
    try {
      const provider = await this.provider();
      const [row] = await this.sql<{ photo_ids: string[] }[]>`select photo_ids from ai_drafts where id = ${draftId}`;
      const user_prompt = await this.buildPrompt(lead, kind, replyToEmailId, instructions, user, row?.photo_ids ?? []);
      const out = await provider.draft({ system: SYSTEM_PROMPT, user: user_prompt });
      await this.sql`update ai_drafts set status = 'ready', subject = ${out.subject}, body = ${out.body},
        provider = ${provider.name}, model = ${provider.model}, error = null, updated_at = now() where id = ${draftId}`;
    } catch (e) {
      await this.sql`update ai_drafts set status = 'failed', error = ${(e as Error).message}, updated_at = now()
        where id = ${draftId}`;
    }
  }

  async buildPrompt(lead: Lead, kind: 'first' | 'reply', replyToEmailId: string | null, instructions: string, user: User | null, photoIds: string[] = []) {
    const project = await this.core.getProject(lead.project_id);
    if (!project) throw notFound('Project not found');
    const [guide, templates, cars, timeline, emails, global, projectVars] = await Promise.all([
      this.guide(lead.project_id), this.templates.list(lead.project_id),
      this.inventory.list(lead.project_id, true), this.leads.timeline(lead.id), this.email.forLead(lead.id),
      this.globalInstructions(), this.variableValues(lead.project_id),
    ]);
    const assigned = user ?? (lead.assigned_to ? await this.core.getUser(lead.assigned_to) : null);
    const vars: Record<string, string> = {
      ...projectVars,
      first_name: lead.first_name, last_name: lead.last_name, vehicle: lead.vehicle_interest,
      salesperson: assigned?.name ?? '', project_name: project.name, dealership: project.dealership || project.name,
      address: project.address, website: project.website,
    };
    const fill = (t: string) => fillVariables(t, vars);
    const replyTo = replyToEmailId ? emails.find((e) => e.id === replyToEmailId) ?? null : null;
    return buildUserPrompt({
      kind,
      dealership: { name: project.name, dealership: project.dealership, website: project.website, address: project.address },
      globalInstructions: fill(global),
      guide: fill(guide.guide),
      templates: templates.map((t) => ({ name: t.name, subject: fill(t.subject), body: fill(t.body) })),
      inventory: cars.map(InventoryService.describe),
      lead: { firstName: lead.first_name, lastName: lead.last_name, email: lead.email, phone: lead.phone,
        vehicleInterest: lead.vehicle_interest, source: lead.source, status: lead.status },
      inquiries: timeline.filter((e) => e.kind === 'inquiry').map((e) => ({
        at: e.created_at, message: String(e.body.message ?? ''), vehicleInterest: String(e.body.vehicleInterest ?? ''),
        source: String(e.body.source ?? ''),
      })),
      emails: emails.filter((e) => e.id !== replyToEmailId).map((e) => ({ direction: e.direction, at: e.created_at, subject: e.subject, text: e.text_body })),
      replyTo: replyTo ? { subject: replyTo.subject, text: replyTo.text_body } : null,
      instructions,
      salesperson: assigned?.name,
      attachedPhotos: await this.photoNote(photoIds),
    });
  }

  private async photoNote(ids: string[]): Promise<string | null> {
    if (!ids.length) return null;
    const photos = await this.inventory.getPhotos(ids);
    const car = photos[0] ? await this.inventory.get(photos[0].car_id) : null;
    return car ? `${photos.length} photo${photos.length > 1 ? 's' : ''} of the ${InventoryService.describe(car)}` : `${photos.length} car photo(s)`;
  }

  async edit(user: User, id: string, patch: { subject?: string; body?: string; photo_ids?: string[] }) {
    const { draft, lead } = await this.getForUser(user, id);
    if (draft.status !== 'ready' && draft.status !== 'failed') throw badRequest('This draft can no longer be edited');
    let photoIds = draft.photo_ids;
    if (patch.photo_ids) {
      const ok = new Set((await this.inventory.getPhotos(patch.photo_ids)).filter((p) => p.project_id === lead.project_id).map((p) => p.id));
      photoIds = patch.photo_ids.filter((x) => ok.has(x));
    }
    const textChanged = patch.subject !== undefined || patch.body !== undefined;
    const [d] = await this.sql<Draft[]>`update ai_drafts set subject = ${patch.subject ?? draft.subject},
      body = ${patch.body ?? draft.body}, photo_ids = ${photoIds}::uuid[],
      status = case when ${textChanged} then 'ready' else status end,
      edited = edited or ${textChanged}, updated_at = now() where id = ${id} returning *`;
    return d;
  }

  async discard(user: User, id: string) {
    const { draft } = await this.getForUser(user, id);
    if (draft.status === 'sent') throw badRequest('This draft was already sent');
    await this.sql`update ai_drafts set status = 'discarded', updated_at = now() where id = ${id}`;
  }

  /** The only way a draft leaves the CRM: a person presses Send. The project signature is added here. */
  async send(user: User, id: string, patch: { subject?: string; body?: string } = {}) {
    const { draft, lead } = await this.getForUser(user, id);
    if (draft.status !== 'ready') throw badRequest(draft.status === 'sent' ? 'Already sent' : 'Draft is not ready');
    const subject = (patch.subject ?? draft.subject).trim();
    const body = (patch.body ?? draft.body).trim();
    if (!subject || !body) throw badRequest('Subject and body are required');
    // Claim the draft first so a double click cannot send twice.
    const claimed = await this.sql`update ai_drafts set status = 'generating', updated_at = now()
      where id = ${id} and status = 'ready' returning id`;
    if (!claimed.length) throw badRequest('This draft is already being sent');
    try {
      const signature = await this.templates.signature(lead.project_id);
      const text = signature.trim() ? `${body}\n\n${signature.trim()}` : body;
      const attachments = await this.inventory.attachments(lead.project_id, draft.photo_ids);
      const email = await this.email.sendToLead(lead, user.id, { subject, text, replyToEmailId: draft.reply_to_email_id, attachments });
      const edited = draft.edited || subject !== draft.subject || body !== draft.body;
      await this.sql`update ai_drafts set status = 'sent', subject = ${subject}, body = ${body}, edited = ${edited},
        sent_email_id = ${email.id}, updated_at = now() where id = ${id}`;
      return email;
    } catch (e) {
      await this.sql`update ai_drafts set status = 'ready', updated_at = now() where id = ${id}`;
      throw e;
    }
  }
}
