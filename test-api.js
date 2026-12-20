// Authorization tests for the dashboard API: `node test-api.js` (no Discord connection needed).
const assert = require("assert");
const { Collection, PermissionsBitField, PermissionFlagsBits } = require("discord.js");
const { createStore } = require("./dashboard-store");

process.env.DASHBOARD_API_KEY = "unit-test-key-0123456789abcdef";
process.env.PORT = "0";
const OWNER = "111111111111111111", MANAGER = "222222222222222222", MEMBER = "333333333333333333", GID = "900000000000000001";

const dash = {};
const store = createStore({ get: () => dash, persist: () => {} });
const members = new Collection([
  [MANAGER, { id: MANAGER, permissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild) }],
  [MEMBER, { id: MEMBER, permissions: new PermissionsBitField(0n) }]
]);
const guild = {
  id: GID, name: "Test", ownerId: "999999999999999999", memberCount: 3, iconURL: () => null,
  channels: { cache: new Collection() }, roles: { cache: new Collection() },
  members: { cache: members, fetch: async id => { const m = members.get(id); if (!m) throw new Error("unknown"); return m; } }
};
const settings = {};
const cfg = gid => (settings[gid] ??= { aiEnabled: true, ai: {}, autoReply: {}, close: {}, rating: {}, logs: {} });
const server = require("./dashboard-api").start({
  client: { guilds: { cache: new Collection([[GID, guild]]) }, isReady: () => true, user: null, ws: { ping: 1 } },
  store, cfg, featureCfg: () => ({ language: "ar" }), globalFeatureCfg: () => ({ dmAI: true }),
  state: { settings, knowledge: {}, memory: {}, spamData: {}, staffData: {}, dash },
  files: {}, save() {}, saveAll() {}, syncAllToMongo: async () => {}, mongo: () => ({ ready: false, configured: false, name: "x" }),
  commandCatalog: [{ name: "daily", description: "d" }, { name: "control-panel", description: "c" }],
  maps: {}, supportRoleIds: () => [], AI_KEYS: {}, MODELS: {}, OWNER_ID: OWNER, BOT_STARTED_AT: Date.now()
});

server.on("listening", async () => {
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (path, uid, key = process.env.DASHBOARD_API_KEY) => {
    const headers = { authorization: `Bearer ${key}` };
    if (uid) headers["x-user-id"] = uid;
    return (await fetch(base + path, { headers })).status;
  };
  try {
    assert.strictEqual(await call("/public", null, "wrong-key"), 401, "a wrong API key is refused");
    assert.strictEqual(await call(`/guilds/${GID}/overview`, null), 401, "no signed-in user is refused");
    assert.strictEqual(await call(`/guilds/${GID}/overview`, MEMBER), 403, "a member without Manage Server is refused");
    assert.strictEqual(await call(`/guilds/${GID}/overview`, MANAGER), 200, "a Manage Server member is allowed");
    assert.strictEqual(await call(`/guilds/${GID}/overview`, OWNER), 200, "the project owner is allowed everywhere");
    assert.strictEqual(await call("/guilds/900000000000000009/overview", MANAGER), 404, "a server without the bot is refused");
    assert.strictEqual(await call("/admin/overview", MANAGER), 403, "a server manager cannot open the owner panel");
    assert.strictEqual(await call("/admin/overview", OWNER), 200, "the owner can open the owner panel");
    const put = async (uid, body) => (await fetch(`${base}/guilds/${GID}/commands`, {
      method: "PUT", body: JSON.stringify(body),
      headers: { authorization: `Bearer ${process.env.DASHBOARD_API_KEY}`, "x-user-id": uid, "content-type": "application/json" }
    })).status;
    assert.strictEqual(await put(MEMBER, { name: "daily", enabled: false }), 403, "a member cannot switch commands off");
    assert.strictEqual(await put(MANAGER, { name: "daily", enabled: false }), 200, "a manager can switch a command off");
    assert.deepStrictEqual(settings[GID].disabledCommands, ["daily"], "the disabled command is stored in the server settings");
    assert.strictEqual(await put(MANAGER, { name: "control-panel", enabled: false }), 400, "owner-only commands cannot be switched off");
    assert.strictEqual(await put(MANAGER, { name: "nope", enabled: false }), 400, "an unknown command is refused");
    assert.strictEqual(await put(MANAGER, { name: "daily", enabled: true }), 200, "a manager can switch a command back on");
    assert.deepStrictEqual(settings[GID].disabledCommands, [], "re-enabling removes it from the disabled list");
    store.root().global.users[MANAGER] = { id: MANAGER, username: "m", blocked: true };
    assert.strictEqual(await call(`/guilds/${GID}/overview`, MANAGER), 403, "a blocked user is refused");
    console.log("✅ dashboard API authorization: 16 checks passed");
  } catch (e) {
    console.error("❌", e.message);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
