import type { Sql } from '../../db.js';
import { badRequest } from '../../shared/errors.js';

export type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

export interface WeatherLocation { query: string; label: string; state: string; lat: number; lon: number }
export interface Weather { tempF: number; condition: string; icon: string; isDay: boolean; label: string; state: string; at: string }

const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
const ABBR = Object.fromEntries(Object.entries(STATES).map(([a, n]) => [n.toLowerCase(), a]));

/** WMO weather code to a plain word and an emoji. */
export function describe(code: number, isDay: boolean): { condition: string; icon: string } {
  if (code === 0) return isDay ? { condition: 'Sunny', icon: '☀️' } : { condition: 'Clear', icon: '🌙' };
  if (code === 1) return isDay ? { condition: 'Mostly sunny', icon: '🌤️' } : { condition: 'Mostly clear', icon: '🌙' };
  if (code === 2) return { condition: 'Partly cloudy', icon: '⛅' };
  if (code === 3) return { condition: 'Cloudy', icon: '☁️' };
  if (code === 45 || code === 48) return { condition: 'Fog', icon: '🌫️' };
  if (code >= 51 && code <= 57) return { condition: 'Drizzle', icon: '🌦️' };
  if (code >= 61 && code <= 67) return { condition: 'Rain', icon: '🌧️' };
  if (code >= 71 && code <= 77) return { condition: 'Snow', icon: '🌨️' };
  if (code >= 80 && code <= 82) return { condition: 'Showers', icon: '🌦️' };
  if (code === 85 || code === 86) return { condition: 'Snow showers', icon: '🌨️' };
  if (code >= 95) return { condition: 'Thunderstorm', icon: '⛈️' };
  return { condition: 'Unknown', icon: '🌡️' };
}

const CACHE_MS = 15 * 60 * 1000;

export class WeatherService {
  private cache = new Map<string, { at: number; key: string; weather: Weather }>();

  constructor(private sql: Sql, private fetchFn: Fetch = (u) => fetch(u)) {}

  async getLocation(projectId: string): Promise<WeatherLocation | null> {
    const [row] = await this.sql<WeatherLocation[]>`
      select query, label, state, lat, lon from project_weather_location where project_id = ${projectId}`;
    return row ?? null;
  }

  async clearLocation(projectId: string): Promise<void> {
    await this.sql`delete from project_weather_location where project_id = ${projectId}`;
    this.cache.delete(projectId);
  }

  /** Looks the place up and stores it. Accepts "City, ST", "City, State" or a 5-digit ZIP. */
  async setLocation(projectId: string, query: string): Promise<WeatherLocation> {
    const loc = await this.geocode(query.trim());
    await this.sql`
      insert into project_weather_location (project_id, query, label, state, lat, lon)
      values (${projectId}, ${loc.query}, ${loc.label}, ${loc.state}, ${loc.lat}, ${loc.lon})
      on conflict (project_id) do update set query = excluded.query, label = excluded.label,
        state = excluded.state, lat = excluded.lat, lon = excluded.lon, updated_at = now()`;
    this.cache.delete(projectId);
    return loc;
  }

  async geocode(query: string): Promise<WeatherLocation> {
    if (!query) throw badRequest('Type a city and state, or a ZIP code');
    const [namePart, statePart = ''] = query.split(',').map((s) => s.trim());
    const wantState = statePart
      ? (STATES[statePart.toUpperCase()] ?? statePart).toLowerCase()
      : '';
    const url = `https://geocoding-api.open-meteo.com/v1/search?count=20&language=en&format=json&countryCode=US&name=${encodeURIComponent(namePart)}`;
    const res = await this.fetchFn(url);
    if (!res.ok) throw badRequest('The weather service could not be reached. Try again in a minute.');
    const data = await res.json();
    const results: any[] = data?.results ?? [];
    const hit = results.find((r) => !wantState || String(r.admin1 ?? '').toLowerCase() === wantState);
    if (!hit) throw badRequest(`Couldn't find "${query}" in the US. Try "City, ST" or a ZIP code.`);
    const state = ABBR[String(hit.admin1 ?? '').toLowerCase()] ?? String(hit.admin1 ?? '');
    return { query, label: state ? `${hit.name}, ${state}` : hit.name, state, lat: hit.latitude, lon: hit.longitude };
  }

  async current(projectId: string): Promise<Weather | null> {
    const loc = await this.getLocation(projectId);
    if (!loc) return null;
    const key = `${loc.lat},${loc.lon}`;
    const hit = this.cache.get(projectId);
    if (hit && hit.key === key && Date.now() - hit.at < CACHE_MS) return hit.weather;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
      `&current=temperature_2m,weather_code,is_day&temperature_unit=fahrenheit&timezone=auto`;
    const res = await this.fetchFn(url);
    if (!res.ok) throw badRequest('The weather service could not be reached. Try again in a minute.');
    const c = (await res.json())?.current;
    if (!c) throw badRequest('The weather service sent no data.');
    const isDay = c.is_day === 1;
    const weather: Weather = {
      tempF: Math.round(c.temperature_2m), ...describe(c.weather_code, isDay), isDay,
      label: loc.label, state: loc.state, at: new Date().toISOString(),
    };
    this.cache.set(projectId, { at: Date.now(), key, weather });
    return weather;
  }
}
