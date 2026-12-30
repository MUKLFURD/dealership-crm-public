import { resolve } from 'node:path';
import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { migrate } from './migrate.js';
import { buildApp } from './app.js';

const config = loadConfig();
const sql = createDb(config.databaseUrl);
await migrate(sql);

const { app, services } = await buildApp({
  sql, config, logger: true, webDir: resolve(process.env.WEB_DIR ?? '../web/dist'),
});

// First start: create the general admin account from the environment.
if (config.bootstrapAdmin && (await services.core.countUsers()) === 0) {
  await services.core.createUser({ ...config.bootstrapAdmin, name: 'Admin', role: 'admin', workspaceId: null });
  app.log.info(`Created admin ${config.bootstrapAdmin.email}`);
}

const interrupted = await services.email.recoverInterrupted();
if (interrupted) app.log.warn(`${interrupted} scheduled email(s) were cut off by a restart`);

// Check every project mailbox for replies.
let polling = false;
const timer = setInterval(async () => {
  if (polling) return;
  polling = true;
  try { await services.email.pollAll(); } catch (e) { app.log.error(e, 'mail poll failed'); }
  // emails scheduled to go out by now
  try { await services.email.sendDue(); } catch (e) { app.log.error(e, 'scheduled emails failed'); }
  // inquiries saved while making their lead failed (a database hiccup, a restart) are tried again
  try { await services.intake.retryFailed(); } catch (e) { app.log.error(e, 'inquiry retry failed'); }
  finally { polling = false; }
}, config.imapPollSeconds * 1000);

// Copy the mailboxes for the Mail page. On its own timer: the first copy can take minutes and must not hold up new leads' mail.
let copying = false;
const copyTimer = setInterval(async () => {
  if (copying) return;
  copying = true;
  try { await services.mail.syncAll(); } catch (e) { app.log.error(e, 'mailbox copy failed'); } finally { copying = false; }
}, config.imapPollSeconds * 1000);

// Follow-up emails for leads without a phone number: the AI writes the ones that are due; a person sends them.
let following = false;
const followUpTimer = setInterval(async () => {
  if (following) return;
  following = true;
  try { await services.ai.draftFollowUps(); } catch (e) { app.log.error(e, 'follow-up emails failed'); } finally { following = false; }
}, 5 * 60_000);

// Phone: pick up texts and recordings that did not reach us, and close calls whose ending we missed.
let phoning = false;
const phoneTimer = setInterval(async () => {
  if (phoning) return;
  phoning = true;
  try { await services.phone.tick(); } finally { phoning = false; }
}, 60_000);

const shutdown = async () => {
  clearInterval(timer);
  clearInterval(copyTimer);
  clearInterval(phoneTimer);
  clearInterval(followUpTimer);
  await app.close();
  await services.ai.idle();
  await sql.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: config.port, host: '0.0.0.0' });
