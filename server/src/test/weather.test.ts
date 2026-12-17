import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';
import { describe as describeCode } from '../modules/weather/service.js';

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { s = await setup(); });
afterEach(async () => { await s.close(); });

async function project(name: string) {
  const r = await s.call(s.adminAuth, 'POST', '/api/projects', { name, dealership: name, address: '1 Main St' });
  return r.body.project.id as string;
}

describe('weather', () => {
  it('has no weather until a location is set', async () => {
    const id = await project('One');
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${id}/weather`)).body.weather).toBeNull();
  });

  it('picks the right state, gives °F and a condition, and keeps projects apart', async () => {
    const a = await project('One');
    const b = await project('Two');
    const set = await s.call(s.adminAuth, 'PUT', `/api/projects/${a}/weather-location`, { query: 'Springfield, MO' });
    expect(set.status).toBe(200);
    expect(set.body.location).toMatchObject({ label: 'Springfield, MO', state: 'MO', lat: 37.21 });

    const w = await s.call(s.adminAuth, 'GET', `/api/projects/${a}/weather`);
    expect(w.body.weather).toMatchObject({ tempF: 72, condition: 'Sunny', label: 'Springfield, MO', state: 'MO' });
    expect(s.weather.urls.at(-1)).toContain('temperature_unit=fahrenheit');
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${b}/weather`)).body.weather).toBeNull();

    // Cached: a second read does not call the service again.
    const calls = s.weather.urls.length;
    await s.call(s.adminAuth, 'GET', `/api/projects/${a}/weather`);
    expect(s.weather.urls.length).toBe(calls);
  });

  it('rejects places it cannot find, clears with an empty value, and checks access', async () => {
    const id = await project('One');
    const bad = await s.call(s.adminAuth, 'PUT', `/api/projects/${id}/weather-location`, { query: 'Nowhere, ZZ' });
    expect(bad.status).toBe(400);
    await s.call(s.adminAuth, 'PUT', `/api/projects/${id}/weather-location`, { query: 'Springfield, Illinois' });
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${id}/weather-location`)).body.location.label).toBe('Springfield, IL');
    await s.call(s.adminAuth, 'PUT', `/api/projects/${id}/weather-location`, { query: '' });
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${id}/weather-location`)).body.location).toBeNull();

    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'u@test.com', name: 'u', password: 'user-password-1', role: 'user', projectIds: [] });
    const u = await s.login('u@test.com', 'user-password-1');
    expect((await s.call(u, 'GET', `/api/projects/${id}/weather`)).status).toBe(403);
  });

  it('names rain, fog and snow', () => {
    expect(describeCode(63, true).condition).toBe('Rain');
    expect(describeCode(45, true).condition).toBe('Fog');
    expect(describeCode(73, false).condition).toBe('Snow');
    expect(describeCode(0, false).condition).toBe('Clear');
  });
});
