// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.23: quiet-run sampling, the 6-hour main-account identity cache, and
// anonymous usage statistics (Settings switch, on by default): fixed events
// at their steps, ranges only, a random install ID that Delete RebelSync data
// and switching off remove, one active-day line per UTC day with no added
// property write, error and run logs kept when the switch is off, no
// calendar mention left in the site or docs, and rollback to 0.3.22.
// Run: node test/usage-0.3.23.test.js
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = path.join(__dirname, "..", "src");
// The 0.3.22 source, from this repo's history (commit f2b40f9, as deployed).
function src0322() {
  if (process.env.RS_SRC_0322) return process.env.RS_SRC_0322;
  const dir = "/tmp/rs-0.3.22-src";
  if (!fs.existsSync(dir + "/app/src/Config.js")) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      require("child_process").execSync("git -C " + JSON.stringify(path.join(__dirname, "..", "..")) + " archive f2b40f9 app/src | tar -x -C " + dir);
    } catch (e) { return ""; }
  }
  return dir + "/app/src";
}
const SRC_0322 = src0322();
const SCOPES = "https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/userinfo.email";
const ok = (name) => console.log("ok - " + name);

function person(i) { return { names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }], phoneNumbers: [{ value: "+1 206 555 01" + String(i).padStart(2, "0") }] }; }
const lines = (env) => env.logs.map((l) => { try { return JSON.parse(l); } catch (e) { return { raw: l }; } });
const usage = (env, name) => lines(env).filter((l) => env.c.RS_USAGE_EVENTS[l.event] && (!name || l.event === name));
const poll = (env) => { env.c.rsResetCallMemory_(); env.c.rsPropsFresh_(); env.c.rsPollTrigger(); };
function synced(n, opts) {
  const env = makeEnv(SRC, opts);
  for (let i = 0; i < n; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env);
  env.c.rsStartApprove_({}); runUntilSettled(env);
  for (let i = 0; i < 3; i++) poll(env);
  return env;
}

// ---- 1. Quiet-run sampling ----
{
  const env = synced(10, { accounts: ["a_B", "a_C"] });
  env.logs.length = 0;
  env.c.RS_RANDOM_ = () => 0.5; poll(env);
  assert.equal(env.logs.length, 0, "unsampled quiet run: nothing");
  env.c.RS_RANDOM_ = () => 0.0499; poll(env);
  assert.equal(env.logs.length, 1, "sampled quiet run: one line");
  const s = JSON.parse(env.logs[0]);
  assert.equal(s.event, "run-summary"); assert.equal(s.outcome, "quiet"); assert.equal(s.w, 20);
  assert.equal(s.kind, "poll"); assert.equal(typeof s.ms, "number"); assert.equal(s.accounts, 3);
  assert.deepEqual(Object.keys(s).sort(), ["accounts", "build", "event", "fetches", "iid", "kind", "ms", "ok", "outcome", "w"], "spec fields build, kind, ok, ms, fetches, accounts + outcome, w (+ iid)");
  assert.equal(s.iid, env.props.rs_install_id); assert.equal(s.ok, 1); assert.equal(typeof s.fetches, "number");
  env.c.apiSaveSettings({ usageStats: false }); env.logs.length = 0; env.c.RS_RANDOM_ = () => 0.0; poll(env);
  assert.equal(JSON.parse(env.logs[0]).iid, undefined, "switch off: the summary is still written, without iid");
  env.c.apiSaveSettings({ usageStats: true });
  env.logs.length = 0; env.c.RS_RANDOM_ = () => 0.05; poll(env);
  assert.equal(env.logs.length, 0, "0.05 is not under 1/20");
  // An active run is never sampled away and carries w 1.
  env.c.RS_RANDOM_ = () => 0.99; env.logs.length = 0;
  env.g.addPerson("primary", person(500)); poll(env);
  const last = JSON.parse(env.logs[env.logs.length - 1]);
  assert.equal(last.event, "run-summary"); assert.equal(last.outcome, "active"); assert.equal(last.w, 1);
  // About 1 in 20 over many runs (seeded).
  let seed = 7; env.c.RS_RANDOM_ = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let sampled = 0;
  for (let i = 0; i < 400; i++) { env.logs.length = 0; poll(env); sampled += env.logs.filter((l) => /"outcome":"quiet"/.test(l)).length; }
  assert(sampled >= 8 && sampled <= 35, "about 20 of 400 sampled, got " + sampled);
  // Production uses Math.random.
  env.c.RS_RANDOM_ = null; const r = env.c.rsRandom_(); assert(r >= 0 && r < 1);
  ok("quiet runs: ~1 in 20 write one run-summary (outcome quiet, w 20); active runs outcome active, w 1");
}

// ---- 2. Main-account identity cached for 6 hours ----
{
  const env = makeEnv(SRC, {});
  delete env.cache.rs_primary_email; delete env.cache.rs_primary_gid;
  const id = env.c.rsPrimaryIdentity_();
  assert.equal(id.gid, "sub-primary");
  assert.equal(env.cacheTtl.rs_primary_email, 21600); assert.equal(env.cacheTtl.rs_primary_gid, 21600);
  env.g.requests = [];
  env.c.rsPrimaryIdentity_();
  assert.equal(env.g.requests.length, 0, "second call served from cache");
  ok("rsPrimaryIdentity_ caches email and Google ID for 21600 s");
}

// ---- 3. Every event once at its step; nothing personal in any line ----
function realAuth(env) {
  const { c, props } = env;
  props.RS_CLIENT_ID = "id"; props.RS_CLIENT_SECRET = "secret";
  c.RS_ENTRY_DEPTH_ = 1;
  c.rsFormPost_ = (url, fields) => {
    if (/revoke/.test(url)) return { status: 200, body: {}, text: "", headers: {} };
    return { status: 200, body: env.codeReply, text: "", headers: {} };
  };
}
{
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  env.c.Utilities.getUuid = () => crypto.randomUUID();
  for (let i = 0; i < 30; i++) env.g.addPerson("primary", person(i));
  const counts = () => { const o = {}; usage(env).forEach((l) => { o[l.event] = (o[l.event] || 0) + 1; }); return o; };
  const step = (name, fn) => {
    const before = counts();
    fn();
    const after = counts();
    assert.equal((after[name] || 0) - (before[name] || 0), 1, name + " written once at its step: " + JSON.stringify(after));
    return usage(env, name).pop();
  };
  // Setup (page load) makes the install ID and says so, once.
  assert.equal(env.props.rs_install_id, undefined);
  let line = step("install_created", () => env.c.apiBootstrap());
  const id = env.props.rs_install_id;
  assert.equal(line.iid, id); assert(Number(env.props.rs_install_at) > 0, "install time kept for first_sync_done");
  env.c.apiBootstrap(); assert.equal(counts().install_created, 1, "not again");
  env.c.rsStartPreview_();
  line = step("preview_shown", () => runUntilSettled(env));
  assert.deepEqual([line.accounts, line.added, line.filled], ["1-9", "10-99", "0"], JSON.stringify(line));
  env.c.rsCancelPreview_(); env.c.rsStartPreview_(); runUntilSettled(env);
  line = step("approve", () => env.c.rsStartApprove_({}));
  assert.equal(line.accounts, "1-9");
  env.props.rs_install_at = String(Date.now() - 125 * 60000);
  line = step("first_sync_done", () => runUntilSettled(env));
  assert.deepEqual([line.added, line.filled, line.mins], ["10-99", "0", "100-999"], JSON.stringify(line));
  for (let i = 0; i < 3; i++) poll(env);
  env.c.apiSyncNow("manual");
  assert.equal(counts().first_sync_done, 1, "first_sync_done only for the first sync");
  line = step("setting_change", () => env.c.apiSaveSettings({ intervalMinutes: 1440 }));
  assert.equal(line.setting, "schedule"); assert.equal(line.value, "1440");
  line = step("setting_change", () => env.c.apiSaveSettings({ region: "GB" }));
  assert.equal(line.setting, "region"); assert(!("value" in line), "no value for region");
  const n = counts().setting_change; env.c.apiSaveSettings({ region: "GB", intervalMinutes: 1440 });
  assert.equal(counts().setting_change, n, "an unchanged save is not a change");
  // The large-delete safeguard.
  line = step("breaker_tripped", () => {
    env.g.live("primary").slice(0, 28).forEach((p) => env.g.deletePerson("primary", p.resourceName));
    for (let i = 0; i < 3; i++) poll(env);
  });
  assert.equal(line.contacts, "10-99");
  env.c.rsDismissDeletes_(); for (let i = 0; i < 3; i++) poll(env);
  // Restore (the restore itself is covered by its own tests).
  const realRestore = env.c.rsRestoreDeleted_;
  env.c.rsRestoreDeleted_ = () => ({ restored: 2, failed: [], message: "" });
  env.c.rsListDeleted_ = () => [];
  step("restore_used", () => env.c.apiRestore("entry1"));
  env.c.rsRestoreDeleted_ = realRestore;
  // Reconnect needed: once per change, with a fixed code.
  line = step("reconnect_needed", () => env.c.rsMarkStatus_("a_B", "reconnect", "revoked"));
  assert.equal(line.reason, "revoked");
  env.c.rsMarkStatus_("a_B", "reconnect", "revoked"); assert.equal(counts().reconnect_needed, 1, "no line when the status did not change");
  env.c.rsMarkStatus_("a_B", "ok");
  line = step("reconnect_needed", () => env.c.rsMarkStatus_("a_B", "reconnect", "free text with p1@example.test"));
  assert.equal(line.reason, "other", "unknown codes become other");
  env.c.rsMarkStatus_("a_B", "ok");
  // Connect (ok and fail) and disconnect.
  realAuth(env);
  env.c.rsOauthRecord_ = () => ({ redirect: "r", verifier: "v" });
  env.opts.userinfo = { "at-c": { email: "c@example.test", id: "sub-a_C" } };
  env.codeReply = { refresh_token: "rt-a_C", access_token: "at-c", expires_in: 3600, scope: "https://www.googleapis.com/auth/userinfo.email" };
  line = step("connect_fail", () => env.c.rsExchangeCode_("code", "s-1", ""));
  assert.equal(line.reason, "no_contacts_scope");
  const okPost = env.c.rsFormPost_;
  env.c.rsFormPost_ = () => ({ status: 400, body: { error: "invalid_request" }, text: "", headers: {} });
  line = step("connect_fail", () => env.c.rsExchangeCode_("code", "s-2", ""));
  assert.equal(line.reason, "token_exchange");
  env.c.rsFormPost_ = () => ({ status: 200, body: { access_token: "at-c", scope: SCOPES }, text: "", headers: {} });
  line = step("connect_fail", () => env.c.rsExchangeCode_("code", "s-3", ""));
  assert.equal(line.reason, "no_refresh_token");
  env.c.rsFormPost_ = okPost;
  env.codeReply = { refresh_token: "rt-a_C", access_token: "at-c", expires_in: 3600, scope: SCOPES };
  let res;
  line = step("connect_ok", () => { res = env.c.rsExchangeCode_("code", "s-x", ""); });
  assert(res && res.account, JSON.stringify(res));
  assert.equal(line.accounts, "1-9");
  step("disconnect", () => env.c.rsDisconnect_(res.account.accountId));
  // A run error: a fixed code, never the message.
  const realRun = env.c.rsRunLocked_;
  env.c.rsRunLocked_ = () => { throw new Error("Request failed for https://people.googleapis.com returned code 503 for user p1@example.test"); };
  line = step("run_error", () => poll(env));
  env.c.rsRunLocked_ = realRun;
  assert.equal(line.reason, "network");
  // Change main.
  step("change_main", () => env.c.apiPrepareMove("a_B"));
  step("delete_data", () => env.c.rsDeleteAllData_());
  assert.equal(env.props.rs_install_id, undefined, "Delete RebelSync data removes the install ID");
  assert.equal(env.props.rs_install_at, undefined);
  // Every event in the list was seen; nothing outside it; the removed ones are gone.
  const seen = counts();
  Object.keys(env.c.RS_USAGE_EVENTS).filter((e) => e !== "active-day").forEach((e) => assert(seen[e] >= 1, "event " + e + " seen"));
  assert(seen["active-day"] >= 1, "active-day seen");
  Object.keys(seen).forEach((e) => assert(env.c.RS_USAGE_EVENTS[e], "unknown event " + e));
  assert.deepEqual(Object.keys(env.c.RS_USAGE_EVENTS).sort(), ["active-day", "approve", "breaker_tripped", "change_main", "connect_fail", "connect_ok", "delete_data", "disconnect", "first_sync_done", "install_created", "preview_shown", "reconnect_needed", "restore_used", "run_error", "setting_change"]);
  // The install ID: a random v4 UUID, the same on every line, not derived
  // from any account.
  const ids = new Set(usage(env).map((l) => l.iid));
  assert.equal(ids.size, 1, "one stable install ID"); assert.equal([...ids][0], id);
  assert(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id), "UUID v4: " + id);
  // Usage lines carry only the allowed keys and values.
  const allowed = new Set(["event", "build", "iid", "reason"].concat(Object.keys(env.c.RS_USAGE_FIELDS)));
  usage(env).forEach((l) => {
    Object.keys(l).forEach((k) => assert(allowed.has(k), "usage key " + k));
    Object.keys(env.c.RS_USAGE_FIELDS).forEach((k) => { if (k in l) assert(env.c.RS_USAGE_FIELDS[k].test(l[k]), k + "=" + l[k]); });
    if ("reason" in l) assert(env.c.RS_USAGE_REASONS[l.reason], "reason " + l.reason);
  });
  // No line at all (usage or not) carries an email, Google ID, token, or
  // contact detail.
  const banned = [/@/, /sub-(primary|a_)/, /\btok-/, /\brt-a_/, /\bat-c\b/, /Given\d|Family\d/, /555\s?01/, /ya29\./, /free text/];
  env.logs.forEach((l) => banned.forEach((re) => assert(!re.test(l), "logged line matches " + re + ": " + l)));
  const keyRe = /"(email|emails|gid|googleId|sub|token|refresh|access_token|name|names|phone|phones|person|contact|address)"\s*:/i;
  env.logs.forEach((l) => assert(!keyRe.test(l), "personal key in " + l));
  ok("every spec event once at its step with bucketed counts and fixed codes; iid random, stable, deleted; no email, Google ID, token or contact field in any line");
}

// ---- 3b. Buckets; an existing install without an ID gets one when stats are on ----
{
  const env = makeEnv(SRC, {});
  const b = env.c.rsUsageBucket_;
  [[0, "0"], [1, "1-9"], [9, "1-9"], [10, "10-99"], [99, "10-99"], [100, "100-999"], [999, "100-999"], [1000, "1k-9k"], [9999, "1k-9k"], [10000, "10k+"], [250000, "10k+"], [-3, "0"], [NaN, "0"]].forEach(([n, want]) => assert.equal(b(n), want, n + " -> " + want));
  // An install from 0.3.22 has no rs_install_id: the first statistic makes it and logs install_created first.
  env.c.Utilities.getUuid = () => crypto.randomUUID();
  assert.equal(env.props.rs_install_id, undefined);
  assert(env.c.rsUsage_("restore_used", {}));
  const events = lines(env).map((l) => l.event);
  assert.deepEqual(events, ["install_created", "restore_used"]);
  assert.equal(lines(env)[0].iid, env.props.rs_install_id);
  // Off: nothing is made, nothing is written.
  const off = makeEnv(SRC, {});
  off.c.apiSaveSettings({ usageStats: false });
  assert.equal(off.c.rsUsage_("restore_used", {}), false); off.c.apiBootstrap();
  assert.equal(off.props.rs_install_id, undefined); assert.equal(off.logs.length, 0);
  ok("buckets 0, 1-9, 10-99, 100-999, 1k-9k, 10k+; an install without an ID gets one and logs install_created; off makes none");
}

// ---- 4. Active-day: once per UTC day, no added property write ----
{
  const env = synced(10, { accounts: ["a_B"] });
  poll(env); poll(env);
  env.logs.length = 0;
  const w0 = env.g.propWrites; poll(env); const sameDayWrites = env.g.propWrites - w0;
  assert.equal(usage(env, "active-day").length, 0, "same UTC day: no line");
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  env.props.rs_heartbeat = yesterday;
  const keys = Object.keys(env.props).sort();
  const w1 = env.g.propWrites; poll(env); const newDayWrites = env.g.propWrites - w1;
  assert.equal(usage(env, "active-day").length, 1, "new UTC day: one line");
  assert.equal(newDayWrites, sameDayWrites, "no extra property write for the active-day line");
  assert.deepEqual(Object.keys(env.props).sort(), keys, "no new property");
  const line = usage(env, "active-day")[0];
  assert.equal(line.accounts, "1-9"); assert.equal(line.interval, "60"); assert.equal(line.contacts, "10-99"); assert.equal(line.iid, env.props.rs_install_id);
  assert.deepEqual(Object.keys(line).sort(), ["accounts", "build", "contacts", "event", "iid", "interval"], "active-day is {iid, build, accounts, contacts, interval}");
  // It does not turn a quiet run into one that logs everything.
  assert.equal(env.logs.length, 1, "active-day is the only line of that quiet run");
  poll(env); poll(env);
  assert.equal(usage(env, "active-day").length, 1, "still once that day");
  // Day boundary is UTC.
  assert.equal(env.c.rsUsageActiveDay_("2026-11-26T23:59:59.000Z", "2026-11-26T00:00:01.000Z"), false);
  ok("active-day: one line on the first run of each UTC day, no added property write, quiet run stays quiet");
}

// ---- 5. Switch: on by default; off stops usage, keeps error and run logs ----
{
  const env = synced(10, { accounts: ["a_B"] });
  assert.equal(env.c.rsLoadSettings_().usageStats, true, "on by default");
  assert.equal(env.c.apiBootstrap().settings.usageStats, true, "page sees on");
  assert(env.props.rs_install_id, "install ID made by the first statistic");
  assert(!("usageStats" in JSON.parse(env.props.rs_settings)), "default not written");
  env.c.apiSaveSettings({ usageStats: false });
  assert.equal(JSON.parse(env.props.rs_settings).usageStats, false);
  assert.equal(env.props.rs_install_id, undefined, "off deletes the install ID");
  env.c.apiSaveSettings({ region: "GB", intervalMinutes: 1440 });
  assert.equal(env.c.rsLoadSettings_().usageStats, false, "other saves keep it off");
  env.logs.length = 0;
  env.props.rs_heartbeat = new Date(Date.now() - 86400000).toISOString();
  env.c.apiSyncNow("manual");
  env.g.addPerson("primary", person(700)); poll(env);
  const realRun = env.c.rsRunLocked_;
  env.c.rsRunLocked_ = () => { throw new Error("boom"); };
  poll(env);
  env.c.rsRunLocked_ = realRun;
  assert.equal(usage(env).length, 0, "off: no usage line, no active-day line");
  const events = lines(env).map((l) => l.event);
  assert(events.includes("run-error") && events.includes("run-summary") && events.includes("run-complete"), "off: error and run logs still written: " + events.join(","));
  assert.equal(env.props.rs_install_id, undefined, "off: no install ID made");
  env.c.apiSaveSettings({ usageStats: true });
  env.c.apiSyncNow("manual");
  assert(usage(env, "active-day").length + usage(env, "install_created").length >= 1, "on again: statistics resume");
  assert(env.props.rs_install_id, "on again: a new install ID");
  ok("switch on by default; off stops usage and active-day lines and deletes the ID, keeps error/run logs");
}

// ---- 6. No new endpoint, no new scope ----
{
  const web = fs.readFileSync(path.join(SRC, "Web.js"), "utf8");
  const apis = (t) => (t.match(/^function (api\w+)\(/gm) || []).sort();
  if (fs.existsSync(path.join(SRC_0322, "Web.js"))) assert.deepEqual(apis(web), apis(fs.readFileSync(path.join(SRC_0322, "Web.js"), "utf8")), "same api functions as 0.3.22");
  const manifest = JSON.parse(fs.readFileSync(path.join(SRC, "appsscript.json"), "utf8"));
  assert.deepEqual(manifest.oauthScopes.slice().sort(), JSON.parse(fs.readFileSync(path.join(__dirname, "scopes-0.3.22.json"), "utf8")).sort());
  const usageSrc = fs.readFileSync(path.join(SRC, "Usage.js"), "utf8").replace(/\/\/.*$/gm, "");
  assert(!/UrlFetchApp|rsFetch_|https?:/.test(usageSrc), "Usage.js calls nothing");
  ok("no new api endpoint, no new scope, Usage.js makes no request");
}

// ---- 7. No calendar mention in the site or docs ----
{
  const root = path.join(__dirname, "..", "..");
  const files = ["site/public/privacy.html", "site/public/faq.html", "site/public/terms.html", "site/public/index.html", "README.md", "app/GUIDE.md", "app/README.md", "app/PRIVACY.md"];
  const appDir = path.join(root, "site/public/app");
  fs.readdirSync(appDir).forEach((f) => files.push("site/public/app/" + f));
  fs.readdirSync(path.join(root, "app/web/app")).forEach((f) => files.push("app/web/app/" + f));
  files.forEach((f) => {
    const p = path.join(root, f);
    if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) return;
    const t = fs.readFileSync(p, "utf8");
    assert(!/calendar|busy block/i.test(t), "calendar mention in " + f);
  });
  const privacy = fs.readFileSync(path.join(root, "site/public/privacy.html"), "utf8");
  assert(/id="usage-statistics"/.test(privacy) && /on by default/i.test(privacy) && /13 months/.test(privacy) && /Anonymous totals, such as daily counts, may be kept longer\./.test(privacy));
  const addresses = privacy.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
  assert(addresses.every((a) => a === "support@rebelsync.com"), "only the support address: " + addresses.join(","));
  assert(!/\(\d{3}\)\s?\d{3}-\d{4}|\+1\s?\d{3}/.test(privacy), "no phone number");
  ok("no calendar mention in site or docs; privacy page has Usage statistics");
}

// ---- 8. Rollback: 0.3.22 runs with 0.3.23's saved data ----
if (fs.existsSync(path.join(SRC_0322, "Config.js"))) {
  const env = synced(10, { accounts: ["a_B"] });
  env.c.apiSaveSettings({ usageStats: false, intervalMinutes: 1440 });
  env.c.apiSaveSettings({ usageStats: true });
  env.c.apiSyncNow("manual");
  const old = makeEnv(SRC_0322, { accounts: ["a_B"] });
  assert.equal(old.c.RS_BUILD, "0.3.22");
  ["seq", "accounts", "drive", "sheets", "sheetTabs", "nextId"].forEach((k) => { if (env.g[k] !== undefined) old.g[k] = env.g[k]; });
  Object.keys(old.props).forEach((k) => delete old.props[k]);
  Object.assign(old.props, env.props);
  Object.keys(old.cache).forEach((k) => delete old.cache[k]);
  Object.assign(old.cache, env.cache);
  old.triggers.length = 0; env.triggers.forEach((t) => old.triggers.push(t));
  old.c.rsPropsFresh_();
  assert(old.props.rs_install_id, "rs_install_id present for 0.3.22");
  assert.equal(old.c.rsLoadSettings_().intervalMinutes, 1440, "0.3.22 reads 0.3.23 settings");
  old.g.addPerson("primary", person(800));
  for (let i = 0; i < 3; i++) { old.c.rsResetCallMemory_(); old.c.rsPropsFresh_(); old.c.rsPollTrigger(); }
  assert(old.g.live("a_B").some((p) => p.names[0].givenName === "Given800"), "0.3.22 syncs after rollback");
  assert(!old.logs.some((l) => /"iid"/.test(l)), "0.3.22 writes no usage lines");
  // 0.3.22 saving settings drops usageStats (back to the default, on).
  old.c.apiSaveSettings({ region: "US" });
  assert(!("usageStats" in JSON.parse(old.props.rs_settings)));
  ok("rollback: 0.3.22 loads 0.3.23 settings (usageStats ignored) and rs_install_id, and syncs");
} else console.log("skip rollback (no 0.3.22 source)");

// ---- 9. The Settings switch on the page ----
{
  const html = fs.readFileSync(path.join(SRC, "Ui.html"), "utf8");
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
  const ui = scripts[scripts.length - 1][1];
  function fakeNode(tag) {
    return {
      tagName: String(tag || "div").toUpperCase(), children: [], attrs: {}, style: {}, dataset: {}, value: "", textContent: "", className: "", listeners: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      appendChild(k) { this.children.push(k); k.parentNode = this; return k; },
      insertBefore(k) { this.children.unshift(k); return k; },
      removeChild(k) { this.children = this.children.filter((x) => x !== k); },
      remove() {}, setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k]; }, removeAttribute(k) { delete this.attrs[k]; },
      addEventListener(type, fn) { this.listeners[type] = fn; }, removeEventListener() {}, focus() {}, click() {},
      querySelector() { return null; }, querySelectorAll() { return []; },
    };
  }
  const appRoot = fakeNode("main");
  const doc = {
    createElement: fakeNode, createTextNode: (t) => { const n = fakeNode("#text"); n.textContent = String(t); return n; },
    getElementById: () => appRoot, querySelector: () => fakeNode("div"), querySelectorAll: () => [],
    addEventListener() {}, visibilityState: "visible", hidden: false, body: fakeNode("body"),
  };
  const calls = [];
  const ctx = vm.createContext({
    console, document: doc, navigator: {}, location: { href: "https://example.test/app", search: "", hash: "" },
    localStorage: { getItem: () => "1", setItem() {}, removeItem() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, Promise, JSON, Date, Math, Intl, Array,
    google: { script: { run: new Proxy({}, { get: () => function () { return this; } }) } },
  });
  ctx.window = ctx; ctx.window.addEventListener = function () {};
  ctx.RS_BOOT = function () {};
  ctx.RS_RPC = function (name, a) { calls.push([name, a]); return new Promise(() => {}); };
  vm.runInContext(ui, ctx, { filename: "Ui.html" });
  const walk = (n, out) => { out = out || []; out.push(n); (n.children || []).forEach((k) => walk(k, out)); return out; };
  const accounts = [{ accountId: "a", email: "main@example.test", role: "primary", status: "ok", baselined: true }];
  const render = (settings) => {
    const b = { configured: true, accounts, approved: true, phase: "ready", settings, regions: ["US"], autoSync: {}, progress: {} };
    ctx.state.boot = b;
    const root = fakeNode("div"); ctx.renderSettings(root, b); return root;
  };
  let root = render({ region: "US", intervalMinutes: 60, usageStats: true });
  let input = walk(root).find((x) => x.id === "usageStatsSwitch");
  assert(input, "switch rendered"); assert.equal(input.type, "checkbox"); assert.equal(input.className, "switch"); assert.equal(input.checked, true);
  assert(walk(root).some((x) => x.textContent === "Share anonymous usage statistics"), "label");
  root = render({ region: "US", intervalMinutes: 60 });
  assert.equal(walk(root).find((x) => x.id === "usageStatsSwitch").checked, true, "missing means on");
  root = render({ region: "US", intervalMinutes: 60, usageStats: false });
  input = walk(root).find((x) => x.id === "usageStatsSwitch");
  assert.equal(input.checked, false);
  input.checked = true; input.listeners.change();
  const saved = calls.find((c) => c[0] === "apiSaveSettings");
  assert(saved && saved[1].usageStats === true && saved[1].region === "US" && saved[1].intervalMinutes === 60, JSON.stringify(calls));
  ok("Settings shows Share anonymous usage statistics, on by default; toggling saves usageStats with the other settings");
}

console.log("ok (0.3.23 usage)");
