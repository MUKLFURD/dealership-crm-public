import type { Sql } from '../../db.js';
import { badRequest } from '../../shared/errors.js';
import { closestAirport, milesToAirport } from '../../shared/airports.js';

export type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

export interface WeatherLocation { query: string; label: string; state: string; lat: number; lon: number; time_zone: string | null }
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

/**
 * Turns a street address into places to look up, best first.
 * "123 Main St, Dallas, TX 75201" gives "Dallas, TX" then "75201".
 */
export function placesFromAddress(address: string): string[] {
  const parts = address.split(/,|\n/).map((p) => p.trim()).filter(Boolean);
  const zip = address.match(/\b(\d{5})(?:-\d{4})?\b/)?.[1];
  const out: string[] = [];
  for (let i = parts.length - 1; i >= 1; i--) {
    const words = parts[i].replace(/\b\d{5}(-\d{4})?\b/, '').trim();
    const abbr = words.toUpperCase();
    const state = STATES[abbr] ? abbr : ABBR[words.toLowerCase()] ?? null;
    if (state && !/\d/.test(parts[i - 1])) { out.push(`${parts[i - 1]}, ${state}`); break; }
    // "Dallas TX 75201" with no comma before the state
    const m = words.match(/^(.*\D)\s+([A-Za-z]{2})$/);
    if (m && STATES[m[2].toUpperCase()]) { out.push(`${m[1].trim()}, ${m[2].toUpperCase()}`); break; }
  }
  if (zip) out.push(zip);
  return out;
}

export type WeatherResult = { weather: Weather | null; problem: 'no_address' | 'not_found' | null };

export class WeatherService {
  private cache = new Map<string, { at: number; key: string; weather: Weather }>();

  /** addressOf reads the project's address (from the core module). */
  constructor(private sql: Sql, private addressOf: (projectId: string) => Promise<string>, private fetchFn: Fetch = (u) => fetch(u)) {}

  private async stored(projectId: string): Promise<WeatherLocation | null> {
    const [row] = await this.sql<WeatherLocation[]>`
      select query, label, state, lat, lon, time_zone from project_weather_location where project_id = ${projectId}`;
    return row ?? null;
  }

  /** The place for this project, looked up from its address once and kept until the address changes. */
  async location(projectId: string): Promise<WeatherLocation | null> {
    const address = (await this.addressOf(projectId)).trim();
    if (!address) return null;
    const row = await this.stored(projectId);
    const known = row && row.query === address ? row : null;
    if (known && known.time_zone !== null) return known;
    let loc: WeatherLocation | null = null;
    for (const place of placesFromAddress(address)) {
      try { loc = await this.geocode(place); break; } catch { /* try the next one */ }
    }
    if (!loc) return known;
    await this.sql`
      insert into project_weather_location (project_id, query, label, state, lat, lon, time_zone)
      values (${projectId}, ${address}, ${loc.label}, ${loc.state}, ${loc.lat}, ${loc.lon}, ${loc.time_zone})
      on conflict (project_id) do update set query = excluded.query, label = excluded.label,
        state = excluded.state, lat = excluded.lat, lon = excluded.lon, time_zone = excluded.time_zone, updated_at = now()`;
    return { ...loc, query: address };
  }

  /** Accepts "City, ST", "City, State" or a 5-digit ZIP. */
  async geocode(query: string): Promise<WeatherLocation> {
    const [namePart, statePart = ''] = query.split(',').map((s) => s.trim());
    const wantState = statePart ? (STATES[statePart.toUpperCase()] ?? statePart).toLowerCase() : '';
    const url = `https://geocoding-api.open-meteo.com/v1/search?count=20&language=en&format=json&countryCode=US&name=${encodeURIComponent(namePart)}`;
    const res = await this.fetchFn(url);
    if (!res.ok) throw new Error('weather service unavailable');
    const results: any[] = (await res.json())?.results ?? [];
    const hit = results.find((r) => !wantState || String(r.admin1 ?? '').toLowerCase() === wantState);
    if (!hit) throw new Error(`not found: ${query}`);
    const state = ABBR[String(hit.admin1 ?? '').toLowerCase()] ?? String(hit.admin1 ?? '');
    return { query, label: state ? `${hit.name}, ${state}` : hit.name, state, lat: hit.latitude, lon: hit.longitude, time_zone: String(hit.timezone ?? '') };
  }

  /**
   * The airport closest to the project's city, and the miles from the city to the airport the project shows:
   * the typed one, or the closest when none is typed. Null when there is no address, or a place can't be found.
   */
  async airport(projectId: string, typed: string): Promise<{ airport: { code: string; name: string; miles: number } | null; miles: number | null }> {
    const loc = await this.location(projectId);
    if (!loc) return { airport: null, miles: null };
    const airport = closestAirport(loc.lat, loc.lon);
    return { airport, miles: typed.trim() ? milesToAirport(typed, loc.lat, loc.lon) : airport.miles };
  }

  /** The time zone of the project's city. Null when there is no address, or it can't be found. */
  async localTime(projectId: string): Promise<{ timeZone: string; label: string } | null> {
    const loc = await this.location(projectId);
    return loc?.time_zone ? { timeZone: loc.time_zone, label: loc.label } : null;
  }

  async current(projectId: string): Promise<WeatherResult> {
    if (!(await this.addressOf(projectId)).trim()) return { weather: null, problem: 'no_address' };
    const loc = await this.location(projectId);
    if (!loc) return { weather: null, problem: 'not_found' };
    const key = `${loc.lat},${loc.lon}`;
    const hit = this.cache.get(projectId);
    if (hit && hit.key === key && Date.now() - hit.at < CACHE_MS) return { weather: hit.weather, problem: null };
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
    return { weather, problem: null };
  }
}
