import type { FastifyInstance } from 'fastify';
import type { WeatherService } from './service.js';
import type { CoreService } from '../core/service.js';
import { idParam, parse, requireUser } from '../../shared/http.js';

export function weatherRoutes(app: FastifyInstance, weather: WeatherService, core: CoreService) {
  /** Weather at the project's address. problem: 'no_address' or 'not_found' when there is none to show. */
  app.get('/api/projects/:id/weather', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return weather.current(id);
  });

  /** The time zone of the project's city, for the clock in the sidebar, or null. */
  app.get('/api/projects/:id/local-time', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return { place: await weather.localTime(id) };
  });

  /** The closest airport to the project's address, or null, and the miles to the one the project shows (what someone typed in Project settings comes first). */
  app.get('/api/projects/:id/closest-airport', async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await core.assertProjectAccess(user, id);
    return weather.airport(id, (await core.getProject(id))?.airport ?? '');
  });
}
