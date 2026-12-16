import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { migrate } from './migrate.js';

const config = loadConfig();
const sql = createDb(config.databaseUrl);
try {
  const applied = await migrate(sql);
  console.log(applied.length ? `Done: ${applied.length} migration(s).` : 'Database is up to date.');
} finally {
  await sql.end();
}
