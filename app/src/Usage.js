// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.23: anonymous usage statistics. Server code only: each statistic is one
// log line written through rsLog_ (Config.js), so it goes to the project's
// Google Cloud logs with the rest. There is no new endpoint and no outside
// service. A line carries a fixed event name, the build, a random install ID
// ("iid") and, for some events, a coarse bucket ("10-99") or a fixed code.
// Never a name, email address, Google account ID, token, contact field or
// free text.
//
// Settings > "Share anonymous usage statistics" (rs_settings.usageStats, on
// unless saved as false) stops these lines and the active-day line. Error and
// run logs are written either way.
//
// Saved data: user properties rs_install_id (a random UUID) and rs_install_at
// (epoch ms, for "minutes since install"), made once, the first time the
// install is set up (page load) or a statistic is written while the switch is
// on. Delete RebelSync data removes them (every rs_ property goes); so does
// turning the switch off.

var RS_INSTALL_ID_KEY = "rs_install_id";
var RS_INSTALL_AT_KEY = "rs_install_at";

// The only events (one line each, at the server step that completes it).
var RS_USAGE_EVENTS = {
  "install_created": 1,   // the install ID was made (rsInstallId_)
  "connect_ok": 1,        // an account was connected (rsExchangeCode_)
  "connect_fail": 1,      // connecting failed (rsExchangeCode_), reason code
  "reconnect_needed": 1,  // an account was marked Reconnect (rsMarkStatus_), reason code
  "disconnect": 1,        // an account was disconnected (rsDisconnect_)
  "preview_shown": 1,     // the preview is ready (preview_plan -> preview_ready)
  "approve": 1,           // Approve and sync (rsStartApprove_)
  "first_sync_done": 1,   // the first sync finished (rsFinishReady_)
  "restore_used": 1,      // a deleted contact was restored (apiRestore)
  "setting_change": 1,    // a setting changed (rsSaveSettings_), the new value for the schedule only
  "change_main": 1,       // Change main account (rsPrepareMoveMain_)
  "delete_data": 1,       // Delete RebelSync data (rsDeleteAllData_, before the ID goes)
  "breaker_tripped": 1,   // the large-delete safeguard is waiting for confirmation
  "run_error": 1,         // a run stopped with an error (rsRecordRunError_), code
  "active-day": 1,        // first run of a UTC day (rsRunLocked_, from rs_heartbeat)
};

// Fixed codes for connect_fail, reconnect_needed and run_error. Anything
// else is written as "other".
var RS_USAGE_REASONS = {
  // connect_fail
  expired: 1, token_exchange: 1, no_refresh_token: 1, no_contacts_scope: 1, no_email: 1, no_gid: 1, same_as_main: 1, already_connected: 1,
  // reconnect_needed
  revoked: 1, no_token: 1, identity_mismatch: 1, auth_failed: 1,
  // run_error
  quota: 1, timeout: 1, network: 1, lock: 1, people_api: 1, drive_api: 1, sheets_api: 1,
  other: 1,
};

// Counts are written as one of: 0, 1-9, 10-99, 100-999, 1k-9k, 10k+.
function rsUsageBucket_(n) {
  n = Number(n) || 0;
  if (n <= 0) return "0";
  if (n <= 9) return "1-9";
  if (n <= 99) return "10-99";
  if (n <= 999) return "100-999";
  if (n <= 9999) return "1k-9k";
  return "10k+";
}

function rsUsageInterval_(minutes) {
  var m = Number(minutes);
  if (m === 0) return "manual";
  if (m === 5 || m === 60 || m === 1440 || m === RS_WEEK_MINUTES) return String(m);
  return "other";
}

// A fixed code for an error. Never the message.
function rsUsageReason_(err) {
  if (err && err.rsAuth) return "revoked";
  var text = String((err && err.message) || err || "").toLowerCase();
  if (/invalid_grant|unauthori[sz]ed|reconnect|sign-in/.test(text)) return "revoked";
  if (/quota|rate limit|429|too many/.test(text)) return "quota";
  if (/timed out|timeout|exceeded maximum execution/.test(text)) return "timeout";
  if (/lock/.test(text)) return "lock";
  if (/dns|address unavailable|network|socket|50[234]/.test(text)) return "network";
  if (/people\.googleapis|contact/.test(text)) return "people_api";
  if (/sheets\.googleapis|spreadsheet/.test(text)) return "sheets_api";
  if (/drive|file/.test(text)) return "drive_api";
  return "other";
}

function rsUsageOn_() {
  try { return rsLoadSettings_().usageStats !== false; } catch (err) { return false; }
}

// The random install ID, or "" when there is none. With make true, an install
// without one gets it now (and install_created is written, if the switch is
// on, which the caller has checked).
function rsInstallId_(make) {
  try {
    var props = rsUserProps_();
    var id = props.getProperty(RS_INSTALL_ID_KEY) || "";
    if (/^[0-9a-f-]{36}$/.test(id)) return id;
    if (!make) return "";
    id = String(Utilities.getUuid() || "").toLowerCase();
    if (!/^[0-9a-f-]{36}$/.test(id)) return "";
    props.setProperty(RS_INSTALL_ID_KEY, id);
    props.setProperty(RS_INSTALL_AT_KEY, String(Date.now()));
    rsLog_("install_created", { iid: id });
    return id;
  } catch (err) {
    return "";
  }
}

// Setup: make the ID when the switch is on (no-op when it exists or is off).
function rsEnsureInstallId_() {
  if (rsUsageOn_()) rsInstallId_(true);
}

function rsForgetInstallId_() {
  try { rsUserProps_().deleteProperty(RS_INSTALL_ID_KEY); } catch (err) {}
  try { rsUserProps_().deleteProperty(RS_INSTALL_AT_KEY); } catch (err2) {}
}

// Minutes since the install ID was made, as a bucket ("" if unknown).
function rsUsageMinutesSinceInstall_() {
  try {
    var at = Number(rsUserProps_().getProperty(RS_INSTALL_AT_KEY) || 0);
    if (at > 0) return rsUsageBucket_(Math.max(0, Math.round((Date.now() - at) / 60000)));
  } catch (err) {}
  return "";
}

// Only these fields, and only values of these shapes, are ever written.
var RS_USAGE_BUCKET = /^(0|1-9|10-99|100-999|1k-9k|10k\+)$/;
var RS_USAGE_FIELDS = {
  accounts: RS_USAGE_BUCKET,
  contacts: RS_USAGE_BUCKET,
  added: RS_USAGE_BUCKET,
  filled: RS_USAGE_BUCKET,
  mins: RS_USAGE_BUCKET,
  interval: /^(manual|5|60|1440|10020|other)$/,
  setting: /^(region|schedule|usage_stats)$/,
  value: /^(manual|5|60|1440|10020|other)$/,
};

// Writes one statistic if the switch is on. Never throws.
function rsUsage_(name, fields) {
  try {
    if (!RS_USAGE_EVENTS[name] || name === "install_created" || !rsUsageOn_()) return false;
    var id = rsInstallId_(true);
    if (!id) return false;
    var out = { iid: id };
    Object.keys(fields || {}).forEach(function (key) {
      var value = String(fields[key]);
      if (key === "reason") out.reason = RS_USAGE_REASONS[value] ? value : "other";
      else if (RS_USAGE_FIELDS[key] && RS_USAGE_FIELDS[key].test(value)) out[key] = value;
    });
    rsLog_(name, out);
    return true;
  } catch (err) {
    return false;
  }
}

// rs_heartbeat is written at the end of every run. When the value it
// replaces is from an earlier UTC day (or there was none), this is the
// install's first run that day: one "active-day" line. No property is added
// or written for this.
function rsUsageActiveDay_(previousHeartbeat, nowIso, state) {
  var before = String(previousHeartbeat || "").slice(0, 10);
  var today = String(nowIso || "").slice(0, 10);
  if (!today || before === today) return false;
  var interval = 60;
  try { interval = rsLoadSettings_().intervalMinutes; } catch (err) {}
  var accounts = 0;
  try { accounts = rsLoadAccounts_().length; } catch (errAccounts) {}
  var contacts = 0;
  try { contacts = state ? rsLinkCount_(state) : 0; } catch (errContacts) {}
  return rsUsage_("active-day", { accounts: rsUsageBucket_(accounts), contacts: rsUsageBucket_(contacts), interval: rsUsageInterval_(interval) });
}
