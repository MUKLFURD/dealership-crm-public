import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_PHOTOS_PER_CAR, type InventoryService } from './service.js';
import { workspaceOf, type CoreService } from '../core/service.js';
import { idParam, parse, requireUser } from '../../shared/http.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import type { User } from '../core/service.js';

const carBody = z.object({
  year: z.number().int().min(1900).max(2100).nullable().optional(),
  make: z.string().max(60).optional(), model: z.string().max(60).optional(), trim: z.string().max(60).optional(),
  price: z.number().min(0).nullable().optional(), mileage: z.number().int().min(0).nullable().optional(),
  stock_number: z.string().max(40).optional(), vin: z.string().max(40).optional(), color: z.string().max(40).optional(),
  notes: z.string().max(2000).optional(), available: z.boolean().optional(),
  listing_url: z.string().max(500).optional(), interior_color: z.string().max(40).optional(), engine: z.string().max(100).optional(),
  transmission: z.string().max(100).optional(), drivetrain: z.string().max(60).optional(), location: z.string().max(200).optional(),
  condition: z.string().max(3000).optional(), history: z.string().max(3000).optional(), details: z.string().max(3000).optional(),
  warranty: z.string().max(3000).optional(),
  power_steering: z.boolean().optional(), power_brakes: z.boolean().optional(), disc_brakes: z.boolean().optional(),
  air_conditioning: z.boolean().optional(),
});

export function inventoryRoutes(app: FastifyInstance, inventory: InventoryService, core: CoreService) {
  app.get('/api/projects/:id/cars', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { cars: await inventory.list(id) };
  });
  app.post('/api/projects/:id/cars', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { car: await inventory.create(id, parse(carBody, req.body) as any, user.id) };
  });
  const access = async (req: any) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const car = await inventory.get(id);
    if (!car) throw notFound('Car not found');
    await core.assertProjectAccess(user, car.project_id);
    return car;
  };
  app.patch('/api/cars/:id', async (req) => {
    const car = await access(req);
    return { car: await inventory.update(car.id, parse(carBody, req.body) as any) };
  });
  app.delete('/api/cars/:id', async (req) => {
    const car = await access(req);
    await inventory.remove(car.id);
    return { ok: true };
  });

  // ---- photos ----
  app.get('/api/projects/:id/car-photos', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { photos: await inventory.photosForProject(id) };
  });

  app.post('/api/cars/:id/photos', async (req) => {
    const car = await access(req);
    const added = [];
    for await (const part of req.files({ limits: { fileSize: 25 * 1024 * 1024, files: MAX_PHOTOS_PER_CAR } })) {
      const data = await part.toBuffer();
      added.push(await inventory.addPhoto(car, part.filename, data));
    }
    if (!added.length) throw badRequest('No pictures were uploaded');
    return { photos: await inventory.photos(car.id) };
  });

  const photoAccess = async (req: any) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const p = await inventory.getPhoto(id);
    if (!p) throw notFound('Photo not found');
    await core.assertProjectAccess(user, p.project_id);
    return p;
  };
  app.get('/api/car-photos/:id', async (req, reply) => {
    const p = await photoAccess(req);
    const thumb = (req.query as { size?: string }).size === 'thumb';
    reply.header('cache-control', 'private, max-age=86400').type('image/jpeg');
    return reply.send(await inventory.readPhoto(p, thumb));
  });
  app.delete('/api/car-photos/:id', async (req) => {
    const p = await photoAccess(req);
    await inventory.deletePhoto(p);
    return { ok: true };
  });

  // ---- car library ----
  /** A user sees a library car in their workspace if they're an admin, saved it, or it's in one of their projects. */
  const libraryAccess = async (user: User, libraryCarId: string) => {
    const car = await inventory.getLibraryCar(libraryCarId);
    if (!car || car.workspace_id !== workspaceOf(user)) throw notFound('Car not found in the library');
    if (user.role === 'admin' || car.created_by === user.id) return car;
    const mine = await core.projectIdsFor(user);
    const inProjects = await inventory.libraryCarProjects(car.id);
    if (!inProjects.some((p) => mine.includes(p))) throw forbidden('You cannot see this car');
    return car;
  };

  app.get('/api/library/cars', async (req) => {
    const user = requireUser(req);
    return { cars: await inventory.library(workspaceOf(user), await core.projectIdsFor(user), user.id, user.role === 'admin') };
  });

  const assignBody = z.object({ projectId: z.uuid(), carIds: z.array(z.uuid()).min(1).max(200) });
  app.post('/api/library/assign', async (req) => {
    const user = requireUser(req);
    const { projectId, carIds } = parse(assignBody, req.body);
    await core.assertProjectAccess(user, projectId);
    for (const id of carIds) await libraryAccess(user, id);
    const added = [];
    let skipped = 0;
    for (const id of new Set(carIds)) {
      const car = await inventory.assign(id, projectId);
      if (car) added.push(car); else skipped++;
    }
    return { added, skipped };
  });

  app.delete('/api/library/cars/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const car = await libraryAccess(user, id);
    if (user.role !== 'admin' && car.created_by !== user.id) throw forbidden('Only an admin or the person who saved this car can remove it');
    await inventory.removeFromLibrary(id);
    return { ok: true };
  });

  app.get('/api/library-photos/:id', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const p = await inventory.getLibraryPhoto(id);
    if (!p) throw notFound('Photo not found');
    await libraryAccess(user, p.library_car_id);
    const thumb = (req.query as { size?: string }).size === 'thumb';
    reply.header('cache-control', 'private, max-age=86400').type('image/jpeg');
    return reply.send(await inventory.readLibraryPhoto(p, thumb));
  });
}
