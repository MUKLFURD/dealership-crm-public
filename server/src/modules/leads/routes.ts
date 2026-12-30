import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LeadsService } from './service.js';
import { LEAD_STATUSES, LIST_MAX } from './service.js';
import type { CoreService } from '../core/service.js';
import { idParam, parse, requireAdmin, requireUser } from '../../shared/http.js';
import { badRequest } from '../../shared/errors.js';
import { periodSchema } from '../../shared/period.js';

const statusEnum = z.enum(LEAD_STATUSES as [string, ...string[]]);

const dateStr = z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31')]);

export function leadsRoutes(app: FastifyInstance, leads: LeadsService, core: CoreService) {
  app.get('/api/leads', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({
      projectId: z.uuid().optional(), status: statusEnum.optional(), assignedTo: z.uuid().optional(),
      q: z.string().max(100).optional(), spam: z.enum(['true', 'false']).optional(), open: z.enum(['true', 'false']).optional(), order: z.enum(['activity', 'created']).optional(), followup: z.enum(['true', 'false']).optional(),
      limit: z.coerce.number().int().min(1).max(LIST_MAX).optional(), offset: z.coerce.number().int().min(0).optional(),
    }), req.query);
    if (q.followup === 'true') return leads.followUps(user, { projectId: q.projectId, assignedTo: q.assignedTo, q: q.q, spam: q.spam === 'true' });
    return leads.list(user, { ...q, status: q.status as any, spam: q.spam === 'true', open: q.open === 'true' });
  });

  // Leads-table column widths, per user and project, so they stay as set on every visit and device
  const widthsBody = z.record(z.string().regex(/^[a-z0-9]{1,20}$/), z.number().int().min(20).max(2000));
  app.get('/api/leads/columns', async (req) => {
    const { projectId } = parse(z.object({ projectId: z.uuid() }), req.query);
    return { widths: await leads.columnWidths(requireUser(req), projectId) };
  });
  app.put('/api/leads/columns', async (req) => {
    const user = requireUser(req);
    const { projectId, widths } = parse(z.object({ projectId: z.uuid(), widths: widthsBody.refine((w) => Object.keys(w).length <= 40, 'Too many columns') }), req.body);
    return { widths: await leads.saveColumnWidths(user, projectId, widths) };
  });

  // Rows dragged to another place in the leads table, per user
  app.put('/api/leads/:id/place', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await leads.place(user, id, parse(z.object({ id: z.uuid(), side: z.enum(['above', 'below']) }), req.body));
    return { ok: true };
  });
  app.delete('/api/leads/places', async (req) => {
    const user = requireUser(req);
    await leads.clearPlaces(user, parse(z.object({ projectId: z.uuid() }), req.query).projectId);
    return { ok: true };
  });

  // × on the Follow-up list: off for today, or back on it
  app.put('/api/leads/:id/followup', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await leads.setFollowUpOff(user, id, parse(z.object({ off: z.boolean() }), req.body).off);
    return { ok: true };
  });

  app.get('/api/leads/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const lead = await leads.getForUser(user, id);
    return { lead, timeline: await leads.timeline(id), todos: await leads.todos(id), members: await core.members(lead.project_id) };
  });

  // ---- to-dos on a lead: anyone who can see the lead ----
  const todoBody = { text: z.string().max(500), due_date: dateStr.nullable().optional() };
  app.post('/api/leads/:id/todos', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object(todoBody), req.body);
    reply.code(201);
    return { todo: await leads.addTodo(user, id, body) };
  });
  app.patch('/api/todos/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ ...todoBody, text: todoBody.text.optional(), done: z.boolean().optional() }), req.body);
    return { todo: await leads.updateTodo(user, id, body) };
  });
  app.delete('/api/todos/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await leads.deleteTodo(user, id);
    return { ok: true };
  });

  // Add a lead by hand, from an email or a phone call.
  app.post('/api/leads', async (req, reply) => {
    const user = requireUser(req);
    const body = parse(z.object({
      projectId: z.uuid(), channel: z.enum(['email', 'call']),
      first_name: z.string().max(100).optional(), last_name: z.string().max(100).optional(),
      email: z.string().max(200).nullable().optional(), phone: z.string().max(30).nullable().optional(),
      vehicle_interest: z.string().max(300).optional(), message: z.string().max(5000).optional(), postal_code: z.string().max(20).optional(),
    }), req.body);
    const { projectId, ...m } = body;
    const { lead, created } = await leads.createManual(user, projectId, m);
    reply.code(created ? 201 : 200);
    return { lead, created };
  });
  app.delete('/api/leads/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await leads.remove(user, id);
    return { ok: true };
  });
  app.patch('/api/leads/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({
      first_name: z.string().max(100).optional(), last_name: z.string().max(100).optional(),
      email: z.string().max(200).nullable().optional(), phone: z.string().max(30).nullable().optional(),
      status: statusEnum.optional(), lost_reason: z.string().max(500).optional(), assigned_to: z.uuid().nullable().optional(),
      vehicle_interest: z.string().max(300).optional(), is_spam: z.boolean().optional(),
      pickup_date: dateStr.nullable().optional(), delivery_date: dateStr.nullable().optional(),
      answered_phone: z.boolean().optional(), postal_code: z.string().max(20).optional(),
      comment: z.string().max(2000).optional(), day1_note: z.string().max(2000).optional(),
      day2_note: z.string().max(2000).optional(), day3_note: z.string().max(2000).optional(),
      day4_note: z.string().max(2000).optional(), day5_note: z.string().max(2000).optional(),
      message_edit: z.string().max(5000).nullable().optional(), email_sent: z.boolean().optional(), returning: z.literal(false).optional(),
    }), req.body);
    return { lead: await leads.update(user, id, body as any) };
  });

  // ---- admin: numbers across the workspace's projects ----
  app.get('/api/admin/metrics', async (req) => {
    const admin = requireAdmin(req);
    const { days } = parse(z.object({ days: periodSchema.default('30') }), req.query);
    return { metrics: await leads.metrics(admin, days), deals: await leads.dealMetrics(admin, days), dealsByUser: await leads.dealMetrics(admin, days, 'user') };
  });
  // What needs attention, for everyone: admins get every project in the workspace, users the projects they are in.
  app.get('/api/attention', async (req) => leads.attention(requireUser(req)));

  app.post('/api/leads/:id/notes', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ text: z.string().min(1).max(5000) }), req.body);
    return { event: await leads.addNote(user, id, body.text) };
  });
  // Change a comment, e.g. typed over in the leads list.
  app.patch('/api/leads/:id/notes/:noteId', async (req) => {
    const user = requireUser(req);
    const { id, noteId } = parse(z.object({ id: z.uuid(), noteId: z.coerce.number().int().positive() }), req.params);
    const body = parse(z.object({ text: z.string().min(1).max(5000) }), req.body);
    return { event: await leads.editNote(user, id, noteId, body.text) };
  });

  /** Lives here because deleting a user first takes their name off their open leads. */
  app.delete('/api/users/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = parse(idParam, req.params);
    if (id === admin.id) throw badRequest('You cannot delete yourself');
    await core.managedUser(admin, id);
    const moved = await leads.reassignOpenLeadsOf(id);
    await core.deleteUser(id);
    await core.audit(admin.id, 'user.delete', id, { leadsReassigned: moved });
    return { ok: true, leadsReassigned: moved };
  });
}
