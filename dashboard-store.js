// Da3m Support — Dashboard store
// Persistent records used by the web dashboard: tickets, AI usage, events, audit log and
// global (owner) settings. The data lives in the same storage layer as the rest of the bot
// (data/dashboard.json + MongoDB collection "dashboard").

const MAX_TICKET_MESSAGES = 300;
const MAX_EVENTS = 200;
const MAX_AUDIT = 500;
const MAX_DAYS = 120;

function dayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function createStore({ get, persist }) {
  function root() {
    const d = get();
    if (!d.tickets) d.tickets = {};
    if (!d.stats) d.stats = {};
    if (!d.events) d.events = {};
    if (!d.audit) d.audit = [];
    if (!d.global) d.global = {};
    const g = d.global;
    if (!g.maintenance) g.maintenance = { enabled: false, message: "" };
    if (!g.settings) g.settings = { supportServerUrl: "", activityText: "🎫 AI Support" };
    if (!g.users) g.users = {};
    return d;
  }

  function guildStats(gid) {
    const d = root();
    if (!d.stats[gid]) {
      d.stats[gid] = { opened: 0, closed: 0, aiRequests: 0, aiFailures: 0, providers: {}, ratings: 0, ratingTotal: 0, daily: {} };
    }
    return d.stats[gid];
  }

  function day(gid, ts) {
    const s = guildStats(gid);
    const k = dayKey(ts);
    if (!s.daily[k]) s.daily[k] = { opened: 0, closed: 0, ai: 0, aiFail: 0 };
    const keys = Object.keys(s.daily).sort();
    while (keys.length > MAX_DAYS) delete s.daily[keys.shift()];
    return s.daily[k];
  }

  function findTicket(channelId) {
    const d = root();
    for (const gid of Object.keys(d.tickets)) {
      const t = d.tickets[gid][channelId];
      if (t) return t;
    }
    return null;
  }

  function event(gid, type, text, actor = null) {
    const d = root();
    if (!d.events[gid]) d.events[gid] = [];
    d.events[gid].push({ at: Date.now(), type, text: String(text || "").slice(0, 400), actor });
    d.events[gid] = d.events[gid].slice(-MAX_EVENTS);
    persist();
  }

  function audit(actor, action, details = "", gid = null) {
    const d = root();
    d.audit.push({ at: Date.now(), actor, action, details: String(details || "").slice(0, 400), guildId: gid });
    d.audit = d.audit.slice(-MAX_AUDIT);
    persist();
  }

  function ticketOpen(gid, channel, user, category = null) {
    const d = root();
    if (!d.tickets[gid]) d.tickets[gid] = {};
    const s = guildStats(gid);
    s.opened += 1;
    day(gid).opened += 1;
    d.tickets[gid][channel.id] = {
      id: channel.id,
      number: s.opened,
      guildId: gid,
      channelName: channel.name,
      ownerId: user.id,
      ownerTag: user.tag || user.username,
      ownerAvatar: typeof user.displayAvatarURL === "function" ? user.displayAvatarURL({ size: 64 }) : null,
      category,
      status: "open",
      mode: "ai",
      claimedBy: null,
      claimedByTag: null,
      createdAt: Date.now(),
      closedAt: null,
      closedBy: null,
      closedByTag: null,
      rating: null,
      messages: []
    };
    persist();
    return d.tickets[gid][channel.id];
  }

  function ticketUpdate(channelId, patch) {
    const t = findTicket(channelId);
    if (!t) return null;
    Object.assign(t, patch);
    persist();
    return t;
  }

  function ticketClose(channelId, user) {
    const t = findTicket(channelId);
    if (!t || t.status === "closed") return t;
    t.status = "closed";
    t.closedAt = Date.now();
    t.closedBy = user?.id || null;
    t.closedByTag = user?.tag || user?.username || null;
    const s = guildStats(t.guildId);
    s.closed += 1;
    day(t.guildId).closed += 1;
    persist();
    return t;
  }

  function ticketRating(channelId, n) {
    const t = findTicket(channelId);
    if (!t) return null;
    t.rating = n;
    const s = guildStats(t.guildId);
    s.ratings += 1;
    s.ratingTotal += n;
    persist();
    return t;
  }

  function ticketMessage(channelId, msg) {
    const t = findTicket(channelId);
    if (!t) return;
    t.messages.push({
      authorId: msg.authorId,
      authorTag: msg.authorTag,
      bot: Boolean(msg.bot),
      content: String(msg.content || "").slice(0, 2000),
      at: Date.now()
    });
    if (t.messages.length > MAX_TICKET_MESSAGES) t.messages = t.messages.slice(-MAX_TICKET_MESSAGES);
    persist();
  }

  function aiUsage(gid, provider, ok) {
    if (!gid) return;
    const s = guildStats(gid);
    const dd = day(gid);
    if (ok) {
      s.aiRequests += 1;
      dd.ai += 1;
      s.providers[provider] = (s.providers[provider] || 0) + 1;
    } else {
      s.aiFailures += 1;
      dd.aiFail += 1;
    }
    persist();
  }

  function series(gid, days = 14) {
    const s = guildStats(gid);
    const out = [];
    for (let n = days - 1; n >= 0; n--) {
      const k = dayKey(Date.now() - n * 86400000);
      const v = s.daily[k] || { opened: 0, closed: 0, ai: 0, aiFail: 0 };
      out.push({ date: k, opened: v.opened, closed: v.closed, ai: v.ai, aiFail: v.aiFail });
    }
    return out;
  }

  function tickets(gid) {
    return Object.values(root().tickets[gid] || {});
  }

  return {
    root, guildStats, findTicket, event, audit, ticketOpen, ticketUpdate, ticketClose,
    ticketRating, ticketMessage, aiUsage, series, tickets, dayKey
  };
}

module.exports = { createStore };
