import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';
import { describe as describeCode, placesFromAddress } from '../modules/weather/service.js';

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { s = await setup(); });
afterEach(async () => { await s.close(); });

async function project(name: string, address: string) {
  const r = await s.call(s.adminAuth, 'POST', '/api/projects', { name, dealership: name, address });
  return r.body.project.id as string;
}

describe('weather', () => {
  it('says when the project has no address', async () => {
    const id = await project('One', '');
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${id}/weather`)).body).toEqual({ weather: null, problem: 'no_address' });
  });

  it("uses the project's address, picks the right state, gives °F and a condition", async () => {
    const a = await project('One', '100 Glenstone Ave, Springfield, MO 65802');
    const w = await s.call(s.adminAuth, 'GET', `/api/projects/${a}/weather`);
    expect(w.body.weather).toMatchObject({ tempF: 72, condition: 'Sunny', label: 'Springfield, MO', state: 'MO' });
    expect(s.weather.urls.at(-1)).toContain('temperature_unit=fahrenheit');
    expect(s.weather.urls.at(-1)).toContain('latitude=37.21');

    // Cached: a second read calls nothing.
    const calls = s.weather.urls.length;
    await s.call(s.adminAuth, 'GET', `/api/projects/${a}/weather`);
    expect(s.weather.urls.length).toBe(calls);

    // A new address is looked up again.
    await s.call(s.adminAuth, 'PATCH', `/api/projects/${a}`, { address: '5 Main St, Springfield, IL' });
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${a}/weather`)).body.weather.label).toBe('Springfield, IL');
  });

  it("reports an address it can't place, and checks access", async () => {
    const id = await project('One', '1 Nowhere Rd, Atlantis, ZZ');
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${id}/weather`)).body).toEqual({ weather: null, problem: 'not_found' });
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'u@test.com', name: 'u', password: 'user-password-1', role: 'user', projectIds: [] });
    const u = await s.login('u@test.com', 'user-password-1');
    expect((await s.call(u, 'GET', `/api/projects/${id}/weather`)).status).toBe(403);
  });

  it('reads city and state from common address shapes', () => {
    expect(placesFromAddress('123 Main St, Dallas, TX 75201')).toEqual(['Dallas, TX', '75201']);
    expect(placesFromAddress('123 Main St, Dallas TX 75201')).toEqual(['Dallas, TX', '75201']);
    expect(placesFromAddress('9 Elm Rd\nAustin, Texas')).toEqual(['Austin, TX']);
    expect(placesFromAddress('PO Box 4, 30301')).toEqual(['30301']);
  });

  it('names rain, fog and snow', () => {
    expect(describeCode(63, true).condition).toBe('Rain');
    expect(describeCode(45, true).condition).toBe('Fog');
    expect(describeCode(73, false).condition).toBe('Snow');
    expect(describeCode(0, false).condition).toBe('Clear');
  });
});
