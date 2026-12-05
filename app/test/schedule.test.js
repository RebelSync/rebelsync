// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var context = vm.createContext({
  console: console,
  JSON: JSON,
  Math: Math,
  Object: Object,
  Array: Array,
  String: String,
  Number: Number,
  Date: Date,
});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/Config.js"), "utf8"), context, { filename: "Config.js" });

var failed = 0;
function check(name, cond) {
  if (!cond) {
    failed++;
    console.error("FAIL " + name);
  }
}
function eq(name, actual, expected) {
  var ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failed++;
    console.error("FAIL " + name);
    console.error("  actual   " + JSON.stringify(actual));
    console.error("  expected " + JSON.stringify(expected));
  }
}

var plan = context.rsPollTriggerPlan_;
var choices = context.rsIntervalChoices_();

eq("four choices from most to least frequent", choices.map(function (choice) { return choice.label; }), [
  "1 hour (recommended)",
  "1 day",
  "1 week",
  "Only when I click Sync now",
]);
eq("choice values", choices.map(function (choice) { return choice.value; }), [60, 1440, 10020, 0]);
eq("5 minutes is not a choice", choices.some(function (choice) { return choice.value === 5; }), false);
eq("a saved trigger signature counts as installed", context.rsTriggerSignatureInstalled_("hours:1"), true);
eq("a missing trigger signature is not installed", context.rsTriggerSignatureInstalled_("none") || context.rsTriggerSignatureInstalled_(""), false);
eq("an unset interval is hourly", context.rsNormalizeInterval_(undefined), 60);
eq("an unknown interval is hourly", context.rsNormalizeInterval_(10), 60);

eq("a leftover 5-minute setting installs an hourly trigger", plan("", false, 5), {
  action: "install",
  schedule: { kind: "hours", every: 1 },
  signature: "hours:1",
});
eq("a leftover 5-minute trigger is replaced with hourly", plan("minutes:5", true, 5), {
  action: "install",
  schedule: { kind: "hours", every: 1 },
  signature: "hours:1",
});
eq("1 hour installs an hourly trigger", plan("minutes:5", true, 60), {
  action: "install",
  schedule: { kind: "hours", every: 1 },
  signature: "hours:1",
});
eq("1 day installs a daily trigger", plan("", false, 1440), {
  action: "install",
  schedule: { kind: "days", every: 1 },
  signature: "days:1",
});
var weekAt = Date.parse("2026-06-01T00:00:00Z");
var week = plan("", false, 10020, weekAt);
eq("1 week arms a one-shot just under 7 days", week.action, "install");
eq("1 week waits 6 days and 23 hours", week.schedule, { kind: "at", every: 10020 });
eq("1 week fires before a 7-day token expiry", week.at - weekAt, 10020 * 60 * 1000);
eq("1 week keeps a future one-shot", plan("at:" + (weekAt + 10020 * 60 * 1000), true, 10020, weekAt).action, "keep");
eq("a leftover 5 or other sub-hour interval becomes hourly", [5, 10, 15, 30].map(function (value) { return context.rsNormalizeInterval_(value); }), [60, 60, 60, 60]);
eq("saved 60, 1440, 10020, and 0 stay put", [60, 1440, 10020, 0].map(function (value) { return context.rsNormalizeInterval_(value); }), [60, 1440, 10020, 0]);
eq("a full re-read drops the token", context.rsFullReread_("delta_fetch", true, "tok"), { full: true, token: "" });
eq("a missing token is a full re-read", context.rsFullReread_("delta_fetch", false, ""), { full: true, token: "" });
eq("a live token stays incremental", context.rsFullReread_("delta_fetch", false, "tok"), { full: false, token: "tok" });
eq("a delta missing a token is labeled full re-read", context.rsDeltaReadMode_(true), "full re-read");
eq("a delta with tokens stays incremental", context.rsDeltaReadMode_(false), "incremental");
check("a full re-read commits its new sync token", context.rsCommitsSyncToken_("full re-read") && context.rsCommitsSyncToken_("incremental"));
check("a first sync does not commit the pre-write token", context.rsCommitsSyncToken_("first") === false);
check("contact reads never ask for Other contacts", context.rsConnectionsUrl_("", "tok").indexOf("READ_SOURCE_TYPE_OTHER") < 0 && context.rsConnectionsUrl_("", "").indexOf("READ_SOURCE_TYPE_CONTACT") > 0);
eq("a log line redacts an email and a raw token", context.rsRedactText_("nope ada@example.com ya29.abc"), "nope [email] [token]");

eq("click-only removes a periodic trigger", plan("minutes:5", true, 0), {
  action: "remove",
  schedule: { kind: "none", every: 0 },
  signature: "none",
});
eq("click-only stays without a trigger", plan("none", false, 0).action, "keep");

[10, 15, 30, 99, "weekly"].forEach(function (stale) {
  var decided = plan("minutes:" + stale, true, stale);
  eq("stale " + stale + " becomes hourly", decided, {
    action: "install",
    schedule: { kind: "hours", every: 1 },
    signature: "hours:1",
  });
});
var statusAt = Date.parse("2026-11-08T03:34:52.000Z");
eq("auto-sync status reports the last run and the next hour", context.rsAutoSyncStatus_({
  installed: true,
  intervalMinutes: 60,
  lastRun: "2026-11-08T03:34:52.000Z",
  nowMs: statusAt,
}), {
  on: true,
  intervalMinutes: 60,
  lastRun: "2026-11-08T03:34:52.000Z",
  nextRun: "2026-11-08T04:34:52.000Z",
  error: "",
});
eq("a trigger error is off, with the real message", context.rsAutoSyncStatus_({
  installed: false,
  intervalMinutes: 60,
  lastRun: "",
  error: context.rsPollTriggerFailureText_("clock refused"),
  nowMs: statusAt,
}).on, false);
eq("the notice names the failure and the retry", context.rsPollTriggerFailureText_("clock refused"), "RebelSync could not turn on automatic sync. clock refused Open this page again to retry.");
// 0.3.15: the 04:34:52 run was skipped, so at 05:16 the label must not
// show a time that has already passed.
eq("a missed automatic run still names the next future slot", context.rsAutoSyncStatus_({
  installed: true,
  intervalMinutes: 60,
  lastRun: "2026-11-08T03:34:52.000Z",
  nowMs: Date.parse("2026-11-08T05:16:00.000Z"),
}).nextRun, "2026-11-08T05:34:52.000Z");
eq("click-only status is not on", context.rsAutoSyncStatus_({ installed: false, intervalMinutes: 0, nowMs: statusAt }).on, false);

check("0.3.22: the What to sync choice is gone", typeof context.rsElectionFromStored_ === "undefined" && typeof context.rsElectionValid_ === "undefined");

check("click-only is never stale", context.rsHeartbeatStale_(0, "", Date.parse("2026-06-02T00:00:00Z")) === false);
check("a leftover 5-minute setting is overdue on the hourly rule", context.rsHeartbeatStale_(5, "2026-06-01T00:00:00Z", Date.parse("2026-06-01T02:01:00Z")));
check("a leftover 5-minute setting is not overdue before 2 hours", context.rsHeartbeatStale_(5, "2026-06-01T00:00:00Z", Date.parse("2026-06-01T01:59:00Z")) === false);
check("no heartbeat is stale when a schedule is on", context.rsHeartbeatStale_(60, "", Date.parse("2026-06-01T00:00:00Z")));
// 0.3.5: before the first sync finishes there is no schedule to fall behind.
check("no heartbeat before the first sync is not stale", context.rsHeartbeatStale_(60, "", Date.parse("2026-06-01T00:00:00Z"), false) === false);
check("an old preview heartbeat before the first sync is not stale", context.rsHeartbeatStale_(60, "2026-05-01T00:00:00Z", Date.parse("2026-06-01T00:00:00Z"), false) === false);
check("after the first sync a missing heartbeat is stale", context.rsHeartbeatStale_(60, "", Date.parse("2026-06-01T00:00:00Z"), true));

check("no 5, 10, 15, or 30 minute choice", choices.every(function (choice) {
  return choice.value !== 5 && choice.value !== 10 && choice.value !== 15 && choice.value !== 30;
}));

if (failed) {
  console.error(failed + " failed");
  process.exit(1);
}
console.log("ok");
