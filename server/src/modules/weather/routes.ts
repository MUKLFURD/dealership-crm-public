import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { WeatherService } from './service.js';
import type { CoreService } from '../core/service.js';
import { idParam, parse, requireUser } from '../../shared/http.js';

const locBody = z.object({ query: z.string().max(120) });

export function weatherRoutes(app: FastifyInstance, weather: WeatherService, core: CoreService) {
  const access = async (req: any) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return id;
  };
  app.get('/api/projects/:id/weather-location', async (req) => ({ location: await weather.getLocation(await access(req)) }));
  app.put('/api/projects/:id/weather-location', async (req) => {
    const id = await access(req);
    const { query } = parse(locBody, req.body);
    if (!query.trim()) {
      await weather.clearLocation(id);
      return { location: null };
    }
    return { location: await weather.setLocation(id, query) };
  });
  app.get('/api/projects/:id/weather', async (req) => ({ weather: await weather.current(await access(req)) }));
}
