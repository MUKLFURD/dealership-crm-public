import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { badRequest, forbidden, HttpError } from './errors.js';
import type { User } from '../modules/core/service.js';

export const SESSION_COOKIE = 'crm_session';

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
  }
}

export function requireUser(req: FastifyRequest): User {
  if (!req.user) throw new HttpError(401, 'Please log in');
  return req.user;
}

export function requireAdmin(req: FastifyRequest): User {
  const u = requireUser(req);
  if (u.role !== 'admin') throw forbidden('Admins only');
  return u;
}

/** The admin over every workspace. */
export function requireGeneral(req: FastifyRequest): User {
  const u = requireUser(req);
  if (!u.general) throw forbidden('Only the general admin can do this');
  return u;
}

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest(r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  return r.data;
}

export const idParam = z.object({ id: z.uuid() });
export type Reply = FastifyReply;
