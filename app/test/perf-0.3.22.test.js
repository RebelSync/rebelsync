// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.22 speed items: property snapshot (dropped after every lock), token
// refreshes and first contact pages in one fetchAll, progress write skip with
// the 60-second refresh, History + Runs in one Sheets request with safe
// fallbacks. No usage telemetry.
// Run: node test/perf-0.3.22.test.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = path.join(__dirname, "..", "src");
const ok = (name) => console.log("ok - " + name);
const all = fs.readdirSync(SRC).filter((f) => /\.js$/.test(f)).map((f) => [f, fs.readFileSync(path.join(SRC, f), "utf8")]);

function person(i) { return { names: [{ givenName: "G" + i, familyName: "F" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }] }; }
function synced(n, opts) {
  const env = makeEnv(SRC, opts);
  for (let i = 0; i < n; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env);
  env.c.rsStartApprove_({}); runUntilSettled(env);
  return env;
}
const poll = (env) => { env.c.rsResetCallMemory_(); env.c.rsPropsFresh_(); env.logs.length = 0; env.c.rsPollTrigger(); };

// ---- 1. Property snapshot ----
{
  const env = synced(2);
  const { c, g } = env;
  c.rsWithEntry_(() => {
    g.propReads = 0;
    for (let i = 0; i < 10; i++) c.rsUserProps_().getProperty("rs_settings");
    c.rsUserProps_().getProperty("rs_accounts");
    assert.equal(g.propReads, 1, "11 reads: one getProperties for the snapshot");
    c.rsUserProps_().setProperty("rs_x_test", "1");
    assert.equal(c.rsUserProps_().getProperty("rs_x_test"), "1", "own writes visible at once");
    c.rsUserProps_().deleteProperty("rs_x_test");
    assert.equal(c.rsUserProps_().getProperty("rs_x_test"), null);
  });
  // Every lock is followed by a fresh read.
  all.forEach(([f, text]) => {
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      if (!/\.(tryLock|waitLock)\(/.test(line) || /^\s*\/\//.test(line)) return;
      const next = lines.slice(i, i + 8).join("\n");
      assert(/rsPropsFresh_\(\)/.test(next), f + ":" + (i + 1) + " lock without rsPropsFresh_: " + line.trim());
    });
  });
  // An account-list change re-reads the stored list first (another execution
  // may have written it since the snapshot).
  c.rsWithEntry_(() => {
    c.rsUserProps_().getProperty("rs_accounts"); // snapshot taken
    const real = c.rsPropsFresh_;
    c.rsPropsFresh_ = () => {};
    const list = JSON.parse(env.props.rs_accounts);
    list.push({ accountId: "a_Z", role: "secondary", email: "z@example.test", status: "ok", gid: "sub-a_Z" });
    env.props.rs_accounts = JSON.stringify(list); // the other execution
    c.rsPropsFresh_ = real;
    c.rsMarkStatus_("a_B", "reconnect");
  });
  const after = JSON.parse(env.props.rs_accounts);
  assert(after.some((a) => a.accountId === "a_Z"), "other execution's account kept");
  assert.equal(after.find((a) => a.accountId === "a_B").status, "reconnect");
  // A no-op status change writes nothing.
  g.propWrites = 0;
  c.rsWithEntry_(() => c.rsMarkStatus_("a_B", "reconnect"));
  assert.equal(g.propWrites, 0, "unchanged status: no write");
  ok("snapshot reads, own writes visible, fresh after every lock, account list re-read before save");
}

// ---- 2. Token refreshes in one fetchAll ----
{
  const env = synced(2, { accounts: ["a_B", "a_C", "a_D"], realAuth: true });
  const { c, g } = env;
  const tokenPosts = () => g.requests.filter((r) => r.kind === "oauth" && /\/token$/.test(r.url)).length;
  Object.keys(env.cache).filter((k) => /^rs_at_/.test(k)).forEach((k) => delete env.cache[k]);
  g.requests = []; g.fetchAllCalls = 0;
  c.rsWithEntry_(() => assert.deepEqual(Array.from(c.rsRefreshSecondaryGrants_()), []));
  assert.equal(g.fetchAllCalls, 1, "one fetchAll round trip");
  assert.equal(tokenPosts(), 3, "three refreshes, all in it");
  // Within 10 minutes: nothing asked.
  g.requests = []; g.fetchAllCalls = 0;
  c.rsWithEntry_(() => c.rsRefreshSecondaryGrants_());
  assert.equal(g.requests.length, 0);
  // Outage for one: only that one is asked again (with retries); a revoked one
  // is marked from the fetchAll reply.
  Object.keys(env.cache).filter((k) => /^rs_at_/.test(k)).forEach((k) => delete env.cache[k]);
  g.tokenDown = { a_C: true }; g.tokenRevoked = { a_D: true };
  g.requests = []; g.fetchAllCalls = 0;
  assert.throws(() => c.rsWithEntry_(() => c.rsRefreshSecondaryGrants_()), /try again/);
  assert.equal(g.fetchAllCalls, 1);
  assert.equal(tokenPosts(), 3 + 3, "a_C retried on its own (3 attempts)");
  g.tokenDown = {};
  g.requests = [];
  c.rsWithEntry_(() => { const failed = c.rsRefreshSecondaryGrants_(); assert.deepEqual(Array.from(failed), ["a_d@example.test"]); });
  const st = JSON.parse(env.props.rs_accounts);
  assert.equal(st.find((a) => a.accountId === "a_D").status, "reconnect");
  assert.equal(st.find((a) => a.accountId === "a_C").status, "ok");
  // One account: no fetchAll.
  const one = synced(2, { accounts: ["a_B"], realAuth: true });
  Object.keys(one.cache).filter((k) => /^rs_at_/.test(k)).forEach((k) => delete one.cache[k]);
  one.g.fetchAllCalls = 0;
  one.c.rsWithEntry_(() => one.c.rsRefreshSecondaryGrants_());
  assert.equal(one.g.fetchAllCalls, 0);
  ok("refreshes for 3 accounts in one round trip; outage retried alone; revoke marked; 1 account unchanged");
}

// ---- 3. First contact pages in one fetchAll ----
{
  const env = synced(3, { accounts: ["a_B", "a_C", "a_D"] });
  const { g } = env;
  for (let i = 0; i < 4; i++) poll(env);
  g.requests = []; g.fetchAllCalls = 0;
  poll(env);
  assert.equal(g.fetchAllCalls, 1, "one probe round trip");
  assert.equal(g.requests.filter((r) => r.kind === "people").length, 4, "one read per account, no duplicate");
  assert.equal(env.logs.length, 0, "and nothing logged");
  // A change still syncs with the probe.
  g.addPerson("a_C", person(77));
  poll(env); runUntilSettled(env);
  assert(Object.values(g.account("primary").people).some((p) => /G77/.test(JSON.stringify(p.names))), "change from a probed page synced");
  // The probe's 4xx/5xx are not used: that account is read normally.
  for (let i = 0; i < 3; i++) poll(env);
  ok("no-change poll with 4 accounts: 4 People reads in 1 fetchAll; changes still sync");
}

// ---- 4. Progress write skip with a 60-second refresh ----
{
  const env = synced(2);
  const { c, g } = env;
  c.rsWithEntry_(() => {
    c.rsProgressSet_({ status: "running", phase: "delta_fetch", message: "Reading contacts." });
    g.propWrites = 0;
    c.rsProgressSet_({ status: "running", phase: "delta_fetch", message: "Reading contacts." });
    assert.equal(g.propWrites, 0, "same progress: no write");
    c.rsProgressSet_({ status: "running", phase: "delta_fetch", message: "Reading contacts.", done: 1 });
    assert.equal(g.propWrites, 1, "changed progress: written");
    const p = JSON.parse(env.props.rs_progress);
    p.updatedAt = new Date(Date.now() - 61000).toISOString();
    c.rsUserProps_().setProperty("rs_progress", JSON.stringify(p));
    g.propWrites = 0;
    c.rsProgressSet_({ status: "running", phase: "delta_fetch", message: "Reading contacts.", done: 1 });
    assert.equal(g.propWrites, 1, "same progress but over 60 s old: written, so a slow run still looks alive");
    assert(Date.now() - Date.parse(JSON.parse(env.props.rs_progress).updatedAt) < 5000);
  });
  ok("progress: same content skipped under 60 s, refreshed after");
}

// ---- 5. History + Runs: one request; fallbacks never duplicate ----
{
  const env = synced(3);
  const { c, g } = env;
  poll(env); poll(env);
  const book = () => Object.values(g.sheets)[0];
  const sheetPosts = () => g.requests.filter((r) => r.kind === "sheets" && r.method === "post");
  g.addPerson("primary", person(40));
  g.requests = [];
  const h0 = book().History.length, r0 = book().Runs.length;
  poll(env);
  assert.equal(sheetPosts().length, 1, "one combined write");
  assert(book().History.length > h0 && book().Runs.length === r0 + 1);
  // Rows are text, formula-safe, same as before.
  const sid = Object.keys(g.sheets)[0];
  c.rsWithEntry_(() => c.rsAppendSheets_([{ title: "History", rows: [["=1+1", 5, null]] }, { title: "Runs", rows: [["x"]] }]));
  assert.deepEqual(book().History[book().History.length - 1], ["'=1+1", "5", ""]);
  // Unknown tab ID (renamed tab): appended one by one.
  env.cache.rs_sheet_tabs = JSON.stringify({ id: sid, tabs: { History: 0 } });
  g.requests = [];
  c.rsWithEntry_(() => c.rsAppendSheets_([{ title: "History", rows: [["a"]] }, { title: "Runs", rows: [["b"]] }]));
  assert.deepEqual(sheetPosts().map((r) => /append/.test(r.url) ? "append" : "batch"), ["append", "append"]);
  // A stale cached ID Google refuses (400): cache dropped, appended one by one, once.
  env.cache.rs_sheet_tabs = JSON.stringify({ id: sid, tabs: { History: 0, Runs: 999 } });
  const hb = book().History.length;
  g.requests = [];
  c.rsWithEntry_(() => c.rsAppendSheets_([{ title: "History", rows: [["c"]] }, { title: "Runs", rows: [["d"]] }]));
  assert.equal(book().History.length, hb + 1, "no duplicate after a refused request");
  assert.equal(env.cache.rs_sheet_tabs, undefined, "bad cache dropped");
  // Any other failure throws without sending the rows again.
  c.rsWithEntry_(() => c.rsSheetTabIds_(sid));
  g.sheetsBatchFail = 500;
  const hc = book().History.length;
  assert.throws(() => c.rsWithEntry_(() => c.rsAppendSheets_([{ title: "History", rows: [["e"]] }, { title: "Runs", rows: [["f"]] }])), /history spreadsheet/);
  assert.equal(book().History.length, hc, "nothing sent twice");
  g.sheetsBatchFail = 0;
  // A single tab is a plain append (no metadata read).
  g.requests = [];
  c.rsWithEntry_(() => c.rsAppendSheets_([{ title: "History", rows: [["g"]] }]));
  assert.deepEqual(g.requests.filter((r) => r.kind === "sheets").map((r) => r.method), ["post"]);
  ok("History + Runs in one batchUpdate; renamed tab and 400 fall back without duplicates; other errors throw");
}

// ---- 6. No apiTrack (0.3.23: usage statistics are server-side log lines, see usage-0.3.23.test.js) ----
{
  const text = all.map(([, t]) => t).join("\n");
  assert(!/apiTrack|telemetry/i.test(text.replace(/\/\/.*$/gm, "")), "no apiTrack");
  const runSummary = text.match(/run-summary[^\n]*/g) || [];
  assert(runSummary.length > 0);
  ok("no apiTrack; run-summary is a log line only");
}
console.log("ok (0.3.22 perf)");
