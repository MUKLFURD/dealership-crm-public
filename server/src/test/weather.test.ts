import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';
import { closestAirport, milesToAirport } from '../shared/airports.js';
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

  it('finds the closest airport from the address, and keeps the one typed in the project', async () => {
    const id = await project('One', '100 Glenstone Ave, Springfield, MO 65802');
    const url = `/api/projects/${id}/closest-airport`;
    expect((await s.call(s.adminAuth, 'GET', url)).body).toMatchObject({ airport: { code: 'SGF', miles: 6 }, miles: 6 });
    await s.call(s.adminAuth, 'PATCH', `/api/projects/${id}`, { address: '5 Main St, Springfield, IL' });
    expect((await s.call(s.adminAuth, 'GET', url)).body.airport).toMatchObject({ code: 'SPI' });
    const empty = await project('Two', '');
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${empty}/closest-airport`)).body).toEqual({ airport: null, miles: null });

    await s.call(s.adminAuth, 'PATCH', `/api/projects/${id}`, { airport: "O'Hare (ORD)", ceo_name: 'Carla Ruiz' });
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${id}`)).body.project).toMatchObject({ airport: "O'Hare (ORD)", ceo_name: 'Carla Ruiz' });
    // the miles go to the typed airport, not the closest one
    expect((await s.call(s.adminAuth, 'GET', url)).body).toMatchObject({ airport: { code: 'SPI' }, miles: 176 });
    await s.call(s.adminAuth, 'PATCH', `/api/projects/${id}`, { airport: 'Somewhere Else' });
    expect((await s.call(s.adminAuth, 'GET', url)).body.miles).toBeNull();
  });

  it('knows the airport from what people type', () => {
    const minneapolis = [44.98, -93.264] as const;
    for (const typed of ['Minneapolis International', 'MSP', 'msp airport', 'Minneapolis-St. Paul Intl', 'Our airport (MSP)'])
      expect(milesToAirport(typed, ...minneapolis), typed).toBe(7);
    // "SAN" here is a word, not San Diego's code
    expect(milesToAirport('SAN ANTONIO INTERNATIONAL', 29.424, -98.494)).toBeLessThan(10);
    expect(milesToAirport('Chicago O’Hare', 41.85, -87.65)).toBe(16);
    expect(milesToAirport('Airport', ...minneapolis)).toBeNull();
    expect(milesToAirport('Atlantis International', ...minneapolis)).toBeNull();
  });

  it("gives the time zone of the project's city", async () => {
    const id = await project('One', '100 Glenstone Ave, Springfield, MO 65802');
    const url = `/api/projects/${id}/local-time`;
    const place = { timeZone: 'America/Chicago', label: 'Springfield, MO' };
    expect((await s.call(s.adminAuth, 'GET', url)).body).toEqual({ place });

    // A city stored before time zones were kept is looked up once more, then never again.
    await s.sql`update project_weather_location set time_zone = null`;
    const calls = s.weather.urls.length;
    expect((await s.call(s.adminAuth, 'GET', url)).body).toEqual({ place });
    await s.call(s.adminAuth, 'GET', url);
    expect(s.weather.urls.length).toBe(calls + 1);

    const empty = await project('Two', '');
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${empty}/local-time`)).body).toEqual({ place: null });
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'u@test.com', name: 'u', password: 'user-password-1', role: 'user', projectIds: [] });
    const u = await s.login('u@test.com', 'user-password-1');
    expect((await s.call(u, 'GET', url)).status).toBe(403);
  });

  it('measures the closest airport in a straight line', () => {
    expect(closestAirport(32.78, -96.8)).toMatchObject({ code: 'DAL' });
    expect(closestAirport(33.45, -112.07)).toMatchObject({ code: 'PHX' });
    expect(closestAirport(61.22, -149.9)).toMatchObject({ code: 'ANC' });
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
