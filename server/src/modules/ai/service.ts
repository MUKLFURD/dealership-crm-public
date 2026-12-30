import type { Sql } from '../../db.js';
import type { EventBus } from '../../shared/events.js';
import type { SecretBox } from '../../shared/crypto.js';
import { workspaceOf, type CoreService, type User } from '../core/service.js';
import type { LeadsService, Lead } from '../leads/service.js';
import { MAX_ATTACHMENT_BYTES, type EmailService } from '../email/service.js';
import { htmlToText } from '../email/html.js';
import type { TemplatesService } from '../templates/service.js';
import { InventoryService } from '../inventory/service.js';
import { makeProvider, AiRefusedError, type LlmProvider, type ProviderName, DEFAULT_MODELS } from './providers.js';
import { buildUserPrompt, SYSTEM_PROMPT } from './prompt.js';
import { draftToHtml, draftToText, htmlToDraft, isFormatted } from './format.js';
import { VARIABLES, fillVariables, varKey } from './variables.js';
import { renderSignature, renderHtmlSignature, SIGNATURE_STYLES, DEFAULT_LINES, isStyle, isReady } from './signatures.js';
import { areaInfo } from '../../shared/areaCodes.js';
import { stripQuoted } from './prompt.js';
import type { Project } from '../core/service.js';
import { badRequest, notFound } from '../../shared/errors.js';

export type DraftKind = 'first' | 'reply' | 'followup';
export interface AiSettings { provider: ProviderName; model: string; apiKeyEnc: string | null; baseUrl?: string }
export interface Draft {
  id: string; project_id: string; lead_id: string; kind: DraftKind; reply_to_email_id: string | null;
  status: 'generating' | 'ready' | 'failed' | 'sent' | 'discarded'; subject: string; body: string;
  instructions: string; provider: string; model: string; error: string | null; edited: boolean;
  sent_email_id: string | null; created_by: string | null; created_at: Date; updated_at: Date;
  photo_ids: string[]; prompt: string;
  /** The body as the editor shows it (body itself holds the AI's **bold**, ## heading and - list marks). */
  body_html: string;
}
/** Adds body_html to a row from ai_drafts. */
const shown = (d: Draft): Draft => ({ ...d, body_html: d.body ? draftToHtml(d.body) : '' });
export interface QueueItem {
  section: DraftKind; lead: Lead; draft: Draft | null;
  lastIn: { id: string; subject: string; created_at: Date } | null; since: Date;
}
export interface Guide { guide: string; auto_first_draft: boolean; auto_reply_draft: boolean;
  /** a follow-up email every 2 days to leads without a phone number */ auto_followup_draft: boolean }

/** Background drafts that talk to the AI at the same time; more at once trips the provider's rate limits. */
const BACKGROUND_SLOTS = 2;
/** Tries per background draft before it is marked failed. */
const BACKGROUND_TRIES = 3;
/** Follow-up emails started per round; the rest come in the next one. */
const FOLLOWUPS_PER_ROUND = 50;
/** Wait before trying a follow-up email again that the AI could not write. */
const FOLLOWUP_RETRY_MS = 60 * 60 * 1000;
/** A draft still 'generating' after this long was cut off (e.g. a restart) and can be written again. */
const STUCK_MS = 10 * 60 * 1000;

type ProviderFactory = (s: { provider: ProviderName; model: string; apiKey: string; baseUrl?: string }) => LlmProvider;

/** AI drafts: writes first emails and replies from the project's guide. Never sends anything by itself. */
export class AiService {
  private pending = new Set<Promise<unknown>>();
  private active = 0;
  private waiting: (() => void)[] = [];
  /** Wait before retrying a failed background draft (grows with each try). Tests set it to 0. */
  retryDelayMs = 3000;
  /** The guides from the workspace's sales library that are on (set when the modules are wired together). */
  salesGuides: (workspaceId: string) => Promise<string> = async () => '';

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
    // once anyone writes, a follow-up still waiting to be sent is out of date
    const dropFollowUp = (leadId: string, status: string[]) => this.sql`update ai_drafts set status = 'discarded', updated_at = now()
      where lead_id = ${leadId} and kind = 'followup' and status in ${this.sql(status)}`;
    events.on('email.sent', async ({ leadId }) => { await dropFollowUp(leadId, ['ready', 'failed']); }); // not 'generating': that is the one being sent
    events.on('email.received', async ({ leadId, projectId, emailId }) => {
      await dropFollowUp(leadId, ['ready', 'failed', 'generating']);
      const g = await this.guide(projectId);
      if (g.auto_reply_draft) await this.autoDraft(leadId, 'reply', emailId);
    });
  }

  /** Resolves when background drafts are done (used by tests and graceful shutdown). */
  async idle() {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  // ---- settings (each workspace has its own; admin) ----
  async settings(workspaceId: string): Promise<AiSettings> {
    return (await this.core.getWorkspaceSetting<AiSettings>(workspaceId, 'ai')) ?? { provider: 'claude', model: DEFAULT_MODELS.claude, apiKeyEnc: null };
  }

  async publicSettings(workspaceId: string) {
    const s = await this.settings(workspaceId);
    return { provider: s.provider, model: s.model, base_url: s.baseUrl ?? '', has_api_key: !!s.apiKeyEnc };
  }

  async saveSettings(workspaceId: string, input: { provider: ProviderName; model?: string; apiKey?: string; baseUrl?: string }) {
    const cur = await this.settings(workspaceId);
    let baseUrl = '';
    if (input.provider === 'custom') {
      baseUrl = (input.baseUrl ?? cur.baseUrl ?? '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
      if (!/^https?:\/\/[^\s]+$/.test(baseUrl)) throw badRequest('Enter the AI link, starting with https://');
    }
    const endpointChanged = input.provider !== cur.provider || baseUrl !== (cur.baseUrl ?? '');
    if (endpointChanged && !input.apiKey) throw badRequest('Paste the API key for this provider');
    const model = input.model?.trim() || (input.provider !== cur.provider ? DEFAULT_MODELS[input.provider] : cur.model);
    if (!model) throw badRequest('Enter a model name');
    await this.core.setWorkspaceSetting(workspaceId, 'ai', {
      provider: input.provider, model, baseUrl: baseUrl || undefined,
      apiKeyEnc: input.apiKey ? this.box.encrypt(input.apiKey.trim()) : cur.apiKeyEnc,
    } satisfies AiSettings);
    return this.publicSettings(workspaceId);
  }

  private async provider(workspaceId: string): Promise<LlmProvider> {
    const s = await this.settings(workspaceId);
    if (!s.apiKeyEnc) throw badRequest('An admin needs to add an AI API key in Admin settings');
    return this.providerFactory({ provider: s.provider, model: s.model, apiKey: this.box.decrypt(s.apiKeyEnc), baseUrl: s.baseUrl });
  }

  /** For the voice AI, which only works with OpenAI: this workspace's key, if it is one from OpenAI itself. */
  async openAiKey(workspaceId: string): Promise<string | null> {
    const s = await this.settings(workspaceId);
    return s.provider === 'openai' && s.apiKeyEnc ? this.box.decrypt(s.apiKeyEnc) : null;
  }

  async testProvider(workspaceId: string) {
    const provider = await this.provider(workspaceId);
    try {
      const out = await provider.draft({ system: SYSTEM_PROMPT, user: '# Task\nThis is a settings test. Write a two-sentence email thanking a customer named Sam for their interest in a used sedan.' });
      return { ok: true, subject: out.subject, body: draftToText(out.body) };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  // ---- global instructions (every project in the workspace; admins change them) ----
  async globalInstructions(workspaceId: string): Promise<string> {
    return (await this.core.getWorkspaceSetting<string>(workspaceId, 'ai_global_instructions')) ?? '';
  }

  async saveGlobalInstructions(workspaceId: string, text: string) {
    await this.core.setWorkspaceSetting(workspaceId, 'ai_global_instructions', text);
    return text;
  }

  // ---- variables ----
  /** Every [variable] the CRM fills in by itself, in groups. */
  variableList() {
    return { variables: VARIABLES };
  }

  // ---- policies (per project) ----
  async policies(projectId: string): Promise<Policies> {
    const [r] = await this.sql<Policies[]>`select ${this.sql(POLICY_FIELDS as unknown as string[])} from project_policies where project_id = ${projectId}`;
    return r ?? (Object.fromEntries(POLICY_FIELDS.map((f) => [f, ''])) as unknown as Policies);
  }

  async policyText(projectId: string): Promise<string> {
    const p = await this.policies(projectId);
    return POLICY_FIELDS.filter((f) => p[f]?.trim()).map((f) => `${POLICY_LABELS[f]}: ${p[f].trim()}`).join('\n');
  }

  async savePolicies(projectId: string, p: Partial<Policies>) {
    const row = { ...(await this.policies(projectId)), ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) };
    await this.sql`insert into project_policies ${this.sql({ project_id: projectId, ...row })}
      on conflict (project_id) do update set ${this.sql({ ...row, updated_at: new Date() })}`;
    return this.policies(projectId);
  }

  /**
   * Values for every [variable], keyed by lower-case name. lead is optional (signature previews have none).
   * Also fills the old {{snake_case}} names that have no bracket version.
   */
  async valuesFor(project: Project, salesperson: User | null, lead: Lead | null = null): Promise<Record<string, string>> {
    const [car, mailbox, pol, timeline, emails] = await Promise.all([
      lead ? this.inventory.matchCar(project.id, lead.vehicle_interest) : null,
      this.email.mailbox(project.id), this.policies(project.id),
      lead ? this.leads.timeline(lead.id) : [], lead ? this.email.forLead(lead.id) : [],
    ]);
    const s = (v: unknown) => (v == null ? '' : String(v).trim());
    const message = [...timeline].reverse().find((e) => e.kind === 'inquiry' && s(e.body.message))?.body.message;
    const history = emails.slice(-10).map((e) =>
      `${e.direction === 'in' ? 'Customer' : 'Dealership'} (${e.created_at.toISOString().slice(0, 10)}), ${e.subject}:\n${stripQuoted(e.text_body).slice(0, 2000)}`).join('\n\n');
    const policyText = POLICY_FIELDS.filter((f) => s(pol[f])).map((f) => `${POLICY_LABELS[f]}: ${s(pol[f])}`).join('\n');
    const values: Record<string, string> = {
      // Name and email come from the project's mailbox (who the customer sees the email from); the CRM login is only a fallback.
      'salesperson name': s(mailbox?.from_name) || s(salesperson?.name), 'salesperson title': s(salesperson?.title),
      'salesperson email': s(mailbox?.email) || s(salesperson?.email),
      'dealership name': s(project.dealership || project.name), 'dealership phone': s(project.phone), 'dealership website': s(project.website),
      'dealership street address': s(project.street), 'dealership city': s(project.city), 'dealership state or region': s(project.region),
      'dealership postal code': s(project.postal_code), 'dealership country': s(project.country), 'email disclaimer': s(project.disclaimer),

      'customer first name': s(lead?.first_name), 'customer full name': [lead?.first_name, lead?.last_name].filter(Boolean).join(' '),
      'customer email': s(lead?.email), 'customer location': areaInfo(lead?.phone)?.stateName ?? '',
      'customer destination postal code': s(lead?.postal_code), 'customer message': s(message), 'conversation history': history,

      'year': s(car?.year), 'car': car ? [car.make, car.model].filter(Boolean).join(' ') : s(lead?.vehicle_interest), 'trim': s(car?.trim),
      'price': car?.price ? `$${Number(car.price).toLocaleString('en-US')}` : '', 'listing url': s(car?.listing_url),
      'stock number': s(car?.stock_number), 'vin': s(car?.vin),
      'mileage': car?.mileage != null ? `${car.mileage.toLocaleString('en-US')} miles` : '',
      'exterior color': s(car?.color), 'interior color': s(car?.interior_color), 'engine': s(car?.engine),
      'transmission': s(car?.transmission), 'drivetrain': s(car?.drivetrain), 'vehicle location': s(car?.location),
      'confirmed availability': car ? (car.available ? 'It is available.' : 'It is no longer available.') : '',
      'verified condition': s(car?.condition), 'verified vehicle history': s(car?.history),
      'verified vehicle details': s(car?.details), 'confirmed warranty information': s(car?.warranty),

      'confirmed shipping policy': s(pol.shipping), 'confirmed trade-in policy': s(pol.trade_in),
      'confirmed financing options': s(pol.financing_options), 'confirmed outside financing policy': s(pol.outside_financing),
      'confirmed in-house financing policy': s(pol.in_house_financing), 'minimum down payment': s(pol.min_down_payment),
      'financing term options': s(pol.term_options), 'financing apr': s(pol.apr),
      'confirmed financing conditions': s(pol.financing_conditions), 'additional confirmed business policies': s(pol.additional),
      'confirmed business policies': policyText,

      // old names with no bracket version
      last_name: s(lead?.last_name), customer_phone: s(lead?.phone), lead_source: s(lead?.source),
      car_make: s(car?.make), car_model: s(car?.model), project_name: project.name, address: s(project.address),
      sender_name: s(mailbox?.from_name || salesperson?.name),
    };
    for (const v of VARIABLES) if (!(varKey(v.name) in values)) throw new Error(`No value source for [${v.name}]`);
    return values;
  }

  // ---- signatures ----
  /** The project's signature, filled for the person sending (and the lead, for a custom one). */
  async signatureFor(projectId: string, sender: User | null, lead: Lead | null = null) {
    const project = await this.core.getProject(projectId);
    if (!project) throw notFound('Project not found');
    const sig = await this.templates.signature(projectId);
    const values = await this.valuesFor(project, sender, lead);
    const style = isStyle(sig.style) ? sig.style : 'simple';
    if (style === 'custom' && sig.custom_format === 'html') return renderHtmlSignature(values, sig.html_body);
    return renderSignature(style, values, style === 'custom' ? sig.body : sig.edits[style] ?? '');
  }

  /** The 4 ready-made signatures (shown with the viewer's own details), their lines, and the current choice. */
  async signatureOptions(projectId: string, viewer: User) {
    const project = await this.core.getProject(projectId);
    if (!project) throw notFound('Project not found');
    const sig = await this.templates.signature(projectId);
    const values = await this.valuesFor(project, viewer);
    return {
      style: sig.style, body: sig.body, html_body: sig.html_body, custom_format: sig.custom_format,
      options: SIGNATURE_STYLES.map((o) => {
        const edited = sig.edits[o.style]?.trim() ? sig.edits[o.style] : null;
        return { ...o, lines: edited ?? DEFAULT_LINES[o.style], default_lines: DEFAULT_LINES[o.style], edited: !!edited,
          html: renderSignature(o.style, values, edited ?? '').html };
      }),
      custom_html: (sig.custom_format === 'html' ? renderHtmlSignature(values, sig.html_body) : renderSignature('custom', values, sig.body)).html,
    };
  }

  /** Live preview while someone edits the lines of a signature. */
  async previewSignature(projectId: string, viewer: User, style: string, lines: string, format: 'text' | 'html' = 'text') {
    if (!isStyle(style)) throw badRequest('Unknown signature style');
    const project = await this.core.getProject(projectId);
    if (!project) throw notFound('Project not found');
    const values = await this.valuesFor(project, viewer);
    return style === 'custom' && format === 'html' ? renderHtmlSignature(values, lines) : renderSignature(style, values, lines);
  }

  /**
   * edits: new lines for any ready-made styles; an empty string or the default lines resets that style.
   * html: the custom HTML signature and whether the custom one is HTML (left as they were when not given).
   */
  async saveSignature(projectId: string, user: User, style: string, body: string, edits?: Record<string, string>,
    html?: { html_body?: string; custom_format?: 'text' | 'html' }) {
    if (!isStyle(style)) throw badRequest('Unknown signature style');
    const cur = await this.templates.signature(projectId);
    const next = { ...cur.edits };
    for (const [k, v] of Object.entries(edits ?? {})) {
      if (!isReady(k)) throw badRequest('Unknown signature style');
      if (!v.trim() || v.trim() === DEFAULT_LINES[k]) delete next[k]; else next[k] = v;
    }
    await this.templates.setSignature(projectId, user.id, { style, body, edits: next,
      html_body: html?.html_body ?? cur.html_body, custom_format: html?.custom_format ?? cur.custom_format });
    return this.signatureOptions(projectId, user);
  }

  // ---- guide (per project) ----
  async guide(projectId: string): Promise<Guide> {
    const [g] = await this.sql<Guide[]>`select guide, auto_first_draft, auto_reply_draft, auto_followup_draft from project_ai_guides where project_id = ${projectId}`;
    return g ?? { guide: '', auto_first_draft: true, auto_reply_draft: true, auto_followup_draft: true };
  }

  async saveGuide(projectId: string, userId: string, g: Partial<Guide>) {
    const cur = await this.guide(projectId);
    const next = { ...cur, ...Object.fromEntries(Object.entries(g).filter(([, v]) => v !== undefined)) } as Guide;
    await this.sql`insert into project_ai_guides (project_id, guide, auto_first_draft, auto_reply_draft, auto_followup_draft, updated_by)
      values (${projectId}, ${next.guide}, ${next.auto_first_draft}, ${next.auto_reply_draft}, ${next.auto_followup_draft}, ${userId})
      on conflict (project_id) do update set guide = excluded.guide, auto_first_draft = excluded.auto_first_draft,
        auto_reply_draft = excluded.auto_reply_draft, auto_followup_draft = excluded.auto_followup_draft, updated_by = excluded.updated_by, updated_at = now()`;
    return next;
  }

  // ---- drafts ----
  /**
   * The send queue, in three parts:
   * - first: new leads with a ready first-email draft;
   * - followup: leads without a phone number that did not answer our last email, 2 days later;
   * - reply: leads whose latest email is from the customer, with the AI's suggested reply when there is one.
   * Leads without an email address and spam are left out. First emails go newest first, replies oldest first so nobody waits. mine: only leads assigned to the user.
   */
  async queue(user: User, f: { projectId?: string; mine?: boolean }): Promise<QueueItem[]> {
    const ids = await this.core.projectIdsFor(user);
    if (ids.length === 0) return [];
    if (f.projectId && !ids.includes(f.projectId)) return [];
    const scope = f.projectId ? [f.projectId] : ids;
    const sql = this.sql;
    const [drafts, waiting] = await Promise.all([
      sql<Draft[]>`select distinct on (lead_id) * from ai_drafts
        where status = 'ready' and project_id in ${sql(scope)}
        order by lead_id, created_at desc`,
      this.email.awaitingReply(scope),
    ]);
    const draftBy = new Map(drafts.map((d) => [d.lead_id, shown(d)]));
    const leads = new Map((await this.leads.getMany([...new Set([...drafts.map((d) => d.lead_id), ...waiting.map((w) => w.lead_id)])])).map((l) => [l.id, l]));
    const items: QueueItem[] = [];
    for (const w of waiting) {
      const d = draftBy.get(w.lead_id);
      items.push({ section: 'reply', lead: leads.get(w.lead_id)!, draft: d && d.reply_to_email_id === w.email_id ? d : null,
        lastIn: { id: w.email_id, subject: w.subject, created_at: w.created_at }, since: w.created_at });
    }
    const waitingIds = new Set(waiting.map((w) => w.lead_id));
    // someone wrote to the lead themselves after this draft was made: it must not go out as a second first email
    const lastWrote = await this.email.lastWrote(drafts.map((d) => d.lead_id));
    const stale = (d: Draft) => +(lastWrote.get(d.lead_id) ?? 0) > +d.created_at;
    for (const d of draftBy.values()) {
      if (d.kind === 'first' && !waitingIds.has(d.lead_id) && !stale(d) && leads.get(d.lead_id)?.status !== 'lost') items.push({ section: 'first', lead: leads.get(d.lead_id)!, draft: d, lastIn: null, since: d.created_at });
    }
    const followUps = [...draftBy.values()].filter((d) => d.kind === 'followup' && !waitingIds.has(d.lead_id) && !stale(d) && leads.has(d.lead_id));
    // the lead may have changed since it was written: a phone number, a comment, taken off for today...
    const { due } = await this.dueFollowUps(followUps.map((d) => leads.get(d.lead_id)!));
    for (const lead of due) items.push({ section: 'followup', lead, draft: draftBy.get(lead.id)!, lastIn: null, since: draftBy.get(lead.id)!.created_at });
    const part = { first: 0, followup: 1, reply: 2 };
    return items
      .filter((r) => r.lead && r.lead.email && !r.lead.is_spam && (!f.mine || r.lead.assigned_to === user.id))
      .sort((a, b) => (a.section !== b.section ? part[a.section] - part[b.section] : a.section === 'first' ? +b.since - +a.since : +a.since - +b.since))
      .slice(0, 300);
  }

  /** First emails the AI is still writing in a project (the Mail page checks back until they are done). */
  async draftingCount(user: User, projectId: string): Promise<number> {
    if (!(await this.core.canAccessProject(user, projectId))) return 0;
    const [r] = await this.sql<{ n: number }[]>`select count(*)::int as n from ai_drafts
      where project_id = ${projectId} and kind = 'first' and status = 'generating'
        and updated_at > ${new Date(Date.now() - STUCK_MS)} and sent_email_id is null`;
    return r.n;
  }

  /** A template with this lead's [variables] filled in; ones with no value stay in brackets for the user to fill. */
  async fillTemplate(user: User, leadId: string, templateId: string) {
    const lead = await this.leads.getForUser(user, leadId);
    const t = await this.templates.get(templateId);
    if (!t || t.project_id !== lead.project_id) throw notFound('Template not found');
    const project = await this.core.getProject(lead.project_id);
    if (!project) throw notFound('Project not found');
    const vars = await this.valuesFor(project, user, lead);
    return { subject: fillVariables(t.subject, vars), body: fillVariables(t.body, vars) };
  }

  async listForLead(leadId: string): Promise<Draft[]> {
    return (await this.sql<Draft[]>`select * from ai_drafts where lead_id = ${leadId} and status <> 'discarded'
      order by created_at desc`).map(shown);
  }

  async get(id: string): Promise<Draft | null> {
    const [d] = await this.sql<Draft[]>`select * from ai_drafts where id = ${id}`;
    return d ? shown(d) : null;
  }

  async getForUser(user: User, id: string): Promise<{ draft: Draft; lead: Lead }> {
    const draft = await this.get(id);
    if (!draft) throw notFound('Draft not found');
    const lead = await this.leads.getForUser(user, draft.lead_id);
    return { draft, lead };
  }

  /** Background draft after a new lead or an incoming email. Skips quietly when email or AI is not set up. */
  private async autoDraft(leadId: string, kind: DraftKind, replyToEmailId: string | null) {
    const lead = await this.leads.get(leadId);
    if (!lead?.email || lead.is_spam) return;
    if (!(await this.email.isReady(lead.project_id))) return;
    const project = await this.core.getProject(lead.project_id);
    if (!project || !(await this.settings(project.workspace_id)).apiKeyEnc) return;
    await this.background(lead, kind, replyToEmailId);
  }

  private async dueFollowUps(leads: Lead[]) {
    const mail = await this.email.unanswered(leads.map((l) => l.id));
    return { mail, due: await this.leads.dueFollowUpEmail(leads.filter((l) => mail.has(l.id)), mail) };
  }

  /**
   * Run every few minutes: has the AI write a follow-up email for each lead that is due one (leads/followup.ts). It waits
   * on the Mail page for someone to send it. Discarding it means no follow-up until the next email with that lead.
   * Returns how many are being written.
   */
  async draftFollowUps(): Promise<number> {
    let n = 0;
    for (const projectId of await this.email.readyProjects()) {
      if (!(await this.guide(projectId)).auto_followup_draft) continue;
      const project = await this.core.getProject(projectId);
      if (!project || !(await this.settings(project.workspace_id)).apiKeyEnc) continue;
      const { mail, due } = await this.dueFollowUps(await this.leads.emailOnly(projectId));
      if (!due.length) continue;
      const drafts = await this.sql<Pick<Draft, 'lead_id' | 'status' | 'created_at' | 'updated_at'>[]>`select lead_id, status, created_at, updated_at
        from ai_drafts where kind = 'followup' and lead_id in ${this.sql(due.map((l) => l.id))}`;
      for (const lead of due) {
        const { last_id, out } = mail.get(lead.id)!;
        const lastOut = Math.max(...out.map(Number));
        const has = drafts.some((d) => d.lead_id === lead.id && +d.created_at > lastOut && (d.status === 'failed' ? Date.now() - +d.updated_at < FOLLOWUP_RETRY_MS
          : d.status !== 'generating' || Date.now() - +d.updated_at < STUCK_MS));
        if (has) continue;
        if (n >= FOLLOWUPS_PER_ROUND) return n;
        await this.background(lead, 'followup', last_id);
        n++;
      }
    }
    return n;
  }

  /** Creates the draft row now; the AI writes it in the background, a few at a time, retrying on errors. */
  private async background(lead: Lead, kind: DraftKind, replyToEmailId: string | null) {
    // (a follow-up that failed stays marked failed: discarded means a person did not want it)
    const draft = await this.createRow(lead, kind, replyToEmailId, '', null, undefined, kind === 'followup');
    const run = this.inSlot(() => this.fill(draft.id, lead, kind, replyToEmailId, '', null, null, BACKGROUND_TRIES));
    this.pending.add(run);
    run.finally(() => this.pending.delete(run));
  }

  private async inSlot<T>(fn: () => Promise<T>): Promise<T> {
    while (this.active >= BACKGROUND_SLOTS) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try { return await fn(); } finally { this.active--; this.waiting.shift()?.(); }
  }

  /**
   * "Check for missing first emails" on the Mail page: new leads that never got an email and have no
   * first email ready (the AI failed, it was cut off, or the lead came in before AI was set up) get one written now.
   * Only leads from the last 30 days, at most 100 per press. Returns how many are being written.
   */
  async refreshFirstDrafts(user: User, f: { projectId: string; mine?: boolean }): Promise<{ drafting: number }> {
    if (!(await this.core.canAccessProject(user, f.projectId))) throw notFound('Project not found');
    if (!(await this.email.isReady(f.projectId))) throw badRequest('Set up the project mailbox first');
    await this.provider(workspaceOf(user)); // fail fast if no key
    const sql = this.sql;
    const stuck = new Date(Date.now() - STUCK_MS);
    const ids = await sql<{ id: string }[]>`select l.id from leads l
      where l.project_id = ${f.projectId} and l.status = 'new' and l.email is not null and not l.is_spam
        and l.created_at > now() - interval '30 days'
        ${f.mine ? sql`and l.assigned_to = ${user.id}` : sql``}
        and not exists (select 1 from emails e where e.lead_id = l.id)
        and not exists (select 1 from ai_drafts d where d.lead_id = l.id
          and (d.status in ('ready', 'sent') or (d.status = 'generating' and d.updated_at > ${stuck})))
      order by l.created_at limit 100`;
    if (!ids.length) return { drafting: 0 };
    // drafts cut off mid-write are replaced by the new ones
    await sql`update ai_drafts set status = 'failed', error = 'Interrupted', updated_at = now()
      where lead_id in ${sql(ids.map((r) => r.id))} and status = 'generating'`;
    for (const lead of await this.leads.getMany(ids.map((r) => r.id))) await this.background(lead, 'first', null);
    return { drafting: ids.length };
  }

  /**
   * A user asks for a draft (or a new version). Waits for the AI and returns the finished draft.
   * background: returns the draft at once, still 'generating'; the web app asks for it again until it is done. An AI answer can
   * take a minute, and a browser that waits on several of them has no connection left to open other emails.
   * The version before it stays until the new one is ready, so nothing is lost when the AI fails or the user goes to another email.
   */
  async requestDraft(user: User, leadId: string, opts: { kind?: DraftKind; instructions?: string;
    /** html: the email as it is in the editor, so the AI sees its formatting too. */
    current?: { subject: string; body: string; html?: string }; photoIds?: string[]; background?: boolean }) {
    const lead = await this.leads.getForUser(user, leadId);
    if (!lead.email) throw badRequest('This lead has no email address');
    await this.provider(workspaceOf(user)); // fail fast if no key
    const emails = await this.email.forLead(leadId);
    const lastIn = [...emails].reverse().find((e) => e.direction === 'in') ?? null;
    const last = emails.at(-1);
    // a change to the follow-up that is waiting is still a follow-up
    const following = last?.direction === 'out' && (await this.listForLead(leadId))[0]?.kind === 'followup';
    const kind = opts.kind ?? (following ? 'followup' : lastIn ? 'reply' : 'first');
    const replyTo = kind === 'followup' ? last?.id ?? null : kind === 'reply' ? lastIn?.id ?? null : null;
    const draft = await this.createRow(lead, kind, replyTo, opts.instructions ?? '', user.id, opts.photoIds, true);
    const run = this.write(draft.id, lead, kind, replyTo, opts.instructions ?? '', user,
      opts.current ? { subject: opts.current.subject, body: opts.current.html?.trim() ? htmlToDraft(opts.current.html) : opts.current.body } : null);
    if (!opts.background) return run;
    const kept = run.catch(() => {}); // fill() has saved what went wrong on the draft
    this.pending.add(kept);
    kept.finally(() => this.pending.delete(kept));
    return shown(draft);
  }

  /** Writes a draft a user asked for; only when it worked does it replace the version before it. */
  private async write(...args: Parameters<AiService['fill']>): Promise<Draft> {
    const [id, lead] = args;
    await this.fill(...args);
    const done = (await this.get(id))!;
    if (done.status === 'ready') await this.replaceOlder(lead.id, id);
    return done;
  }

  /** A new draft replaces older unedited ones for the same lead. */
  private async replaceOlder(leadId: string, newId: string) {
    await this.sql`update ai_drafts set status = 'discarded', updated_at = now()
      where lead_id = ${leadId} and status in ('ready', 'failed') and not edited
        and created_at < (select created_at from ai_drafts where id = ${newId})`;
  }

  /**
   * chosen: the pictures already on the email the user is working on (kept as they are); otherwise picked here.
   * keepOlder: leave the draft before it in place for now.
   */
  private async createRow(lead: Lead, kind: DraftKind, replyTo: string | null, instructions: string, userId: string | null,
    chosen?: string[], keepOlder = false) {
    const photoIds = chosen ? await this.projectPhotos(lead, chosen) : kind === 'first' ? await this.photosFor(lead) : [];
    const [d] = await this.sql<Draft[]>`insert into ai_drafts (project_id, lead_id, kind, reply_to_email_id, instructions, created_by, photo_ids)
      values (${lead.project_id}, ${lead.id}, ${kind}, ${replyTo}, ${instructions}, ${userId}, ${photoIds}::uuid[]) returning *`;
    if (!keepOlder) await this.replaceOlder(lead.id, d.id);
    return d;
  }

  /** Photos for a first email typed by hand; none once the lead has been emailed. */
  async firstEmailPhotos(lead: Lead): Promise<string[]> {
    if ((await this.email.forLead(lead.id)).some((e) => e.direction === 'out')) return [];
    return this.photosFor(lead);
  }

  /** Photos of the car the lead asked about, up to the email size limit. */
  private async photosFor(lead: Lead): Promise<string[]> {
    const car = await this.carAskedAbout(lead);
    return car ? this.carPhotoSet(car.id) : [];
  }

  /**
   * The car the lead asked about, for photos. The vehicle they picked on the form comes first. When that is blank,
   * their latest inquiry or email is read for a clear match (make and model, or model and year), so a trade-in
   * mentioned in passing is not mistaken for the car they want.
   */
  private async carAskedAbout(lead: Lead) {
    const interest = lead.vehicle_interest.trim();
    if (interest) return this.inventory.carForPhotos(lead.project_id, interest);
    const said = [
      ...(await this.leads.timeline(lead.id)).filter((e) => e.kind === 'inquiry')
        .map((e) => String(e.body.vehicleInterest ?? '') + '\n' + String(e.body.message ?? '')).reverse(),
      ...(await this.email.forLead(lead.id)).filter((e) => e.direction === 'in').map((e) => `${e.subject}\n${e.text_body}`).reverse(),
    ];
    for (const text of said) {
      const car = text.trim() ? await this.inventory.matchCar(lead.project_id, text) : null;
      if (car) return car;
    }
    return this.inventory.carForPhotos(lead.project_id, '');
  }

  /** One car's photos, in order, as many as fit in one email. */
  private async carPhotoSet(carId: string): Promise<string[]> {
    const ids: string[] = [];
    let bytes = 0;
    for (const p of await this.inventory.photos(carId)) {
      if (bytes + p.size_bytes > MAX_ATTACHMENT_BYTES) break;
      bytes += p.size_bytes;
      ids.push(p.id);
    }
    return ids;
  }

  /**
   * Every car in the lead's project that has photos, so the user can attach another car's photos when the draft
   * picked the wrong one. The car the lead asked about (if any) is marked and listed first.
   */
  async photoSets(lead: Lead): Promise<{ car_id: string; label: string; available: boolean; asked: boolean; photo_ids: string[] }[]> {
    const [cars, asked] = await Promise.all([this.inventory.list(lead.project_id), this.carAskedAbout(lead)]);
    const sets = [];
    for (const c of cars) {
      const photo_ids = await this.carPhotoSet(c.id);
      if (photo_ids.length) sets.push({ car_id: c.id, label: [c.year, c.make, c.model, c.trim].filter(Boolean).join(' ') || 'Car',
        available: c.available, asked: c.id === asked?.id, photo_ids });
    }
    return sets.sort((a, b) => Number(b.asked) - Number(a.asked) || Number(b.available) - Number(a.available));
  }

  private async fill(draftId: string, lead: Lead, kind: DraftKind, replyToEmailId: string | null,
    instructions: string, user: User | null, current: { subject: string; body: string } | null = null, tries = 1) {
    try {
      const project = await this.core.getProject(lead.project_id);
      if (!project) throw notFound('Project not found');
      const provider = await this.provider(project.workspace_id);
      const [row] = await this.sql<{ photo_ids: string[] }[]>`select photo_ids from ai_drafts where id = ${draftId}`;
      const user_prompt = await this.buildPrompt(lead, kind, replyToEmailId, instructions, user, row?.photo_ids ?? [], current);
      await this.sql`update ai_drafts set prompt = ${user_prompt} where id = ${draftId}`;
      let out: { subject: string; body: string };
      for (let n = 1; ; n++) {
        try {
          out = await provider.draft({ system: SYSTEM_PROMPT, user: user_prompt });
          break;
        } catch (e) {
          // a busy or flaky AI often works a moment later; a refusal will not
          if (n >= tries || e instanceof AiRefusedError) throw e;
          await new Promise((r) => setTimeout(r, this.retryDelayMs * n));
        }
      }
      // a follow-up goes on in the same conversation
      const parent = kind === 'followup' && replyToEmailId ? (await this.email.get(replyToEmailId))?.subject.trim() : '';
      if (parent) out = { ...out, subject: /^re:/i.test(parent) ? parent : `Re: ${parent}` };
      await this.sql`update ai_drafts set status = 'ready', subject = ${out.subject}, body = ${out.body},
        provider = ${provider.name}, model = ${provider.model}, error = null, updated_at = now()
        where id = ${draftId} and (kind <> 'followup' or status = 'generating')`; // the customer may have written meanwhile
    } catch (e) {
      await this.sql`update ai_drafts set status = 'failed', error = ${(e as Error).message}, updated_at = now()
        where id = ${draftId} and (kind <> 'followup' or status = 'generating')`;
    }
  }

  async buildPrompt(lead: Lead, kind: DraftKind, replyToEmailId: string | null, instructions: string, user: User | null,
    photoIds: string[] = [], current: { subject: string; body: string } | null = null) {
    const project = await this.core.getProject(lead.project_id);
    if (!project) throw notFound('Project not found');
    const [guide, templates, cars, timeline, emails, global, sales] = await Promise.all([
      this.guide(lead.project_id), this.templates.list({ projectId: lead.project_id }),
      this.inventory.list(lead.project_id, true), this.leads.timeline(lead.id), this.email.forLead(lead.id),
      this.globalInstructions(project.workspace_id), this.salesGuides(project.workspace_id),
    ]);
    const assigned = user ?? (lead.assigned_to ? await this.core.getUser(lead.assigned_to) : null);
    const vars = await this.valuesFor(project, assigned, lead);
    const car = await this.inventory.matchCar(lead.project_id, lead.vehicle_interest);
    const fill = (t: string) => fillVariables(t, vars);
    const replyTo = kind === 'reply' && replyToEmailId ? emails.find((e) => e.id === replyToEmailId) ?? null : null;
    return buildUserPrompt({
      kind,
      dealership: { name: project.name, dealership: project.dealership, website: project.website, address: project.address, phone: project.phone },
      policies: vars['confirmed business policies'],
      matchedCar: car ? InventoryService.fullDetails(car) : null,
      globalInstructions: fill(global),
      guide: fill(guide.guide),
      salesGuides: sales,
      templates: templates.map((t) => ({ name: t.name, subject: fill(t.subject), body: fill(t.body) })),
      inventory: cars.map(InventoryService.describe),
      lead: { firstName: lead.first_name, lastName: lead.last_name, email: lead.email, phone: lead.phone,
        vehicleInterest: lead.vehicle_interest, source: lead.source, status: lead.status },
      inquiries: timeline.filter((e) => e.kind === 'inquiry').map((e) => ({
        at: e.created_at, message: String(e.body.message ?? ''), vehicleInterest: String(e.body.vehicleInterest ?? ''),
        source: String(e.body.source ?? ''),
      })),
      emails: emails.filter((e) => e.id !== replyTo?.id).map((e) => ({ direction: e.direction, at: e.created_at, subject: e.subject, text: e.text_body })),
      replyTo: replyTo ? { subject: replyTo.subject, text: replyTo.text_body } : null,
      instructions,
      current,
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

  /** The given photos that belong to the lead's project, in the same order. */
  private async projectPhotos(lead: Lead, ids: string[]): Promise<string[]> {
    const ok = new Set((await this.inventory.getPhotos(ids)).filter((p) => p.project_id === lead.project_id).map((p) => p.id));
    return ids.filter((x) => ok.has(x));
  }

  async edit(user: User, id: string, patch: { subject?: string; body?: string; photo_ids?: string[] }) {
    const { draft, lead } = await this.getForUser(user, id);
    if (draft.status !== 'ready' && draft.status !== 'failed') throw badRequest('This draft can no longer be edited');
    let photoIds = draft.photo_ids;
    if (patch.photo_ids) photoIds = await this.projectPhotos(lead, patch.photo_ids);
    const textChanged = patch.subject !== undefined || patch.body !== undefined;
    const [d] = await this.sql<Draft[]>`update ai_drafts set subject = ${patch.subject ?? draft.subject},
      body = ${patch.body ?? draft.body}, photo_ids = ${photoIds}::uuid[],
      status = case when ${textChanged} then 'ready' else status end,
      edited = edited or ${textChanged}, updated_at = now() where id = ${id} returning *`;
    return shown(d);
  }

  async discard(user: User, id: string) {
    const { draft } = await this.getForUser(user, id);
    if (draft.status === 'sent') throw badRequest('This draft was already sent');
    await this.sql`update ai_drafts set status = 'discarded', updated_at = now() where id = ${id}`;
  }

  /** The only way a draft leaves the CRM: a person presses Send. The project signature is added here. */
  async send(user: User, id: string, patch: { subject?: string; body?: string; html?: string; photoIds?: string[]; uploadIds?: string[] } = {}) {
    const { draft, lead } = await this.getForUser(user, id);
    if (draft.status !== 'ready') throw badRequest(draft.status === 'sent' ? 'Already sent' : 'Draft is not ready');
    const subject = (patch.subject ?? draft.subject).trim();
    const source = (patch.body ?? draft.body).trim();
    const html = patch.html?.trim() ? patch.html : isFormatted(source) ? draftToHtml(source) : null;
    const body = html ? htmlToText(html) : source;
    if (!subject || !body) throw badRequest('Subject and body are required');
    // Claim the draft first so a double click cannot send twice.
    const claimed = await this.sql`update ai_drafts set status = 'generating', updated_at = now()
      where id = ${id} and status = 'ready' returning id`;
    if (!claimed.length) throw badRequest('This draft is already being sent');
    try {
      const signature = await this.signatureFor(lead.project_id, user, lead);
      const attachments = [
        ...await this.inventory.attachments(lead.project_id, patch.photoIds ?? draft.photo_ids),
        ...await this.email.uploadAttachments(lead.id, patch.uploadIds ?? []),
      ];
      const email = await this.email.sendToLead(lead, user.id, { subject, text: body, html, signature, replyToEmailId: draft.reply_to_email_id, attachments });
      const edited = draft.edited || subject !== draft.subject || body !== draftToText(draft.body);
      await this.sql`update ai_drafts set status = 'sent', subject = ${subject}, body = ${body}, edited = ${edited},
        sent_email_id = ${email.id}, updated_at = now() where id = ${id}`;
      return email;
    } catch (e) {
      await this.sql`update ai_drafts set status = 'ready', updated_at = now() where id = ${id}`;
      throw e;
    }
  }
}

export const POLICY_FIELDS = ['shipping', 'trade_in', 'financing_options', 'outside_financing', 'in_house_financing',
  'min_down_payment', 'term_options', 'apr', 'financing_conditions', 'additional'] as const;
export type Policies = Record<(typeof POLICY_FIELDS)[number], string>;
export const POLICY_LABELS: Policies = {
  shipping: 'Shipping', trade_in: 'Trade-in', financing_options: 'Financing options', outside_financing: 'Outside financing',
  in_house_financing: 'In-house financing', min_down_payment: 'Minimum down payment', term_options: 'Financing terms',
  apr: 'APR', financing_conditions: 'Financing conditions', additional: 'Other policies',
};
