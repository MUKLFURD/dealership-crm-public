# Dealership CRM

Phase 1: login with admin and user roles, separate workspaces with their own local admins, projects, lead intake, project mailbox, AI email drafts (first email and replies) that follow each project's AI email guide and use the methods in a sales library, and calls and texts through Twilio or a SIP provider, with an AI agent that can answer calls on SIP numbers.

## Layout
- `server/` Node 22 + Fastify + PostgreSQL. Each part of the CRM is its own module in `server/src/modules/<name>/` with its own tables, `service.ts`, `routes.ts` and README. Modules talk through services and events, never each other's tables, so one part can change without touching the rest.
- `web/` React + Vite. One file per page in `web/src/pages/`. On phones (760px and narrower) the menu slides in and leads are cards; those rules are the last part of `web/src/styles.css`.
- `deploy/` the production setup. `deploy/phone/` is the phone system (Asterisk) that signs in to SIP accounts and carries their calls.

## Run locally
```
docker compose up -d          # Postgres
cp .env.example .env          # fill in APP_SECRET (32+ chars) and the admin login
npm install
npm run dev -w server         # API on :3000 (runs migrations on start)
npm run dev -w web            # screens on :5173
```
Tests: `createdb crm_test` once, then `npm test -w server`.

## Production (any Ubuntu 24.04 VPS)
1. Point an A record for your CRM address (e.g. crm.yourdealership.com) at the VPS IP.
2. Copy `deploy/setup.sh` to the VPS (for example `nano setup.sh`, paste, save) and run `bash setup.sh` as root.
   It asks for the address and admin email, installs Docker, gets the code from GitHub, starts the CRM with HTTPS (Caddy), and sets a nightly database backup (3 AM, 14 days, `/var/backups/crm`).
3. Log in with the password it prints, add the AI key under Admin > AI settings, then set up each project's mailbox, AI email guide, signature and cars. For calls and texts, connect Twilio or a SIP account under Admin > Phone numbers. For SIP, a firewall at the hosting company (if there is one) has to allow UDP ports 10000 to 10039; that is the sound of the calls. An AI agent that answers calls on SIP numbers is set up under Admin > AI phone agent; it needs an OpenAI key. How fast it answers depends on the distance from the VPS to OpenAI (measured on that screen) and to the SIP provider, so pick a location in the US.
4. To update later: `bash /opt/crm/deploy/update.sh` (backs up first).
