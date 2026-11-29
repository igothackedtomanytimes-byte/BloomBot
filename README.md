# APEX Assistant V1.4 — VORTEX Christmas update
Node.js 22.12+; use the same existing VORTEX token and APEX GUILD_ID. Stop the old process first. Copy your existing .env and apex.json to this folder (keep the database private). Run npm install, npm start. Enable Server Members and Message Content intents. Bot role must be above managed roles. Run /setup confirm:True once as OWNER_ID. Setup adds missing resources, retains existing channel names, roles, permissions and history, and refreshes bot-owned panels. No automatic channel deletion. Explicit staff ticket deletion remains available for closed tickets with archived transcripts. Existing channel permissions are not rewritten.

## Creator program
Thresholds are total views on APEX-related content (not followers). Staff verify public links or analytics in private tickets. Bronze 50,000 and Silver 100,000 badge only; Gold 500,000 and Verified 1,000,000 badge plus name tag. Apply with a 5–10 digit player ID or meet the owner. /cc_approve member views profile in the ticket. Old follower approvals remain recorded as legacy, not treated as verified views. In-game rewards still require manual delivery; /cc_export and /cc_delivered support that workflow.

## New features
- Sneak Peeks role: opt in/out via get-roles panel. /sneakpeek message ping image (ping and image optional), admin only. Pings only the opted-in role.
- bot-control: owner-only button actions for uptime/security status, security toggle, backup, panel refresh and Christmas styling. Discord administrators can still see private channels.
- /christmas enabled:true or false switches seasonal embed colors/footer and welcome text; no channel renaming.
- /lock /unlock, security filters and alerts, ticket management and custom icon commands retained.
- /health HTTP endpoint gives 200 when Discord client ready, otherwise 503. PORT defaults to 3000.

## Always-on hosting
An always-on paid host or VPS is required; code alone cannot run when a PC is off or host sleeps. Run only one instance of the bot. Do not commit .env or your database.
On a VPS with Docker Compose installed, copy .env and this project, then run:
  docker compose up -d --build
  docker compose logs -f
The compose configuration restarts the bot after crashes and host restarts (Docker service must be enabled) and persists data in a named volume. To migrate existing apex.json BEFORE first start: docker compose build; docker compose run --rm -T --no-deps --user root apex sh -c 'cat > /data/apex.json && chown node:node /data/apex.json' < apex.json (Linux shell). Then start normally. Back up using /backup. Do not remove the volume.
On Render or another managed host, use a non-sleeping service, npm install build and npm start startup, set environment variables securely, configure /health as health check if supported, and mount persistent disk (e.g. /data) with DB_PATH=/data/apex.json. Transfer existing database to the persistent disk before starting. A fresh empty disk does not contain your old data. Hosting configuration and provider plan are not verified live. Do not run your local copy simultaneously.

Syntax checked only; live Discord and hosting testing required. Anti-nuke remains alerts, not automatic restoration.
