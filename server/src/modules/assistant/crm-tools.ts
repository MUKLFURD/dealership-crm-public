import { workspaceOf, type CoreService, type User } from '../core/service.js';
import type { LeadsService, LeadStatus } from '../leads/service.js';
import { LEAD_STATUSES } from '../leads/service.js';
import type { EmailService } from '../email/service.js';
import type { ToolDef } from './chat.js';

/**
 * Read-only CRM lookups for admins' AI helper, limited to the workspace the admin is in. Nothing here can change data or send anything.
 * Members' helpers never get these tools.
 */
export const CRM_TOOLS: ToolDef[] = [
  {
    name: 'crm_find_leads',
    description: 'Find leads in the CRM. Search by customer name, email or phone, and/or filter by stage and project. Returns up to 25 leads, newest activity first, with their id for crm_lead_details.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Name, email or phone (optional)' },
        status: { type: 'string', enum: LEAD_STATUSES, description: 'Stage: new, working, deal, sold or lost (optional)' },
        project: { type: 'string', description: 'Project name (optional)' },
        limit: { type: 'number', description: 'How many, 1 to 25 (default 15)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'crm_lead_details',
    description: 'Everything about one lead: contact details, stage, salesperson, the car, dates, the timeline (inquiries, notes, calls, stage changes) and the email conversation.',
    parameters: { type: 'object', properties: { lead_id: { type: 'string', description: 'The lead id from crm_find_leads' } }, required: ['lead_id'], additionalProperties: false },
  },
  {
    name: 'crm_metrics',
    description: 'Lead numbers per project: received, reached (opened an email), answered the phone, in deal, sold, lost. Also what happened in the period: deals sold and lost, active deals now, emails sent and received. Also lists projects and their salespeople.',
    parameters: { type: 'object', properties: { days: { type: 'number', description: 'The last N days. Leave out for all time.' } }, additionalProperties: false },
  },
  {
    name: 'crm_needs_attention',
    description: 'The "Needs attention" list: pick-ups and deliveries today and tomorrow, upcoming pick-ups, sold leads without a date, and open deals with their latest activity.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
];
export const CRM_TOOL_NAMES = new Set(CRM_TOOLS.map((t) => t.name));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '');
const clip = (s: unknown, n: number) => { const t = String(s ?? '').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

export class CrmTools {
  constructor(private core: CoreService, private leads: LeadsService, private email: EmailService) {}

  /** Short label for the "what the AI did" chips. */
  static label(name: string, args: Record<string, unknown>): string {
    if (name === 'crm_find_leads') {
      const bits = [args.query && `“${args.query}”`, args.status, args.project].filter(Boolean).join(', ');
      return `Looked up leads${bits ? ` (${bits})` : ''}`;
    }
    if (name === 'crm_lead_details') return 'Opened a lead';
    if (name === 'crm_metrics') return 'Checked metrics';
    return 'Checked Needs attention';
  }

  private async names(admin: User) {
    const [users, projects] = await Promise.all([this.core.listUsers(workspaceOf(admin), true), this.core.projectsFor(admin)]);
    return {
      user: new Map(users.map((u) => [u.id, u.name])),
      project: new Map(projects.map((p) => [p.id, p.name])),
      projects,
    };
  }

  /** Runs one CRM tool for an admin and returns plain text for the AI. */
  async run(admin: User, name: string, args: Record<string, unknown>): Promise<string> {
    if (admin.role !== 'admin') return 'Error: CRM data is for admins only.';
    const n = await this.names(admin);
    if (name === 'crm_find_leads') {
      const status = LEAD_STATUSES.includes(args.status as LeadStatus) ? (args.status as LeadStatus) : undefined;
      let projectId: string | undefined;
      if (args.project) {
        const want = String(args.project).toLowerCase();
        const p = n.projects.find((x) => x.name.toLowerCase() === want) ?? n.projects.find((x) => x.name.toLowerCase().includes(want));
        if (!p) return `No project called "${args.project}". Projects: ${n.projects.map((x) => x.name).join(', ') || 'none'}.`;
        projectId = p.id;
      }
      const limit = Math.max(1, Math.min(25, Number(args.limit) || 15));
      const r = await this.leads.list(admin, { q: args.query ? String(args.query) : undefined, status, projectId, limit });
      if (!r.leads.length) return 'No leads found.';
      return `${r.total} lead(s) match; showing ${r.leads.length}.\n\n` + r.leads.map((l) => [
        `- ${[l.first_name, l.last_name].filter(Boolean).join(' ') || 'No name'} (id ${l.id})`,
        `  stage: ${l.status} · project: ${n.project.get(l.project_id) ?? '?'} · salesperson: ${l.assigned_to ? n.user.get(l.assigned_to) ?? '?' : 'none'}`,
        `  email: ${l.email ?? '-'} · phone: ${l.phone ?? '-'} · car: ${l.vehicle_interest || '-'} · source: ${l.source || '-'}`,
        `  received: ${day(l.created_at)} · last activity: ${day(l.last_activity_at)}`,
        l.message ? `  message: ${clip(l.message, 300)}` : '',
      ].filter(Boolean).join('\n')).join('\n');
    }
    if (name === 'crm_lead_details') {
      const id = String(args.lead_id ?? '');
      if (!UUID.test(id)) return 'Error: give a lead id from crm_find_leads.';
      const lead = await this.leads.get(id);
      if (!lead || !n.project.has(lead.project_id)) return 'Lead not found.';
      const [events, emails] = await Promise.all([this.leads.timeline(id), this.email.forLead(id)]);
      const lines = [
        `Lead: ${[lead.first_name, lead.last_name].filter(Boolean).join(' ') || 'No name'} (id ${lead.id})`,
        `Project: ${n.project.get(lead.project_id) ?? '?'} · Stage: ${lead.status}${lead.is_spam ? ' · marked spam' : ''}`,
        `Salesperson: ${lead.assigned_to ? n.user.get(lead.assigned_to) ?? '?' : 'none'}`,
        `Email: ${lead.email ?? '-'} · Phone: ${lead.phone ?? '-'}`,
        `Car: ${lead.vehicle_interest || '-'} · Source: ${lead.source || '-'}`,
        `Received: ${day(lead.created_at)} · Last activity: ${day(lead.last_activity_at)}`,
        `Answered phone: ${day(lead.answered_phone_at) || 'no'} · Opened an email: ${day(lead.email_opened_at) || 'no'}`,
        lead.pickup_date || lead.delivery_date ? `Pick-up: ${lead.pickup_date ?? '-'} · Delivery: ${lead.delivery_date ?? '-'}` : '',
        '',
        '## Timeline',
        ...events.filter((e) => e.kind !== 'email_in' && e.kind !== 'email_out' && e.kind !== 'email_opened').slice(-40).map((e) => {
          const who = e.user_id ? ` by ${n.user.get(e.user_id) ?? '?'}` : '';
          const b = e.body as Record<string, unknown>;
          const detail = e.kind === 'note' ? clip(b.text, 800) : e.kind === 'inquiry' ? clip(b.message, 800)
            : e.kind === 'status' ? `${b.from ?? ''} → ${b.to ?? ''}` : e.kind === 'assigned' ? `to ${b.userId ? n.user.get(String(b.userId)) ?? '?' : 'nobody'}` : '';
          return `- ${day(e.created_at)} ${e.kind}${who}${detail ? `: ${detail}` : ''}`;
        }),
        '',
        `## Emails (${emails.length}${emails.length > 15 ? ', latest 15 shown' : ''})`,
        ...emails.slice(-15).map((m) =>
          `### ${m.direction === 'in' ? 'From customer' : `Sent${m.sent_by ? ` by ${n.user.get(m.sent_by) ?? '?'}` : ''}`} · ${day(m.created_at)}\nSubject: ${m.subject}\n${clip(m.text_body, 1500)}`),
      ];
      return lines.filter((l, i) => l !== '' || lines[i - 1] !== '').join('\n');
    }
    if (name === 'crm_metrics') {
      const days = Number(args.days) > 0 ? Math.min(3650, Math.round(Number(args.days))) : null;
      const rows = await this.leads.metrics(admin, days ?? 'all');
      const [deals, mail] = await Promise.all([this.leads.dealMetrics(admin, days ?? 'all'), this.email.metrics(n.projects.map((p) => p.id), days ?? 'all')]);
      const members = await Promise.all(n.projects.map((p) => this.core.members(p.id)));
      const head = days ? `Leads received in the last ${days} days` : 'Leads received, all time';
      return `${head} (spam left out):\n` + n.projects.map((p, i) => {
        const r = rows.find((x) => x.project_id === p.id);
        const nums = r ? `received ${r.received}, reached ${r.reached}, answered phone ${r.answered_phone}, deal ${r.deal}, sold ${r.sold}, lost ${r.lost}` : 'no leads';
        const d = deals.find((x) => x.project_id === p.id);
        const m = mail.find((x) => x.project_id === p.id);
        const activity = `sold ${d?.sold ?? 0}, lost ${d?.lost ?? 0} (${d?.lost_deals ?? 0} were ongoing deals), active deals now ${d?.active_deals ?? 0}, emails to leads ${m?.sent ?? 0}, emails from leads ${m?.received ?? 0}`;
        return `- ${p.name}: ${nums}\n  in this period, whenever the lead came in: ${activity}\n  salespeople: ${members[i].map((m) => m.name).join(', ') || 'none'}`;
      }).join('\n');
    }
    if (name === 'crm_needs_attention') {
      const a = await this.leads.attention(admin);
      const row = (l: any) => `- ${[l.first_name, l.last_name].filter(Boolean).join(' ') || 'No name'} (id ${l.id}) · ${n.project.get(l.project_id) ?? '?'} · ${l.vehicle_interest || '-'} · salesperson: ${l.assigned_to ? n.user.get(l.assigned_to) ?? '?' : 'none'}${l.pickup_date ? ` · pick-up ${l.pickup_date}` : ''}${l.delivery_date ? ` · delivery ${l.delivery_date}` : ''}`;
      const section = (title: string, list: any[], extra?: (l: any) => string) =>
        `## ${title} (${list.length})\n${list.slice(0, 40).map((l) => row(l) + (extra ? extra(l) : '')).join('\n') || 'none'}`;
      return [
        `Today is ${a.today} (US Eastern).`,
        section('Pick-ups today and tomorrow', a.pickups),
        section('Deliveries today and tomorrow', a.deliveries),
        section('Upcoming pick-ups', a.upcoming),
        section('Sold, no pick-up date', a.soldNoDate),
        section('Open deals', a.deals, (l) => l.last_event ? ` · last: ${l.last_event.kind} ${day(l.last_event.at)}` : ''),
      ].join('\n\n');
    }
    return `Error: unknown tool ${name}.`;
  }
}
