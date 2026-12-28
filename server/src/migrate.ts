import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Sql } from './db.js';

const here = dirname(fileURLToPath(import.meta.url));

/** Module order matters: later modules may reference earlier ones' ids by foreign key. */
export const MODULE_ORDER = ['core', 'leads', 'intake', 'templates', 'inventory', 'email', 'ai', 'weather', 'assistant', 'contacts', 'phone', 'sales'];

/**
 * Applies every module's migrations/*.sql in order, once each.
 * Files are named NNN_description.sql and tracked as "<module>/<file>".
 */
export async function migrate(sql: Sql, log: (m: string) => void = console.log): Promise<string[]> {
  await sql`create table if not exists schema_migrations (
    id text primary key, applied_at timestamptz not null default now())`;
  const done = new Set((await sql<{ id: string }[]>`select id from schema_migrations`).map((r) => r.id));
  const applied: string[] = [];
  for (const mod of MODULE_ORDER) {
    const dir = join(here, 'modules', mod, 'migrations');
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    } catch {
      continue;
    }
    for (const file of files) {
      const id = `${mod}/${file}`;
      if (done.has(id)) continue;
      const text = await readFile(join(dir, file), 'utf8');
      await sql.begin(async (tx) => {
        await tx.unsafe(text);
        await tx`insert into schema_migrations (id) values (${id})`;
      });
      log(`applied ${id}`);
      applied.push(id);
    }
  }
  return applied;
}
