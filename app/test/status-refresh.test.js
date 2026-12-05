// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// The status refresh must not read contacts, and a resume must
// not start a new check when the previous one already finished.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

function load() {
  const props = {};
  const c = vm.createContext({
    console: { log: function () {}, error: function () {} },
    JSON: JSON, Object: Object, Math: Math, Date: Date, String: String, Number: Number, Error: Error, Array: Array,
    Logger: { log: function () {} },
    RS_ENTRY_DEPTH_: 1,
  });
  ["Config.js", "Usage.js", "Normalize.js", "Auth.js", "Engine.js", "Web.js"].forEach(function (file) {
    vm.runInContext(fs.readFileSync(__dirname + "/../src/" + file, "utf8"), c, { filename: file });
  });
  c.RS_ENTRY_DEPTH_ = 1;
  let reads = 0;
  c.rsListConnectionPage_ = function () { reads++; return { status: 200, body: {} }; };
  c.rsFetch_ = function () { reads++; return { status: 200, body: {} }; };
  c.rsWithAccountToken_ = function () { reads++; };
  c.rsHealIfStuck_ = function () { reads++; };
  c.rsLoadState_ = function () {
    return { approvedAt: "x", job: { phase: "ready", lastError: "", counts: {} }, calendar: { enabled: true, approvedAt: "x", job: { phase: "idle" } } }; // 0.3.21 leftover, ignored
  };
  c.rsLoadSettings_ = function () { return { intervalMinutes: 60 }; };
  c.rsUserProps_ = function () {
    return {
      getProperty: function (key) { return props[key] == null ? null : props[key]; },
      setProperty: function (key, value) { props[key] = String(value); },
      deleteProperty: function (key) { delete props[key]; },
    };
  };
  c.reads = function () { return reads; };
  c.props = props;
  return c;
}

const status = load();
status.props.rs_trigger_interval = "hours:1";
status.props.rs_last_poll_at = "2026-11-08T17:33:00.000Z";
status.props.rs_heartbeat = "2026-11-08T17:33:10.000Z";
status.props.rs_progress = JSON.stringify({ updatedAt: "2026-11-08T16:00:00.000Z", status: "running", message: "Reading contacts.", phase: "delta_fetch" });
const snap = status.rsSyncStatusPayload_();
assert.equal(status.reads(), 0, "status refresh read contacts");
assert.equal(snap.progressActive, false);
assert.equal(snap.progress.message, "");
assert.equal(snap.progress.status, "idle");
assert.equal(snap.lastSync, "2026-11-08T17:33:10.000Z");

const held = load();
let began = 0;
held.rsBeginDelta_ = function () { began++; };
held.rsRefreshSecondaryGrants_ = function () { return []; };
held.rsClearAuthStopIfHealed_ = function () { return false; };
held.rsBaselinedIds_ = function () { return ["a", "b"]; };
held.rsTouchTriggers_ = function () {};
held.rsSaveState_ = function () {};
held.rsPublishProgress_ = function () {};
held.rsPreviewRun_ = function () { return false; };
held.rsLoadState_ = function () {
  return { approvedAt: "x", job: { phase: "ready", counts: {} }, calendar: { enabled: true, approvedAt: "x", job: { phase: "idle" } } }; // 0.3.21 leftover, ignored
};
held.rsRunLocked_(60000, { continueOnly: true });
assert.equal(began, 0);
held.rsRunLocked_(60000, {});
assert.equal(began, 1);

const missing = load();
const logs = [];
missing.Logger = { log: function (line) { logs.push(String(line)); } };
missing.rsLog_ = function (event, fields) { logs.push(event + ":" + JSON.stringify(fields || {})); };
const noted = missing.rsReportTriggerError_(new Error("You do not have permission to call ScriptApp.getProjectTriggers. Required permissions: https://www.googleapis.com/auth/script.scriptapp"), "bootstrap");
assert.match(noted, /approve access again/);
assert.ok(logs.some(function (line) { return line.indexOf("trigger-permission") >= 0 && line.indexOf("bootstrap") >= 0 && line.indexOf("scriptapp") >= 0; }));
assert.equal(logs.join(" ").indexOf("@"), -1);
missing.rsReportTriggerError_(new Error("You do not have permission to call ScriptApp.getProjectTriggers"), "web");
assert.equal(logs.filter(function (line) { return line.indexOf("trigger-permission") >= 0; }).length, 1);

const html = fs.readFileSync(__dirname + "/../src/Ui.html", "utf8");
assert.doesNotMatch(html, /startSync\("automatic"\)/);
assert.doesNotMatch(html, /openedSync/);
assert.doesNotMatch(html, /boot\.shouldSync/);
assert.match(html, /call\("apiSyncNow", reason\)/);
assert.match(html, /function refreshAutoSyncStatus\(\) \{[\s\S]*?call\("apiSyncStatus"\)/);
assert.doesNotMatch(html.slice(html.indexOf("function refreshAutoSyncStatus"), html.indexOf("function applyStatus")), /apiSyncNow|apiProgress|apiBootstrap/);

console.log("ok");
