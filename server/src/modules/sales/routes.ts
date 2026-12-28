import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { idParam, parse, requireAdmin } from '../../shared/http.js';
import { badRequest } from '../../shared/errors.js';
import type { CoreService } from '../core/service.js';
import { BOOK_BYTES, NOTES_CHARS, type SalesService } from './service.js';

/** Admin: the sales library behind the AI emails of this workspace. */
export function salesRoutes(app: FastifyInstance, sales: SalesService, core: CoreService) {
  app.get('/api/sales-library', async (req) => ({ guides: await sales.list(requireAdmin(req)) }));
  app.post('/api/sales-library/books', async (req) => {
    const admin = requireAdmin(req);
    const part = await req.file({ limits: { fileSize: BOOK_BYTES, files: 1 } });
    if (!part) throw badRequest('No book was uploaded');
    const id = await sales.addBook(admin, part.filename, await part.toBuffer());
    await core.audit(admin.id, 'sales.book_add', id);
    return { guides: await sales.list(admin) };
  });
  app.patch('/api/sales-library/:id', async (req) => {
    const admin = requireAdmin(req), { id } = parse(idParam, req.params);
    await sales.save(admin, id, parse(z.object({
      active: z.boolean().optional(), notes: z.string().max(NOTES_CHARS).optional(), title: z.string().trim().min(1).max(200).optional(),
    }), req.body));
    await core.audit(admin.id, 'sales.guide_update', id);
    return { guides: await sales.list(admin) };
  });
  app.post('/api/sales-library/:id/read', async (req) => {
    const admin = requireAdmin(req), { id } = parse(idParam, req.params);
    await sales.readAgain(admin, id);
    return { guides: await sales.list(admin) };
  });
  app.delete('/api/sales-library/:id', async (req) => {
    const admin = requireAdmin(req), { id } = parse(idParam, req.params);
    await sales.remove(admin, id);
    await core.audit(admin.id, 'sales.book_remove', id);
    return { guides: await sales.list(admin) };
  });
}
