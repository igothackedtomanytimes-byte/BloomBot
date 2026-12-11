'use strict';

// The game server owns player data and authorization. This module only turns
// authenticated Discord owner interactions into bounded, idempotent requests.
const { randomUUID } = require('node:crypto');

const EPHEMERAL = 64;
const MAX_COINS = 1000000;
const MAX_MINUTES = 525600;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_CONTENT = 1900;
const AUTOCOMPLETE_TIMEOUT_MS = 1200;
const PLAYER_ID = /^[0-9]{6,10}$/;
const REQUEST_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const CATALOG_ID = /^[A-Za-z0-9_.:-]{1,100}$/;
const DISCORD_ID = /^[0-9]{17,20}$/;
const PLAYER_CONTROLS = ['heal', 'revive', 'respawn', 'freeze', 'mute'];
const ROOM_CONTROLS = ['locked', 'damage', 'music', 'keeper', 'ai', 'keeperfreeze', 'keeperspeed', 'dummyfreeze', 'dummyidle'];
const ALLOWED_MENTIONS = Object.freeze({ parse: [], repliedUser: false });

class GameBridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GameBridgeError';
    this.code = code;
  }
}

function fail(message) {
  throw new GameBridgeError('INVALID_REQUEST', message);
}

function integer(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function identifier(value, label, pattern = CATALOG_ID) {
  if (typeof value !== 'string' || !pattern.test(value)) fail(`Invalid ${label}.`);
  return value;
}

function choice(value, choices, label) {
  if (!choices.includes(value)) fail(`Invalid ${label}.`);
  return value;
}

function reason(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > 300 || /[\u0000-\u001f\u007f]/.test(value)) {
    fail('Reason must be one line with at most 300 characters.');
  }
  if (!value.trim()) fail('Reason cannot be blank.');
  return value.trim();
}

const FIELD_NAMES = {
  status: [], players: ['page'], inspect: ['player_id'], inventory: ['player_id', 'page'],
  catalog: ['page'], catalog_data: [], give: ['player_id', 'item', 'minutes'],
  remove: ['player_id', 'item'], bundle: ['player_id', 'group'], role: ['player_id', 'rank', 'duration'],
  grantmenu: ['player_id', 'menu', 'duration'], revokemenu: ['player_id','menu'], banfor: ['player_id','duration'],
  coins: ['player_id', 'amount'], kick: ['player_id'], ban: ['player_id', 'minutes'],
  unban: ['player_id'], bans: ['page'], logs: [], live: ['player_id', 'control', 'enabled'],
  announce: ['player_id', 'message'], room: ['player_id', 'setting', 'value'], restart: ['player_id'],
};

function duration(value) {
  if(value==='permanent'||value==='lifetime')return value;
  if(typeof value!=='string'||!/^[1-9][0-9]{0,8}[smhd]$/.test(value))fail('Use a duration like 1s, 10m, 1h, 7d or permanent.');
  const seconds=Number(value.slice(0,-1))*({s:1,m:60,h:3600,d:86400})[value.slice(-1)];
  if(seconds>31536000)fail('Temporary duration cannot exceed 365 days. Use permanent if needed.');
  return value;
}
function secondsFor(value) {
  const valid=duration(value);
  return ['permanent','lifetime'].includes(valid)?0:Number(valid.slice(0,-1))*({s:1,m:60,h:3600,d:86400})[valid.slice(-1)];
}
function minutesFor(value) {
  const seconds=secondsFor(value);
  if(seconds%60!==0)fail('Rank and menu grants use whole minutes; try 1m or 1h.');
  return seconds/60;
}
function validateFields(action, fields) {
  if (!Object.hasOwn(FIELD_NAMES, action)) fail('Unknown game action.');
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) fail('Invalid request fields.');
  if (Object.keys(fields).some(key => !FIELD_NAMES[action].includes(key))) fail('Unexpected request field.');
  const out = {};
  if (FIELD_NAMES[action].includes('player_id')) {
    out.player_id = identifier(fields.player_id, 'player ID; use 6–10 digits', PLAYER_ID);
  }
  if (FIELD_NAMES[action].includes('page') && fields.page !== undefined) out.page = integer(fields.page, 1, 1000000, 'Page');
  switch (action) {
    case 'ban': out.minutes = integer(fields.minutes, 0, MAX_MINUTES, 'Minutes (0 means permanent)'); break;
    case 'coins':
      out.amount = integer(fields.amount, -MAX_COINS, MAX_COINS, 'Signed coin amount');
      if (out.amount === 0) fail('Use a nonzero signed coin amount.');
      break;
    case 'give': case 'remove':
      out.item = identifier(fields.item, 'item ID');
      if (action === 'give') out.minutes = integer(fields.minutes ?? 0, 0, MAX_MINUTES, 'Minutes (0 means permanent)');
      break;
    case 'bundle': out.group = identifier(fields.group, 'award bundle'); break;
    case 'role': out.rank = identifier(fields.rank, 'game rank'); if(out.rank==='owner')out.rank='delegated_owner'; if(out.rank==='moderator')out.rank='staff'; if(out.rank==='main_owner')fail('Main Owner is permanently protected. Use Owner for delegated access.'); if(fields.duration!==undefined)out.minutes=minutesFor(fields.duration); break;
    case 'grantmenu': out.menu=choice(fields.menu,['owner','moderator'],'menu');out.minutes=minutesFor(fields.duration);break;
    case 'revokemenu': out.menu=choice(fields.menu,['owner','moderator'],'menu');break;
    case 'banfor': out.minutes=minutesFor(fields.duration);break;
    case 'live':
      out.control = choice(fields.control, PLAYER_CONTROLS, 'player control');
      if (fields.enabled !== undefined) {
        if (typeof fields.enabled !== 'boolean' || !['freeze', 'mute'].includes(out.control)) fail('Enabled is only for freeze or mute and must be true or false.');
        out.enabled = fields.enabled;
      }
      break;
    case 'announce':
      if (typeof fields.message !== 'string' || !fields.message.trim() || fields.message.length > 120 || /[\u0000-\u001f\u007f]/.test(fields.message)) fail('Notice must be one line with 1–120 characters.');
      out.message = fields.message;
      break;
    case 'room':
      out.setting = choice(fields.setting, ROOM_CONTROLS, 'room setting');
      out.value = integer(fields.value, out.setting === 'keeperspeed' ? 1 : 0, out.setting === 'keeperspeed' ? 3 : 1, 'Value');
      break;
  }
  return out;
}

function text(value, max = 300) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
}

function display(value, max = 150) {
  // Escape untrusted display names and messages; allowedMentions is also empty.
  return text(value, max).replace(/[\\`*_~|<>]/g, '\\$&').replace(/@/g, '@\u200b');
}

function positiveEnv(value, fallback, min, max) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : fallback;
}

function endpointConfig(env) {
  const secret = typeof env.APEX_GAME_API_SECRET === 'string' ? env.APEX_GAME_API_SECRET.trim() : '';
  try {
    const base = new URL(env.APEX_GAME_API_URL);
    const localTest = env.NODE_ENV === 'test' && env.APEX_GAME_ALLOW_LOCAL_HTTP === 'true'
      && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && localTest)) return null;
    if (base.username || base.password || base.search || base.hash || secret.length < 32 || /[\r\n]/.test(secret)) return null;
    base.pathname = base.pathname.replace(/\/+$/, '') + '/admin/v1/command';
    return { url: base.toString(), secret };
  } catch {
    return null;
  }
}

function option(type, name, description, extra = {}) {
  return { type, name, description, ...extra };
}
const stringOption = (name, description, extra = {}) => option(3, name, description, extra);
const intOption = (name, description, extra = {}) => option(4, name, description, extra);
const playerOption = () => stringOption('player_id', 'Permanent APEX player ID (6–10 digits)', { required: true, min_length: 6, max_length: 10 });
const subcommand = (name, description, options = []) => option(1, name, description, { options });
const choices = names => names.map(name => ({ name, value: name }));

function buildCommand() {
  const item = () => stringOption('item', 'Current game catalog item ID', { required: true, autocomplete: true, max_length: 100 });
  const page = () => intOption('page', 'Page number', { min_value: 1, max_value: 1000000 });
  return {
    name: 'apex', description: 'Manage APEX game players, rewards and live controls (owner only)', type: 1,
    options: [
      subcommand('status', 'Show the game server release and player count'),
      subcommand('players', 'List connected players and permanent IDs', [page()]),
      subcommand('inspect', 'Look up a registered APEX player', [playerOption()]),
      subcommand('inventory', 'Show a player’s items, badges and titles', [playerOption(), page()]),
      subcommand('catalog', 'Browse awards in the running game release', [page()]),
      subcommand('give', 'Grant a game item, monster, title or badge', [playerOption(), item(),
        intOption('minutes', 'Optional grant duration; omitted means permanent', { min_value: 1, max_value: MAX_MINUTES })]),
      subcommand('remove', 'Revoke a game item, monster, title or badge', [playerOption(), item()]),
      subcommand('bundle', 'Grant a group of game items', [playerOption(),
        stringOption('group', 'Current game award bundle', { required: true, autocomplete: true, max_length: 100 })]),
      subcommand('role', 'Assign a game rank, including Owner; duration is optional', [playerOption(),
        stringOption('rank', 'Game rank (Main Owner is protected)', { required: true, autocomplete: true, max_length: 100 }),
        stringOption('duration','1h, 7d or permanent',{max_length:16})]),
      subcommand('coins', 'Add or subtract from the player’s saved wallet', [playerOption(),
        intOption('amount', 'Positive adds coins; negative subtracts coins', { required: true, min_value: -MAX_COINS, max_value: MAX_COINS })]),
      subcommand('kick', 'Disconnect an online game player', [playerOption()]),
      subcommand('ban', 'Ban an APEX player, including offline players', [playerOption(),
        intOption('minutes', 'Duration in minutes; 0 means permanent', { required: true, min_value: 0, max_value: MAX_MINUTES })]),
      subcommand('unban', 'Lift an APEX game ban', [playerOption()]),
      subcommand('bans', 'List active game bans', [page()]),
      subcommand('logs', 'Show recent audited game owner actions'),
      subcommand('live', 'Apply an allowed live player control', [playerOption(),
        stringOption('action', 'Player action', { required: true, choices: choices(PLAYER_CONTROLS) }),
        option(5, 'enabled', 'For freeze or mute: false turns it off')]),
      subcommand('announce', 'Send a notice to a connected player’s room', [playerOption(),
        stringOption('message', 'Notice displayed inside APEX', { required: true, max_length: 120 })]),
      subcommand('room', 'Set the room control for a connected player', [playerOption(),
        stringOption('setting', 'Room setting', { required: true, choices: choices(ROOM_CONTROLS) }),
        intOption('value', 'Usually 0 or 1; keeper speed 1 to 3', { required: true, min_value: 0, max_value: 3 })]),
      subcommand('restart', 'Run the game owner room restart action', [playerOption()]),
      subcommand('grantmenu','Grant temporary or permanent game menu access',[playerOption(),stringOption('menu','Owner or moderator menu',{required:true,choices:choices(['owner','moderator'])}),stringOption('duration','1h, 7d or permanent',{required:true,max_length:16})]),
      subcommand('revokemenu','Revoke game menu access immediately',[playerOption(),stringOption('menu','Owner or moderator menu',{required:true,choices:choices(['owner','moderator'])})]),
      subcommand('banfor','Ban a game player for a custom whole-minute duration',[playerOption(),stringOption('duration','1m, 10m, 1h, 7d or permanent',{required:true,max_length:16})]),
    ],
  };
}

function errorFromServer(body, status) {
  const rawCode = body?.error?.code;
  const code = typeof rawCode === 'string' && /^[A-Za-z0-9_:-]{1,60}$/.test(rawCode) ? rawCode.toUpperCase() : `HTTP_${status}`;
  const messages = {
    UNAUTHORIZED: 'The game bridge credentials were rejected. Check the server and bot configuration.',
    FORBIDDEN: 'The game server rejected this owner or guild. Check its allowlist.',
    NOT_FOUND: 'The requested player or game entry was not found.',
    PLAYER_NOT_FOUND: 'That permanent player ID has not been registered by the game server.',
    UNKNOWN_PLAYER: 'That permanent player ID has not been registered by the game server.',
    INVALID_REQUEST: 'The game server rejected the request fields.',
    INVALID_ITEM: 'That item is not available for this operation in the current game catalog.',
    UNKNOWN_ITEM: 'That item is not in the current game catalog.',
    INVALID_ROLE: 'That role is not available in the current game catalog.',
    INSUFFICIENT_FUNDS: 'The player does not have enough coins for this removal.',
    INSUFFICIENT_BALANCE: 'The player does not have enough coins for this removal.',
    BALANCE_LIMIT: 'That change would exceed the game’s allowed coin balance.',
    PLAYER_OFFLINE: 'The player has no active game session for this control.',
    ROOM_OFFLINE: 'That room has no active game session.',
    PROTECTED_TARGET: 'The server protects this player from that action.',
    REQUEST_ID_CONFLICT: 'This request ID was already used with different details. Review the previous action.',
    IDEMPOTENCY_CONFLICT: 'This request ID was already used with different details. Review the previous action.',
    RATE_LIMITED: 'The game bridge is busy. Wait briefly before trying again.',
    UNKNOWN_ACTION: 'This command needs the V67 server update. Existing commands still work.',
    BRIDGE_DISABLED: 'The game server adapter is disabled. Enable the APEX gateway bridge.',
    PROTECTED_OWNER: 'The game server protects the owner from this action.',
    PROTECTED_ITEM: 'That item is reserved or cannot be granted or removed.',
    INVALID_PLAYER_ID: 'Use the permanent 6–10 digit APEX player ID.',
    INVALID_REQUEST_ID: 'The request identifier was rejected by the game server.',
    RETRY_SAME_REQUEST: 'The game server could not confirm the outcome. Reuse the same request ID, or check /apex logs before submitting a new command.',
  };
  const validation = ['COMMAND_REJECTED', 'INVALID_OPTIONS', 'INVALID_OPTION', 'MISSING_OPTION'].includes(code)
    && typeof body?.error?.message === 'string' ? text(body.error.message, 300) : '';
  const fallback = status === 401 ? messages.UNAUTHORIZED : status === 403 ? messages.FORBIDDEN
    : status === 429 ? messages.RATE_LIMITED : `The game server rejected the request (${code}).`;
  // Do not expose raw exception messages or arbitrary HTTP bodies to Discord.
  return new GameBridgeError(code, messages[code] || validation || fallback);
}

async function boundedJson(response, controller) {
  if (Number(response.headers?.get?.('content-length')) > MAX_RESPONSE_BYTES) {
    controller.abort();
    throw new GameBridgeError('INVALID_RESPONSE', 'The game server response was too large.');
  }
  let raw;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_RESPONSE_BYTES) {
          controller.abort();
          void reader.cancel().catch(() => {});
          throw new GameBridgeError('INVALID_RESPONSE', 'The game server response was too large.');
        }
        chunks.push(Buffer.from(value));
      }
      raw = Buffer.concat(chunks).toString('utf8');
    } finally {
      reader.releaseLock();
    }
  } else {
    raw = await response.text();
    if (Buffer.byteLength(raw) > MAX_RESPONSE_BYTES) throw new GameBridgeError('INVALID_RESPONSE', 'The game server response was too large.');
  }
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('shape');
    return body;
  } catch {
    throw new GameBridgeError('INVALID_RESPONSE', 'The game server returned an invalid response.');
  }
}

function normalizeCatalog(result) {
  const source = result?.catalog || result;
  if (!source || !Array.isArray(source.items) || !Array.isArray(source.roles)) {
    throw new GameBridgeError('INVALID_RESPONSE', 'The game server returned an invalid catalog.');
  }
  function entries(values, isItem = false) {
    if (!Array.isArray(values)) return Object.freeze([]);
    const seen = new Set();
    return Object.freeze(values.slice(0, 4000).flatMap(value => {
      const entry = typeof value === 'string' ? { id: value, name: value } : value;
      if (!entry || typeof entry.id !== 'string' || !CATALOG_ID.test(entry.id) || seen.has(entry.id)) return [];
      seen.add(entry.id);
      return [Object.freeze({ id: entry.id, name: text(entry.name || entry.id, 100),
        ...(isItem ? { kind: text(entry.kind, 50), grantable: entry.grantable === true, revocable: entry.revocable === true } : {}) })];
    }));
  }
  return Object.freeze({
    version: text(source.version, 80), items: entries(source.items, true), roles: entries(source.roles), bundles: entries(source.bundles),
    controls: entries(source.controls), room_controls: entries(source.room_controls),
  });
}

function deadline(promise, ms) {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new GameBridgeError('TIMEOUT', 'The game catalog did not respond in time.')), ms);
  });
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}

function resultText(envelope, redact) {
  const result = envelope.result;
  const statuses = { applied: 'Applied', queued: 'Queued for the live game', pending: 'Pending', read: 'Information', offline: 'Player offline', no_session: 'No active session' };
  const lines = [`APEX game • ${statuses[result.status] || 'Server acknowledged the request'}`];
  if (typeof result.message === 'string') {
    // V64 formats its own paged responses; preserve lines, not arbitrary fields
    // or private account objects from the returned envelope.
    lines.push(redact(result.message).slice(0, 1700).split('\n').map(line => display(line, 1700)).join('\n'));
  }
  if (result.status === 'queued' || result.status === 'pending') lines.push('The game has not yet confirmed execution.');
  if (envelope.replayed) lines.push('Existing result returned; the action was not repeated.');
  return lines.join('\n').slice(0, MAX_CONTENT);
}

function createGameBridge({ ownerId, guildId, env = process.env, fetchImpl = globalThis.fetch, now = Date.now, client } = {}) {
  const config = endpointConfig(env);
  const validIdentity = typeof ownerId === 'string' && DISCORD_ID.test(ownerId) && typeof guildId === 'string' && DISCORD_ID.test(guildId);
  const configured = Boolean(config && validIdentity && typeof fetchImpl === 'function');
  const timeoutMs = positiveEnv(env.APEX_GAME_REQUEST_TIMEOUT_MS, 8000, 250, 15000);
  const catalogTtlMs = positiveEnv(env.APEX_GAME_CATALOG_TTL_MS, 60000, 1000, 300000);
  let cachedCatalog = null;
  let catalogExpiresAt = 0;
  let catalogRequest = null;

  function authorized(actorId) {
    if (!validIdentity || actorId !== ownerId) throw new GameBridgeError('FORBIDDEN', 'Game administration is restricted to the configured owner and server.');
  }
  function requireConfig() {
    if (!configured) throw new GameBridgeError('NOT_CONFIGURED', 'Set APEX_GAME_API_URL to the HTTPS game server base URL and APEX_GAME_API_SECRET to its shared credential (at least 32 characters), then restart the bot.');
  }
  function redact(value) {
    return config?.secret ? value.split(config.secret).join('[redacted]') : value;
  }

  async function sendRequest(action, fields, actorId, requestId, limitMs) {
    authorized(actorId);
    requireConfig();
    identifier(requestId, 'request ID', REQUEST_ID);
    const payload = { request_id: requestId, guild_id: guildId, actor_id: actorId, action:action==='banfor'?'ban':action, ...validateFields(action, fields) };
    const controller = new AbortController();
    let timer;
    const work = (async () => {
      const response = await fetchImpl(config.url, { method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { Authorization: `Bearer ${config.secret}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload) });
      const body = await boundedJson(response, controller);
      if (!response.ok || body.ok !== true) throw errorFromServer(body, response.status);
      if (!body.result || typeof body.result !== 'object' || Array.isArray(body.result)) {
        throw new GameBridgeError('INVALID_RESPONSE', 'The game server returned an invalid result.');
      }
      return body;
    })();
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new GameBridgeError('TIMEOUT', 'The game server did not reply in time. The action may have completed; check /apex inspect, inventory or logs before sending a new command.'));
      }, limitMs);
    });
    try {
      return await Promise.race([work, expired]);
    } catch (error) {
      if (error instanceof GameBridgeError) {
        error.message = redact(error.message).slice(0, 350);
        throw error;
      }
      throw new GameBridgeError('UNAVAILABLE', 'The game server could not be reached. The action may have completed; check /apex inspect, inventory or logs before sending a new command.');
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(action, fields = {}, actorId, requestId) {
    authorized(actorId);
    // Stable helper used by the existing CC delivery flow. V64's public command
    // uses minutes and calls the operation give/remove, so translate only here.
    if (action === 'item') {
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)
        || Object.keys(fields).some(key => !['operation', 'player_id', 'item', 'duration', 'reason'].includes(key))) fail('Invalid item helper fields.');
      const operation = choice(fields.operation, ['grant', 'revoke'], 'item operation');
      reason(fields.reason); // Compatibility note only; V64 audits the actual operation.
      const seconds = fields.duration ?? 0;
      if (operation === 'revoke' && fields.duration !== undefined && fields.duration !== 0) fail('A revoke request only accepts duration 0 or no duration.');
      if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > MAX_MINUTES * 60 || seconds % 60 !== 0) fail('Item duration must be 0 or a whole number of minutes expressed in seconds.');
      action = operation === 'grant' ? 'give' : 'remove';
      fields = { player_id: fields.player_id, item: fields.item, ...(operation === 'grant' ? { minutes: seconds / 60 } : {}) };
    }
    return sendRequest(action, fields, actorId, requestId, timeoutMs);
  }

  async function getCatalog({ force = false, actorId = ownerId, requestId, timeoutMs: limit = timeoutMs } = {}) {
    authorized(actorId);
    requireConfig();
    if (!force && cachedCatalog && now() < catalogExpiresAt) return cachedCatalog;
    const boundedLimit = Math.max(1, Math.min(timeoutMs, Number.isFinite(limit) ? limit : timeoutMs));
    if (!catalogRequest) {
      const pending = sendRequest('catalog_data', {}, actorId, requestId || `catalog:${randomUUID()}`, timeoutMs)
        .then(envelope => {
          const catalog = normalizeCatalog(envelope.result);
          cachedCatalog = catalog;
          catalogExpiresAt = now() + catalogTtlMs;
          return catalog;
        });
      catalogRequest = pending;
      void pending.finally(() => { if (catalogRequest === pending) catalogRequest = null; }).catch(() => {});
    }
    return deadline(catalogRequest, boundedLimit);
  }

  async function respond(i, content) {
    const payload = { content: redact(content).slice(0, MAX_CONTENT), allowedMentions: ALLOWED_MENTIONS };
    if (i.deferred || i.replied) return i.editReply(payload);
    return i.reply({ ...payload, flags: EPHEMERAL });
  }

  async function autocomplete(i) {
    let suggestions = [];
    try {
      const focused = i.options.getFocused(true);
      if (!['item', 'rank', 'group'].includes(focused.name)) return await i.respond([]);
      let catalog;
      try{catalog=await getCatalog({actorId:i.user.id,requestId:i.id,timeoutMs:AUTOCOMPLETE_TIMEOUT_MS});}
      catch(e){if(!cachedCatalog)throw e;catalog=cachedCatalog;}
      const operation = i.options.getSubcommand();
      const search = String(focused.value ?? '').toLowerCase();
      const list = focused.name === 'rank' ? catalog.roles.map(r=>r.id==='delegated_owner'?{id:'owner',name:'Owner'}:r.id==='co_owner'?{...r,name:'Co-Owner'}:r.id==='staff'?{...r,name:'Moderator'}:r) : focused.name === 'group' ? catalog.bundles
        : catalog.items.filter(entry => operation === 'remove' ? entry.revocable : entry.grantable);
      suggestions = list.filter(entry => `${entry.id} ${entry.name}`.toLowerCase().includes(search)).slice(0, 25)
        .map(entry => ({ name: text(`${entry.name} (${entry.id})`, 100), value: entry.id }));
    } catch {
      // Discord autocomplete cannot defer or display an error message.
    }
    await i.respond(suggestions);
  }

  async function execute(i) {
    const options = i.options;
    const sub = options.getSubcommand();
    const string = key => options.getString(key);
    const number = key => options.getInteger(key);
    const player = () => ({ player_id: string('player_id') });
    let fields;
    switch (sub) {
      case 'status': case 'logs': fields = {}; break;
      case 'players': case 'catalog': case 'bans': fields = { page: number('page') ?? 1 }; break;
      case 'inventory': fields = { ...player(), page: number('page') ?? 1 }; break;
      case 'inspect': case 'kick': case 'unban': case 'restart': fields = player(); break;
      case 'ban': fields = { ...player(), minutes: number('minutes') }; break;
      case 'give': fields = { ...player(), item: string('item'), minutes: number('minutes') ?? 0 }; break;
      case 'remove': fields = { ...player(), item: string('item') }; break;
      case 'coins': fields = { ...player(), amount: number('amount') }; break;
      case 'role': {const d=string('duration');fields={...player(),rank:string('rank'),...(d===null?{}:{duration:d})};break;}
      case 'grantmenu': fields={...player(),menu:string('menu'),duration:string('duration')};break;
      case 'revokemenu': fields={...player(),menu:string('menu')};break;
      case 'banfor': fields={...player(),duration:string('duration')};break;
      case 'bundle': fields = { ...player(), group: string('group') }; break;
      case 'live': {
        const enabled = options.getBoolean('enabled');
        fields = { ...player(), control: string('action'), ...(enabled === null ? {} : { enabled }) };
        break;
      }
      case 'announce': fields = { ...player(), message: string('message') }; break;
      case 'room': fields = { ...player(), setting: string('setting'), value: number('value') }; break;
      default: fail('Unknown game command.');
    }
    const envelope = await request(sub, fields, i.user.id, i.id);
    return resultText(envelope, redact);
  }

  async function handle(i) {
    const isAutocomplete = Boolean(i.isAutocomplete?.());
    if (i.commandName !== 'apex' || !(isAutocomplete || i.isChatInputCommand?.())) return false;
    try {
      if (i.guildId !== guildId || i.user?.id !== ownerId || !validIdentity) {
        if (isAutocomplete) await i.respond([]);
        else await respond(i, 'Game administration is restricted to the configured owner and server.');
        return true;
      }
      if (isAutocomplete) {
        await autocomplete(i);
        return true;
      }
      // Acknowledge before configuration, parsing, catalog or network work.
      await i.deferReply({ flags: EPHEMERAL });
      const sub=i.options.getSubcommand();
      {
        await respond(i, await execute(i));
        if(sub==='status'||sub==='catalog')void getCatalog({actorId:i.user.id}).catch(()=>{});
      }
    } catch (error) {
      if (!isAutocomplete) {
        const message = error instanceof GameBridgeError ? error.message : 'The game request could not be completed. Check the command options and bridge configuration.';
        try { await respond(i, message); } catch { /* Expired Discord interaction; do not retry a mutation. */ }
      }
    }
    return true;
  }

  return { command: buildCommand(), configured, handle, request, getCatalog };
}

module.exports = { createGameBridge, GameBridgeError };
