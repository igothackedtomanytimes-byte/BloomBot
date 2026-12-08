'use strict';

// Configuration lives in the existing private database, never in Discord messages.
const CC_REWARDS = Object.freeze({content_creator: {label: 'CC name tag', kind: 'name_tag'}});
const SECURITY_DEFAULTS = Object.freeze({
  spam_messages: 8, spam_window_seconds: 8, mention_limit: 6,
  raid_joins: 6, raid_window_seconds: 15, timeout_minutes: 2,
  action_cooldown_seconds: 30, raid_alert_cooldown_seconds: 60,
  invite_filter: true, welcome_enabled: true,
});
const SECURITY_BOUNDS = Object.freeze({
  spam_messages: [2, 100], spam_window_seconds: [1, 300], mention_limit: [1, 100],
  raid_joins: [2, 1000], raid_window_seconds: [1, 3600], timeout_minutes: [1, 40320],
  action_cooldown_seconds: [1, 3600], raid_alert_cooldown_seconds: [10, 3600],
});
const PUBLIC_PLATFORMS = ['youtube.com', 'youtu.be', 'tiktok.com', 'instagram.com', 'twitch.tv', 'facebook.com', 'fb.watch', 'x.com', 'twitter.com', 'kick.com', 'rumble.com'];

function defaults(target, values) {
  for (const [key, value] of Object.entries(values)) {
    if (target[key] === undefined) target[key] = structuredClone(value);
  }
  return target;
}

function migrateConfig(db) {
  const before = JSON.stringify(db);
  for (const key of ['roles', 'channels', 'panels', 'tickets', 'creators', 'warnings', 'creator_history']) db[key] ??= {};
  db.audit_log ??= [];
  db.config ??= {};
  db.config.cc ??= {};
  defaults(db.config.cc, {
    min_views: 25000, program_label: 'APEX Creator Program', role_label: 'Content Creator',
    reward_label: 'CC name tag', reward: 'content_creator', reward_enabled: true,
    reviewer_role_ids: [],
  });
  // A future or mistyped reward must never silently turn into a badge/admin grant.
  if (!Object.hasOwn(CC_REWARDS, db.config.cc.reward)) {
    db.config.cc.unrecognized_reward = db.config.cc.reward;
    db.config.cc.reward = 'content_creator';
    db.config.cc.reward_enabled = false;
  }
  db.config.security ??= {};
  defaults(db.config.security, SECURITY_DEFAULTS);
  db.config.og ??= {};
  defaults(db.config.og, {event: null, history: [], grants: {}});
  db.config.schema_version = 2;
  return before !== JSON.stringify(db);
}

const validPlayerId = value => typeof value === 'string' && /^[0-9]{6,10}$/.test(value);
const validDiscordId = value => typeof value === 'string' && /^[0-9]{17,20}$/.test(value);

function publicLinks(text) {
  const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length || parts.length > 5) throw new Error('Provide one to five public platform links.');
  return parts.map(value => {
    let url;
    try { url = new URL(value); } catch { throw new Error('Use complete public platform URLs beginning with https://.'); }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !PUBLIC_PLATFORMS.some(platform => host === platform || host.endsWith('.' + platform))) {
      throw new Error('Use public HTTPS links from YouTube, TikTok, Instagram, Twitch, Facebook, X, Kick or Rumble.');
    }
    if (url.href.length > 1000) throw new Error('A platform link is too long.');
    return url.href;
  });
}

function validateApplication({method, profile, views, detail, evidence = ''}, cc) {
  if (!['id', 'meet'].includes(method)) throw new Error('Choose Player ID or Meet the Owner.');
  const links = publicLinks(profile);
  const raw = String(views).trim();
  if (!/^[0-9]{1,10}$/.test(raw)) throw new Error('Enter your APEX-related views using ASCII digits only.');
  const total = Number(raw);
  if (!Number.isSafeInteger(total) || total < cc.min_views || total > 1000000000) {
    throw new Error(`At least ${cc.min_views.toLocaleString()} verified APEX-related views are required (maximum entry: 1,000,000,000).`);
  }
  const value = String(detail || '').trim();
  if (method === 'id' && !validPlayerId(value)) throw new Error('Your permanent APEX player ID must contain 6–10 ASCII digits.');
  if (method === 'meet' && (value.length < 5 || value.length > 300)) throw new Error('Provide your availability and time zone for an owner meeting.');
  const note = String(evidence).trim();
  if (note.length > 1000) throw new Error('Keep evidence notes under 1,000 characters.');
  return {version: 2, method, profile: links[0], links, views: total, detail: value, evidence: note, player_id: method === 'id' ? value : ''};
}

function reviewedViews(value, cc) {
  if (!Number.isSafeInteger(value) || value < cc.min_views || value > 1000000000) throw new Error(`Reviewed APEX-related views must be at least ${cc.min_views.toLocaleString()}.`);
  return value;
}

function updateCcSettings(current, changes) {
  const next = structuredClone(current);
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined || value === null) continue;
    if (key === 'min_views') {
      if (!Number.isInteger(value) || value < 1 || value > 1000000000) throw new Error('Minimum views must be between 1 and 1,000,000,000.');
    } else if (['program_label', 'role_label', 'reward_label'].includes(key)) {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /[\r\n<>@]/.test(value)) throw new Error('Labels must be plain text of 1–80 characters, without mentions.');
    } else if (key === 'reward') {
      if (!Object.hasOwn(CC_REWARDS, value)) throw new Error('Only the supported content_creator name-tag entitlement can be a CC reward.');
    } else if (key === 'reward_enabled') {
      if (typeof value !== 'boolean') throw new Error('Reward enabled must be true or false.');
    } else if (key === 'reviewer_role_ids') {
      if (!Array.isArray(value) || value.some(id => !validDiscordId(id))) throw new Error('Invalid reviewer role IDs.');
    } else throw new Error('Unknown CC setting.');
    next[key] = typeof value === 'string' ? value.trim() : value;
  }
  return next;
}

function updateSecuritySettings(current, changes) {
  const next = {...current};
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined || value === null) continue;
    if (Object.hasOwn(SECURITY_BOUNDS, key)) {
      const [min, max] = SECURITY_BOUNDS[key];
      if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${key} must be between ${min} and ${max}.`);
    } else if (['invite_filter', 'welcome_enabled'].includes(key)) {
      if (typeof value !== 'boolean') throw new Error(`${key} must be true or false.`);
    } else throw new Error('Unknown bot setting.');
    next[key] = value;
  }
  return next;
}

function durationMs(value) {
  const match = String(value || '').trim().match(/^([1-9][0-9]{0,5})(m|h|d)$/i);
  if (!match) throw new Error('Use a duration such as 30m, 6h or 7d.');
  const duration = Number(match[1]) * {m: 60000, h: 3600000, d: 86400000}[match[2].toLowerCase()];
  if (duration > 366 * 86400000) throw new Error('An OG event may last at most 366 days.');
  return duration;
}

function parseUtc(value, fallback) {
  if (!value) return fallback;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?Z$/.test(value)) throw new Error('Use an explicit UTC time, for example 2026-12-25T12:00:00Z.');
  const result = Date.parse(value);
  if (!Number.isFinite(result) || new Date(result).toISOString().slice(0, 16) !== value.slice(0, 16)) throw new Error('Invalid UTC date.');
  return result;
}

function makeOgEvent(id, start, end, actor, now = Date.now()) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 366 * 86400000 || end <= now) throw new Error('OG end must be after its start and in the future; maximum duration is 366 days.');
  return {id, start_at: start, end_at: end, created_at: now, created_by: actor, stopped_at: null};
}

function ogWindowOpen(event, now = Date.now()) {
  return Boolean(event && event.stopped_at === null && now >= event.start_at && now < event.end_at);
}

function ogEligible(event, joinedAt, now = Date.now()) {
  // Delivery can catch up after downtime; eligibility always uses the actual join.
  if (!event || !Number.isFinite(joinedAt)) return false;
  const cutoff = event.stopped_at === null ? event.end_at : Math.min(event.end_at, event.stopped_at);
  return joinedAt >= event.start_at && joinedAt < cutoff && joinedAt <= now;
}

function ogState(event, now = Date.now()) {
  if (!event) return 'not configured';
  if (event.stopped_at !== null) return 'stopped';
  if (now < event.start_at) return 'scheduled';
  return now < event.end_at ? 'active' : 'ended';
}

function addAudit(db, action, details = {}) {
  (db.audit_log ??= []).push({at: new Date().toISOString(), action, ...details});
}

module.exports = {CC_REWARDS, SECURITY_DEFAULTS, SECURITY_BOUNDS, migrateConfig, validPlayerId, validDiscordId, publicLinks, validateApplication, reviewedViews, updateCcSettings, updateSecuritySettings, durationMs, parseUtc, makeOgEvent, ogWindowOpen, ogEligible, ogState, addAudit};
