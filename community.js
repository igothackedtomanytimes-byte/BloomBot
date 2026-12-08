'use strict';

const {
  CC_REWARDS, SECURITY_BOUNDS, migrateConfig, validPlayerId, publicLinks,
  validateApplication, reviewedViews, updateCcSettings, updateSecuritySettings,
  durationMs, parseUtc, makeOgEvent, ogEligible, ogState, addAudit,
} = require('./config');

const PROGRAM = 'single_cc_v2';
const LEGACY_CC_ROLES = ['Bronze CC', 'Silver CC', 'Gold CC', 'Verified CC'];
const DEV_ROLES = ['Developer', 'Programmer', '3D Artist', 'Map Designer', 'Designer', 'Animator', 'Sound Designer', 'Game Tester'];
const ROLE_DEFINITIONS = {
  'Content Creator': 0xf39c12, Programmer: 0x5865f2, '3D Artist': 0xc084fc,
  'Map Designer': 0x2dd4bf, Designer: 0xec4899, Animator: 0xf59e0b,
  'Sound Designer': 0x8b5cf6, 'Game Tester': 0x22c55e,
};
const PRIVATE_AREAS = [
  {category: 'DEV WORKSPACE', roles: DEV_ROLES, channels: [['dev-chat', '💻'], ['dev-assets', '🎨'], ['dev-bugs', '🛠️']]},
  {category: 'BETA TESTING', roles: ['Developer', 'Game Tester', 'Beta Tester'], channels: [['beta-chat', '🧪'], ['beta-bug-reports', '🐛'], ['beta-feedback', '📝']]},
];

function openApplication(db, userId) {
  return Object.entries(db.tickets).find(([, ticket]) => ticket.kind === 'cc' && ticket.user === userId && ticket.status === 'open');
}

function recordHistory(record, action, actor, details = {}) {
  (record.history ??= []).push({at: new Date().toISOString(), action, actor, ...details});
}

function describeDelivery(record) {
  const status = record?.delivery?.status;
  if (status === 'delivered') return 'CC name tag applied by the game backend.';
  if (status === 'revoked') return 'CC name tag revoked by the game backend.';
  if (status === 'disabled') return 'No game reward: delivery was disabled for this approval.';
  if (status === 'pending_id') return 'Game delivery pending: a reviewed permanent player ID is needed.';
  if (status === 'pending_owner') return 'Game delivery pending: the configured owner must run /cc_retry.';
  if (status === 'pending_configuration') return 'Game delivery pending: the game bridge is not configured.';
  return 'Game delivery pending: the backend has not confirmed application; the owner can use /cc_retry.';
}

// Kept independent of Discord so retries and failure handling can be tested offline.
async function deliverCreatorReward({db, save, game, ownerId}, record, actorId) {
  if (record.program !== PROGRAM) throw new Error('Legacy records are preserved; review a new application before delivering a new program reward.');
  const delivery = record.delivery;
  if (!delivery) throw new Error('Missing delivery record.');
  if (['delivered', 'revoked', 'disabled'].includes(delivery.status)) return describeDelivery(record);
  const pending = status => { delivery.status = status; save(); return describeDelivery(record); };
  if (!record.reward.enabled) return pending('disabled');
  if (!validPlayerId(record.player_id) || record.player_id_verified !== true) return pending('pending_id');
  if (actorId !== ownerId) return pending('pending_owner');
  if (!game?.configured) return pending('pending_configuration');
  if (!Object.hasOwn(CC_REWARDS, record.reward.id)) throw new Error('Unsupported CC entitlement.');
  const operation = record.status === 'revoked' ? 'revoke' : 'grant';
  const fields = {operation, player_id: record.player_id, item: record.reward.id, duration: 0, reason: operation === 'grant' ? 'CC approved' : 'CC status revoked'};
  if (delivery.request_fields && JSON.stringify(delivery.request_fields) !== JSON.stringify(fields)) {
    throw new Error('An attempted delivery is bound to its reviewed ID and reward. Resolve that delivery before changing its target.');
  }
  delivery.request_fields ??= fields;
  delivery.attempts = (delivery.attempts || 0) + 1;
  delivery.last_attempt_at = new Date().toISOString();
  delivery.status = 'attempting';
  addAudit(db, 'cc_delivery_attempt', {actor: actorId, player_id: record.player_id, request_id: delivery.request_id, operation});
  save();
  try {
    // If a grant timed out before revocation, settle that exact request first.
    const previous = delivery.previous_unconfirmed_grant;
    if (previous) {
      const settled = await game.request('item', previous.request_fields, actorId, previous.request_id);
      if (settled?.ok !== true || settled.result?.status !== 'applied') throw new Error('Previous grant is not yet confirmed; revocation remains pending.');
      delete delivery.previous_unconfirmed_grant;
      save();
    }
    const response = await game.request('item', delivery.request_fields, actorId, delivery.request_id);
    if (response?.ok !== true || response.result?.status !== 'applied') throw new Error('The game backend did not confirm an applied operation.');
    delivery.status = operation === 'grant' ? 'delivered' : 'revoked';
    delivery.applied_at = new Date().toISOString();
    delete delivery.last_error;
    addAudit(db, 'cc_delivery_applied', {actor: actorId, player_id: record.player_id, request_id: delivery.request_id, operation, replayed: response.replayed === true});
  } catch (error) {
    delivery.status = 'pending_backend';
    delivery.last_error = String(error.message || 'Backend request failed').slice(0, 250);
    addAudit(db, 'cc_delivery_pending', {actor: actorId, player_id: record.player_id, request_id: delivery.request_id, operation, code: error.code || 'unconfirmed'});
  }
  save();
  return describeDelivery(record);
}

const opt = (type, name, description, required = false, extra = {}) => ({type, name, description, required, ...extra});
const sub = (name, description, options = []) => ({type: 1, name, description, options});
const memberOption = () => opt(6, 'member', 'Discord member', true);
const CC_COMMANDS = [
  {name: 'cc_apply', description: 'Apply for the APEX content creator program', options: [opt(3, 'method', 'How the owner can verify your player ID', true, {choices: [{name: 'Permanent player ID', value: 'id'}, {name: 'Meet the owner', value: 'meet'}]})]},
  {name: 'cc_approve', description: 'Approve a manually reviewed application in its private ticket', options: [memberOption(), opt(4, 'views', 'Manually verified APEX-related views', true, {min_value: 1, max_value: 1000000000}), opt(3, 'profile', 'Public platform evidence URL', true, {max_length: 1000}), opt(5, 'reviewed', 'Confirm you reviewed the content, views and any supplied game ID', true), opt(3, 'player_id', 'Reviewed permanent APEX ID, if available', false, {min_length: 6, max_length: 10}), opt(3, 'review_note', 'Evidence checked or meeting notes', false, {max_length: 1000})]},
  {name: 'cc_retry', description: 'Retry pending CC delivery using its original request (owner only)', options: [memberOption(), opt(3, 'player_id', 'Reviewed permanent player ID for a pending meeting', false, {min_length: 6, max_length: 10}), opt(5, 'id_verified', 'Confirm the supplied ID belongs to this applicant')]},
  {name: 'cc_delivered', description: 'Verify a player ID and request actual CC delivery (owner only)', options: [memberOption(), opt(3, 'player_id', 'Reviewed permanent APEX player ID', true, {min_length: 6, max_length: 10}), opt(5, 'id_verified', 'Confirm this ID belongs to this creator', true)]},
  {name: 'cc_remove', description: 'Revoke current CC approval while preserving history', options: [memberOption(), opt(3, 'reason', 'Reason for revocation', true, {max_length: 500})]},
  {name: 'cc_deny', description: 'Decline the application in this private CC ticket', options: [opt(3, 'reason', 'Reason for declining', true, {max_length: 1000})]},
  {name: 'cc_status', description: 'Privately show application and name-tag delivery status', options: [opt(6, 'member', 'Another member (reviewers only)')]},
  {name: 'cc_export', description: 'Export creator records and retained history (owner only)'},
  {name: 'cc_settings', description: 'View or edit the single creator program (owner only)', options: [sub('view', 'Show current settings'), sub('update', 'Change settings for future applications and approvals', [
    opt(4, 'min_views', 'Required APEX-related views', false, {min_value: 1, max_value: 1000000000}),
    opt(3, 'program_label', 'Program display title', false, {max_length: 80}), opt(3, 'role_label', 'Displayed creator label; existing roles are not renamed', false, {max_length: 80}),
    opt(3, 'reward_label', 'Displayed name-tag label', false, {max_length: 80}), opt(5, 'reward_enabled', 'Deliver the supported CC name tag on future approvals'),
    opt(3, 'reward', 'Supported game name-tag entitlement', false, {choices: [{name: 'CC name tag (content_creator)', value: 'content_creator'}]}),
    opt(8, 'reviewer_role', 'Explicitly allow an additional role to review applications'), opt(5, 'remove_reviewer', 'Remove the supplied reviewer role instead of adding it'), opt(5, 'clear_reviewers', 'Clear additional reviewer roles'),
  ])]},
  {name: 'og_event', description: 'Manage a limited OG join event (owner only)', options: [
    sub('start', 'Start or schedule a new OG joining window', [opt(3, 'duration', 'For example 30m, 6h or 7d', true, {max_length: 20}), opt(3, 'starts_at', 'Optional UTC start, for example 2026-12-25T12:00:00Z', false, {max_length: 30})]),
    sub('update', 'Edit the current event window; existing grants remain', [opt(3, 'starts_at', 'UTC start timestamp', false, {max_length: 30}), opt(3, 'ends_at', 'UTC end timestamp', false, {max_length: 30})]),
    sub('status', 'Show the window and grant counts'), sub('stop', 'End eligibility now; keep all OG roles already earned'),
  ]},
  {name: 'bot_settings', description: 'View or edit saved bot limits (owner only)', options: [sub('view', 'Show current saved limits'), sub('update', 'Update limits without editing source code', [
    ...Object.entries(SECURITY_BOUNDS).map(([key, [min, max]]) => opt(4, key, key.replaceAll('_', ' '), false, {min_value: min, max_value: max})),
    opt(5, 'invite_filter', 'Filter external Discord invites'), opt(5, 'welcome_enabled', 'Send welcome messages for new members'),
  ])]},
];

function createCommunity({client, db, save, ownerId, guildId, game, reply, emb, row, log, locked, canReview, closeTicket}) {
  const {ChannelType, PermissionsBitField, ModalBuilder, ActionRowBuilder, TextInputBuilder, TextInputStyle, MessageFlags, AttachmentBuilder, ButtonStyle} = require('discord.js');
  const F = PermissionsBitField.Flags;
  if (migrateConfig(db)) save();
  const isOwner = interaction => interaction.user.id === ownerId;
  const reviewAllowed = interaction => isOwner(interaction) || canReview(interaction) || db.config.cc.reviewer_role_ids.some(id => interaction.member?.roles?.cache?.has(id));
  const channel = (guild, name) => guild.channels.cache.get(db.channels[name]);
  const privateOverwrites = (guild, roleNames = []) => [
    {id: guild.id, deny: [F.ViewChannel]},
    {id: ownerId, allow: [F.ViewChannel, F.SendMessages, F.ReadMessageHistory]},
    {id: client.user.id, allow: [F.ViewChannel, F.SendMessages, F.ReadMessageHistory, F.ManageChannels]},
    ...[...new Set(roleNames.map(name => db.roles[name]).filter(Boolean))].map(id => ({id, allow: [F.ViewChannel, F.SendMessages, F.ReadMessageHistory]})),
  ];
  const audit = (action, details) => { addAudit(db, action, details); save(); };
  const deliver = (record, actor) => deliverCreatorReward({db, save, game, ownerId}, record, actor);
  const ogGrantsInFlight = new Map();
  let ogReconciliation = null;

  function panelEntries(ref, icon) {
    const cc = db.config.cc;
    return [
      ['creator-info', `${icon('creator', '🎬')}  ${cc.program_label}`, `**One creator program • ${cc.min_views.toLocaleString()}+ APEX-related views**\n\nSubmit public links to your own APEX content and supporting analytics. Views are reviewed manually; follower counts do not qualify.\n\n**Discord:** ${cc.role_label}\n**In game:** ${cc.reward_enabled ? cc.reward_label + ' only' : 'game reward currently disabled'}\nNo badge is included.\n\nApply in ${ref('creator-apply')}. Existing creator history and legacy roles are retained.`],
      ['creator-apply', `${icon('creator', '🎬')}  Apply for ${cc.role_label}`, `**Minimum: ${cc.min_views.toLocaleString()} APEX-related views**\n\n**Submit Player ID:** enter your permanent APEX ID (6–10 ASCII digits).\n**Meet the Owner:** give your availability and time zone; the reviewed ID can be added later.\n\nInclude public platform links and your APEX-related view total. Both options open a private application ticket for manual review. Never submit passwords, tokens or identity documents.\n\nUse /cc_status to check your application and game delivery privately.`, row(['cc:id', 'Submit Player ID'], ['cc:meet', 'Meet the Owner', ButtonStyle.Secondary])],
    ];
  }

  async function setupPrivateAreas(guild) {
    const warnings = [];
    // Discover legacy roles without creating, renaming or deleting any of them.
    for (const name of LEGACY_CC_ROLES) {
      if (!db.roles[name]) {
        const found = guild.roles.cache.find(role => !role.managed && (role.name === name || role.name.endsWith('｜' + name)));
        if (found) db.roles[name] = found.id;
      }
    }
    save();
    for (const area of PRIVATE_AREAS) {
      const key = 'cat:' + area.category;
      let category = channel(guild, key) || guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name === 'APEX  •  ' + area.category);
      if (!category) category = await guild.channels.create({name: 'APEX  •  ' + area.category, type: ChannelType.GuildCategory, permissionOverwrites: privateOverwrites(guild, area.roles)});
      db.channels[key] = category.id;
      save();
      for (const [name, emoji] of area.channels) {
        let room = channel(guild, name) || guild.channels.cache.find(c => c.parentId === category.id && [name, `${emoji}｜${name}`].includes(c.name));
        if (!room) room = await guild.channels.create({name: `${emoji}｜${name}`, type: ChannelType.GuildText, parent: category.id, permissionOverwrites: privateOverwrites(guild, area.roles)});
        else if (room.permissionsFor(guild.roles.everyone)?.has(F.ViewChannel)) warnings.push(`${name} already exists with public access; it was left unchanged.`);
        db.channels[name] = room.id;
        save();
      }
    }
    // Explicit /setup adds the new CC role's access without replacing old overwrites.
    if (db.roles['Content Creator']) for (const name of ['creator-chat', 'creator-content']) {
      const room = channel(guild, name);
      if (room) await room.permissionOverwrites.edit(db.roles['Content Creator'], {ViewChannel: true, SendMessages: true, ReadMessageHistory: true}, {reason: 'Owner requested APEX setup: single CC role access'});
    }
    audit('community_setup', {guild: guild.id, actor: ownerId, warnings});
    return warnings;
  }

  function showApplication(interaction, method) {
    const existing = openApplication(db, interaction.user.id);
    if (existing) return reply(interaction, `You already have an open application: <#${existing[0]}>. Use that ticket or ask staff to close it first.`);
    const current = db.creators[interaction.user.id];
    if (current?.program === PROGRAM && current.status === 'approved') return reply(interaction, 'You are already approved. Use /cc_status; the owner can retry any pending game delivery.');
    const field = (id, label, max, paragraph = false, required = true) => new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short).setMaxLength(max).setRequired(required));
    return interaction.showModal(new ModalBuilder().setCustomId('apex:apply:' + method).setTitle('APEX Creator Application').addComponents(
      field('profile', 'Public platform links (one per line, up to 5)', 3000, true),
      field('views', 'Total APEX-related views (digits only)', 10),
      field('detail', method === 'id' ? 'Permanent APEX player ID (6–10 digits)' : 'Meeting availability and time zone', method === 'id' ? 10 : 300),
      field('evidence', 'Which APEX posts / analytics should we check?', 1000, true, false),
    ));
  }

  async function submitApplication(interaction) {
    let claim;
    try {
      claim = validateApplication({method: interaction.customId.split(':')[2], profile: interaction.fields.getTextInputValue('profile'), views: interaction.fields.getTextInputValue('views'), detail: interaction.fields.getTextInputValue('detail'), evidence: interaction.fields.fields.has('evidence') ? interaction.fields.getTextInputValue('evidence') : ''}, db.config.cc);
    } catch (error) { return reply(interaction, error.message); }
    await interaction.deferReply({flags: MessageFlags.Ephemeral});
    return locked('cc-application:' + interaction.user.id, async () => {
      const existing = openApplication(db, interaction.user.id);
      if (existing) return reply(interaction, `Existing application: <#${existing[0]}>. Staff can help if you cannot access it.`);
      if (db.creators[interaction.user.id]?.program === PROGRAM && db.creators[interaction.user.id]?.status === 'approved') return reply(interaction, 'You are already approved. Use /cc_status.');
      const category = channel(interaction.guild, 'cat:TICKETS');
      if (!category) return reply(interaction, 'The owner needs to run /setup before applications can be opened.');
      const permissionOverwrites = privateOverwrites(interaction.guild, ['Co-Owner', 'Administrator', 'Moderator']);
      for (const id of db.config.cc.reviewer_role_ids) if (!permissionOverwrites.some(overwrite => overwrite.id === id)) permissionOverwrites.push({id, allow: [F.ViewChannel, F.SendMessages, F.ReadMessageHistory]});
      if (!permissionOverwrites.some(overwrite => overwrite.id === interaction.user.id)) permissionOverwrites.push({id: interaction.user.id, allow: [F.ViewChannel, F.SendMessages, F.ReadMessageHistory, F.AttachFiles]});
      const ticket = await interaction.guild.channels.create({name: 'creator-' + interaction.user.id, type: ChannelType.GuildText, parent: category.id, permissionOverwrites});
      db.tickets[ticket.id] = {user: interaction.user.id, kind: 'cc', status: 'open', claim, created_at: new Date().toISOString(), config_snapshot: {min_views: db.config.cc.min_views, reward: db.config.cc.reward}};
      audit('cc_application_opened', {actor: interaction.user.id, ticket: ticket.id, method: claim.method, claimed_views: claim.views});
      await ticket.send({embeds: [emb('Creator application • awaiting review', `Applicant: <@${interaction.user.id}>\nPublic links:\n${claim.links.join('\n')}\n\nClaimed APEX views: **${claim.views.toLocaleString()}**\nMethod: **${claim.method === 'id' ? 'Permanent ID' : 'Meet the Owner'}**\n${claim.method === 'id' ? 'Submitted ID (not yet verified)' : 'Meeting availability'}: ${claim.detail}\n\nEvidence notes: ${claim.evidence || 'Applicant can add screenshots in this ticket.'}\n\nStaff must review the content, views and player identity before approval. The only game reward is the CC name tag.`)], components: [row(['claim', 'Claim ticket'], ['close', 'Close ticket', ButtonStyle.Secondary])]});
      return reply(interaction, `Your private application is open: <#${ticket.id}>. Status: awaiting manual review. No game reward has been granted.`);
    });
  }

  function duplicatePlayerId(id, discordId) {
    return id && Object.entries(db.creators).some(([other, record]) => other !== discordId && record.status !== 'revoked' && record.player_id === id);
  }

  async function approve(interaction) {
    const options = interaction.options, user = options.getUser('member'), ticket = db.tickets[interaction.channelId];
    if (!ticket || ticket.kind !== 'cc' || ticket.status !== 'open' || ticket.user !== user.id || ticket.decision) return reply(interaction, 'Use this in the applicant’s undecided, open creator ticket.');
    if (options.getBoolean('reviewed') !== true) return reply(interaction, 'Set reviewed:true only after checking public APEX content, its view evidence and any supplied permanent player ID.');
    let total, links;
    try { total = reviewedViews(options.getInteger('views'), db.config.cc); links = publicLinks(options.getString('profile')); } catch (error) { return reply(interaction, error.message); }
    const playerId = options.getString('player_id')?.trim() || (ticket.claim?.method === 'id' ? String(ticket.claim.detail || '').trim() : '');
    if (playerId && !validPlayerId(playerId)) return reply(interaction, 'New approvals require a reviewed permanent player ID of 6–10 ASCII digits. Old records have not been deleted.');
    if (duplicatePlayerId(playerId, user.id)) return reply(interaction, 'That player ID is already attached to another active creator. Resolve the identity conflict before approval.');
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!member || !db.roles['Content Creator']) return reply(interaction, 'The member or the new Content Creator role is missing. The owner can run /setup to add missing resources.');
    const previous = db.creators[user.id];
    if (previous?.program === PROGRAM && previous.status === 'approved') return reply(interaction, 'This member already has an approved application. Use /cc_retry for pending delivery.');
    await member.roles.add(db.roles['Content Creator'], 'Manually reviewed APEX CC application');
    if (previous) (db.creator_history[user.id] ??= []).push({archived_at: new Date().toISOString(), record: structuredClone(previous)});
    const record = {
      program: PROGRAM, discord_id: user.id, status: 'approved', views: total, profile: links[0], links,
      method: ticket.claim?.method || 'id', player_id: playerId, player_id_verified: Boolean(playerId),
      approved_by: interaction.user.id, approved_at: new Date().toISOString(), ticket_id: interaction.channelId,
      threshold_at_approval: db.config.cc.min_views, review_note: options.getString('review_note') || '',
      reward: {id: db.config.cc.reward, enabled: db.config.cc.reward_enabled, label: db.config.cc.reward_label, kind: 'name_tag'},
      delivery: {request_id: `cc:${guildId}:${interaction.id}`, status: 'pending', attempts: 0}, history: [],
    };
    recordHistory(record, 'approved', interaction.user.id, {views: total});
    db.creators[user.id] = record;
    ticket.decision = 'approved';
    ticket.reviewed_by = interaction.user.id;
    ticket.reviewed_at = record.approved_at;
    audit('cc_approved', {actor: interaction.user.id, member: user.id, ticket: interaction.channelId, views: total, player_id: playerId});
    const delivery = await deliver(record, interaction.user.id);
    await interaction.channel.send({embeds: [emb('Creator application approved', `**${db.config.cc.role_label}** • ${total.toLocaleString()} reviewed APEX-related views\n\nDiscord role granted.\n${delivery}\n\nOnly the CC name tag is included; no badge is awarded.`)]});
    await log(interaction.guild, `Creator ${user.id} approved by ${interaction.user.id}; ${delivery}`);
    return reply(interaction, `Approval saved. ${delivery}`);
  }

  async function retry(interaction) {
    const user = interaction.options.getUser('member'), record = db.creators[user.id];
    if (!record || record.program !== PROGRAM) return reply(interaction, 'No current-program approval is recorded. Legacy records remain available in /cc_export.');
    const playerId = interaction.options.getString('player_id')?.trim();
    if (playerId) {
      if (!validPlayerId(playerId) || interaction.options.getBoolean('id_verified') !== true) return reply(interaction, 'Supply a 6–10 digit ASCII player ID and id_verified:true after reviewing the applicant’s identity.');
      if (duplicatePlayerId(playerId, user.id)) return reply(interaction, 'That player ID is already linked to another creator.');
      if (record.delivery.request_fields && record.delivery.request_fields.player_id !== playerId) return reply(interaction, 'This attempted delivery is bound to another reviewed ID. Resolve it before changing the target.');
      record.player_id = playerId;
      record.player_id_verified = true;
      recordHistory(record, 'player_id_reviewed', interaction.user.id, {player_id: playerId});
      audit('cc_player_id_reviewed', {actor: interaction.user.id, member: user.id, player_id: playerId});
    }
    return reply(interaction, await deliver(record, interaction.user.id));
  }

  async function removeCreator(interaction) {
    const user = interaction.options.getUser('member'), record = db.creators[user.id];
    if (!record) return reply(interaction, 'No creator record exists.');
    if (record.program !== PROGRAM) return reply(interaction, 'This is a retained legacy record. It has not been deleted or changed; review any legacy Discord/game rewards manually.');
    if (record.status === 'revoked') return reply(interaction, `Already revoked. ${describeDelivery(record)}`);
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (member && db.roles['Content Creator']) await member.roles.remove(db.roles['Content Creator'], 'APEX creator status revoked');
    const prior = structuredClone(record.delivery);
    record.status = 'revoked';
    record.revoked_at = new Date().toISOString();
    recordHistory(record, 'revoked', interaction.user.id, {reason: interaction.options.getString('reason')});
    record.delivery = {request_id: `cc-revoke:${guildId}:${interaction.id}`, status: 'pending', attempts: 0};
    if (prior.request_fields && !['delivered', 'disabled'].includes(prior.status)) record.delivery.previous_unconfirmed_grant = prior;
    audit('cc_revoked', {actor: interaction.user.id, member: user.id, reason: interaction.options.getString('reason')});
    const result = await deliver(record, interaction.user.id);
    return reply(interaction, `Current CC role revoked; legacy roles and history retained. ${result}`);
  }

  async function processOgMember(member, event = db.config.og.event, now = Date.now()) {
    if (member.guild.id !== guildId || member.user.bot || !ogEligible(event, member.joinedTimestamp, now)) return false;
    const key = `${event.id}:${member.id}:${member.joinedTimestamp}`;
    if (ogGrantsInFlight.has(key)) return ogGrantsInFlight.get(key);
    const job = Promise.resolve().then(async () => {
      const grants = db.config.og.grants;
      if (['granted', 'already_present'].includes(grants[key]?.status)) return false;
      const roleId = db.roles['OG Member'];
      const entry = grants[key] ??= {event_id: event.id, member: member.id, joined_at: member.joinedTimestamp, status: 'pending', attempts: 0};
      if (!roleId) { entry.last_error = 'OG role is missing; owner must run /setup.'; save(); return false; }
      if (member.roles.cache.has(roleId)) { entry.status = 'already_present'; entry.completed_at = Date.now(); save(); return false; }
      entry.attempts++;
      save();
      try {
        await member.roles.add(roleId, 'Joined during an authorized APEX OG event');
        entry.status = 'granted'; entry.completed_at = Date.now(); delete entry.last_error;
        audit('og_role_granted', {member: member.id, event: event.id, joined_at: member.joinedTimestamp, catch_up: now >= event.end_at || event.stopped_at !== null});
        return true;
      } catch (error) {
        entry.last_error = String(error.message).slice(0, 200);
        audit('og_role_pending', {member: member.id, event: event.id});
        return false;
      }
    });
    ogGrantsInFlight.set(key, job);
    try { return await job; } finally { ogGrantsInFlight.delete(key); }
  }

  function ogEvents() { return [...db.config.og.history, db.config.og.event].filter(Boolean); }

  async function reconcileOg(guild) {
    const events = ogEvents();
    if (!events.length || !db.roles['OG Member']) return;
    if (ogReconciliation) return ogReconciliation;
    const job = Promise.resolve().then(async () => {
      const members = await guild.members.fetch();
      for (const member of members.values()) {
        const event = events.find(candidate => ogEligible(candidate, member.joinedTimestamp));
        if (event) await processOgMember(member, event);
      }
    });
    ogReconciliation = job;
    try { return await job; } finally { ogReconciliation = null; }
  }

  async function retryPendingOg(guild) {
    for (const entry of Object.values(db.config.og.grants)) {
      if (entry.status !== 'pending') continue;
      const event = ogEvents().find(candidate => candidate.id === entry.event_id);
      const member = await guild.members.fetch(entry.member).catch(() => null);
      if (member && member.joinedTimestamp === entry.joined_at) await processOgMember(member, event);
    }
  }

  async function manageOg(interaction) {
    const action = interaction.options.getSubcommand(), og = db.config.og, now = Date.now();
    if (action === 'status') {
      const event = og.event;
      return reply(interaction, `OG event: **${ogState(event, now)}**${event ? `\nStart: ${new Date(event.start_at).toISOString()}\nEnd: ${new Date(event.end_at).toISOString()}${event.stopped_at !== null ? '\nStopped: ' + new Date(event.stopped_at).toISOString() : ''}` : ''}\nSuccessful historical assignments: ${Object.values(og.grants).filter(value => value.status === 'granted').length}\nPending assignments: ${Object.values(og.grants).filter(value => value.status === 'pending').length}\nEarned OG roles never expire. Offline catch-up uses actual join times within the saved window.`);
    }
    if (action === 'start') {
      if (og.event && ['scheduled', 'active'].includes(ogState(og.event, now))) return reply(interaction, 'An event is already scheduled or active. Use /og_event update, or stop it before starting another.');
      let event;
      try { const start = parseUtc(interaction.options.getString('starts_at'), now); event = makeOgEvent(interaction.id, start, start + durationMs(interaction.options.getString('duration')), interaction.user.id, now); } catch (error) { return reply(interaction, error.message); }
      if (og.event) og.history.push(structuredClone(og.event));
      og.event = event;
    } else if (action === 'update') {
      if (!og.event || og.event.stopped_at !== null) return reply(interaction, 'Start an event first; a stopped event cannot be reopened.');
      if (!interaction.options.getString('starts_at') && !interaction.options.getString('ends_at')) return reply(interaction, 'Provide starts_at or ends_at.');
      try {
        const edited = makeOgEvent(og.event.id, parseUtc(interaction.options.getString('starts_at'), og.event.start_at), parseUtc(interaction.options.getString('ends_at'), og.event.end_at), og.event.created_by, now);
        (og.event.edits ??= []).push({at: now, actor: interaction.user.id, start_at: og.event.start_at, end_at: og.event.end_at});
        og.event.start_at = edited.start_at; og.event.end_at = edited.end_at;
      } catch (error) { return reply(interaction, error.message); }
    } else if (action === 'stop') {
      if (!og.event) return reply(interaction, 'No event is configured.');
      og.event.stopped_at ??= now;
    }
    audit('og_event_' + action, {actor: interaction.user.id, event: structuredClone(og.event)});
    await reconcileOg(interaction.guild);
    return reply(interaction, `OG event ${action === 'stop' ? 'stopped' : 'saved'}. Window: ${new Date(og.event.start_at).toISOString()} → ${new Date(Math.min(og.event.end_at, og.event.stopped_at ?? Infinity)).toISOString()}. Only members whose actual join time falls inside the window qualify; earned roles remain. Missing roles can be added with /setup.`);
  }

  async function handleSettings(interaction) {
    const options = interaction.options, isCc = interaction.commandName === 'cc_settings';
    if (options.getSubcommand() === 'update') {
      try {
        if (isCc) {
          const changes = Object.fromEntries(['program_label', 'role_label', 'reward_label', 'reward'].map(key => [key, options.getString(key)]));
          changes.min_views = options.getInteger('min_views'); changes.reward_enabled = options.getBoolean('reward_enabled');
          let reviewers = options.getBoolean('clear_reviewers') === true ? [] : [...db.config.cc.reviewer_role_ids];
          const role = options.getRole('reviewer_role');
          if (role) {
            if (role.id === guildId || role.managed) return reply(interaction, 'Choose a non-managed reviewer role, not @everyone.');
            reviewers = options.getBoolean('remove_reviewer') === true ? reviewers.filter(id => id !== role.id) : [...new Set([...reviewers, role.id])];
          }
          changes.reviewer_role_ids = reviewers;
          db.config.cc = updateCcSettings(db.config.cc, changes);
        } else {
          const changes = Object.fromEntries(Object.keys(SECURITY_BOUNDS).map(key => [key, options.getInteger(key)]));
          changes.invite_filter = options.getBoolean('invite_filter'); changes.welcome_enabled = options.getBoolean('welcome_enabled');
          db.config.security = updateSecuritySettings(db.config.security, changes);
        }
      } catch (error) { return reply(interaction, error.message); }
      audit(interaction.commandName + '_updated', {actor: interaction.user.id, settings: structuredClone(isCc ? db.config.cc : db.config.security)});
    }
    const settings = isCc ? db.config.cc : db.config.security;
    return reply(interaction, {content: `${options.getSubcommand() === 'update' ? 'Saved. ' : ''}${isCc ? 'Settings apply to future applications/approvals. Use /refresh_panels to publish updated labels; existing roles are not renamed. Game delivery remains owner-only.' : 'Saved bot limits take effect immediately.'}`, embeds: [emb(isCc ? 'Creator program settings' : 'Bot settings', '```json\n' + JSON.stringify(settings, null, 2) + '\n```')]});
  }

  async function handle(interaction) {
    if (interaction.guildId !== guildId) return false;
    if (interaction.isButton() && ['apex:cc:id', 'apex:cc:meet'].includes(interaction.customId)) {
      await showApplication(interaction, interaction.customId.endsWith(':id') ? 'id' : 'meet'); return true;
    }
    if (interaction.isModalSubmit() && interaction.customId.startsWith('apex:apply:')) { await submitApplication(interaction); return true; }
    if (!interaction.isChatInputCommand() || !CC_COMMANDS.some(command => command.name === interaction.commandName)) return false;
    const name = interaction.commandName;
    if (name === 'cc_apply') { await showApplication(interaction, interaction.options.getString('method')); return true; }
    if (['cc_settings', 'bot_settings', 'og_event', 'cc_retry', 'cc_delivered', 'cc_export'].includes(name) && !isOwner(interaction)) { await reply(interaction, 'Only the configured OWNER_ID can use this command.'); return true; }
    if (['cc_approve', 'cc_remove', 'cc_deny'].includes(name) && !reviewAllowed(interaction)) { await reply(interaction, 'A configured creator reviewer or administrator must review this application.'); return true; }
    await interaction.deferReply({flags: MessageFlags.Ephemeral});
    if (['cc_settings', 'bot_settings'].includes(name)) { await locked('community-settings', () => handleSettings(interaction)); return true; }
    if (name === 'og_event') { await locked('og-config', () => manageOg(interaction)); return true; }
    if (name === 'cc_export') { await reply(interaction, {files: [new AttachmentBuilder(Buffer.from(JSON.stringify({settings: db.config.cc, creators: db.creators, history: db.creator_history}, null, 2)), {name: 'creator_records.json'})]}); return true; }
    if (name === 'cc_status') {
      const user = interaction.options.getUser('member') || interaction.user;
      if (user.id !== interaction.user.id && !reviewAllowed(interaction)) { await reply(interaction, 'You can view your own status; reviewers can inspect another member.'); return true; }
      const current = db.creators[user.id], pending = openApplication(db, user.id);
      let status = pending ? `Application: <#${pending[0]}> • ${pending[1].decision || 'awaiting review'}\n` : '';
      status += !current ? 'No approved creator record.' : current.program !== PROGRAM ? 'Legacy creator history is retained. A new application is needed for the current single CC program.' : `Creator status: ${current.status}\nReviewed APEX views: ${current.views.toLocaleString()}\n${describeDelivery(current)}`;
      await reply(interaction, status); return true;
    }
    await locked('creators', async () => {
      if (name === 'cc_approve') return approve(interaction);
      if (['cc_retry', 'cc_delivered'].includes(name)) return retry(interaction);
      if (name === 'cc_remove') return removeCreator(interaction);
      if (name === 'cc_deny') {
        const ticket = db.tickets[interaction.channelId];
        if (!ticket || ticket.kind !== 'cc' || ticket.status !== 'open' || ticket.decision) return reply(interaction, 'There is no undecided open CC application in this channel.');
        ticket.decision = 'denied'; ticket.reviewed_by = interaction.user.id; ticket.reason = interaction.options.getString('reason');
        audit('cc_denied', {actor: interaction.user.id, member: ticket.user, ticket: interaction.channelId, reason: ticket.reason});
        await interaction.channel.send({embeds: [emb('Creator application declined', ticket.reason)]});
        await closeTicket(interaction, ticket);
        return reply(interaction, 'Application declined; ticket and review history retained.');
      }
    });
    return true;
  }

  return {commands: CC_COMMANDS, handle, panelEntries, setupPrivateAreas, processOgMember, reconcileOg, retryPendingOg, roleDefinitions: ROLE_DEFINITIONS, legacyCreatorRoles: LEGACY_CC_ROLES};
}

module.exports = {createCommunity, ROLE_DEFINITIONS, LEGACY_CC_ROLES, DEV_ROLES, PRIVATE_AREAS, PROGRAM, CC_COMMANDS, openApplication, describeDelivery, deliverCreatorReward};
