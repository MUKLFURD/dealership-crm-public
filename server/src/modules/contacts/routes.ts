import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ContactsService } from './service.js';
import type { CoreService } from '../core/service.js';
import { idParam, parse, requireUser } from '../../shared/http.js';
import { notFound } from '../../shared/errors.js';

const body = z.object({
  first_name: z.string().max(100).optional(), last_name: z.string().max(100).optional(),
  email: z.string().max(200).nullable().optional(), phone: z.string().max(40).nullable().optional(),
  comment: z.string().max(5000).optional(),
});

export function contactsRoutes(app: FastifyInstance, contacts: ContactsService, core: CoreService) {
  const projectAccess = async (req: FastifyRequest) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { user, projectId: id };
  };

  /** The project's contacts book. q searches name, email, phone and comment. */
  app.get('/api/projects/:id/contacts', async (req) => {
    const { projectId } = await projectAccess(req);
    const { q } = parse(z.object({ q: z.string().max(200).optional() }), req.query);
    return { contacts: await contacts.list(projectId, q) };
  });

  /** The saved contact with this email or phone, or null. Lets a lead page show "In contacts". */
  app.get('/api/projects/:id/contacts/match', async (req) => {
    const { projectId } = await projectAccess(req);
    const { email, phone } = parse(z.object({ email: z.string().max(200).optional(), phone: z.string().max(40).optional() }), req.query);
    return { contact: await contacts.findMatch(projectId, email, phone) };
  });

  app.post('/api/projects/:id/contacts', async (req) => {
    const { user, projectId } = await projectAccess(req);
    return { contact: await contacts.create(projectId, parse(body, req.body), user.id) };
  });

  const access = async (req: FastifyRequest) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const c = await contacts.get(id);
    if (!c) throw notFound('Contact not found');
    await core.assertProjectAccess(user, c.project_id);
    return c;
  };
  app.patch('/api/contacts/:id', async (req) => {
    const c = await access(req);
    return { contact: await contacts.update(c, parse(body, req.body)) };
  });
  app.delete('/api/contacts/:id', async (req) => {
    const c = await access(req);
    await contacts.remove(c.id);
    return { ok: true };
  });
}
