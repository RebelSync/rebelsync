// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.11: version markers, schema upgrade and rollback, permanent account ID,
// housekeeping, Runs/History rules, progress without state, step counts.
const assert = require("assert");
const path = require("path");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = path.join(__dirname, "..", "src");

function person(i) {
  return { names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }], phoneNumbers: [{ value: "+1 512 555 " + String(1000 + i) }] };
}
function fresh(n) {
  const env = makeEnv(SRC);
  for (let i = 0; i < n; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env);
  env.c.rsStartApprove_({}); runUntilSettled(env);
  return env;
}
function sync(env) { env.c.rsResetCallMemory_(); env.c.rsRunLocked_(270000, {}); return runUntilSettled(env); }
const events = (env, name) => env.logs.map((l) => { try { return JSON.parse(l); } catch (e) { return {}; } }).filter((e) => e.event === name);
const fileNamed = (env, name) => Object.entries(env.g.drive).filter(([, f]) => f.name === name);
const coreEntry = (env) => fileNamed(env, "rebelsync-state.json")[0];
const core = (env) => JSON.parse(coreEntry(env)[1].content);
// Another writer (an older or newer build) changed the file: 0.3.13's cached
// copy is not used without rs_core_rev (see CHANGES-0.3.13 rollback notes).
const writeCore = (env, obj) => { coreEntry(env)[1].content = JSON.stringify(obj); delete env.props.rs_core_rev; };

// ---- 1. Version markers ----
{
  const env = fresh(6);
  const { c } = env;
  const st = core(env);
  assert.equal(st.schemaVersion, 3);
  assert.equal(st.compat, 3);
  const base = JSON.parse(env.g.drive[st.linkStore.baseId].content);
  const log = JSON.parse(env.g.drive[st.linkStore.logId].content);
  assert.equal(base.enc, 1); assert.equal(base.compat, 1);
  assert.equal(log.enc, 1); assert.equal(log.compat, 1);
  // A newer build's file that says it is still compatible: read, written
  // back with unknown fields kept.
  writeCore(env, Object.assign(core(env), { schemaVersion: 4, compat: 3, futureField: { a: 1 } }));
  const s1 = c.rsLoadState_();
  s1.job.lastError = "x"; c.rsSaveState_(s1);
  assert.deepEqual(core(env).futureField, { a: 1 }, "unknown core field kept");
  // Unknown fields in the links log are kept across a log write.
  const lg = JSON.parse(env.g.drive[st.linkStore.logId].content); lg.futureLog = 7; env.g.drive[st.linkStore.logId].content = JSON.stringify(lg);
  const s2 = c.rsLoadState_(); const id = Object.keys(s2.links)[0]; s2.links[id].touched = 1; c.rsSaveState_(s2);
  assert.equal(JSON.parse(env.g.drive[core(env).linkStore.logId].content).futureLog, 7, "unknown log field kept");
  // A file this build cannot handle is refused, before anything is written.
  writeCore(env, Object.assign(core(env), { schemaVersion: 5, compat: 4 }));
  assert.throws(() => c.rsLoadState_(), /newer version/);
  writeCore(env, Object.assign(core(env), { schemaVersion: 3, compat: 3 }));
  const lg2 = JSON.parse(env.g.drive[core(env).linkStore.logId].content); lg2.compat = 2; env.g.drive[core(env).linkStore.logId].content = JSON.stringify(lg2);
  assert.throws(() => c.rsLoadState_().links, /newer version/);
  // A version without compat that this build does not know is refused too.
  lg2.compat = 1; env.g.drive[core(env).linkStore.logId].content = JSON.stringify(lg2);
  writeCore(env, Object.assign(core(env), { schemaVersion: 9, compat: undefined }));
  assert.throws(() => c.rsLoadState_(), /newer version/);
}

// ---- 2. Schema 2 core upgrades to 3; the rollback helper writes 2 ----
{
  const env = fresh(4);
  const { c } = env;
  const st = core(env); st.schemaVersion = 2; delete st.compat;
  writeCore(env, st);
  const s3 = c.rsLoadState_(); c.rsSaveState_(s3);
  assert.equal(core(env).schemaVersion, 3);
  c.rsDowngradeState_();
  assert.equal(core(env).schemaVersion, 2); assert(!("compat" in core(env)));
}

// ---- 3. Permanent Google account ID ----
// 0.3.18 made the Google ID the account identity: renamed accounts, reused
// addresses, the migration and connect duplicates are in identity-0.3.18.test.js.

// ---- 4. Housekeeping ----
{
  const env = fresh(5);
  const { c, g } = env;
  sync(env);
  const old = new Date(Date.now() - 3 * 864e5).toISOString();
  const older = new Date(Date.now() - 31 * 864e5).toISOString();
  const mk = (name, created) => { const id = "h" + name; g.drive[id] = { name, content: "{}", createdTime: created }; return id; };
  const tempOld = mk("delta-r-primary-0.json", old);
  const tempNew = mk("ops-r2.json", new Date().toISOString());
  const calTemp = mk("cal-ops-r3.json", old);
  const deleted = mk("deleted-u1.json", older);
  const backupsOld = Object.entries(g.drive).filter(([, f]) => /^backup-/.test(f.name)).map(([id]) => id);
  backupsOld.forEach((id) => { g.drive[id].createdTime = older; });
  const referenced = mk("links-r9.json", old);
  const s = c.rsLoadState_(); s.lastAuditAt = ""; s.job.keepMe = referenced; c.rsSaveState_(s);
  g.addPerson("primary", person(90));
  env.logs.length = 0;
  sync(env);
  assert.equal(events(env, "housekeeping").length, 1);
  assert(!g.drive[tempOld], "old temp files deleted");
  assert(g.drive[calTemp], "0.3.22: leftover calendar temp files are left alone");
  assert(g.drive[tempNew], "recent temp file kept");
  assert(g.drive[deleted], "restore copies never touched");
  assert(g.drive[referenced] || !c.rsLoadState_().job.keepMe, "file the state points at kept");
  assert(backupsOld.length > 0 && backupsOld.every((id) => !g.drive[id]), "30-day-old backups deleted");
  const hist = Object.values(g.sheets).map((b) => b.History || []).flat();
  assert(hist.some((r) => r[3] === "housekeeping" && /first-sync backup file/.test(r[9])), "History note for the backups");
  // Once a day only.
  env.logs.length = 0; sync(env);
  assert.equal(events(env, "housekeeping").length, 0);
}

// ---- 5. Runs rows, step counts, progress ----
{
  const env = fresh(8);
  const { c, g } = env;
  sync(env); sync(env); // echo + audit
  const book = () => Object.values(g.sheets).find((b) => b.Runs);
  const runsBefore = book().Runs.length;
  // Empty sync, as the page runs it.
  let loads = 0, triggerLists = 0, progressWrites = 0;
  const stateId = coreEntry(env)[0];
  const origList = env.c.ScriptApp.getProjectTriggers;
  env.c.ScriptApp.getProjectTriggers = () => { triggerLists++; return origList(); };
  const props = env.c.PropertiesService.getUserProperties();
  const origSet = props.setProperty;
  g.requests = []; env.logs.length = 0;
  const boot = c.apiSyncNow("manual");
  const reqs = g.requests;
  loads = reqs.filter((r) => r.kind === "drive" && r.method === "get" && r.name === stateId).length;
  const saves = reqs.filter((r) => r.kind === "drive" && r.method === "patch" && r.name === stateId).length;
  const reads = reqs.filter((r) => r.kind === "people").length;
  const sheets = reqs.filter((r) => r.kind === "sheets").length;
  const driveOther = reqs.filter((r) => r.kind === "drive" && r.name !== stateId).length;
  console.log("empty sync:", JSON.stringify({ requests: reqs.length, loads, saves, peopleReads: reads, sheets, driveOther, triggerLists }));
  // 0.3.13: warm cache: no download, and nothing changed, so no save.
  assert.equal(loads, 0, "no state download (cache)");
  assert.equal(saves, 0, "no state save (nothing changed)");
  assert.equal(reads, 2, "one delta read per account");
  assert.equal(sheets, 0, "no sheet calls");
  assert.equal(driveOther, 0, "no other Drive calls");
  assert(triggerLists <= 1, "trigger list at most once");
  assert.equal(book().Runs.length, runsBefore, "no Runs row for an empty run");
  assert.equal(boot.build, c.RS_BUILD);
  // 0.3.13: cold cache (evicted): one download, still no save.
  Object.keys(env.cache).filter((k) => /^rs_core_/.test(k)).forEach((k) => delete env.cache[k]);
  g.requests = [];
  c.apiSyncNow("manual");
  const cold = g.requests.filter((r) => r.kind === "drive");
  console.log("empty sync, cold cache:", JSON.stringify({ drive: cold.length, downloads: cold.filter((r) => r.method === "get").length }));
  assert.equal(cold.length, 1, "cold cache: one Drive call");
  assert.equal(cold[0].method, "get");
  assert.equal(cold[0].name, stateId);
  // ...and the download refilled the cache.
  g.requests = [];
  c.apiSyncNow("manual");
  assert.equal(g.requests.filter((r) => r.kind === "drive").length, 0, "refilled cache");
  // Progress poll: no state read, same shape as before.
  g.requests = [];
  const p = c.apiProgress();
  assert.equal(g.requests.length, 0, "progress poll reads no file");
  const shape = Object.keys(c.rsClientProgress_(c.rsLoadState_())).concat(["previewReady", "needsDeleteConfirm"]).sort();
  assert.deepEqual(Object.keys(p).sort(), shape, "apiProgress keeps its fields");
  // One-contact sync.
  g.addPerson("primary", person(70));
  g.requests = [];
  c.apiSyncNow("manual");
  const r2 = g.requests;
  const saves2 = r2.filter((r) => r.kind === "drive" && r.method === "patch" && r.name === stateId).length;
  const logSaves = r2.filter((r) => r.kind === "drive" && r.method === "patch" && (g.drive[r.name] || {}).name === "rebelsync-links-log.json").length;
  const creates = r2.filter((r) => r.kind === "drive" && r.method === "post").length;
  const sheets2 = r2.filter((r) => r.kind === "sheets");
  console.log("one-contact sync:", JSON.stringify({ requests: r2.length, coreSaves: saves2, logSaves, driveCreates: creates, sheets: sheets2.length, people: r2.filter((r) => r.kind === "people").length }));
  assert.equal(saves2, 2, "pre-create save + final save");
  assert.equal(logSaves, 1, "one links log save");
  assert.equal(creates, 0, "no working files");
  assert.equal(sheets2.filter((r) => r.method === "get" && /\/values\//.test(r.url)).length, 0, "no sheet reads (no Runs lookup, no existence check)");
  assert(sheets2.filter((r) => r.method === "get").length <= 1, "at most one tab-ID read (then cached for 6 hours)");
  // 0.3.22: History and Runs rows go out in one batchUpdate.
  assert.equal(sheets2.filter((r) => r.method === "post").length, 1, "one combined History + Runs write");
  assert(/:batchUpdate$/.test(sheets2.filter((r) => r.method === "post")[0].url));
  assert.equal(book().Runs.length, runsBefore + 1, "one Runs row for a run that changed something");
  // Resume trigger: armed once, kept while ahead.
  const armed = () => env.triggers.filter((t) => t.getHandlerFunction() === "rsResumeTrigger").length;
  c.rsResetCallMemory_();
  c.rsEnsureResumeTrigger_(); const id1 = JSON.parse(env.props.rs_resume_armed).id;
  c.rsResetCallMemory_();
  c.rsEnsureResumeTrigger_();
  assert.equal(JSON.parse(env.props.rs_resume_armed).id, id1, "not re-armed while ahead");
  assert.equal(armed(), 1);
}

// ---- 0.3.13a: missing rs_core_rev must warm the cache on download ----
// Live 0.3.13 left rs_core_rev unset whenever no save ran (upgrade + only
// no-change syncs / UI loads). The download path only refilled when a rev
// was already on record, so every later no-change sync paid 200 Drive units.
{
  const env = fresh(4);
  const { c, g } = env;
  sync(env); sync(env); // settle echo; a save has set a rev
  // Simulate the live bug: rev never recorded (or cleared), cache empty.
  delete env.props.rs_core_rev;
  Object.keys(env.cache).filter((k) => /^rs_core_/.test(k)).forEach((k) => delete env.cache[k]);
  g.requests = [];
  c.apiSyncNow("manual");
  const first = g.requests.filter((r) => r.kind === "drive");
  console.log("no-change, missing rev (1st):", JSON.stringify({ drive: first.length, methods: first.map((r) => r.method), rev: !!env.props.rs_core_rev }));
  assert.equal(first.length, 1, "first no-change with missing rev: one Drive download");
  assert.equal(first[0].method, "get");
  assert(env.props.rs_core_rev, "download mints rs_core_rev");
  assert(Object.keys(env.cache).some((k) => k.indexOf("rs_core_") === 0 && env.cache[k]), "download puts core in cache");
  g.requests = [];
  c.apiSyncNow("manual");
  const second = g.requests.filter((r) => r.kind === "drive");
  console.log("no-change, missing rev (2nd):", JSON.stringify({ drive: second.length }));
  assert.equal(second.length, 0, "second no-change: 0 Drive calls (cache warmed on miss)");
}

console.log("ok (0.3.11 data)");
