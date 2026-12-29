import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import fstatic from '@fastify/static';
import { existsSync } from 'node:fs';
import type { Sql } from './db.js';
import type { Config } from './config.js';
import { EventBus } from './shared/events.js';
import { SecretBox } from './shared/crypto.js';
import { HttpError } from './shared/errors.js';
import { SESSION_COOKIE } from './shared/http.js';
import { CoreService } from './modules/core/service.js';
import { coreRoutes } from './modules/core/routes.js';
import { LeadsService } from './modules/leads/service.js';
import { leadsRoutes } from './modules/leads/routes.js';
import { IntakeService } from './modules/intake/service.js';
import { intakeRoutes } from './modules/intake/routes.js';
import { TemplatesService } from './modules/templates/service.js';
import { templatesRoutes } from './modules/templates/routes.js';
import { InventoryService } from './modules/inventory/service.js';
import { inventoryRoutes } from './modules/inventory/routes.js';
import { EmailService } from './modules/email/service.js';
import { emailRoutes } from './modules/email/routes.js';
import { MailService } from './modules/email/mail.js';
import { SavedDraftsService } from './modules/email/saved-drafts.js';
import { mailRoutes } from './modules/email/mail-routes.js';
import { realTransport, type MailTransport } from './modules/email/transport.js';
import { AiService } from './modules/ai/service.js';
import { aiRoutes } from './modules/ai/routes.js';
import { WeatherService, type Fetch } from './modules/weather/service.js';
import { weatherRoutes } from './modules/weather/routes.js';
import type { LlmProvider, ProviderName } from './modules/ai/providers.js';
import { AssistantService, type ChatModelFactory, type WebDeps } from './modules/assistant/service.js';
import { assistantRoutes } from './modules/assistant/routes.js';
import { CrmTools } from './modules/assistant/crm-tools.js';
import { ContactsService } from './modules/contacts/service.js';
import { contactsRoutes } from './modules/contacts/routes.js';
import { PhoneService } from './modules/phone/service.js';
import { phoneRoutes } from './modules/phone/routes.js';
import type { PhoneFetch } from './modules/phone/twilio.js';
import type { VoiceConnect } from './modules/phone/agent-talk.js';
import { agentRoutes } from './modules/phone/agent-routes.js';
import { Asterisk, type Pbx } from './modules/phone/pbx.js';
import { SalesService } from './modules/sales/service.js';
import { salesRoutes } from './modules/sales/routes.js';
import { sipTunnel } from './modules/phone/sip-tunnel.js';

export interface AppDeps {
  sql: Sql;
  config: Config;
  transport?: MailTransport;
  providerFactory?: (s: { provider: ProviderName; model: string; apiKey: string }) => LlmProvider;
  logger?: boolean;
  webDir?: string;
  weatherFetch?: Fetch;
  chatModelFactory?: ChatModelFactory;
  assistantWeb?: WebDeps;
  phoneFetch?: PhoneFetch;
  pbx?: Pbx;
  voiceConnect?: VoiceConnect;
  voiceFetch?: typeof fetch;
}

export interface Services {
  events: EventBus; core: CoreService; leads: LeadsService; intake: IntakeService; templates: TemplatesService;
  inventory: InventoryService; email: EmailService; ai: AiService; weather: WeatherService; assistant: AssistantService;
  contacts: ContactsService; mail: MailService; phone: PhoneService; sales: SalesService;
}

/** Local dev screens (Vite on localhost). Compares the host exactly, so localhost.example.com does not pass. */
function isLocalDevOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

/** Wires the modules together. Each module only gets the services it needs. */
export async function buildApp(deps: AppDeps): Promise<{ app: FastifyInstance; services: Services }> {
  const { sql, config } = deps;
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 2 * 1024 * 1024, trustProxy: true });
  const events = new EventBus((m, e) => app.log.error({ err: e }, m));
  const box = new SecretBox(config.appSecret);

  const core = new CoreService(sql, events);
  const leads = new LeadsService(sql, events, core);
  const intake = new IntakeService(sql, events, leads, (m, e) => app.log.error({ err: e }, m));
  const templates = new TemplatesService(sql, events);
  const inventory = new InventoryService(sql, config.uploadDir);
  // First start with the car library: save the cars projects already have.
  await inventory.backfillLibrary().catch((e) => app.log.error({ err: e }, 'car library backfill failed'));
  const email = new EmailService(sql, events, box, leads, deps.transport ?? realTransport, config.publicUrl, config.uploadDir,
    (m, e) => app.log.error({ err: e }, m));
  const mail = new MailService(sql, email, leads, deps.transport ?? realTransport, (m, e) => app.log.error({ err: e }, m));
  // lead-provider emails (ADF) go through intake like a website inquiry, so they are in the inquiry log too
  email.leadFromProviderEmail = async (projectId, adf) =>
    (await intake.receive(projectId, adf, { rawBody: adf, contentType: 'email (ADF)' })).leadId;
  // a scheduled email goes out with its sender's signature, like one sent by hand
  email.prepareScheduled = async (s, lead) => ({
    signature: await ai.signatureFor(lead.project_id, s.user_id ? await core.getUser(s.user_id) : null, lead),
    attachments: [...await inventory.attachments(lead.project_id, s.photo_ids), ...await email.uploadAttachments(lead.id, s.upload_ids)],
  });
  const ai = new AiService(sql, events, box, core, leads, email, templates, inventory, deps.providerFactory);
  const assistant = new AssistantService(sql, box, core, deps.chatModelFactory, deps.assistantWeb, new CrmTools(core, leads, email));
  const sales = new SalesService(sql, (ws, system, text) => assistant.write(ws, system, text), (m, e) => app.log.error({ err: e }, m));
  ai.salesGuides = (ws) => sales.forEmails(ws);
  const contacts = new ContactsService(sql);
  const pbx = deps.pbx ?? (config.phoneHost ? new Asterisk(config.phoneHost, config.phoneDir, (m, e) => app.log.error({ err: e }, m)) : null);
  const phone = new PhoneService(sql, box, core, leads, contacts,
    { fetch: deps.phoneFetch ?? fetch, publicUrl: config.publicUrl, uploadDir: config.uploadDir, appSecret: config.appSecret, pbx,
      voiceConnect: deps.voiceConnect, audioHost: config.phoneAudioHost, audioPort: config.phoneAudioPort,
      agents: {
        fetch: deps.voiceFetch ?? fetch, inventory, openAiKey: (ws) => ai.openAiKey(ws), policies: (id) => ai.policyText(id),
        values: (project, user, lead) => ai.valuesFor(project, user, lead), write: (ws, system, text) => assistant.write(ws, system, text),
      } }, (m, e) => app.log.error({ err: e }, m));
  events.on('project.deleted', ({ projectId }) => phone.forgetProject(projectId));
  const weather = new WeatherService(sql, async (id) => (await core.getProject(id))?.address ?? '', deps.weatherFetch);

  await app.register(cookie);
  await app.register(formbody);
  await app.register(multipart);

  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req) => {
    if (req.url.startsWith('/api/')) req.user = await core.userForToken(req.cookies[SESSION_COOKIE]);
  });

  // Simple CSRF guard: browsers send Origin on cross-site POSTs; reject ones from other sites (the intake webhook is exempt).
  const allowedOrigin = new URL(config.publicUrl).origin;
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.url.startsWith('/api/intake/')) return;
    const origin = req.headers.origin;
    if (origin && origin !== allowedOrigin && !isLocalDevOrigin(origin)) {
      return reply.code(403).send({ error: 'Bad origin' });
    }
  });

  // The general admin has one workspace open per login. A browser tab still showing another one is told so,
  // instead of quietly reading or changing the wrong workspace. Logging out and switching always work.
  app.addHook('preHandler', async (req, reply) => {
    const showing = req.headers['x-workspace'];
    if (!req.user?.general || !showing || showing === req.user.workspace_id) return;
    if (req.url.startsWith('/api/auth/') || /^\/api\/workspaces\/[^/]+\/open$/.test(req.url)) return;
    return reply.code(409).send({ error: 'You opened another workspace in a different tab', code: 'workspace_changed' });
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: 'Something went wrong' });
  });

  // The browser's own clock can be wrong; the web app uses this to show correct times.
  app.get('/api/time', async () => ({ now: new Date().toISOString() }));

  app.get('/api/health', async () => {
    await sql`select 1`;
    return { ok: true };
  });

  coreRoutes(app, core, { secureCookies: config.publicUrl.startsWith('https://'), publicUrl: config.publicUrl });
  leadsRoutes(app, leads, core);
  intakeRoutes(app, intake, core);
  templatesRoutes(app, templates, core);
  inventoryRoutes(app, inventory, core);
  emailRoutes(app, email, core, leads, (projectId, ids) => inventory.attachments(projectId, ids),
    (projectId, sender, lead) => ai.signatureFor(projectId, sender, lead));
  mailRoutes(app, mail, new SavedDraftsService(sql), email, core, leads, (projectId, sender, lead) => ai.signatureFor(projectId, sender, lead));
  aiRoutes(app, ai, core, templates, leads);
  weatherRoutes(app, weather, core);
  assistantRoutes(app, assistant, core);
  contactsRoutes(app, contacts, core);
  salesRoutes(app, sales, core);
  phoneRoutes(app, phone, core, config.publicUrl);
  agentRoutes(app, phone, core);
  phone.tries.listen(app.server, !pbx);
  app.addHook('preClose', async () => phone.tries.close());
  if (pbx) {
    // a WebSocket request goes past the checks above, so it has its own: the CRM's own page, and someone logged in
    const tunnel = sipTunnel(app.server, pbx, async (req) => {
      const from = req.headers.origin;
      return !!from && (from === allowedOrigin || isLocalDevOrigin(from)) && !!(await core.userForToken(app.parseCookie(req.headers.cookie ?? '')[SESSION_COOKIE]));
    });
    app.addHook('preClose', async () => tunnel.close());
  }

  // Serve the built web app, with client-side routing.
  if (deps.webDir && existsSync(deps.webDir)) {
    await app.register(fstatic, { root: deps.webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }

  return { app, services: { events, core, leads, intake, templates, inventory, email, ai, weather, assistant, contacts, mail, phone, sales } };
}
