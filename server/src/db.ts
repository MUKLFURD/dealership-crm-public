import postgres from 'postgres';

export type Sql = postgres.Sql<{}>;

export function createDb(url: string): Sql {
  return postgres(url, {
    max: 10,
    onnotice: () => {},
    transform: { undefined: null },
    // Plain dates (no time) stay as 'YYYY-MM-DD' strings, so they never shift with time zones.
    types: { date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x } },
  });
}
