// Da3m Support — secure REST API for the DA3M SUPPORT website / dashboard.
//
// Security model
//  * Every request must carry `Authorization: Bearer <DASHBOARD_API_KEY>`. Only the website
//    backend knows this key; browsers never talk to this API directly.
//  * The website backend sends the Discord user ID of the signed-in user (verified through
//    Discord OAuth2) in `X-User-Id`. This API then checks — with discord.js, on the bot side —
//    that the user really has Manage Server / Administrator in the guild, or is OWNER_ID for
//    the admin routes. Hiding buttons in the UI is never the protection.

const crypto = require("crypto");
const express = require("express");
const { PermissionFlagsBits, ChannelType } = require("discord.js");

const SNOWFLAKE = /^\d{15,22}$/;
const isId = v => typeof v === "string" && SNOWFLAKE.test(v);
const str = (v, max) => String(v ?? "").trim().slice(0, max);
const bool = v => v === true;
const clamp = (v, min, max, def) => { const n = Number(v); return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : def; };

class ApiError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function start(ctx) {
  const API_KEY = String(process.env.DASHBOARD_API_KEY || "").trim();
  const PORT = Number(process.env.PORT || process.env.DASHBOARD_PORT || 3000);
  if (API_KEY.length < 24) {
    console.log("ℹ️ Dashboard API معطّل — ضع DASHBOARD_API_KEY (24 حرفًا على الأقل) لتفعيل ربط الموقع.");
    return null;
  }

  const { client, store, cfg, state } = ctx;
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb" }));

  const keyHash = crypto.createHash("sha256").update(API_KEY).digest();
  app.get("/", (_req, res) => res.json({ name: "Da3m Support API", ok: true }));

  // ---- authentication -------------------------------------------------------------------
  app.use("/api", (req, res, next) => {
    const header = String(req.headers.authorization || "");
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const given = crypto.createHash("sha256").update(token).digest();
    if (!token || !crypto.timingSafeEqual(given, keyHash)) {
      return res.status(401).json({ error: "unauthorized" });
    }
    const uid = String(req.headers["x-user-id"] || "");
    req.userId = isId(uid) ? uid : null;
    next();
  });

  const isOwner = uid => Boolean(ctx.OWNER_ID && uid && uid === ctx.OWNER_ID);
  const userRec = uid => store.root().global.users[uid] || null;

  function requireUser(req, _res, next) {
    if (!req.userId) return next(new ApiError(401, "no_user"));
    if (userRec(req.userId)?.blocked && !isOwner(req.userId)) return next(new ApiError(403, "blocked"));
    next();
  }
  function requireOwner(req, _res, next) {
    if (!isOwner(req.userId)) return next(new ApiError(403, "owner_only"));
    next();
  }
  async function canManage(guild, uid) {
    if (isOwner(uid)) return true;
    if (guild.ownerId === uid) return true;
    const member = await guild.members.fetch(uid).catch(() => null);
    if (!member) return false;
    return member.permissions.has(PermissionFlagsBits.ManageGuild) || member.permissions.has(PermissionFlagsBits.Administrator);
  }
  const requireGuild = wrap(async (req, _res, next) => {
    const gid = req.params.gid;
    if (!isId(gid)) throw new ApiError(400, "bad_guild");
    const guild = client.guilds.cache.get(gid);
    if (!guild) throw new ApiError(404, "bot_not_in_guild");
    if (!(await canManage(guild, req.userId))) throw new ApiError(403, "forbidden");
    req.guild = guild;
    next();
  });

  async function persist() {
    if (ctx.mongo().ready) { await ctx.syncAllToMongo(); return "mongodb"; }
    return "json";
  }
  const actorTag = uid => userRec(uid)?.username || uid;
  function audit(req, action, details = "") {
    store.audit({ id: req.userId, tag: actorTag(req.userId) }, action, details, req.guild?.id || null);
    if (req.guild) store.event(req.guild.id, "dashboard", `${actorTag(req.userId)}: ${action}${details ? ` — ${details}` : ""}`, req.userId);
  }

  const iconUrl = g => g.iconURL({ size: 128 }) || null;
  function totals() {
    let opened = 0, closed = 0, ai = 0, aiFail = 0, ratings = 0, ratingTotal = 0;
    const d = store.root();
    for (const g of client.guilds.cache.values()) {
      const s = d.stats[g.id];
      if (!s) continue;
      opened += s.opened; closed += s.closed; ai += s.aiRequests; aiFail += s.aiFailures;
      ratings += s.ratings; ratingTotal += s.ratingTotal;
    }
    const members = [...client.guilds.cache.values()].reduce((n, g) => n + (g.memberCount || 0), 0);
    return { guilds: client.guilds.cache.size, members, ticketsTotal: opened, ticketsClosed: closed, aiConversations: ai, aiFailures: aiFail, avgRating: ratings ? ratingTotal / ratings : null, ratings };
  }
  function publicInfo() {
    const g = store.root().global;
    return {
      online: client.isReady(),
      uptimeMs: Date.now() - ctx.BOT_STARTED_AT,
      clientId: client.user?.id || null,
      botName: client.user?.username || "Da3m Support",
      botAvatar: client.user?.displayAvatarURL({ size: 128 }) || null,
      supportServerUrl: g.settings.supportServerUrl || "",
      maintenance: { enabled: g.maintenance.enabled, message: g.maintenance.message },
      stats: totals()
    };
  }

  // ---- general --------------------------------------------------------------------------
  app.get("/api/health", (_req, res) => res.json({ ok: true, online: client.isReady() }));
  app.get("/api/public", (_req, res) => res.json(publicInfo()));

  app.post("/api/session/login", requireUserLoose, wrap(async (req, res) => {
    const u = req.body?.user || {};
    const users = store.root().global.users;
    const prev = users[req.userId] || { firstLogin: Date.now(), blocked: false, logins: 0 };
    users[req.userId] = {
      ...prev,
      id: req.userId,
      username: str(u.username, 80) || prev.username || req.userId,
      avatar: str(u.avatar, 300) || null,
      lastLogin: Date.now(),
      logins: (prev.logins || 0) + 1
    };
    ctx.save(ctx.files.DASH, state.dash);
    await persist();
    res.json({ blocked: Boolean(users[req.userId].blocked) && !isOwner(req.userId), isOwner: isOwner(req.userId) });
  }));
  function requireUserLoose(req, _res, next) { return req.userId ? next() : next(new ApiError(401, "no_user")); }

  app.get("/api/me", requireUserLoose, (req, res) => {
    res.json({ isOwner: isOwner(req.userId), blocked: Boolean(userRec(req.userId)?.blocked) && !isOwner(req.userId) });
  });

  // Which of the user's guilds have the bot, and can the user really manage them?
  app.post("/api/guilds/resolve", requireUser, wrap(async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(isId).slice(0, 200) : [];
    const out = [];
    for (const id of ids) {
      const guild = client.guilds.cache.get(id);
      if (!guild) continue;
      if (!(await canManage(guild, req.userId))) continue;
      out.push({ id, name: guild.name, icon: iconUrl(guild), memberCount: guild.memberCount });
    }
    res.json({ guilds: out, online: client.isReady() });
  }));

  // ---- guild dashboard ------------------------------------------------------------------
  const G = express.Router({ mergeParams: true });
  app.use("/api/guilds/:gid", requireUser, requireGuild, G);

  function guildMeta(guild) {
    const channels = [...guild.channels.cache.values()];
    const byPos = (a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0);
    return {
      id: guild.id, name: guild.name, icon: iconUrl(guild), memberCount: guild.memberCount,
      textChannels: channels.filter(c => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement).sort(byPos).map(c => ({ id: c.id, name: c.name })),
      categories: channels.filter(c => c.type === ChannelType.GuildCategory).sort(byPos).map(c => ({ id: c.id, name: c.name })),
      roles: [...guild.roles.cache.values()].filter(r => r.id !== guild.id && !r.managed).sort((a, b) => b.position - a.position).map(r => ({ id: r.id, name: r.name, color: r.hexColor }))
    };
  }
  G.get("/meta", (req, res) => res.json(guildMeta(req.guild)));

  G.get("/overview", (req, res) => {
    const gid = req.guild.id;
    const s = store.guildStats(gid);
    const list = store.tickets(gid);
    const open = list.filter(t => t.status === "open").length;
    res.json({
      guild: { id: gid, name: req.guild.name, icon: iconUrl(req.guild), memberCount: req.guild.memberCount },
      tickets: { total: s.opened, open, closed: s.closed },
      ai: { conversations: s.aiRequests, failures: s.aiFailures, providers: s.providers, enabled: cfg(gid).aiEnabled !== false },
      rating: { count: s.ratings, average: s.ratings ? s.ratingTotal / s.ratings : null },
      knowledgeCount: (state.knowledge[gid] || []).length,
      series: store.series(gid, 14),
      events: (store.root().events[gid] || []).slice(-25).reverse()
    });
  });

  function settingsView(gid) {
    const c = cfg(gid); const f = ctx.featureCfg(gid);
    return {
      aiEnabled: c.aiEnabled !== false,
      ticketPanelChannel: c.ticketPanelChannel || null,
      ticketCategory: c.category || null,
      ticketCategories: (c.ticketCategories || []).map(x => ({ id: String(x.id), name: x.name, emoji: x.emoji || "", description: x.description || "" })),
      supportRoles: ctx.supportRoleIds(gid),
      ticketWelcomeMessage: c.ticketWelcomeMessage || "",
      welcomeChannel: c.welcomeChannel || null,
      welcomeMessage: c.welcomeMessage || "",
      language: f.language === "en" ? "en" : "ar",
      autoReply: { tickets: c.autoReply.tickets !== false, aiChat: c.autoReply.aiChat !== false, aiChatChannel: c.aiChat || null },
      close: { deleteDelaySeconds: Number(c.close.deleteDelaySeconds) || 60, transcript: c.close.transcript !== false, userCanClose: c.close.userCanClose !== false },
      rating: { enabled: c.rating.enabled !== false },
      logs: { enabled: c.logs.enabled !== false, channel: c.logChannel || null, reportsChannel: c.reportsChannel || null }
    };
  }
  G.get("/settings", (req, res) => res.json(settingsView(req.guild.id)));

  G.put("/settings", wrap(async (req, res) => {
    const guild = req.guild; const gid = guild.id; const b = req.body || {};
    const c = cfg(gid); const f = ctx.featureCfg(gid);
    const chan = (v, types) => {
      if (v === null || v === "" || typeof v === "undefined") return null;
      const ch = isId(v) ? guild.channels.cache.get(v) : null;
      if (!ch || !types.includes(ch.type)) throw new ApiError(400, "bad_channel");
      return ch.id;
    };
    const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
    const roles = Array.isArray(b.supportRoles) ? [...new Set(b.supportRoles)].slice(0, 15) : [];
    for (const r of roles) if (!isId(r) || !guild.roles.cache.has(r)) throw new ApiError(400, "bad_role");
    const cats = Array.isArray(b.ticketCategories) ? b.ticketCategories.slice(0, 10) : [];
    const cleanCats = cats.map((x, n) => ({
      id: /^[a-z0-9]{1,24}$/i.test(String(x?.id || "")) ? String(x.id) : crypto.randomBytes(4).toString("hex") + n,
      name: str(x?.name, 60), emoji: str(x?.emoji, 8), description: str(x?.description, 160)
    })).filter(x => x.name);

    c.aiEnabled = bool(b.aiEnabled);
    c.ticketPanelChannel = chan(b.ticketPanelChannel, TEXT);
    c.category = chan(b.ticketCategory, [ChannelType.GuildCategory]);
    c.ticketCategories = cleanCats;
    c.supportRoles = roles;
    c.agentRole = roles[0] || null;
    c.ticketWelcomeMessage = str(b.ticketWelcomeMessage, 1500);
    c.welcomeChannel = chan(b.welcomeChannel, TEXT);
    c.welcomeMessage = str(b.welcomeMessage, 1500) || "👋 أهلًا {user} في {server}!";
    f.language = b.language === "en" ? "en" : "ar";
    c.autoReply = { tickets: bool(b.autoReply?.tickets), aiChat: bool(b.autoReply?.aiChat) };
    c.aiChat = chan(b.autoReply?.aiChatChannel, TEXT);
    c.close = { deleteDelaySeconds: clamp(b.close?.deleteDelaySeconds, 5, 86400, 60), transcript: bool(b.close?.transcript), userCanClose: bool(b.close?.userCanClose) };
    c.rating = { enabled: bool(b.rating?.enabled) };
    c.logs = { enabled: bool(b.logs?.enabled) };
    c.logChannel = chan(b.logs?.channel, TEXT);
    c.reportsChannel = chan(b.logs?.reportsChannel, TEXT);

    ctx.save(ctx.files.SETTINGS, state.settings);
    audit(req, "تحديث إعدادات السيرفر");
    res.json({ settings: settingsView(gid), storage: await persist() });
  }));

  G.post("/panel", wrap(async (req, res) => {
    const c = cfg(req.guild.id);
    if (!c.category) throw new ApiError(400, "no_ticket_category");
    const ch = c.ticketPanelChannel ? req.guild.channels.cache.get(c.ticketPanelChannel) : null;
    if (!ch?.isTextBased()) throw new ApiError(400, "no_panel_channel");
    try { await ch.send(ctx.ticketPanelPayload(req.guild)); }
    catch { throw new ApiError(502, "discord_send_failed"); }
    audit(req, "نشر لوحة التذاكر", `#${ch.name}`);
    res.json({ ok: true, channel: ch.name });
  }));

  // ---- AI -------------------------------------------------------------------------------
  function guildMemory(guild) {
    const entries = Object.entries(state.memory).filter(([id]) => guild.channels.cache.has(id));
    return { channels: entries.length, messages: entries.reduce((n, [, v]) => n + (Array.isArray(v) ? v.length : 0), 0), ids: entries.map(([id]) => id) };
  }
  function aiView(guild) {
    const c = cfg(guild.id); const s = store.guildStats(guild.id); const m = guildMemory(guild);
    return {
      config: {
        provider: ["gemini", "openai", "groq"].includes(c.ai.provider) ? c.ai.provider : "auto",
        personaName: c.ai.personaName || "Ticket AI", personaTone: c.ai.personaTone || "",
        systemPrompt: c.ai.systemPrompt || "", memoryLimit: clamp(c.ai.memoryLimit, 0, 30, 20), useKnowledge: c.ai.useKnowledge !== false
      },
      // Only booleans — the API keys themselves never leave the bot process.
      available: { gemini: Boolean(ctx.AI_KEYS.gemini), openai: Boolean(ctx.AI_KEYS.openai), groq: Boolean(ctx.AI_KEYS.groq) },
      models: ctx.MODELS,
      usage: { requests: s.aiRequests, failures: s.aiFailures, providers: s.providers, series: store.series(guild.id, 14) },
      memory: { channels: m.channels, messages: m.messages }
    };
  }
  G.get("/ai", (req, res) => res.json(aiView(req.guild)));
  G.put("/ai", wrap(async (req, res) => {
    const b = req.body || {}; const c = cfg(req.guild.id);
    const provider = ["gemini", "openai", "groq"].includes(b.provider) ? b.provider : "auto";
    if (provider !== "auto" && !ctx.AI_KEYS[provider]) throw new ApiError(400, "provider_unavailable");
    c.ai = {
      provider, personaName: str(b.personaName, 60) || "Ticket AI", personaTone: str(b.personaTone, 600),
      systemPrompt: str(b.systemPrompt, 3000), memoryLimit: clamp(b.memoryLimit, 0, 30, 20), useKnowledge: bool(b.useKnowledge)
    };
    ctx.save(ctx.files.SETTINGS, state.settings);
    audit(req, "تحديث إعدادات الذكاء الاصطناعي");
    res.json({ ai: aiView(req.guild), storage: await persist() });
  }));
  G.post("/ai/test", wrap(async (req, res) => {
    const text = str(req.body?.message, 1500);
    if (!text) throw new ApiError(400, "empty_message");
    const started = Date.now();
    const r = await ctx.testAI(req.guild, text);
    if (!r.answer) throw new ApiError(502, "ai_unavailable");
    res.json({ answer: r.answer.slice(0, 4000), provider: r.provider, ms: Date.now() - started });
  }));
  G.post("/ai/memory/clear", wrap(async (req, res) => {
    const m = guildMemory(req.guild);
    for (const id of m.ids) delete state.memory[id];
    ctx.save(ctx.files.MEMORY, state.memory);
    audit(req, "مسح ذاكرة المحادثات", `${m.channels} قناة`);
    res.json({ cleared: m.channels, storage: await persist() });
  }));

  // ---- commands --------------------------------------------------------------------------
  // Per-server on/off switch for the bot's slash commands. The bot itself refuses a disabled
  // command (index.js, InteractionCreate); owner-only commands cannot be switched off here.
  const COMMAND_CATEGORY = {
    setup: "tickets", "ai-ticket": "tickets", "ai-chat": "tickets", "ai-category": "tickets", "ai-agent-role": "tickets",
    "ai-memory-clear": "tickets", "ai-stats": "tickets", "staff-stats": "tickets", "report-channel": "tickets",
    "ticket-priority": "tickets", "ticket-tag": "tickets", "server-analyze": "tickets", language: "tickets",
    "ai-knowledge-add": "knowledge", "ai-knowledge-list": "knowledge", "ai-knowledge-remove": "knowledge",
    lock: "moderation", unlock: "moderation", slowmode: "moderation", clear: "moderation",
    "set-welcome": "moderation", "set-autorole": "moderation",
    serverinfo: "info", userinfo: "info", level: "levels", leaderboard: "levels",
    balance: "economy", daily: "economy", work: "economy", pay: "economy", "money-leaderboard": "economy",
    "control-panel": "owner", "dm-ai": "owner"
  };
  const LOCKED_COMMANDS = new Set(["control-panel", "dm-ai"]);
  function commandsView(gid) {
    const off = new Set(cfg(gid).disabledCommands || []);
    return (ctx.commandCatalog || []).map(c => ({
      name: c.name, description: c.description || "", category: COMMAND_CATEGORY[c.name] || "other",
      locked: LOCKED_COMMANDS.has(c.name), enabled: LOCKED_COMMANDS.has(c.name) || !off.has(c.name)
    }));
  }
  G.get("/commands", (req, res) => res.json({ commands: commandsView(req.guild.id) }));
  G.put("/commands", wrap(async (req, res) => {
    const name = str(req.body?.name, 32);
    if (typeof req.body?.enabled !== "boolean") throw new ApiError(400, "bad_request");
    if (!(ctx.commandCatalog || []).some(c => c.name === name)) throw new ApiError(400, "command_not_found");
    if (LOCKED_COMMANDS.has(name)) throw new ApiError(400, "command_locked");
    const c = cfg(req.guild.id);
    const off = new Set(c.disabledCommands || []);
    if (req.body.enabled) off.delete(name); else off.add(name);
    c.disabledCommands = [...off];
    ctx.save(ctx.files.SETTINGS, state.settings);
    audit(req, req.body.enabled ? "تفعيل أمر" : "تعطيل أمر", `/${name}`);
    res.json({ commands: commandsView(req.guild.id), storage: await persist() });
  }));

  // ---- knowledge base -------------------------------------------------------------------
  const kbList = gid => (state.knowledge[gid] || []).map(x => ({
    id: x.id, title: x.title, content: x.content, category: x.category || "", createdAt: x.createdAt || null, updatedAt: x.updatedAt || null
  }));
  function kbBody(b) {
    const title = str(b?.title, 150), content = str(b?.content, 4000), category = str(b?.category, 60);
    if (!title || !content) throw new ApiError(400, "kb_required");
    return { title, content, category };
  }
  G.get("/knowledge", (req, res) => res.json({ articles: kbList(req.guild.id) }));
  G.post("/knowledge", wrap(async (req, res) => {
    const gid = req.guild.id; const body = kbBody(req.body);
    if (!state.knowledge[gid]) state.knowledge[gid] = [];
    const arr = state.knowledge[gid];
    if (arr.length >= 500) throw new ApiError(400, "kb_limit");
    const id = arr.length ? Math.max(...arr.map(x => Number(x.id) || 0)) + 1 : 1;
    arr.push({ id, ...body, createdAt: Date.now(), updatedAt: Date.now() });
    ctx.save(ctx.files.KNOWLEDGE, state.knowledge);
    audit(req, "إضافة مقال للمعرفة", body.title);
    res.json({ articles: kbList(gid), storage: await persist() });
  }));
  G.put("/knowledge/:id", wrap(async (req, res) => {
    const gid = req.guild.id; const body = kbBody(req.body);
    const item = (state.knowledge[gid] || []).find(x => String(x.id) === req.params.id);
    if (!item) throw new ApiError(404, "kb_not_found");
    Object.assign(item, body, { updatedAt: Date.now() });
    ctx.save(ctx.files.KNOWLEDGE, state.knowledge);
    audit(req, "تعديل مقال في المعرفة", body.title);
    res.json({ articles: kbList(gid), storage: await persist() });
  }));
  G.delete("/knowledge/:id", wrap(async (req, res) => {
    const gid = req.guild.id; const arr = state.knowledge[gid] || [];
    const item = arr.find(x => String(x.id) === req.params.id);
    if (!item) throw new ApiError(404, "kb_not_found");
    state.knowledge[gid] = arr.filter(x => x !== item);
    ctx.save(ctx.files.KNOWLEDGE, state.knowledge);
    audit(req, "حذف مقال من المعرفة", item.title);
    res.json({ articles: kbList(gid), storage: await persist() });
  }));

  // ---- tickets --------------------------------------------------------------------------
  const ticketRow = t => ({
    id: t.id, number: t.number, channelName: t.channelName, category: t.category || null,
    ownerId: t.ownerId, ownerTag: t.ownerTag, ownerAvatar: t.ownerAvatar || null,
    status: t.status, mode: t.mode, claimedBy: t.claimedBy, claimedByTag: t.claimedByTag,
    createdAt: t.createdAt, closedAt: t.closedAt, closedByTag: t.closedByTag, rating: t.rating,
    messageCount: (t.messages || []).length
  });
  function getTicket(req) {
    const t = store.tickets(req.guild.id).find(x => x.id === req.params.tid);
    if (!t) throw new ApiError(404, "ticket_not_found");
    return t;
  }
  G.get("/tickets", (req, res) => {
    const list = store.tickets(req.guild.id).map(ticketRow).sort((a, b) => b.createdAt - a.createdAt);
    res.json({ tickets: list.slice(0, 500) });
  });
  G.get("/tickets/:tid", (req, res) => {
    const t = getTicket(req);
    res.json({ ticket: ticketRow(t), messages: (t.messages || []).map(m => ({ authorId: m.authorId, authorTag: m.authorTag, bot: m.bot, content: m.content, at: m.at })) });
  });
  G.post("/tickets/:tid/close", wrap(async (req, res) => {
    const t = getTicket(req);
    if (t.status !== "open") throw new ApiError(400, "ticket_closed");
    const channel = req.guild.channels.cache.get(t.id);
    const u = userRec(req.userId);
    const actor = { id: req.userId, tag: u?.username || req.userId, username: u?.username || req.userId, toString() { return `<@${req.userId}>`; } };
    if (channel) await ctx.closeTicket(channel, actor);
    else store.ticketClose(t.id, actor);
    audit(req, "إغلاق تذكرة", t.channelName);
    res.json({ ticket: ticketRow(store.findTicket(t.id)), storage: await persist() });
  }));
  G.post("/tickets/:tid/transfer", wrap(async (req, res) => {
    const t = getTicket(req);
    if (t.status !== "open") throw new ApiError(400, "ticket_closed");
    const staffId = req.body?.staffId;
    if (!isId(staffId)) throw new ApiError(400, "bad_staff");
    const member = await req.guild.members.fetch(staffId).catch(() => null);
    if (!member || member.user.bot) throw new ApiError(404, "staff_not_found");
    const channel = req.guild.channels.cache.get(t.id);
    if (!channel) throw new ApiError(404, "ticket_channel_missing");
    try {
      await channel.permissionOverwrites.edit(member.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
      await channel.send({ content: `🔁 تم تحويل هذه التذكرة إلى ${member} من لوحة التحكم.\n🤖 تم إيقاف AI في هذه التذكرة.`, allowedMentions: { users: [member.id] } });
    } catch { throw new ApiError(502, "discord_send_failed"); }
    ctx.maps.humanTickets.add(t.id); ctx.maps.aiTickets.delete(t.id);
    ctx.ticketMeta(t.id).claimedBy = member.id;
    ctx.save(ctx.files.SPAM, state.spamData);
    store.ticketUpdate(t.id, { claimedBy: member.id, claimedByTag: member.user.tag, mode: "human" });
    audit(req, "تحويل تذكرة", `${t.channelName} → ${member.user.tag}`);
    res.json({ ticket: ticketRow(store.findTicket(t.id)), storage: await persist() });
  }));
  G.get("/staff", wrap(async (req, res) => {
    const guild = req.guild; const roleIds = ctx.supportRoleIds(guild.id);
    const members = await guild.members.fetch().catch(() => guild.members.cache);
    const staff = [...members.values()].filter(m => !m.user.bot && (
      roleIds.some(r => m.roles.cache.has(r)) || m.permissions.has(PermissionFlagsBits.ManageGuild)
    )).slice(0, 100).map(m => {
      const s = (state.staffData[guild.id] || {})[m.id];
      return { id: m.id, tag: m.user.tag, name: m.displayName, avatar: m.user.displayAvatarURL({ size: 64 }), points: s?.points || 0, claimed: s?.claimed || 0 };
    });
    res.json({ staff });
  }));

  // ---- owner admin panel ----------------------------------------------------------------
  const A = express.Router();
  app.use("/api/admin", requireUser, requireOwner, A);

  A.get("/overview", (_req, res) => {
    const mem = process.memoryUsage(); const m = ctx.mongo();
    res.json({
      stats: totals(),
      status: {
        online: client.isReady(), ping: Math.max(0, Math.round(client.ws.ping || 0)), uptimeMs: Date.now() - ctx.BOT_STARTED_AT,
        memoryMb: Math.round(mem.rss / 1048576), node: process.version, botTag: client.user?.tag || null,
        mongo: { configured: m.configured, connected: m.ready, database: m.name },
        providers: { gemini: Boolean(ctx.AI_KEYS.gemini), openai: Boolean(ctx.AI_KEYS.openai), groq: Boolean(ctx.AI_KEYS.groq) }
      },
      users: Object.keys(store.root().global.users).length,
      openTickets: [...client.guilds.cache.keys()].reduce((n, gid) => n + store.tickets(gid).filter(t => t.status === "open").length, 0)
    });
  });
  A.get("/guilds", (_req, res) => {
    const d = store.root();
    res.json({ guilds: [...client.guilds.cache.values()].map(g => {
      const s = d.stats[g.id];
      return { id: g.id, name: g.name, icon: iconUrl(g), memberCount: g.memberCount, ownerId: g.ownerId, joinedAt: g.joinedTimestamp,
        tickets: s?.opened || 0, openTickets: store.tickets(g.id).filter(t => t.status === "open").length, aiConversations: s?.aiRequests || 0,
        aiEnabled: cfg(g.id).aiEnabled !== false };
    }).sort((a, b) => b.memberCount - a.memberCount) });
  });
  A.post("/guilds/:gid/leave", wrap(async (req, res) => {
    const guild = isId(req.params.gid) ? client.guilds.cache.get(req.params.gid) : null;
    if (!guild) throw new ApiError(404, "bot_not_in_guild");
    const name = guild.name;
    try { await guild.leave(); } catch { throw new ApiError(502, "discord_send_failed"); }
    audit(req, "إخراج البوت من سيرفر", name);
    res.json({ ok: true, storage: await persist() });
  }));
  A.get("/users", (_req, res) => {
    res.json({ users: Object.values(store.root().global.users).map(u => ({
      id: u.id, username: u.username, avatar: u.avatar || null, firstLogin: u.firstLogin || null, lastLogin: u.lastLogin || null,
      logins: u.logins || 0, blocked: Boolean(u.blocked), isOwner: isOwner(u.id)
    })).sort((a, b) => (b.lastLogin || 0) - (a.lastLogin || 0)) });
  });
  A.post("/users/:uid/block", wrap(async (req, res) => {
    const u = userRec(req.params.uid);
    if (!u) throw new ApiError(404, "user_not_found");
    if (isOwner(u.id)) throw new ApiError(400, "cannot_block_owner");
    u.blocked = bool(req.body?.blocked);
    ctx.save(ctx.files.DASH, state.dash);
    audit(req, u.blocked ? "حظر مستخدم من اللوحة" : "إلغاء حظر مستخدم", u.username);
    res.json({ ok: true, storage: await persist() });
  }));
  function globalView() {
    const g = store.root().global;
    return { dmAI: ctx.globalFeatureCfg().dmAI !== false, activityText: g.settings.activityText || "", supportServerUrl: g.settings.supportServerUrl || "",
      maintenance: { enabled: Boolean(g.maintenance.enabled), message: g.maintenance.message || "" } };
  }
  A.get("/settings", (_req, res) => res.json(globalView()));
  A.put("/settings", wrap(async (req, res) => {
    const b = req.body || {}; const g = store.root().global;
    const url = str(b.supportServerUrl, 200);
    if (url && !/^https:\/\/(discord\.gg|discord\.com\/invite)\/[\w-]+$/i.test(url)) throw new ApiError(400, "bad_support_url");
    ctx.globalFeatureCfg().dmAI = bool(b.dmAI);
    g.settings.activityText = str(b.activityText, 100);
    g.settings.supportServerUrl = url;
    g.maintenance = { enabled: bool(b.maintenance?.enabled), message: str(b.maintenance?.message, 500) };
    if (g.settings.activityText && client.user) client.user.setActivity(g.settings.activityText, { type: 3 });
    ctx.save(ctx.files.SETTINGS, state.settings);
    ctx.save(ctx.files.DASH, state.dash);
    audit(req, "تحديث الإعدادات العامة", g.maintenance.enabled ? "وضع الصيانة مفعّل" : "");
    res.json({ settings: globalView(), storage: await persist() });
  }));
  A.get("/audit", (_req, res) => res.json({ entries: store.root().audit.slice(-300).reverse() }));

  const COLLECTIONS = [
    ["guild_settings", "settings"], ["knowledge", "knowledge"], ["ticket_memory", "memory"],
    ["spam_and_reports", "spamData"], ["staff", "staffData"], ["dashboard", "dash"]
  ];
  A.get("/database", (_req, res) => {
    const m = ctx.mongo(); const d = store.root();
    res.json({
      mongo: { configured: m.configured, connected: m.ready, database: m.name },
      collections: COLLECTIONS.map(([name, key]) => ({ name, records: Object.keys(state[key] || {}).length, bytes: Buffer.byteLength(JSON.stringify(state[key] || {})) })),
      tickets: { stored: Object.values(d.tickets).reduce((n, g) => n + Object.keys(g).length, 0), closed: Object.values(d.tickets).reduce((n, g) => n + Object.values(g).filter(t => t.status === "closed").length, 0) },
      memoryChannels: Object.keys(state.memory).length
    });
  });
  A.post("/database/sync", wrap(async (req, res) => {
    if (!ctx.mongo().ready) throw new ApiError(400, "mongo_not_connected");
    ctx.saveAll(); await ctx.syncAllToMongo();
    audit(req, "مزامنة قاعدة البيانات مع MongoDB");
    res.json({ ok: true, storage: "mongodb" });
  }));
  A.post("/database/clear-memory", wrap(async (req, res) => {
    const n = Object.keys(state.memory).length;
    for (const k of Object.keys(state.memory)) delete state.memory[k];
    ctx.save(ctx.files.MEMORY, state.memory);
    audit(req, "مسح كل ذاكرة المحادثات", `${n} محادثة`);
    res.json({ cleared: n, storage: await persist() });
  }));
  A.post("/database/purge-tickets", wrap(async (req, res) => {
    const days = clamp(req.body?.days, 1, 3650, 30); const cutoff = Date.now() - days * 86400000;
    const d = store.root(); let removed = 0;
    for (const gid of Object.keys(d.tickets)) {
      for (const [id, t] of Object.entries(d.tickets[gid])) {
        if (t.status === "closed" && (t.closedAt || 0) < cutoff) { delete d.tickets[gid][id]; removed++; }
      }
    }
    ctx.save(ctx.files.DASH, state.dash);
    audit(req, "حذف سجلات التذاكر المغلقة القديمة", `${removed} تذكرة أقدم من ${days} يوم`);
    res.json({ removed, storage: await persist() });
  }));
  A.get("/database/export", (req, res) => {
    audit(req, "تصدير نسخة احتياطية");
    res.json({ exportedAt: new Date().toISOString(), settings: state.settings, knowledge: state.knowledge, staff: state.staffData, dashboard: state.dash });
  });

  // ---- errors ---------------------------------------------------------------------------
  app.use("/api", (_req, res) => res.status(404).json({ error: "not_found" }));
  app.use((err, _req, res, _next) => {
    if (err instanceof ApiError) return res.status(err.status).json({ error: err.code });
    if (err?.type === "entity.parse.failed" || err?.type === "entity.too.large") return res.status(400).json({ error: "bad_request" });
    console.log("❌ Dashboard API:", err);
    res.status(500).json({ error: "server_error" });
  });

  const server = app.listen(PORT, () => console.log(`🌐 Dashboard API listening on port ${PORT}`));
  server.on("error", e => console.log(`⚠️ Dashboard API could not listen on ${PORT}: ${e.message}`));
  return server;
}

module.exports = { start };
