// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Build id, shared constants, small helpers (logging, redaction, request
// URLs) used by every other file.

var RS_BUILD = "0.3.27";
var RS_RELAY_DEFAULT = "https://rebelsync.com/oauth-relay.html";
var RS_FOLDER_NAME = "RebelSync";
var RS_SHEET_NAME = "RebelSync History";
var RS_TRIGGER_BUDGET_MS = 270000;
var RS_WEB_BUDGET_MS = 18000;
var RS_BATCH_SIZE = 200;
var RS_DELETE_HOLD_MS = 365 * 24 * 60 * 60 * 1000;
var RS_PAGE_SIZE = 1000;
var RS_WEEK_MINUTES = 6 * 24 * 60 + 23 * 60;
var RS_INTERVALS = [60, 1440, RS_WEEK_MINUTES, 0];

var RS_PERSON_FIELDS = [
  "metadata",
  "names",
  "nicknames",
  "emailAddresses",
  "phoneNumbers",
  "addresses",
  "organizations",
  "birthdays",
  "events",
  "urls",
  "relations",
  "imClients",
  "biographies",
  "userDefined",
  "clientData",
  "memberships",
].join(",");

// 0.3.22: contacts and the email address only (calendar sync was removed).
var RS_SECONDARY_SCOPES = [
  "https://www.googleapis.com/auth/contacts",
  "https://www.googleapis.com/auth/userinfo.email",
].join(" ");

function rsScopeList_(value) {
  return String(value || "")
    .trim()
    .split(/[\s,]+/)
    .map(function (part) { return part.trim(); })
    .filter(function (part) { return !!part; });
}

function rsNormalizeInterval_(value) {
  var interval = Number(value);
  if (RS_INTERVALS.indexOf(interval) >= 0) return interval;
  return 60;
}

function rsPollSchedule_(intervalMinutes) {
  var interval = rsNormalizeInterval_(intervalMinutes);
  if (interval === 60) return { kind: "hours", every: 1 };
  if (interval === 1440) return { kind: "days", every: 1 };
  if (interval === RS_WEEK_MINUTES) return { kind: "at", every: RS_WEEK_MINUTES };
  if (interval === 0) return { kind: "none", every: 0 };
  return { kind: "hours", every: 1 };
}

function rsPollSignature_(schedule) {
  if (!schedule || schedule.kind === "none") return "none";
  return schedule.kind + ":" + schedule.every;
}

function rsPollTriggerPlan_(currentSignature, triggerExists, intervalMinutes, nowMs) {
  var schedule = rsPollSchedule_(intervalMinutes);
  var signature = rsPollSignature_(schedule);
  if (schedule.kind === "at") {
    var now = nowMs || Date.now();
    var scheduled = 0;
    var parts = String(currentSignature || "").split(":");
    if (parts[0] === "at") scheduled = Number(parts[1]) || 0;
    if (triggerExists && scheduled > now + 60 * 1000) {
      return { action: "keep", schedule: schedule, signature: currentSignature, at: scheduled };
    }
    var at = now + schedule.every * 60 * 1000;
    return { action: "install", schedule: schedule, signature: "at:" + at, at: at };
  }
  if (schedule.kind === "none") {
    return { action: triggerExists ? "remove" : "keep", schedule: schedule, signature: signature };
  }
  if (triggerExists && String(currentSignature || "") === signature) {
    return { action: "keep", schedule: schedule, signature: signature };
  }
  return { action: "install", schedule: schedule, signature: signature };
}

// everSynced false means no first sync has finished (nothing is baselined), so
// there is no schedule to fall behind yet.
// 0.3.20 (Andrew Rebele, 2026-11-23): one rule for "late". The next scheduled
// sync is due one interval after the last finished run (rs_heartbeat); it is
// late once it is more than RS_LATE_GRACE_MINUTES past that. Was 2x interval
// + 10 min. The page only displays this flag.
var RS_LATE_GRACE_MINUTES = 60;
function rsHeartbeatStale_(intervalMinutes, heartbeat, nowMs, everSynced) {
  var interval = rsNormalizeInterval_(intervalMinutes);
  if (!interval) return false;
  if (everSynced === false) return false;
  if (!heartbeat) return true;
  var age = (nowMs || Date.now()) - Date.parse(heartbeat);
  if (!(age >= 0)) return true;
  return age > (interval + RS_LATE_GRACE_MINUTES) * 60 * 1000;
}

function rsIntervalChoices_() {
  return [
    { value: 60, label: "1 hour (recommended)" },
    { value: 1440, label: "1 day" },
    { value: RS_WEEK_MINUTES, label: "1 week" },
    { value: 0, label: "Only when I click Sync now" },
  ];
}

// What the Sync page should say about the clock. nextRun is last automatic
// run plus the interval, or one interval from now when none has run yet.
// 0.3.15: when that slot has passed (a run was skipped or is late), step
// forward by whole intervals so the label always names a future time.
function rsAutoSyncStatus_(input) {
  var src = input || {};
  var installed = !!src.installed;
  var interval = rsNormalizeInterval_(src.intervalMinutes);
  var error = src.error || "";
  var lastRun = src.lastRun || "";
  var now = src.nowMs || Date.now();
  var on = installed && interval !== 0 && !error;
  var nextRun = "";
  if (on) {
    var base = Date.parse(lastRun);
    if (!(base > 0)) base = now;
    var step = interval * 60 * 1000;
    var next = base + step;
    while (next <= now) next += step;
    nextRun = new Date(next).toISOString();
  }
  return { on: on, intervalMinutes: interval, lastRun: lastRun, nextRun: nextRun, error: error };
}

function rsTriggerSignatureInstalled_(signature) {
  var text = String(signature || "");
  if (!text || text === "none") return false;
  return text.indexOf(":") > 0;
}

function rsTriggerDetail_(detail) {
  return String(detail || "unknown error").replace(/\s+/g, " ").slice(0, 240);
}

function rsPollTriggerFailureText_(detail) {
  return "RebelSync could not turn on automatic sync. " + rsTriggerDetail_(detail) + " Open this page again to retry.";
}

function rsResumeTriggerFailureText_(detail) {
  return "RebelSync could not start the follow-up timer. " + rsTriggerDetail_(detail) + " Keep this page open until this check finishes.";
}

function rsFullReread_(phase, flagged, syncToken) {
  var incremental = phase === "delta_fetch";
  if (!incremental || flagged || !syncToken) return { full: true, token: "" };
  return { full: false, token: syncToken };
}

// The Runs sheet kind. A delta with no stored token re-reads that account.
// "full re-read" still commits the sync token from that read; it is not a first sync.
function rsDeltaReadMode_(anyMissingToken) {
  return anyMissingToken ? "full re-read" : "incremental";
}

function rsCommitsSyncToken_(mode) {
  return mode === "incremental" || mode === "full re-read";
}

function rsRedactText_(value) {
  return String(value == null ? "" : value)
    .replace(/ya29\.[A-Za-z0-9_\-]+/g, "[token]")
    .replace(/\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/g, "[email]")
    .replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, "Bearer [token]")
    .replace(/(refresh_token|client_secret|code_verifier|access_token)(["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, "$1$2[redacted]")
    .slice(0, 240);
}

function rsConnectionsUrl_(pageToken, syncToken) {
  var url =
    "https://people.googleapis.com/v1/people/me/connections?personFields=" +
    encodeURIComponent(RS_PERSON_FIELDS) +
    "&pageSize=" +
    RS_PAGE_SIZE +
    "&requestSyncToken=true&sources=READ_SOURCE_TYPE_CONTACT";
  if (pageToken) url += "&pageToken=" + encodeURIComponent(pageToken);
  if (syncToken) url += "&syncToken=" + encodeURIComponent(syncToken);
  return url;
}

// 0.3.22: most runs find nothing to do, so a run's log lines wait in memory
// until the run shows it was not one of those. Routine lines are held. The
// first line that is not routine (a save, a write, a retry, a skip, an
// error), a run slower than RS_QUIET_MAX_MS, or an entry that ends by
// throwing writes everything held, then writes through. An entry that ends
// with only routine lines writes nothing at all (Apps Script's own Executions
// list still records that it ran). An entry that wrote anything ends with one
// "run-summary" line. Nothing is counted or saved across runs.
var RS_QUIET_EVENTS = { "run-start": 1, "state-load": 1, "step": 1, "read-mode": 1, "no-changes": 1, "slice": 1 };
var RS_QUIET_MAX_MS = 60000;
var RS_LOG_HELD = null; // null: write through; else the held lines
var RS_LOG_RUN = null;  // { t0, kind, wrote, fetches } for the entry in progress

function rsLogBegin_() {
  RS_LOG_HELD = [];
  RS_LOG_RUN = { t0: Date.now(), kind: "", wrote: false, fetches: 0 };
}

function rsLogFlush_() {
  var held = RS_LOG_HELD;
  RS_LOG_HELD = null;
  if (RS_LOG_RUN) RS_LOG_RUN.wrote = true;
  if (held) held.forEach(function (line) { Logger.log(line); });
}

// One request sent to Google (for the run-summary line only).
function rsNoteFetch_(n) {
  if (RS_LOG_RUN) RS_LOG_RUN.fetches += n == null ? 1 : n;
}

// Called when the outermost entry point ends. ok is false when it threw.
function rsLogEnd_(ok) {
  var run = RS_LOG_RUN;
  if (RS_LOG_HELD !== null) {
    if (!ok || (run && Date.now() - run.t0 > RS_QUIET_MAX_MS)) rsLogFlush_();
    else RS_LOG_HELD = null;
  }
  RS_LOG_RUN = null;
  RS_LOG_HELD = null;
  if (!run) return;
  // 0.3.23: about 1 in RS_QUIET_SAMPLE_EVERY quiet runs writes its one
  // run-summary line (outcome "quiet", weight w), so quiet-run speed can be
  // measured. The held routine lines are still dropped. Active runs carry
  // outcome "active", w 1. Nothing is counted or saved across runs.
  var outcome = "active";
  var weight = 1;
  if (!run.wrote) {
    if (!(rsRandom_() < 1 / RS_QUIET_SAMPLE_EVERY)) return;
    outcome = "quiet";
    weight = RS_QUIET_SAMPLE_EVERY;
  }
  var accounts = 0;
  try { accounts = rsLoadAccounts_().length; } catch (err) {}
  var summary = { event: "run-summary", build: RS_BUILD, kind: run.kind, ok: ok ? 1 : 0, outcome: outcome, w: weight, ms: Date.now() - run.t0, fetches: run.fetches, accounts: accounts };
  // The install ID goes on the summary too (only when it exists and
  // usage statistics are on; it is never made here).
  try { if (typeof rsUsageOn_ === "function" && rsUsageOn_()) { var iid = rsInstallId_(false); if (iid) summary.iid = iid; } } catch (errIid) {}
  Logger.log(JSON.stringify(summary));
}

// 0.3.23: quiet-run sampling. Tests replace RS_RANDOM_ with a fixed function.
var RS_QUIET_SAMPLE_EVERY = 20;
var RS_RANDOM_ = null;
function rsRandom_() {
  return typeof RS_RANDOM_ === "function" ? RS_RANDOM_() : Math.random();
}

function rsLog_(event, fields) {
  var payload = { event: event, build: RS_BUILD };
  Object.keys(fields || {}).forEach(function (key) {
    if (/email|token|secret|name|body|person|code/i.test(key)) return;
    var value = fields[key];
    payload[key] = typeof value === "string" ? rsRedactText_(value) : value;
  });
  if (RS_LOG_RUN && event === "run-start" && !RS_LOG_RUN.kind) RS_LOG_RUN.kind = String(payload.kind || "");
  var line = JSON.stringify(payload);
  // 0.3.23: the daily active-day line (Usage.js) is written at once. It
  // neither writes the held lines nor makes a quiet run count as one that
  // wrote. Every other usage event is an ordinary non-routine line: it
  // writes the held lines and goes out with the run.
  if (event === "active-day") {
    Logger.log(line);
    return;
  }
  if (RS_LOG_HELD === null) {
    Logger.log(line);
    if (RS_LOG_RUN) RS_LOG_RUN.wrote = true;
    return;
  }
  RS_LOG_HELD.push(line);
  if (!RS_QUIET_EVENTS[event] || (RS_LOG_RUN && Date.now() - RS_LOG_RUN.t0 > RS_QUIET_MAX_MS)) rsLogFlush_();
}

function rsPublicError_(err) {
  var msg = rsRedactText_((err && err.message) || err || "Something went wrong.");
  if (/\[token\]|\[redacted\]|refresh_token|client_secret|Bearer |code_verifier/i.test(msg)) return "Something went wrong. Try again.";
  if (/redirect_uri_mismatch/i.test(msg)) return "The OAuth redirect URI must be exactly https://rebelsync.com/oauth-relay.html.";
  if (/invalid_grant/i.test(msg)) return "That account needs to be connected again.";
  return msg.slice(0, 280);
}

