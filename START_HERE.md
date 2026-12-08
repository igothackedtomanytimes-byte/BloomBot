# APEX / VORTEX Bot 2.0 — start here

This is the update for your **existing bot**. It includes `/apex` game controls,
the editable 25,000-view CC program, developer/beta channels and the OG event.
The package contains **no real token, bridge secret or player database**.

## 1. Update the bot

Keep your existing `.env` and `apex.json` (or the file named by `DB_PATH`). Stop
the old bot, replace its code with this folder's bot files, then run:

```sh
npm ci
npm run check
npm test
npm start
```

Use Node.js 22.12 or newer. If you host on Render, keep the same environment
settings and use `npm ci` as the build command and `npm start` as the start
command. This ZIP has not changed anything on your live host.

## 2. Connect it to your V64 game server

Your uploaded V64 server originally handled Discord interactions directly.
To keep all commands in this existing bot, install the small adapter in
`server_patch/` on the **game server**, using its included setup guide. It reuses
V64's existing game command engine. It is not a second bot account.

Keep the existing bot application's **Interactions Endpoint URL empty** in the
Discord Developer Portal. This bot receives commands through its normal Discord
connection; pointing that setting at the game server would divert its commands.

Set these two additional values on the **bot**:

```dotenv
APEX_GAME_API_URL=https://YOUR-GAME-HOST
APEX_GAME_API_SECRET=
```

Enter a freshly generated private secret into the second setting. On the
**game server**, use the same value for `APEX_DISCORD_SECRET`, enable
`APEX_DISCORD_BRIDGE=1`, set `APEX_DISCORD_GUILD_ID` to your Discord server ID,
and set `APEX_DISCORD_OWNER_IDS` to your Discord user ID. The adapter guide has
the exact file changes and setup instructions. Never put the secret in Unity,
the APK, GitHub, or a Discord message.

Use `/apex status` to check the connection. A player must have joined that
hosted game at least once before their APEX ID can be managed.

## Useful commands

Replace `PLAYER_ID` with the player's APEX ID shown in the game's leaderboard.
`OWNER_ID` in your bot settings is your **Discord** user ID.

| Command | What it does |
| --- | --- |
| `/apex ban player_id:PLAYER_ID minutes:60` | One-hour game ban; `minutes:0` is permanent |
| `/apex unban player_id:PLAYER_ID` | Remove a game ban |
| `/apex role player_id:PLAYER_ID rank:admin` | Assign the in-game Admin rank; `player` clears Staff/Admin |
| `/apex give player_id:PLAYER_ID item:content_creator` | Give the CC name tag |
| `/apex coins player_id:PLAYER_ID amount:500` | Add 500 coins; a negative amount subtracts |
| `/apex inventory player_id:PLAYER_ID` | Check actual game inventory |
| `/setup confirm:true` | Add missing server roles/channels and refresh bot panels |
| `/cc_settings update min_views:25000` | Change the CC view requirement |
| `/og_event start duration:7d` | Give OG to people joining during the next seven days |
| `/og_event stop` | Stop new OG eligibility; earned roles remain |

The existing Discord `/ban`, `/kick`, tickets, security, welcome and other
commands remain. `/apex` is for the game. New items, forms and roles in a future
published server catalog are picked up automatically; new Unity content still
needs its normal game build/release.

## Keep your saved data

Keep the bot's existing database and the game's `fern.sqlite3` on persistent
storage. A ZIP update does not migrate live databases. Render Free's local
files are lost on restart, redeploy or spin-down, so keep this in mind before
deploying either service: <https://render.com/docs/free>.

See `README.md` for the CC application flow, editable settings, roles/channels
and OG catch-up behavior. See `APEX_GAME_MODULE.md` for the bot API contract.
