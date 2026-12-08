# APEX / VORTEX Bot 2.0

This updates the existing Discord bot and adds the owner-only `/apex` game bridge. Existing Discord moderation, support tickets, welcome/rules panels, security, `/lock`, sneak peeks and backups remain available. It does not deploy or replace your game server.

## Update without losing your server data

1. Stop the old bot process. Run only one instance against a database.
2. Keep your current `.env` and the existing database at `DB_PATH` (normally `apex.json`). Back it up before replacing the bot files. Never replace a populated database with an empty example.
3. Copy this package's code into your bot project. Use Node.js 22.12 or newer, then `npm ci`, `npm run check`, `npm test`, and `npm start`.
4. Keep the same `DISCORD_TOKEN`, Discord `OWNER_ID`, and `GUILD_ID`. Enable Server Members and Message Content intents. Put the bot's role above the roles it manages.
5. Commands register in the configured guild on startup. **Startup does not run setup or create/rename/delete channels or roles.** The database receives additive configuration defaults; old creator records, ticket history and role mappings remain.
6. As the configured owner, run `/setup confirm:true` only when you want to add the missing roles and channels. It refreshes bot-owned panels and reuses existing resources. It does not delete or rename existing channels or roles. Existing overwrites remain; explicit setup adds the new Content Creator role's access to the existing creator chat/content channels.

The database contains private IDs, application evidence, audit history and pending deliveries. Keep it out of GitHub and public downloads. The `/backup` command remains owner-only.

## Environment settings

Copy `.env.example` or enter its keys in your hosting dashboard:

| Variable | Purpose |
| --- | --- |
| `DISCORD_TOKEN` | Existing bot token |
| `OWNER_ID` | Your Discord user ID, not your game player ID |
| `GUILD_ID` | Your Discord server ID |
| `DB_PATH` | Persistent path to the existing bot database; default `apex.json` |
| `PORT` | Health-check port; default `3000` |
| `APEX_GAME_API_URL` | Optional HTTPS base URL of the game server with the compatible V64 bridge adapter |
| `APEX_GAME_API_SECRET` | Private bridge credential; must match the game server's `APEX_DISCORD_SECRET` |

Discord-only functions continue to work with the optional game bridge values blank. `/apex` then explains that the bridge is not configured; CC delivery stays pending. Supplying a game URL alone does not install the required server adapter. Use [server_patch/GATEWAY_BRIDGE_SETUP.md](server_patch/GATEWAY_BRIDGE_SETUP.md) for the server connection.

## Single content creator program

The default is **25,000 views on the applicant's own APEX-related content**, not followers. New approvals receive one **Content Creator** Discord role. The only in-game reward is the **CC name tag**, the `content_creator` entitlement. No badge is granted. Old Bronze/Silver/Gold/Verified records and Discord roles are preserved, not automatically removed or converted.

- Apply using the creator panel or `/cc_apply method:id` / `/cc_apply method:meet`.
- The private form asks for public platform links, APEX views, evidence notes, and a permanent **6–10 ASCII digit** player ID or meeting availability/time zone. Old shorter IDs remain in historical data but cannot be used for a new delivery.
- Only one open CC application is allowed per member. Its public links and claimed view total are not treated as automatically verified.
- A reviewer uses `/cc_approve member:... views:... profile:... reviewed:true` in that applicant's open ticket after checking the evidence and any supplied ID. `player_id` and `review_note` are optional. Administrators/co-owners can review; the owner can explicitly add more reviewer roles.
- Only the configured `OWNER_ID` can call the game backend. A staff approval records a pending delivery for the owner. A meeting application can be approved without an ID and remains pending until the identity is reviewed.
- `/cc_retry member:...` retries the saved operation. For a meeting, add `player_id:... id_verified:true` after checking that the ID belongs to the applicant. The same request ID and payload are reused after timeouts, preventing duplicate delivery. An attempted request cannot silently be retargeted to another ID.
- The retained `/cc_delivered` command now performs the actual verified delivery attempt; it no longer lets someone merely mark an unconfirmed reward delivered.
- `/cc_status` privately shows the application and actual delivery state. It does not claim success until the backend returns `status:applied`.
- `/cc_remove member:... reason:...` revokes current-program approval, removes only the new CC Discord role, and requests name-tag revocation. Legacy records/roles are untouched. Owner retry also handles pending revocations.
- `/cc_deny reason:...` declines and closes an application while preserving its history. `/cc_export` exports current and legacy records for the owner.

### Editable creator settings

Use `/cc_settings view` and `/cc_settings update`. Options include `min_views`, `program_label`, `role_label`, `reward_label`, `reward_enabled`, and `reward`. Rewards are restricted to the supported `content_creator` name tag; arbitrary badge or authority grants cannot be configured as a CC reward. Settings affect future approvals, not the immutable payload of a pending delivery.

Use `reviewer_role` to add an explicit reviewing role; `remove_reviewer:true` removes the supplied role, and `clear_reviewers:true` clears additional roles. Game delivery remains owner-only. Display-label changes do not rename existing Discord roles. Run `/refresh_panels confirm:true` to publish the saved settings on the public panels.

## Development and beta testing

Explicit `/setup` adds missing roles: **Programmer, 3D Artist, Map Designer, Designer, Animator, Sound Designer, Game Tester**, plus the existing **Developer** umbrella and **Beta Tester** roles. It also adds two small private areas:

- **DEV WORKSPACE:** `dev-chat`, `dev-assets`, `dev-bugs`; accessible to the configured owner, bot, Developer and the development specialties.
- **BETA TESTING:** `beta-chat`, `beta-bug-reports`, `beta-feedback`; accessible to the configured owner, bot, Developer, Game Tester and Beta Tester.

Existing public update/sneak-peek channels are retained. Existing rooms are reused without silently rewriting their permission configuration; setup reports an existing room that is public. Discord members with Administrator permission can still access private channels.

## Limited OG joining event

Owner commands:

- `/og_event start duration:7d` starts a joining window now.
- Add `starts_at:2026-12-25T12:00:00Z` to schedule a UTC start.
- `/og_event update starts_at:... ends_at:...` edits the current saved window. Both timestamps must explicitly use UTC (`Z`).
- `/og_event status` shows the window, state and assignment counts.
- `/og_event stop` ends eligibility at the current time. It never removes earned OG roles.

Eligibility uses the member's actual Discord join timestamp: start inclusive, end/stop exclusive. Members who joined before the window or rejoin after it do not newly qualify. The bot retains event history and assignment records across restarts. It can catch up an eligible current member who joined while the bot was offline, even after the event ended; that is delayed delivery for an in-window join, not eligibility for a new out-of-window join. Successful assignments are idempotent. Failed role assignments remain pending for retry. The **OG Member** role must exist; `/setup` adds it if missing.

## Other saved settings and logs

`/bot_settings view` / `/bot_settings update` edit spam counts/windows, mention limit, raid counts/windows, timeout duration, cooldowns, invite filtering, and welcome-message enablement. These take effect immediately without changing source code. Existing `/security`, `/filter_add`, `/filter_remove`, `/christmas`, `/set_icon`, `/lock` and `/unlock` commands remain.

CC decisions, delivery attempts/results, OG events/assignments, settings changes and staff logs are stored in the private database. Closed-ticket deletion is still an explicit staff action with transcript archiving; no startup job deletes tickets.

## Game commands and hosting

`/apex` is separate from Discord `/ban`, `/kick` and `/unban`. It acts on permanent game player IDs and is restricted to the configured owner and guild. Catalog choices come from the game server, so new catalog entries can appear without hardcoding each item into the bot. The compatible server adapter is required for game operations; this package alone does not make an unmodified server accept them.

`/health` returns 200 when the Discord client is ready, otherwise 503. This does not assert that the game bridge is configured or reachable. Use persistent storage for `DB_PATH` (for example `/data/apex.json` on a persistent mounted disk). Code cannot keep a sleeping/free host running. Do not run a local and hosted copy simultaneously against the same bot account/database.

## Validation

Run `npm run check` and `npm test`. Tests run without connecting to Discord or the live game. They cover legacy migration, form/threshold validation, IDs, pending delivery and stable retry behavior, OG time boundaries/catch-up, and command registration/bridge behavior where included. Live role hierarchy, guild permissions, hosting persistence and end-to-end V64 delivery still require checking in the intended environment; no deployment is performed by these tests.
