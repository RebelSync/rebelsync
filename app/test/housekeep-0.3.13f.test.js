// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.13f: housekeeping deletes leftover files in Drive batches, with a
// per-run cap and a time guard, so a backlog cannot exceed the slice.
// Run: node test/housekeep-0.3.13f.test.js
const assert = require("assert");
const path = require("path");
const { makeEnv } = require("./lib/fake-google.js");
const SRC = process.env.RS_SRC || path.join(__dirname, "..", "src");

function events(env, name) {
  return env.logs.map((l) => { try { return JSON.parse(l); } catch (e) { return {}; } }).filter((e) => e.event === name);
}
function lastHousekeeping(env) {
  const ev = events(env, "housekeeping");
  assert.equal(ev.length, 1, "one housekeeping log line");
  return ev[0];
}
function isoAgo(ms) { return new Date(Date.now() - ms).toISOString(); }
function seed(env, id, name, createdTime) {
  env.g.drive[id] = { name, content: "{}", createdTime };
  return id;
}
function leftoverTemps(env) {
  return Object.entries(env.g.drive).filter(([, f]) => /^(delta|ops|links|deletes|trash-ops|cal-[a-z]+|preview)-/.test(f.name)).map(([id]) => id);
}
function driveBatches(env) {
  return env.g.requests.filter((r) => r.kind === "drive" && r.batch && /\/batch\/drive/.test(r.url));
}
function driveSingleDeletes(env) {
  return env.g.requests.filter((r) => r.kind === "drive" && r.method === "delete");
}

// (a) A backlog of 400 eligible temp files deletes only the cap in one run,
// in a handful of batch calls (not one request per file). The next run
// continues oldest-first until none are left.
{
  const env = makeEnv(SRC);
  const { c, g } = env;
  const cap = c.RS_HOUSEKEEP_MAX_DELETES;
  const batch = c.RS_DRIVE_BATCH_SIZE;
  assert.equal(cap, 200, "per-run delete cap");
  assert.equal(batch, 50, "Drive batch size");
  const old = Date.now() - 3 * 864e5;
  const ids = [];
  for (let i = 0; i < 400; i++) {
    // Lower index is older, so the first run must take 0..199.
    ids.push(seed(env, "tmp" + i, "delta-backlog-" + i + ".json", new Date(old + i * 1000).toISOString()));
  }
  env.logs.length = 0;
  g.requests = [];
  c.rsHousekeep_({ job: {} });
  const first = lastHousekeeping(env);
  assert.equal(first.temp, cap, "first run deletes the cap");
  assert.equal(first.backups, 0);
  assert.equal(first.more, 400 - cap, "remaining eligible files reported");
  assert.equal(typeof first.files, "number");
  assert(first.files >= 400, "files is the listed count");
  const firstBatches = driveBatches(env).length;
  assert.equal(firstBatches, cap / batch, "200 files in 4 batch calls");
  assert(firstBatches <= 8, "a handful of round trips, not one per file");
  assert.equal(driveSingleDeletes(env).length, 0, "no per-file DELETE calls");
  for (let i = 0; i < cap; i++) assert(!env.g.drive[ids[i]], "oldest file " + i + " deleted first");
  for (let i = cap; i < 400; i++) assert(env.g.drive[ids[i]], "newer backlog file " + i + " left for later");
  env.logs.length = 0;
  g.requests = [];
  c.rsHousekeep_({ job: {} });
  const second = lastHousekeeping(env);
  assert.equal(second.temp, cap, "second run deletes the next cap");
  assert.equal(second.more, 0);
  assert.equal(driveBatches(env).length, cap / batch, "second run is also 4 batch calls");
  assert.equal(driveSingleDeletes(env).length, 0);
  for (let i = cap; i < 400; i++) assert(!env.g.drive[ids[i]], "next-oldest file " + i + " deleted on the second run");
  assert.equal(leftoverTemps(env).length, 0, "backlog drains across runs");
  console.log("backlog cap and drain: ok (" + (firstBatches + cap / batch) + " batch calls for 400 files)");
}

// (b) The time guard stops after the current batch once the clock passes the limit.
{
  const env = makeEnv(SRC);
  const { c } = env;
  const old = isoAgo(3 * 864e5);
  const n = c.RS_DRIVE_BATCH_SIZE + 10;
  for (let i = 0; i < n; i++) seed(env, "clock" + i, "ops-clock-" + i + ".json", old);
  const origNow = Date.now;
  const origBatch = c.rsDeleteDriveFileBatch_;
  let t = origNow();
  Date.now = () => t;
  c.rsDeleteDriveFileBatch_ = function (ids) {
    const out = origBatch.call(c, ids);
    t += c.RS_HOUSEKEEP_BUDGET_MS + 1; // next batch is skipped
    return out;
  };
  try {
    env.logs.length = 0;
    c.rsHousekeep_({ job: {} });
  } finally {
    Date.now = origNow;
    c.rsDeleteDriveFileBatch_ = origBatch;
  }
  const ev = lastHousekeeping(env);
  assert.equal(ev.temp, c.RS_DRIVE_BATCH_SIZE, "only the batch already started before the clock passed the limit");
  assert.equal(ev.backups, 0);
  assert.equal(ev.more, 10, "the rest stay eligible");
  assert.equal(leftoverTemps(env).length, 10);
  console.log("time guard: ok");
}

// (c) Files in use, non-matching names, and deleted-* restore copies are kept.
{
  const env = makeEnv(SRC);
  const { c } = env;
  const old = isoAgo(3 * 864e5);
  const older = isoAgo(31 * 864e5);
  const used = seed(env, "used1", "links-inuse.json", old);
  const other = seed(env, "other1", "rebelsync-state.json", older);
  const notes = seed(env, "notes1", "notes-old.json", older);
  const restore = seed(env, "del1", "deleted-u1.json", older);
  const stale = seed(env, "stale1", "preview-old.json", old);
  env.logs.length = 0;
  c.rsHousekeep_({ job: { keepMe: used } });
  const ev = lastHousekeeping(env);
  assert.equal(ev.temp, 1);
  assert.equal(ev.backups, 0);
  assert.equal(ev.more, 0);
  assert(!env.g.drive[stale], "unreferenced old temp deleted");
  assert(env.g.drive[used], "file referenced by state kept");
  assert(env.g.drive[other], "non-matching name kept");
  assert(env.g.drive[notes], "non-matching name kept");
  assert(env.g.drive[restore], "deleted-* restore copy never touched");
  console.log("in-use, names, restore copies: ok");
}

// (d) Backups are still removed after 30 days, with a History note.
{
  const env = makeEnv(SRC);
  const { c, g } = env;
  const older = isoAgo(31 * 864e5);
  const recent = isoAgo(29 * 864e5);
  const oldBackup = seed(env, "bak-old", "backup-primary.json", older);
  const newBackup = seed(env, "bak-new", "backup-primary-recent.json", recent);
  const oldTemp = seed(env, "tmp-old", "delta-old.json", isoAgo(3 * 864e5));
  env.logs.length = 0;
  c.rsHousekeep_({ job: { runId: "r1" } });
  c.rsFlushHistory_();
  const ev = lastHousekeeping(env);
  assert.equal(ev.temp, 1);
  assert.equal(ev.backups, 1);
  assert.equal(ev.more, 0);
  assert(!g.drive[oldBackup], "backup older than 30 days deleted");
  assert(g.drive[newBackup], "backup newer than 30 days kept");
  assert(!g.drive[oldTemp], "old temp still deleted in the same run");
  const hist = Object.values(g.sheets).map((b) => b.History || []).flat();
  assert(hist.some((r) => r[3] === "housekeeping" && /first-sync backup file/.test(r[9]) && /Deleted 1 /.test(r[9])), "History note for the backup");
  console.log("30-day backups: ok");
}

// 404 counts as already deleted; any other failure is left for the next run.
{
  const env = makeEnv(SRC);
  const { c, g } = env;
  const old = isoAgo(3 * 864e5);
  seed(env, "gone1", "delta-gone.json", old);
  seed(env, "fail1", "ops-fail.json", old);
  seed(env, "ok1", "preview-ok.json", old);
  g.driveFail = (id) => (id === "gone1" ? 404 : id === "fail1" ? 500 : 0);
  env.logs.length = 0;
  c.rsHousekeep_({ job: {} });
  const ev = lastHousekeeping(env);
  assert.equal(ev.temp, 2, "404 and 204 count as deleted");
  assert.equal(ev.more, 1, "500 is left for the next run");
  assert(!g.drive.gone1 && !g.drive.ok1);
  assert(g.drive.fail1, "failed delete remains");
  assert.equal(events(env, "housekeeping-failed").length, 0, "a failed item never fails the run");
  g.driveFail = null;
  env.logs.length = 0;
  c.rsHousekeep_({ job: {} });
  assert.equal(lastHousekeeping(env).temp, 1);
  assert.equal(lastHousekeeping(env).more, 0);
  assert(!g.drive.fail1, "next run deletes the leftover");
  console.log("404 vs other failure: ok");
}

console.log("ok (0.3.13f housekeeping bounds)");
