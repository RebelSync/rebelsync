// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Trigger install, dedupe, and error surfacing. No Google calls.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

function harness(opts) {
  const options = opts || {};
  const props = Object.assign({}, options.props || {});
  const triggers = (options.triggers || []).slice();
  const errors = [];
  const logs = [];
  let seq = triggers.reduce(function (max, trigger) { return Math.max(max, Number(String(trigger.id).replace(/\D/g, "")) || 0); }, 0);
  let failCreate = !!options.failCreate;
  const c = vm.createContext({
    console: { log: function () {}, error: function (message) { errors.push(String(message)); } },
    JSON: JSON,
    Object: Object,
    Math: Math,
    Date: Date,
    String: String,
    Number: Number,
    Error: Error,
    Array: Array,
    Logger: { log: function (line) { logs.push(String(line)); } },
  });
  ["Config.js", "Usage.js", "Normalize.js", "Auth.js", "Engine.js", "Web.js"].forEach(function (file) {
    vm.runInContext(fs.readFileSync(__dirname + "/../src/" + file, "utf8"), c, { filename: file });
  });
  function make(name, kind) {
    seq++;
    const trigger = {
      id: "t" + seq,
      spec: { name: name, kind: kind || "", every: 0 },
      getHandlerFunction: function () { return trigger.spec.name; },
      getUniqueId: function () { return trigger.id; },
    };
    triggers.push(trigger);
    return trigger;
  }
  c.ScriptApp = {
    getProjectTriggers: function () { return triggers.slice(); },
    deleteTrigger: function (trigger) {
      const index = triggers.indexOf(trigger);
      if (index >= 0) triggers.splice(index, 1);
    },
    newTrigger: function (name) {
      return { timeBased: function () {
        const spec = { name: name, kind: "", every: 0, at: 0 };
        const builder = {
          everyMinutes: function (n) { spec.kind = "minutes"; spec.every = n; return builder; },
          everyHours: function (n) { spec.kind = "hours"; spec.every = n; return builder; },
          everyDays: function (n) { spec.kind = "days"; spec.every = n; return builder; },
          at: function (d) { spec.kind = "at"; spec.at = d.getTime(); return builder; },
          after: function (ms) { spec.kind = "after"; spec.every = ms; return builder; },
          create: function () {
            if (failCreate) throw new Error("clock refused");
            const trigger = make(spec.name, spec.kind);
            trigger.spec.every = spec.every;
            return trigger;
          },
        };
        builder.spec = spec;
        return builder;
      } };
    },
  };
  c.rsUserProps_ = function () {
    return {
      getProperty: function (key) { return props[key] == null ? null : props[key]; },
      setProperty: function (key, value) { props[key] = String(value); },
      deleteProperty: function (key) { delete props[key]; },
    };
  };
  c.rsCalendarBusy_ = function () { return false; };
  c.triggers = triggers;
  c.errors = errors;
  c.logs = logs;
  c.props = props;
  c.fail = function (on) { failCreate = !!on; };
  c.make = make;
  return c;
}

function approved() {
  return { approvedAt: "2026-11-08T00:00:00Z", job: { phase: "ready", lastError: "" }, calendar: {} };
}

let h = harness();
let first = h.rsEnsurePollTrigger_(approved());
assert.equal(first.ok, true);
assert.equal(first.installed, true);
assert.equal(first.error, "");
assert.equal(h.triggers.length, 1);
assert.equal(h.triggers[0].getHandlerFunction(), "rsPollTrigger");
assert.equal(h.triggers[0].spec.kind, "hours");
assert.equal(h.triggers[0].spec.every, 1);
assert.equal(h.props.rs_trigger_interval, "hours:1");
let second = h.rsEnsurePollTrigger_(approved());
assert.equal(second.installed, true);
assert.equal(h.triggers.length, 1, "a second ensure must not add another poll trigger");

h = harness();
h.props.rs_trigger_interval = "hours:1";
h.make("rsPollTrigger", "hours");
h.make("rsPollTrigger", "hours");
let deduped = h.rsEnsurePollTrigger_(approved());
assert.equal(deduped.installed, true);
assert.equal(h.triggers.length, 1);
assert.equal(h.triggers.filter(function (trigger) { return trigger.getHandlerFunction() === "rsPollTrigger"; }).length, 1);

h = harness();
h.props.rs_settings = JSON.stringify({ intervalMinutes: 5, syncContacts: true, syncCalendar: false, usageStats: false });
h.props.rs_trigger_interval = "minutes:5";
h.make("rsPollTrigger", "minutes");
h.triggers[0].spec.every = 5;
let five = h.rsEnsurePollTrigger_(approved());
assert.equal(five.installed, true);
assert.equal(h.triggers.length, 1);
assert.equal(h.triggers[0].spec.kind, "hours");
assert.equal(h.triggers[0].spec.every, 1);
assert.equal(h.props.rs_trigger_interval, "hours:1");
assert.equal(JSON.parse(h.props.rs_settings).intervalMinutes, 60, "saved 5 is rewritten as 60");
assert.equal(JSON.parse(h.props.rs_settings).syncContacts, true, "other saved fields are kept");
assert.equal(JSON.parse(h.props.rs_settings).usageStats, false);

h = harness();
h.props.rs_settings = JSON.stringify({ intervalMinutes: 15, region: "US" });
assert.equal(h.rsLoadSettings_().intervalMinutes, 60);
assert.equal(JSON.parse(h.props.rs_settings).intervalMinutes, 60, "any interval under 60 except 0 is rewritten");
h.props.rs_settings = JSON.stringify({ intervalMinutes: 0, region: "US" });
assert.equal(h.rsLoadSettings_().intervalMinutes, 0, "click-only is left as 0");
assert.equal(JSON.parse(h.props.rs_settings).intervalMinutes, 0);
assert.equal(h.rsNormalizeInterval_(5), 60);
assert.equal(h.rsSaveSettings_({ intervalMinutes: 5 }).intervalMinutes, 60, "saving 5 is accepted as hourly");
assert.equal(JSON.parse(h.props.rs_settings).intervalMinutes, 60);
assert.equal(h.rsUsageInterval_(5), "5", "leftover usage data still labels 5");
assert.equal(h.rsUsageInterval_(60), "60");

h = harness();
h.make("rsPollTrigger", "hours");
let early = h.rsEnsurePollTrigger_({ approvedAt: "", job: { phase: "idle" } });
assert.equal(early.installed, false);
assert.equal(h.triggers.length, 0);
assert.equal(h.props.rs_trigger_interval, "none");

h = harness();
h.props.rs_settings = JSON.stringify({ intervalMinutes: 0 });
h.make("rsPollTrigger", "hours");
let off = h.rsEnsurePollTrigger_(approved());
assert.equal(off.installed, false);
assert.equal(h.triggers.length, 0);

h = harness({ failCreate: true });
let failed = h.rsEnsurePollTrigger_(approved());
assert.equal(failed.ok, false);
assert.equal(failed.installed, false);
assert.match(failed.error, /clock refused/);
assert.match(failed.error, /Open this page again to retry/);
assert.equal(failed.error.indexOf("Share the script"), -1);
assert.ok(h.errors.some(function (line) { return line.indexOf("[rebelsync-trigger] clock refused") === 0; }));
assert.ok(h.logs.some(function (line) { return line.indexOf("trigger-ensure-failed") >= 0 && line.indexOf("clock refused") >= 0; }));

h = harness({ failCreate: true });
h.props.rs_trigger_interval = "minutes:5";
let kept = h.make("rsPollTrigger", "minutes");
let failedReplace = h.rsEnsurePollTrigger_(approved());
assert.equal(failedReplace.ok, false);
assert.ok(h.triggers.indexOf(kept) >= 0, "a failed create must not delete the trigger already installed");

h = harness();
h.make("rsResumeTrigger", "after");
h.make("rsResumeTrigger", "after");
let armed = h.rsEnsureResumeTrigger_(60000);
assert.equal(armed.ok, true);
assert.equal(armed.error, "");
assert.equal(h.triggers.filter(function (trigger) { return trigger.getHandlerFunction() === "rsResumeTrigger"; }).length, 1);
assert.equal(h.triggers[0].spec.kind, "after");

h = harness({ failCreate: true });
let resumeFailed = h.rsEnsureResumeTrigger_(60000);
assert.equal(resumeFailed.ok, false);
assert.match(resumeFailed.error, /follow-up timer/);
assert.match(h.props.rs_resume_error, /clock refused/);
assert.ok(h.errors.some(function (line) { return line.indexOf("[rebelsync-trigger]") === 0; }));

h = harness();
let noted = h.rsNotePollRun_();
assert.equal(h.props.rs_last_poll_at, noted);
h.rsRunLocked_ = function () {};
h.rsRecheckReconnect_ = function () {};
h.LockService = { getUserLock: function () { return { tryLock: function () { return true; }, releaseLock: function () {} }; } };
h.props.rs_last_poll_at = "";
h.rsEnter_("poll", 1000, 1);
assert.ok(h.props.rs_last_poll_at);

let view = h.rsEnsureAutoSync_(approved());
assert.equal(view.on, true);
assert.equal(view.installed, true);
assert.equal(view.lastRun, h.props.rs_last_poll_at);
assert.equal(view.nextRun, new Date(Date.parse(view.lastRun) + 60 * 60 * 1000).toISOString());

h = harness({ failCreate: true });
h.rsCalendarBusy_ = function () { return false; };
let state = approved();
h.rsTouchTriggers_(state);
assert.match(state.job.lastError, /clock refused/);
assert.match(state.job.lastError, /Open this page again to retry/);
assert.equal(state.job.lastError.indexOf("Share the script"), -1);
assert.equal(state.autoSyncError, state.job.lastError);

h = harness();
h.rsLoadState_ = function () {
  return { approvedAt: "2026-11-08T00:00:00Z", job: { phase: "ready", lastError: "", counts: {} }, calendar: { job: {} } };
};
h.rsCalendarBusy_ = function () { return false; };
h.props.rs_last_poll_at = "2026-11-08T05:33:00.000Z";
h.props.rs_trigger_interval = "hours:1";
h.props.rs_heartbeat = "2026-11-08T05:33:05.000Z";
let ensured = 0;
let ran = 0;
h.rsEnsureAutoSync_ = function () { ensured++; };
h.rsEnsurePollTrigger_ = function () { ensured++; };
h.rsRunLocked_ = function () { ran++; };
h.rsHealIfStuck_ = function () { ran++; };
let snap = h.rsSyncStatusPayload_();
assert.equal(ensured, 0);
assert.equal(ran, 0);
assert.equal(snap.autoSync.on, true);
assert.equal(snap.autoSync.lastRun, "2026-11-08T05:33:00.000Z");
// 0.3.15: nextRun steps past now by whole hours from the last run.
(function () {
  const hour = 60 * 60 * 1000;
  const next = Date.parse(snap.autoSync.nextRun);
  const base = Date.parse("2026-11-08T05:33:00.000Z");
  assert.equal((next - base) % hour, 0);
  assert.equal(next > Date.now() - 5000, true);
  assert.equal(next - hour <= Date.now(), true);
})();
assert.equal(snap.lastSync, "2026-11-08T05:33:05.000Z");
assert.equal(snap.progress.status, "idle");
assert.equal(snap.progress.message, "");
h.rsLoadState_ = function () {
  return { approvedAt: "x", job: { phase: "delta_fetch", lastError: "", counts: { done: 1, total: 4 } }, calendar: { job: {} } };
};
snap = h.rsSyncStatusPayload_();
assert.equal(snap.progressActive, false);
assert.equal(snap.progress.status, "idle");
assert.equal(snap.progress.message, "");
h.props.rs_progress = JSON.stringify({ updatedAt: new Date().toISOString(), status: "running", message: "Reading contacts." });
snap = h.rsSyncStatusPayload_();
assert.equal(snap.progressActive, true);
assert.equal(snap.progress.status, "running");
assert.equal(snap.progress.message, "Checking for changes.");
assert.equal(ran, 0);
h.props.rs_trigger_interval = "none";
h.rsLoadState_ = function () {
  return { approvedAt: "x", job: { phase: "ready", lastError: "", counts: {} }, calendar: { job: {} } };
};
snap = h.rsSyncStatusPayload_();
assert.equal(snap.autoSync.on, false);

const src = fs.readFileSync(__dirname + "/../src/Engine.js", "utf8");
assert.equal(src.indexOf("Share the script as Viewer"), -1);
assert.ok(/kind === "poll"[\s\S]{0,240}rsNotePollRun_\(/.test(src));
assert.equal(fs.existsSync(__dirname + "/../src/Probe.js"), false);

console.log("ok");
