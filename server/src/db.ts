import postgres from 'postgres';

export type Sql = postgres.Sql<{}>;

export function createDb(url: string): Sql {
  return postgres(url, {
    max: 10,
    onnotice: () => {},
    transform: { undefined: null },
  });
}
