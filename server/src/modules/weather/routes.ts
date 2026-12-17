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
}
