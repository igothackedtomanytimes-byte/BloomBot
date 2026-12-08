# APEX controls in the existing community bot

`apex_game.js` adds `/apex` to the existing Gateway bot. Existing Discord moderation, tickets, creator applications and server setup commands remain separate. Loading this module does not connect to Discord, alter channels or roles, or call the game server.

## Required V64 server adapter

The original V64 server exposes `/discord/interactions`, which expects Discord's signed requests. The existing Gateway bot cannot call that route as a game administration API.

Install the included `gateway_bridge.py` and its small `render_room.py` hook on the **V64 game server**, following [server_patch/GATEWAY_BRIDGE_SETUP.md](server_patch/GATEWAY_BRIDGE_SETUP.md). The adapter adds `POST /admin/v1/command` and reuses V64's existing player, inventory, coin, moderation and owner-console logic.

Do not set an Interactions Endpoint URL for the existing community bot. Its commands continue arriving through its current Discord Gateway connection. The game bridge mode disables the separate V64 command-registration path so the two services do not replace each other's `/apex` schema.

Set these values in the bot host's environment:

| Bot variable | Value |
| --- | --- |
| `OWNER_ID` | The single Discord owner allowed to use `/apex` and deliver game rewards |
| `GUILD_ID` | The Discord server where the bot already runs |
| `APEX_GAME_API_URL` | HTTPS **base URL** of the V64 game service, without `/discord/interactions` or `/admin/v1/command` |
| `APEX_GAME_API_SECRET` | Shared secret with at least 32 characters; must exactly match the game's `APEX_DISCORD_SECRET` |

Set these values on the game host:

| Game variable | Value |
| --- | --- |
| `APEX_DISCORD_BRIDGE` | `1` |
| `APEX_DISCORD_SECRET` | Same secret as the bot's `APEX_GAME_API_SECRET` |
| `APEX_DISCORD_GUILD_ID` | Same Discord server ID as the bot's `GUILD_ID` |
| `APEX_DISCORD_OWNER_IDS` | Comma-separated permitted Discord user IDs; include the bot's `OWNER_ID` |

Keep secrets in host environment settings. The game API secret is a newly generated integration secret, **not** a Discord bot token. No game credential belongs in the Unity client. Existing V64 data storage and persistent-volume requirements still apply.

The factory's `configured` flag only checks local settings. `/apex status` verifies that the running, authenticated server adapter responds.

## Commands

The slash interface follows V64:

- `/apex status`, `players`, `inspect`, `inventory`, `catalog`, `bans`, `logs` show server information. Lists that support it accept `page`.
- `/apex give player_id:PLAYER item:ITEM` grants an award permanently; optional `minutes` creates a temporary grant. `/apex remove` revokes it.
- `/apex bundle player_id:PLAYER group:forms` grants a server-defined bundle.
- `/apex role player_id:PLAYER rank:admin` sets the game moderation rank. Choose `player` to clear staff/admin. Public titles use `/apex give` and `/apex remove`.
- `/apex coins player_id:PLAYER amount:500` adds coins; `amount:-500` subtracts. Zero and values outside ±1,000,000 are rejected. The V64 server enforces the resulting wallet rules.
- `/apex ban player_id:PLAYER minutes:60` creates a one-hour ban. `minutes:0` means permanent. `unban` lifts it; `kick` disconnects a live session.
- `/apex live player_id:PLAYER action:freeze enabled:false` unfreezes a player. Allowed actions also include mute, heal, revive and respawn. `enabled` is only for freeze/mute.
- `/apex room` targets the room containing the supplied player. Most settings accept 0/1; `keeperspeed` accepts 1–3. `/apex restart` runs V64's room restart action.
- `/apex announce player_id:PLAYER message:TEXT` displays a notice in that player's current game room. It does not post a Discord announcement.

Use the permanent game ID shown in the game's leaderboard: 6–10 ASCII digits, kept as a string. The game must already know that ID. Discord user IDs do not select game players.

Item, rank and bundle suggestions come from the authenticated server's `catalog_data` action. No item catalog is hardcoded into this bot. The cache refreshes on authorized use after 60 seconds by default; no background polling is required. New awards appear after the running **game server's** catalog is updated.

## Integration hooks

```js
const { createGameBridge } = require('./apex_game');
const game = createGameBridge({ ownerId: owner, guildId });
commands.push(game.command); // Raw command JSON; append to the existing list.

async function handle(i) {
  if (i.guildId !== guildId) return;
  if (await game.handle(i)) return;
  // Keep the existing community bot handler here.
}
```

Place the early handler hook before the existing buttons and chat-only guard so autocomplete reaches the module. Retain the existing full command-registration list; do not replace it with an array containing only `/apex`.

`handle()` consumes only `/apex` command/autocomplete interactions and returns a boolean. All replies are ephemeral. It checks both configured owner and guild, acknowledges regular commands before game network requests, and never retries a mutation automatically. Each request uses the Discord interaction ID as its idempotency key.

`request(action, fields, actorId, requestId)` accepts native V64 subcommand names and their argument fields. `live` uses `control` for its secondary action because `action` already names the API command. Successful calls return the complete `{ok:true,result:{message,status,...},replayed}` envelope; failures throw `GameBridgeError` with a safe `.message` and `.code`. Only treat `result.status === 'applied'` as a completed durable operation. Queued live actions are displayed as unconfirmed.

The creator flow can keep its compatibility helper:

```js
const answer = await game.request('item', {
  operation: 'grant', // or 'revoke'
  player_id: playerId,
  item: 'content_creator',
  duration: 0,
  reason: 'CC approved'
}, ownerId, stableDeliveryRequestId);

if (answer.result.status === 'applied') {
  // Record that the name-tag entitlement was delivered.
}
```

The helper translates `grant` to native `give` and `revoke` to `remove`. Grant `duration` is seconds, with 0 permanent; a temporary value must be a whole number of minutes. Revocation accepts omitted/0 duration. The compatibility `reason` is validated but not forwarded: V64 records its actual native operation in the audit log. Public `content_creator` is a game entitlement from the server catalog, not a moderation rank.

Keep the same delivery request ID when recovering a failed/uncertain CC attempt. Sending a new slash command creates a new interaction ID. After a timeout, inspect the player, inventory or logs before issuing another mutation.

## Local verification and optional bounds

```sh
node --check apex_game.js
node --test tests/test_apex_game.js
```

The tests use mocked HTTP responses and Discord interactions. They never log into Discord or contact the live game server.

Optional bot settings: `APEX_GAME_REQUEST_TIMEOUT_MS` defaults to 8000 (allowed 250–15000); `APEX_GAME_CATALOG_TTL_MS` defaults to 60000 (allowed 1000–300000). Autocomplete waits at most 1200 ms for catalog data and returns at most 25 choices. Production URLs must use HTTPS. Local HTTP is accepted only for loopback hosts when both `NODE_ENV=test` and `APEX_GAME_ALLOW_LOCAL_HTTP=true` are explicitly set.
