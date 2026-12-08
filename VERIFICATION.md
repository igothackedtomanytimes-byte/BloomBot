# Verification — APEX / VORTEX Bot 2.0

Prepared against the uploaded `APEX_V64_Discord_Server(1).zip` and the existing
APEX/VORTEX community bot. No live Discord or game action was used for testing.
No GitHub branch, Render service, bot environment or production database was
changed by this deliverable.

## Results

- JavaScript syntax checks passed for `bot.js`, `apex_game.js`, `community.js`
  and `config.js`.
- **36 bot tests passed**, using Node.js 24.22.3. The declared supported runtime
  remains Node.js 22.12 or newer. Tests cover all 31 legacy command names staying
  registered, owner/guild checks, dynamic catalog refresh, bounded autocomplete,
  input validation, timeouts, stable request IDs, old-data migration, CC
  grant/revoke delivery, OG timing/catch-up, and non-destructive repeated setup.
- **13 V64 server tests passed**, using Python 3.12: the five original V64
  integration tests and eight adapter tests. These include signed-interaction
  compatibility in legacy mode, authenticated bridge mode, invalid credentials,
  owner protection, unknown IDs, permanent/temporary bans, duplicate-request
  protection and recovery after a mutation commits before the HTTP result is
  saved.
- A separate **real Node-to-Python HTTP integration test passed** on loopback
  with a temporary SQLite database. The actual bot module connected to the
  actual V64 server plus adapter. It checked status/catalog, one-time coin
  delivery with replay and conflict rejection, admin/player ranks, community
  CC approval and revocation, and ban/unban. No mocked game responses were
  used in this cross-language test.

## What is included

The bot's runnable source, locked npm dependencies, blank environment template,
Docker/Compose files, documentation and offline tests are included. `server_patch`
contains the adapter, the V64 transport file with the installation hook, the
small diff, installation instructions and adapter tests. It does not contain a
replacement Unity project or unrelated gameplay changes.

The original V64 gameplay and command engine files remain unchanged. The only
existing server file changed for this integration is `render_room.py`; the
adapter is new. Other new server files are documentation and tests.

## Remaining live setup

Install the adapter on the game host and configure the matching secret and
owner/guild IDs. Install the bot update while retaining the existing private
database. Live Discord permissions/role hierarchy, real hosting persistence and
headset behavior have not been exercised by these local checks. Use
`/apex status`, then read-only `/apex inspect` or `/apex inventory`, to verify
the live connection after configuration.

The package contains no real bot token, API credential, private database or
`node_modules` folder. Test fixtures use obviously fake credentials.
