// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.25: opening the page never starts a sync. Bootstrap still migrates
// settings and keeps the schedule; Sync now and the trigger still run syncs.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");

const SRC = path.join(__dirname, "..", "src");
const html = fs.readFileSync(path.join(SRC, "Ui.html"), "utf8");

assert.doesNotMatch(html, /openedSync/);
assert.doesNotMatch(html, /boot\.shouldSync/);
assert.doesNotMatch(html, /shouldSync/);
assert.doesNotMatch(html, /startSync\("automatic"\)/);
assert.doesNotMatch(html, /and when you open this page/);
assert.match(html, /return "Syncs " \+ intervalPhrase\(interval\) \+ "\." \+ next;/);
assert.match(html, /call\("apiSyncNow", reason\)/);
assert.match(html, /now\.addEventListener\("click", function \(\) \{\s*if \(now\.disabled\) return;\s*startSync\(\);\s*\}\);/);

const applySrc = html.slice(html.indexOf("      function applyBoot("), html.indexOf("      var pollGen = 0;"));
assert.doesNotMatch(applySrc, /apiSyncNow|startSync/);

{
  const ctx = vm.createContext({
    state: { tab: "sync", boot: null, busy: false, syncStarting: false },
    visibleProgressMessage: function () { return ""; },
    showError: function () { ctx.errors = (ctx.errors || 0) + 1; },
    clearError: function () { ctx.cleared = true; },
    settleProgress: function () { ctx.settled = true; },
    render: function () { ctx.renders = (ctx.renders || 0) + 1; },
    watch: function () { ctx.watched = true; },
    armStatusRefresh: function () { ctx.armed = true; },
    startSync: function (reason) { ctx.started = reason === undefined ? "manual" : reason; },
    Object: Object,
    Array: Array,
  });
  vm.runInContext(applySrc, ctx);
  ctx.applyBoot({
    shouldSync: true,
    approved: true,
    phase: "ready",
    progress: { status: "idle" },
    settings: { intervalMinutes: 60 },
  });
  assert.equal(ctx.started, undefined, "applyBoot must not start a sync, even if shouldSync is true");
  assert.equal(ctx.renders, 1);
  assert.equal(ctx.watched, true);
  assert.equal(ctx.armed, true);
  assert.equal(ctx.settled, true);
  assert.equal(ctx.errors, undefined);
  // An already-running job is only watched, not restarted.
  ctx.watched = false;
  ctx.started = undefined;
  ctx.renders = 0;
  ctx.applyBoot({
    shouldSync: true,
    approved: true,
    phase: "delta_fetch",
    progress: { status: "running", message: "Reading contacts." },
    settings: { intervalMinutes: 60 },
  });
  assert.equal(ctx.started, undefined, "opening on a running job must not start a new run");
  assert.equal(ctx.watched, true);
}

function person(i) {
  return { names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }] };
}

{
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  env.g.addPerson("primary", person(0));
  env.g.addPerson("a_B", person(1));
  env.c.rsStartPreview_();
  runUntilSettled(env);
  env.c.rsStartApprove_({});
  runUntilSettled(env);
  for (let i = 0; i < 3; i++) {
    env.c.rsResetCallMemory_();
    env.c.rsPropsFresh_();
    env.c.rsPollTrigger();
  }

  const stale = "2026-11-01T00:00:00.000Z";
  env.props.rs_heartbeat = stale;
  env.props.rs_last_poll_at = stale;
  env.props.rs_poll_checked_at = "0";

  let runs = 0;
  let begins = 0;
  const runLocked = env.c.rsRunLocked_;
  const beginDelta = env.c.rsBeginDelta_;
  env.c.rsRunLocked_ = function () {
    runs++;
    return runLocked.apply(this, arguments);
  };
  env.c.rsBeginDelta_ = function () {
    begins++;
    return beginDelta.apply(this, arguments);
  };

  const before = env.c.rsLoadState_();
  const beforePhase = (before.job && before.job.phase) || "idle";
  const boot = env.c.apiBootstrap();

  assert.equal(boot.build, "0.3.27");
  assert.ok(!Object.prototype.hasOwnProperty.call(boot, "shouldSync"), "bootstrap payload has no shouldSync");
  assert.equal(boot.settings.intervalMinutes, 60);
  assert.equal(!!boot.approved, true);
  assert.equal(env.c.rsPollNeeded_(before), true);
  assert.equal(runs, 0, "apiBootstrap must not call rsRunLocked_");
  assert.equal(begins, 0, "apiBootstrap must not begin a sync");
  const after = env.c.rsLoadState_();
  assert.equal((after.job && after.job.phase) || "idle", beforePhase);
  assert.equal(env.props.rs_heartbeat, stale, "opening the page must not write a new heartbeat");

  // The 5-minute migration and trigger ensure still run on bootstrap.
  env.props.rs_settings = JSON.stringify(Object.assign({}, JSON.parse(env.props.rs_settings || "{}"), { intervalMinutes: 5 }));
  env.props.rs_trigger_interval = "minutes:5";
  env.props.rs_poll_checked_at = "0";
  const migrated = env.c.apiBootstrap();
  assert.equal(migrated.settings.intervalMinutes, 60);
  assert.equal(JSON.parse(env.props.rs_settings).intervalMinutes, 60);
  assert.equal(runs, 0);
  assert.equal(begins, 0);

  // Sync now still starts a run.
  env.c.rsRunLocked_ = runLocked;
  env.c.rsBeginDelta_ = beginDelta;
  env.g.addPerson("primary", person(50));
  env.c.apiSyncNow("manual");
  const started = env.c.rsLoadState_();
  const startedPhase = (started.job && started.job.phase) || "idle";
  assert.ok(startedPhase !== beforePhase || env.props.rs_heartbeat !== stale, "Sync now still starts a sync");
}

console.log("ok");
