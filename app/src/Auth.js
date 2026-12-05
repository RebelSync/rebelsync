// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Secondary accounts use the spike's cookieless relay: PKCE, then a code deposited
// by rebelsync.com into ScriptCache with no Google cookies attached.

// 0.3.22: user properties are read as one snapshot (one getProperties call)
// instead of one service call per key. The snapshot is at most
// RS_PROPS_TTL_MS old, is dropped at the start of every entry point and right
// after every lock is taken (rsPropsFresh_), and every write goes straight to
// Google and into the snapshot. Same method names as the real store.
var RS_PROPS_TTL_MS = 1500;
var RS_PROPS_SNAP = null; // { at: ms, map: { key: value } }

function rsPropsFresh_() {
  RS_PROPS_SNAP = null;
}

function rsPropsSnapshot_() {
  var now = Date.now();
  if (!RS_PROPS_SNAP || now - RS_PROPS_SNAP.at > RS_PROPS_TTL_MS) {
    RS_PROPS_SNAP = { at: now, map: PropertiesService.getUserProperties().getProperties() || {} };
  }
  return RS_PROPS_SNAP.map;
}

var RS_PROPS_PROXY = {
  getProperty: function (key) {
    var value = rsPropsSnapshot_()[key];
    return value === undefined || value === null ? null : value;
  },
  getProperties: function () {
    var src = rsPropsSnapshot_();
    var out = {};
    Object.keys(src).forEach(function (key) { out[key] = src[key]; });
    return out;
  },
  getKeys: function () {
    return Object.keys(rsPropsSnapshot_());
  },
  setProperty: function (key, value) {
    PropertiesService.getUserProperties().setProperty(key, value);
    if (RS_PROPS_SNAP) RS_PROPS_SNAP.map[key] = String(value);
    return RS_PROPS_PROXY;
  },
  deleteProperty: function (key) {
    PropertiesService.getUserProperties().deleteProperty(key);
    if (RS_PROPS_SNAP) delete RS_PROPS_SNAP.map[key];
    return RS_PROPS_PROXY;
  },
};

function rsUserProps_() {
  return RS_PROPS_PROXY;
}

// Read-modify-write of the account list. mutate(accounts) changes the list in
// place and returns true when it changed something. It first runs on the
// snapshot; only when there is a change is the list read fresh from Google and
// the change applied again before it is saved, so a disconnect made by
// another execution a moment ago is never written back.
function rsUpdateAccounts_(mutate) {
  if (!mutate(rsLoadAccounts_())) return false;
  rsPropsFresh_();
  var accounts = rsLoadAccounts_();
  if (!mutate(accounts)) return false;
  rsSaveAccounts_(accounts);
  return true;
}

// scripts.run can call any global function. The client secret is readable only
// while an entry point RebelSync itself opened is on the stack. A direct call
// returns no secret.
var RS_ENTRY_DEPTH_ = 0;

function rsWithEntry_(fn) {
  if (RS_ENTRY_DEPTH_ === 0) {
    if (typeof rsResetCallMemory_ === "function") rsResetCallMemory_();
    rsPropsFresh_();
    rsLogBegin_();
  }
  RS_ENTRY_DEPTH_++;
  var ok = false;
  try {
    var result = fn();
    ok = true;
    return result;
  } finally {
    RS_ENTRY_DEPTH_--;
    if (RS_ENTRY_DEPTH_ === 0) {
      // Backstop: rows a run queued are written even if it ended early.
      try { if (typeof rsFlushHistory_ === "function") rsFlushHistory_(); } catch (errRows) {}
      try { rsLogEnd_(ok); } catch (errLog) {}
    }
  }
}

function rsClientCreds_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty("RS_CLIENT_ID") || "";
  var secret = RS_ENTRY_DEPTH_ > 0 ? props.getProperty("RS_CLIENT_SECRET") || "" : "";
  return { id: id, secret: secret, ok: !!(id && secret) };
}

function rsRelayRedirect_() {
  return PropertiesService.getScriptProperties().getProperty("RS_RELAY_REDIRECT") || RS_RELAY_DEFAULT;
}

function rsLoadAccounts_() {
  var raw = rsUserProps_().getProperty("rs_accounts") || "";
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function rsSaveAccounts_(accounts) {
  rsUserProps_().setProperty("rs_accounts", JSON.stringify(accounts || []));
}

function rsSettingsObject_() {
  var raw = rsUserProps_().getProperty("rs_settings") || "";
  if (!raw) return {};
  try {
    var parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (err) {
    return {};
  }
}

// 0.3.22: settings are region and schedule only. Any other saved field is
// ignored here and dropped the next time settings are saved.
// 0.3.23: usageStats ("Share anonymous usage statistics") is on unless it
// was saved as false. It is written only once someone changes it, so a
// saved rs_settings without it means on.
// 0.3.24: a saved interval under 60 minutes (except click-only 0) is
// rewritten as hourly. Silent: no notice and no usage event. Called from
// rsLoadSettings_, so a trigger run or page load both persist it.
function rsMigrateLegacyInterval_() {
  var stored = rsSettingsObject_();
  if (stored.intervalMinutes === undefined || stored.intervalMinutes === null) return false;
  var raw = Number(stored.intervalMinutes);
  if (!(raw > 0 && raw < 60)) return false;
  stored.intervalMinutes = 60;
  try { rsUserProps_().setProperty("rs_settings", JSON.stringify(stored)); } catch (err) {}
  return true;
}

function rsLoadSettings_() {
  rsMigrateLegacyInterval_();
  var parsed = rsSettingsObject_();
  var settings = { region: "US", intervalMinutes: 60, usageStats: parsed.usageStats !== false };
  if (parsed.region && RS_CALLING_CODES[String(parsed.region).toUpperCase()]) settings.region = String(parsed.region).toUpperCase();
  if (parsed.intervalMinutes !== undefined && parsed.intervalMinutes !== null) {
    settings.intervalMinutes = rsNormalizeInterval_(parsed.intervalMinutes);
  }
  return settings;
}

function rsSaveSettings_(settings) {
  var incoming = settings || {};
  var next = rsLoadSettings_();
  if (incoming.region && RS_CALLING_CODES[String(incoming.region).toUpperCase()]) next.region = String(incoming.region).toUpperCase();
  if (incoming.intervalMinutes !== undefined && incoming.intervalMinutes !== null) {
    next.intervalMinutes = rsNormalizeInterval_(incoming.intervalMinutes);
  }
  var before = rsLoadSettings_();
  var stored = rsSettingsObject_();
  if (typeof incoming.usageStats === "boolean") next.usageStats = incoming.usageStats;
  var out = { region: next.region, intervalMinutes: next.intervalMinutes };
  // Kept in the saved settings once it has been saved (on or off).
  if (typeof incoming.usageStats === "boolean" || typeof stored.usageStats === "boolean") out.usageStats = next.usageStats;
  rsUserProps_().setProperty("rs_settings", JSON.stringify(out));
  // 0.3.23: turning the switch off also forgets the random install ID, so a
  // later "on" starts as a new, unlinked install.
  if (before.usageStats && next.usageStats === false) rsForgetInstallId_();
  // 0.3.23: setting_change names the setting; the new value only for the
  // schedule. Turning the switch off writes nothing (it stops the statistics).
  if (before.region !== next.region) rsUsage_("setting_change", { setting: "region" });
  if (before.intervalMinutes !== next.intervalMinutes) rsUsage_("setting_change", { setting: "schedule", value: rsUsageInterval_(next.intervalMinutes) });
  if (!before.usageStats && next.usageStats) rsUsage_("setting_change", { setting: "usage_stats" });
  return rsLoadSettings_();
}

function rsPrimaryToken_() {
  return ScriptApp.getOAuthToken();
}

// 0.3.18: the main account is identified by its Google ID (sub, "gid" in the
// account record). The email is a display label. One userinfo reply (scope
// userinfo.email) gives both; they are cached together for 6 hours (0.3.23;
// it was 1 hour). A Google ID never changes for an account.
var RS_PRIMARY_IDENTITY_SECONDS = 21600; // 6 hours, the CacheService maximum

function rsPrimaryIdentity_() {
  var cache = CacheService.getUserCache();
  var email = cache.get("rs_primary_email") || "";
  var gid = cache.get("rs_primary_gid") || "";
  if (email && gid) return { email: email, gid: gid };
  // Google did not answer a moment ago: do not ask again on every call.
  if (cache.get("rs_primary_miss")) return { email: email || rsSessionEmail_(), gid: "" };
  var response = rsFetch_("https://www.googleapis.com/oauth2/v2/userinfo", { token: rsPrimaryToken_() });
  var ok = response.status === 200 && response.body;
  email = ok && response.body.email ? String(response.body.email) : "";
  gid = ok && response.body.id ? String(response.body.id) : "";
  if (!email) {
    try {
      email = Session.getEffectiveUser().getEmail() || "";
    } catch (err) {
      email = "";
    }
  }
  if (email && gid) {
    cache.put("rs_primary_email", email, RS_PRIMARY_IDENTITY_SECONDS);
    cache.put("rs_primary_gid", gid, RS_PRIMARY_IDENTITY_SECONDS);
  } else {
    cache.put("rs_primary_miss", "1", 300);
  }
  return { email: email, gid: gid };
}

function rsSessionEmail_() {
  try { return Session.getEffectiveUser().getEmail() || ""; } catch (err) { return ""; }
}

function rsPrimaryEmail_() {
  return rsPrimaryIdentity_().email;
}

function rsIdentityError_(message) {
  var err = new Error(message);
  err.rsIdentity = true;
  return err;
}

// 0.3.18: same Google ID with a new email updates the label. A different
// Google ID stops here, before anything is written. With no ID from Google
// (outage) nothing is relabelled.
function rsEnsurePrimary_() {
  var me = rsPrimaryIdentity_();
  var accounts = rsLoadAccounts_();
  var primary = null;
  for (var i = 0; i < accounts.length; i++) if (accounts[i].role === "primary") primary = accounts[i];
  if (!primary) {
    primary = {
      accountId: "primary",
      email: me.email,
      role: "primary",
      status: "ok",
      addedAt: new Date().toISOString(),
    };
    if (me.gid) primary.gid = me.gid;
    rsUpdateAccounts_(function (list) {
      if (list.some(function (account) { return account && account.role === "primary"; })) return false;
      list.unshift(primary);
      return true;
    });
    return rsLoadAccounts_();
  }
  if (primary.gid && me.gid && primary.gid !== me.gid) {
    rsLog_("main-identity-mismatch", {});
    throw rsIdentityError_("RebelSync's saved data here belongs to a different Google account. Nothing was changed.");
  }
  var logged = false;
  var changed = rsUpdateAccounts_(function (list) {
    var main = null;
    for (var j = 0; j < list.length; j++) if (list[j] && list[j].role === "primary") main = list[j];
    if (!main || (main.gid && me.gid && main.gid !== me.gid)) return false;
    var edit = false;
    if (me.gid && !main.gid) {
      main.gid = me.gid;
      edit = true;
      if (!logged) rsLog_("gid-recorded", { primary: 1 });
    }
    if (me.gid && me.email && main.email !== me.email) {
      if (main.email && !logged) rsLog_("account-email-changed", { primary: 1 });
      main.email = me.email;
      main.status = "ok";
      edit = true;
    }
    if (edit) logged = true;
    return edit;
  });
  return changed ? rsLoadAccounts_() : accounts;
}

function rsAccountById_(accountId) {
  var accounts = rsLoadAccounts_();
  for (var i = 0; i < accounts.length; i++) if (accounts[i].accountId === accountId) return accounts[i];
  return null;
}

// reason (0.3.23): the fixed code for the reconnect_needed statistic.
function rsMarkStatus_(accountId, status, reason) {
  var flipped = false;
  rsUpdateAccounts_(function (accounts) {
    var changed = false;
    accounts.forEach(function (account) {
      if (account && account.accountId === accountId && account.status !== status) {
        account.status = status;
        changed = true;
        if (status === "reconnect") flipped = true;
      }
    });
    return changed;
  });
  if (flipped) rsUsage_("reconnect_needed", { reason: reason || "other" });
}

function rsOkAccounts_() {
  return rsEnsurePrimary_().filter(function (account) {
    return account.status === "ok" && account.email;
  });
}

// preResponse: a token reply already fetched by rsPrefetchRefreshes_ (0.3.22).
function rsAccessTokenFor_(accountId, fresh, preResponse) {
  var listed = accountId && accountId !== "primary" ? rsAccountById_(accountId) : null;
  if (!accountId || accountId === "primary" || (listed && listed.role === "primary")) return rsPrimaryToken_();
  // 0.3.13e: an account that was disconnected is not an auth stop (that would
  // hold the run until a reconnect that never comes); the caller skips it.
  if (!listed && rsAccountGone_(accountId)) throw new Error("That account is no longer connected.");
  // A revoked grant kills the refresh token immediately. The access token Google
  // already issued can still be accepted for about an hour, and this cache keeps
  // it for 50 minutes. Pass fresh to ask Google again.
  if (!fresh) {
    var hit = CacheService.getUserCache().get("rs_at_" + accountId);
    if (hit) return hit;
  }
  var who = (rsAccountById_(accountId) || {}).email || "that account";
  var refresh = rsUserProps_().getProperty("rs_refresh_" + accountId) || "";
  if (!refresh) {
    rsMarkStatus_(accountId, "reconnect", "no_token");
    throw rsAuthError_("Reconnect " + who + ".");
  }
  var response = preResponse || null;
  if (!response) {
    var creds = rsClientCreds_();
    if (!creds.ok) throw new Error("Add RS_CLIENT_ID and RS_CLIENT_SECRET in Script properties.");
    response = rsRefreshAccessToken_(creds, refresh);
  }
  if (response.status !== 200 || !response.body || !response.body.access_token) {
    if (rsRefreshRevoked_(response)) {
      // Only Google saying the grant is gone (password change, revoked access,
      // admin block) marks the account. Outages and timeouts never do.
      rsMarkStatus_(accountId, "reconnect", "revoked");
      throw rsAuthError_("Reconnect " + who + ".");
    }
    rsLog_("token-refresh-failed", { status: response.status, reason: response.body && response.body.error ? String(response.body.error) : "" });
    throw new Error("Google sign-in did not answer for a connected account. RebelSync will try again.");
  }
  var body = response.body;
  // 0.3.18: the token must belong to the Google account on record before it
  // is used or anything is saved. Unreadable is an outage, not a mismatch.
  // 0.3.22: tokeninfo is asked only when that can matter: no Google ID on
  // record, a refresh token this build has not checked yet (every connect,
  // reconnect or rotation stores a new one), or 24 hours since the last check
  // (rs_idv_<accountId>). A refresh token belongs to one Google account and
  // cannot move to another.
  var rotated = !!(body.refresh_token && body.refresh_token !== refresh);
  var info = null;
  if (rotated || rsIdentityCheckDue_(accountId, refresh)) {
    info = rsTokenInfo_(body.access_token);
    if (!info.sub) {
      rsLog_("token-identity-unread", { status: info.status });
      throw new Error("Google sign-in did not answer for a connected account. RebelSync will try again.");
    }
    if (rsCheckAccountIdentity_(accountId, info) === "mismatch") {
      rsDropAccessToken_(accountId);
      rsForgetToken_(accountId);
      rsMarkStatus_(accountId, "reconnect", "identity_mismatch");
      rsLog_("account-identity-mismatch", {});
      var mismatch = rsAuthError_(((rsAccountById_(accountId) || {}).email || "That account") + " is a different Google account now. Reconnect it.");
      mismatch.rsIdentityMismatch = true;
      throw mismatch;
    }
  }
  if (body.refresh_token) rsUserProps_().setProperty("rs_refresh_" + accountId, body.refresh_token);
  if (info) rsNoteIdentityVerified_(accountId, body.refresh_token || refresh);
  // 0.3.22: the grant must include contacts (Google's consent screen lets a
  // user untick it). An unreadable scope list is not treated as a refusal: an
  // outage must not mark the account.
  var granted = rsReadGrantedScope_(body, info);
  if (granted && !rsScopeGrantsContacts_(granted)) {
    rsDropAccessToken_(accountId);
    rsMarkStatus_(accountId, "reconnect", "no_contacts_scope");
    rsLog_("contacts-scope-missing", {});
    throw rsAuthError_("Reconnect " + who + " and allow access to contacts.");
  }
  rsCacheAccessToken_(accountId, body.access_token, body.expires_in);
  rsMarkStatus_(accountId, "ok");
  return body.access_token;
}

// 0.3.22: exact match in Google's space-separated scope list.
var RS_CONTACTS_SCOPE = "https://www.googleapis.com/auth/contacts";
function rsScopeGrantsContacts_(granted) {
  return rsScopeList_(granted).indexOf(RS_CONTACTS_SCOPE) >= 0;
}

// 0.3.22: when the Google ID behind a connected account's token must be read
// again (see rsAccessTokenFor_). rs_idv_<accountId> is "<ms>:<fingerprint>".
var RS_IDENTITY_RECHECK_MS = 24 * 60 * 60 * 1000;
function rsIdentityCheckDue_(accountId, refresh) {
  var record = rsAccountById_(accountId);
  if (!record || !record.gid) return true;
  var mark = String(rsUserProps_().getProperty("rs_idv_" + accountId) || "");
  var cut = mark.indexOf(":");
  var at = cut > 0 ? Number(mark.slice(0, cut)) : 0;
  if (!(at > 0) || Date.now() - at > RS_IDENTITY_RECHECK_MS || at > Date.now() + 60000) return true;
  try { return mark.slice(cut + 1) !== rsTokenFingerprint_(refresh); } catch (err) { return true; }
}

// First 16 characters of a SHA-256 of the refresh token. Not reversible; only
// tells this build whether the stored token is the one it last checked.
function rsTokenFingerprint_(value) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value || ""), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).slice(0, 16);
}

function rsNoteIdentityVerified_(accountId, refresh) {
  try { rsUserProps_().setProperty("rs_idv_" + accountId, Date.now() + ":" + rsTokenFingerprint_(refresh)); } catch (err) {}
}

// Every place that deletes rs_refresh_<id> deletes rs_idv_<id> with it.
function rsForgetToken_(accountId) {
  try { rsUserProps_().deleteProperty("rs_refresh_" + accountId); } catch (errDrop) {}
  try { rsUserProps_().deleteProperty("rs_idv_" + accountId); } catch (errIdv) {}
}

// tokeninfo for an access token: { status, scope, sub, email }. Empty fields
// when it could not be read.
function rsTokenInfo_(accessToken) {
  var out = { status: 0, scope: "", sub: "", email: "" };
  if (!accessToken) return out;
  var info = { status: 0, body: null };
  try {
    info = rsFetch_("https://oauth2.googleapis.com/tokeninfo", {
      method: "post",
      payload: { access_token: String(accessToken) },
    });
  } catch (err) {
    return out;
  }
  out.status = info.status;
  if (info.status !== 200 || !info.body) return out;
  out.scope = info.body.scope ? String(info.body.scope).trim() : "";
  out.sub = info.body.sub ? String(info.body.sub) : "";
  out.email = info.body.email ? String(info.body.email) : "";
  return out;
}

// 0.3.18: "ok", "recorded" (an account with no ID on record takes the ID of
// its own refresh token, which only that account's sign-in could have made),
// or "mismatch" (a different Google account; the caller stops). Same ID with
// a new email updates the label.
function rsCheckAccountIdentity_(accountId, info) {
  var accounts = rsLoadAccounts_();
  var record = null;
  for (var i = 0; i < accounts.length; i++) if (accounts[i] && accounts[i].accountId === accountId) record = accounts[i];
  if (!record || !info || !info.sub) return "ok";
  if (record.gid && record.gid !== info.sub) return "mismatch";
  var result = record.gid ? "ok" : "recorded";
  var logged = false;
  rsUpdateAccounts_(function (list) {
    var rec = null;
    for (var j = 0; j < list.length; j++) if (list[j] && list[j].accountId === accountId) rec = list[j];
    if (!rec || (rec.gid && rec.gid !== info.sub)) return false;
    var edit = false;
    if (!rec.gid) {
      rec.gid = info.sub;
      edit = true;
      if (!logged) rsLog_("gid-recorded", { primary: 0 });
    }
    if (info.email && rec.email !== info.email) {
      if (rec.email && !logged) rsLog_("account-email-changed", { kept: 1 });
      rec.email = info.email;
      edit = true;
    }
    if (edit) logged = true;
    return edit;
  });
  return result;
}

// Scope string from a token response. Google includes it when the grant
// differs from the request, and often when it matches. If it is absent, ask
// tokeninfo. Empty means the list could not be read.
function rsReadGrantedScope_(tokenResponse, knownInfo) {
  var listed = tokenResponse && tokenResponse.scope != null ? String(tokenResponse.scope).trim() : "";
  if (listed) return listed;
  if (knownInfo) return knownInfo.scope || "";
  var access = tokenResponse && tokenResponse.access_token ? String(tokenResponse.access_token) : "";
  if (!access) return "";
  var info = { status: 0, body: null };
  try {
    info = rsFetch_("https://oauth2.googleapis.com/tokeninfo", {
      method: "post",
      payload: { access_token: access },
    });
  } catch (err) {
    return "";
  }
  if (info.status === 200 && info.body && info.body.scope) return String(info.body.scope).trim();
  return "";
}

// 0.3.13: an access token is cached until 5 minutes before Google says it
// expires, with the time it was issued.
function rsAccessTokenLife_(expiresIn) {
  return Math.max(60, Math.min(21600, Number(expiresIn || 3600) - 300));
}

function rsCacheAccessToken_(accountId, accessToken, expiresIn) {
  var life = rsAccessTokenLife_(expiresIn);
  try {
    var cache = CacheService.getUserCache();
    cache.put("rs_at_" + accountId, accessToken, life);
    cache.put("rs_at_t_" + accountId, String(Date.now()), life);
  } catch (err) {}
}

// How long a cached access token is trusted before a run asks Google again
// whether the grant still exists. 0.3.12 asked on every run; 0.3.13 trusts the
// token for its whole cached life (see CHANGES-0.3.13.md). Lower this to
// re-check a grant sooner.
var RS_GRANT_RECHECK_MS = 55 * 60 * 1000;

function rsTokenFresh_(accountId) {
  try {
    var cache = CacheService.getUserCache();
    if (!cache.get("rs_at_" + accountId)) return false;
    var at = Number(cache.get("rs_at_t_" + accountId) || 0);
    return at > 0 && Date.now() - at < RS_GRANT_RECHECK_MS;
  } catch (err) {
    return false;
  }
}

// Once per run, before any contact read. Added accounts use the OAuth client
// (RS_CLIENT_ID), not the Apps Script token. A token issued within
// RS_GRANT_RECHECK_MS is used as is. Otherwise it is refreshed here, which
// also finds a revoked grant before anything is read.
// 0.3.18: addresses the last grant check found on a different Google
// account (rsStopForRevoked_ words the stop for them).
// 0.3.22: one cache read for every account's token age, and the refreshes
// that are due go out together (rsPrefetchRefreshes_). rsAccessTokenFor_
// still applies every check to each reply.
var RS_IDENTITY_MISMATCH = [];
function rsRefreshSecondaryGrants_() {
  var failed = [];
  RS_IDENTITY_MISMATCH = [];
  var due = rsLoadAccounts_().filter(function (account) {
    return account && account.role !== "primary" && account.status !== "reconnect" && account.accountId;
  });
  if (!due.length) return failed;
  var keys = [];
  due.forEach(function (account) { keys.push("rs_at_" + account.accountId, "rs_at_t_" + account.accountId); });
  var hits = {};
  try { hits = CacheService.getUserCache().getAll(keys) || {}; } catch (errCache) { hits = {}; }
  var stale = due.filter(function (account) {
    var id = account.accountId;
    var at = Number(hits["rs_at_t_" + id] || 0);
    return !(hits["rs_at_" + id] && at > 0 && Date.now() - at < RS_GRANT_RECHECK_MS);
  });
  if (!stale.length) return failed;
  var pre = rsPrefetchRefreshes_(stale);
  stale.forEach(function (account) {
    rsDropAccessToken_(account.accountId);
    try {
      rsAccessTokenFor_(account.accountId, true, pre[account.accountId] || null);
    } catch (err) {
      if (err && err.rsAuth) {
        failed.push(account.email || "that account");
        if (err.rsIdentityMismatch) RS_IDENTITY_MISMATCH.push(account.email || "that account");
      }
      else throw err;
    }
  });
  if (failed.length) rsLog_("grant-revoked", { count: failed.length });
  return failed;
}

// 0.3.22: token refreshes for two or more accounts in one UrlFetchApp.fetchAll
// round trip. Only a success or a definite revocation is handed back; anything
// else (outage, 5xx, 429, a network error) is left out, so rsAccessTokenFor_
// asks again with the usual retries.
function rsPrefetchRefreshes_(accounts) {
  var out = {};
  if (!accounts || accounts.length < 2) return out;
  var creds = rsClientCreds_();
  if (!creds.ok) return out;
  var ids = [];
  var requests = [];
  accounts.forEach(function (account) {
    var refresh = rsUserProps_().getProperty("rs_refresh_" + account.accountId) || "";
    if (!refresh) return; // rsAccessTokenFor_ marks it for reconnect
    ids.push(account.accountId);
    requests.push({
      url: "https://oauth2.googleapis.com/token",
      method: "post",
      muteHttpExceptions: true,
      payload: { client_id: creds.id, client_secret: creds.secret, refresh_token: refresh, grant_type: "refresh_token" },
    });
  });
  if (requests.length < 2) return out;
  var responses;
  rsNoteFetch_(requests.length);
  try { responses = UrlFetchApp.fetchAll(requests); } catch (err) { return out; }
  (responses || []).forEach(function (raw, i) {
    var response;
    try { response = rsReadResponse_(raw); } catch (errRead) { return; }
    if ((response.status === 200 && response.body && response.body.access_token) || rsRefreshRevoked_(response)) out[ids[i]] = response;
  });
  return out;
}

var RS_REVOKED_GRANT_ERRORS = { invalid_grant: 1, admin_policy_enforced: 1 };

function rsRefreshRevoked_(response) {
  var reason = response && response.body && response.body.error ? String(response.body.error) : "";
  return !!RS_REVOKED_GRANT_ERRORS[reason];
}

function rsRefreshAccessToken_(creds, refresh) {
  var response = { status: 0, body: null, text: "", headers: {} };
  for (var attempt = 0; attempt < 3; attempt++) {
    try {
      response = rsFormPost_("https://oauth2.googleapis.com/token", {
        client_id: creds.id,
        client_secret: creds.secret,
        refresh_token: refresh,
        grant_type: "refresh_token",
      });
    } catch (err) {
      response = { status: 0, body: null, text: "", headers: {} };
    }
    if (response.status === 200 || rsRefreshRevoked_(response)) return response;
    if (response.status && response.status < 500 && response.status !== 429) return response;
    rsSleepBackoff_(attempt, response.headers || {});
  }
  return response;
}

function rsDropAccessToken_(accountId) {
  try {
    var cache = CacheService.getUserCache();
    cache.remove("rs_at_" + accountId);
  } catch (err) {}
}

// An account wrongly marked for reconnect (from an older build, or a one-off
// failure) is rechecked at most once an hour. A working refresh token puts it
// back to ok; a revoked one leaves it marked.
function rsRecheckReconnect_() {
  var cache = CacheService.getUserCache();
  rsLoadAccounts_().forEach(function (account) {
    if (!account || account.status !== "reconnect" || account.role === "primary") return;
    if (!rsUserProps_().getProperty("rs_refresh_" + account.accountId)) return;
    var key = "rs_recheck_" + account.accountId;
    if (cache.get(key)) return;
    cache.put(key, "1", 3600);
    try {
      rsDropAccessToken_(account.accountId);
      rsAccessTokenFor_(account.accountId);
      rsLog_("reconnect-cleared", {});
    } catch (err) {}
  });
}

// Calls fn(token). A 401 can be a stale cached access token, so drop it and try
// once more with a fresh one before treating it as a sign-in problem.
function rsWithAccountToken_(accountId, fn) {
  var response = fn(rsAccessTokenFor_(accountId));
  if (response && response.status === 401 && accountId && accountId !== "primary") {
    rsDropAccessToken_(accountId);
    response = fn(rsAccessTokenFor_(accountId));
  }
  return response;
}

function rsPkce_() {
  var verifier = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "");
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, verifier, Utilities.Charset.UTF_8);
  var challenge = Utilities.base64EncodeWebSafe(digest).replace(/=+$/, "");
  return { verifier: verifier, challenge: challenge };
}

function rsStartConnect_(loginHint) {
  var creds = rsClientCreds_();
  if (!creds.ok) {
    return { error: "Add RS_CLIENT_ID and RS_CLIENT_SECRET in Script properties before connecting another account." };
  }
  rsSweepOauthRecords_();
  var pkce = rsPkce_();
  var state = Utilities.getUuid();
  var redirect = rsRelayRedirect_();
  rsUserProps_().setProperty(
    "rs_oauth_" + state,
    JSON.stringify({ verifier: pkce.verifier, redirect: redirect, createdAt: Date.now() }),
  );
  // There is no authorize parameter that keeps this sign-in out of the browser's
  // Google session. The page must open this URL on a phone or another browser.
  var authUrl =
    "https://accounts.google.com/o/oauth2/v2/auth?client_id=" +
    encodeURIComponent(creds.id) +
    "&redirect_uri=" +
    encodeURIComponent(redirect) +
    "&response_type=code&scope=" +
    encodeURIComponent(RS_SECONDARY_SCOPES) +
    "&access_type=offline&prompt=" +
    encodeURIComponent("consent select_account") +
    "&code_challenge=" +
    encodeURIComponent(pkce.challenge) +
    "&code_challenge_method=S256&state=" +
    encodeURIComponent(state);
  var hint = String(loginHint || "");
  if (hint.indexOf("@") > 0 && hint.indexOf(" ") < 0) authUrl += "&login_hint=" + encodeURIComponent(hint);
  return { authUrl: authUrl, state: state, redirectHost: redirect.replace(/^https:\/\//, "").split("/")[0] };
}

// 0.3.16: pending sign-ins that were never finished expire after 20 minutes;
// their records are removed the next time a connection starts.
function rsSweepOauthRecords_() {
  try {
    var props = rsUserProps_();
    var all = props.getProperties();
    Object.keys(all).forEach(function (key) {
      if (key.indexOf("rs_oauth_") !== 0) return;
      var createdAt = 0;
      try { createdAt = Number(JSON.parse(all[key]).createdAt || 0); } catch (err) { createdAt = 0; }
      if (Date.now() - createdAt > 20 * 60 * 1000) props.deleteProperty(key);
    });
  } catch (err2) {}
}

function rsOauthRecord_(state) {
  if (!state || !/^[A-Za-z0-9-]{20,80}$/.test(state)) return null;
  var raw = rsUserProps_().getProperty("rs_oauth_" + state) || "";
  if (!raw) return null;
  try {
    var parsed = JSON.parse(raw);
    if (!parsed.verifier || Date.now() - Number(parsed.createdAt || 0) > 20 * 60 * 1000) return null;
    return parsed;
  } catch (err) {
    return null;
  }
}

function rsExchangeCode_(code, state, via) {
  var lock = LockService.getUserLock();
  lock.waitLock(20000);
  rsPropsFresh_();
  try {
    var doneKey = "oauthdone:" + state;
    var prior = CacheService.getUserCache().get(doneKey);
    if (prior) return JSON.parse(prior);
    var record = rsOauthRecord_(state);
    if (!record || !code) {
      rsUsage_("connect_fail", { reason: "expired" });
      return { pending: false, error: "That connection expired. Try adding the account again." };
    }
    var creds = rsClientCreds_();
    var response = rsFormPost_("https://oauth2.googleapis.com/token", {
      code: code,
      client_id: creds.id,
      client_secret: creds.secret,
      redirect_uri: record.redirect,
      grant_type: "authorization_code",
      code_verifier: record.verifier,
    });
    // 0.3.16: a state is single-use. Google has now seen this code (codes are
    // single-use too), so the pending record goes whatever the answer was.
    rsUserProps_().deleteProperty("rs_oauth_" + state);
    var result = { pending: false, via: via || "" };
    if (response.status !== 200 || !response.body || !response.body.refresh_token) {
      var reason = response.body && response.body.error ? String(response.body.error) : "token_exchange_failed";
      result.error = rsPublicError_(new Error(reason));
      if (reason === "invalid_grant") result.error = "Google did not return a refresh token. Try connecting again.";
      rsUsage_("connect_fail", { reason: response.status === 200 && !(response.body && response.body.refresh_token) ? "no_refresh_token" : "token_exchange" });
      return result;
    }
    // Omitted scope means the grant matches the scopes just requested. A list
    // that is present and lacks contacts is not saved.
    var grantedScope = response.body.scope != null ? String(response.body.scope).trim() : "";
    if (grantedScope && !rsScopeGrantsContacts_(grantedScope)) {
      result.error = "Google did not allow access to contacts. Connect the account again and allow that permission.";
      rsUsage_("connect_fail", { reason: "no_contacts_scope" });
      return result;
    }
    var info = rsFetch_("https://www.googleapis.com/oauth2/v2/userinfo", { token: response.body.access_token });
    if (info.status !== 200 || !info.body || !info.body.email) {
      result.error = "Connected, but RebelSync could not read that account's email address.";
      rsUsage_("connect_fail", { reason: "no_email" });
      return result;
    }
    var email = String(info.body.email);
    var gid = info.body.id ? String(info.body.id) : "";
    if (!gid) {
      result.error = "Connected, but RebelSync could not read that account's Google ID. Try connecting again.";
      rsUsage_("connect_fail", { reason: "no_gid" });
      return result;
    }
    var me = rsPrimaryIdentity_();
    var primaryRecord = rsEnsurePrimary_().filter(function (account) { return account.role === "primary"; })[0];
    var mainGid = (primaryRecord && primaryRecord.gid) || me.gid;
    if (mainGid ? mainGid === gid : rsSameEmail_(email, me.email)) {
      result.error = "That is already the account you are signed in with. Choose a different account.";
      rsUsage_("connect_fail", { reason: "same_as_main" });
      return result;
    }
    // 0.3.18: an account is matched by its Google ID only. It keeps its
    // accountId (and with it every link) after an email change. The one
    // exception is a record that never got an ID (its token failed before
    // 0.3.18 could read it): its Reconnect matches by address, once.
    var existing = rsEnsurePrimary_().filter(function (account) {
      return account.role !== "primary" && (account.gid ? account.gid === gid : rsSameEmail_(account.email, email));
    })[0];
    if (existing && existing.status === "ok" && existing.gid === gid && rsUserProps_().getProperty("rs_refresh_" + existing.accountId)) {
      result.error = "That account is already connected.";
      rsUsage_("connect_fail", { reason: "already_connected" });
      return result;
    }
    var accountId = existing ? existing.accountId : rsAccountIdForGid_(gid);
    if (existing && existing.email !== email) rsLog_("account-email-changed", { kept: 1 });
    if (!existing && rsEnsurePrimary_().some(function (account) { return account.role !== "primary" && rsSameEmail_(account.email, email); })) {
      rsLog_("address-reused", {});
    }
    var accounts = rsEnsurePrimary_().filter(function (account) {
      return account.accountId !== accountId;
    });
    var record = {
      accountId: accountId,
      email: email,
      role: "secondary",
      status: "ok",
      addedAt: existing && existing.addedAt ? existing.addedAt : new Date().toISOString(),
    };
    if (gid) record.gid = gid;
    accounts.push(record);
    rsSaveAccounts_(accounts);
    rsUserProps_().setProperty("rs_refresh_" + accountId, response.body.refresh_token);
    // userinfo above read this token's Google ID, so it counts as checked.
    rsNoteIdentityVerified_(accountId, response.body.refresh_token);
    rsCacheAccessToken_(accountId, response.body.access_token, response.body.expires_in);
    rsUserProps_().deleteProperty("rs_oauth_" + state);
    result.account = { accountId: accountId, email: email, role: "secondary", status: record.status, baselined: false };
    CacheService.getUserCache().put(doneKey, JSON.stringify(result), 600);
    try {
      var syncState = rsLoadState_();
      if (rsClearAuthStopIfHealed_(syncState)) {
        rsSaveState_(syncState);
        rsPublishProgress_(syncState);
      }
    } catch (clearErr) {
      rsLog_("auth-clear-failed", {});
    }
    rsLog_("account-connected", { via: via || "", accounts: accounts.length });
    rsUsage_("connect_ok", { accounts: rsUsageBucket_(accounts.length) });
    return result;
  } finally {
    lock.releaseLock();
  }
}

// 0.3.18: new connections get an accountId made from the Google ID, so a
// reused address never lands on an old account's links. Existing accountIds
// never change (they are only internal keys).
function rsAccountIdForGid_(gid) {
  return rsAccountIdForEmail_("gid:" + String(gid || ""));
}

// Before 0.3.18 a new accountId was made from the address. Kept for those
// ids; never used to match an account.
function rsAccountIdForEmail_(email) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(email || "").toLowerCase(), Utilities.Charset.UTF_8);
  return "a_" + Utilities.base64EncodeWebSafe(digest).replace(/=+$/, "").replace(/[^A-Za-z0-9]/g, "").slice(0, 16);
}

function rsPollConnect_(state) {
  // The opener and receiver poll can finish together. Read completion and
  // pending state under the same lock used by the exchange, before expiring it.
  var lock = LockService.getUserLock();
  lock.waitLock(20000);
  rsPropsFresh_();
  var code = "";
  try {
    var prior = CacheService.getUserCache().get("oauthdone:" + state);
    if (prior) return JSON.parse(prior);
    if (!rsOauthRecord_(state)) return { pending: false, error: "That connection expired. Try adding the account again." };
    code = CacheService.getScriptCache().get("oauth:" + state) || "";
    if (!code) return { pending: true };
    CacheService.getScriptCache().remove("oauth:" + state);
  } finally {
    lock.releaseLock();
  }
  return rsExchangeCode_(code, state, "poll");
}

function rsFinishConnect_(code, state) {
  return rsExchangeCode_(String(code || ""), String(state || ""), "opener");
}

// 0.3.13e: Disconnect never waits for a run and never refuses. The account
// part (list, token, grant) needs no lock and is done first. The contact
// state part needs the run lock; without it, the run in progress
// skips the account (rsAccountGone_) and the next locked entry tidies the
// state (rsPruneGoneAccounts_). Nothing is requested from Google but the one
// revoke.
// keepGrant: delete the token here without revoking it (Mains.js "drop").
function rsDisconnect_(accountId, unlocked, keepGrant) {
  var account = accountId ? rsAccountById_(accountId) : null;
  if (!accountId || accountId === "primary" || (account && account.role === "primary")) {
    throw new Error("The signed-in account stays connected. Use Delete RebelSync data to remove everything.");
  }
  rsDisconnectAccount_(accountId, !keepGrant);
  if (!unlocked) {
    var state = rsLoadState_();
    rsPruneAccountState_(state, accountId);
    rsSaveState_(state);
    if (RS_BUSY_PHASES[(state.job && state.job.phase) || ""]) {
      try { rsEnsureResumeTrigger_(); } catch (errArm) {}
    }
  }
  rsLog_("account-disconnected", { unlocked: unlocked ? 1 : 0 });
  rsUsage_("disconnect", {});
  return { ok: true, email: (account && account.email) || "" };
}

// Removes one secondary from the account list and forgets its token. revoke
// false only deletes the token here ("Stop syncing it here" when another main
// also syncs the account: revoking could end that main's grant too).
function rsDisconnectAccount_(accountId, revoke) {
  var refresh = rsUserProps_().getProperty("rs_refresh_" + accountId) || "";
  if (refresh) {
    if (revoke) {
      try { rsFormPost_("https://oauth2.googleapis.com/revoke", { token: refresh }); } catch (errRevoke) {}
    }
  }
  rsForgetToken_(accountId);
  try { CacheService.getUserCache().remove("rs_at_" + accountId); } catch (errCache) {}
  rsPropsFresh_();
  rsSaveAccounts_(
    rsLoadAccounts_().filter(function (account) {
      return account.accountId !== accountId;
    }),
  );
}

// State part of a disconnect. Run with the run lock held.
function rsPruneAccountState_(state, accountId) {
  state.links = rsRetireContactAccount_(state.links, accountId);
  if (state.baselined) delete state.baselined[accountId];
  if (state.syncTokens) delete state.syncTokens[accountId];
  rsDropAccountFromJobs_(state, accountId);
  rsClearAuthStopIfHealed_(state);
}

// Any account id the state still carries that is no longer connected (it was
// disconnected while a run held the lock) is pruned. Returns true if changed.
// Reads only the account list.
function rsPruneGoneAccounts_(state) {
  var ids = {};
  Object.keys(state.baselined || {}).forEach(function (id) { ids[id] = 1; });
  Object.keys(state.syncTokens || {}).forEach(function (id) { ids[id] = 1; });
  ((state.job && state.job.cursor && state.job.cursor.accountIds) || []).forEach(function (id) { ids[id] = 1; });
  var changed = false;
  Object.keys(ids).forEach(function (id) {
    if (!rsAccountGone_(id)) return;
    rsPruneAccountState_(state, id);
    changed = true;
  });
  if (changed) rsLog_("gone-accounts-pruned", {});
  return changed;
}

function rsRevokeSecondaries_() {
  rsLoadAccounts_().forEach(function (account) {
    if (account.role !== "secondary") return;
    var refresh = rsUserProps_().getProperty("rs_refresh_" + account.accountId) || "";
    if (!refresh) return;
    rsFormPost_("https://oauth2.googleapis.com/revoke", { token: refresh });
    rsForgetToken_(account.accountId);
  });
}

// 0.3.18: one-time move to Google IDs (sub) as account identity. Runs under
// the user lock (bootstrap or a poll run), before anything else reads the
// account list. rs_accounts is copied to rs_accounts_v1 first (once). Every
// record without a gid gets the ID from its own token: the main from
// userinfo (rsEnsurePrimary_), each connected account from tokeninfo on a
// fresh refresh (rsAccessTokenFor_). A token Google refuses marks that
// account Reconnect (rsAccessTokenFor_ does that); its ID is recorded when it
// is reconnected. An outage leaves rs_schema unset, so the next entry tries
// again. A different Google ID than on record stops, as on every refresh.
var RS_ACCOUNTS_SCHEMA = "2";

function rsIdentityMigrated_() {
  try { return rsUserProps_().getProperty("rs_schema") === RS_ACCOUNTS_SCHEMA; } catch (err) { return false; }
}

function rsMigrateIdentity_() {
  if (rsIdentityMigrated_()) return { done: true, ran: false };
  var props = rsUserProps_();
  var raw = props.getProperty("rs_accounts") || "";
  if (raw && props.getProperty("rs_accounts_v1") == null) props.setProperty("rs_accounts_v1", raw);
  var accounts = rsEnsurePrimary_();
  var primary = accounts.filter(function (account) { return account && account.role === "primary"; })[0];
  if (!primary || !primary.gid) {
    rsLog_("identity-migration-waiting", { main: 1 });
    return { done: false, ran: true };
  }
  var filled = 0;
  var reconnect = 0;
  var waiting = 0;
  accounts.forEach(function (account) {
    if (!account || account.role === "primary" || account.gid || !account.accountId) return;
    if (!props.getProperty("rs_refresh_" + account.accountId)) {
      rsMarkStatus_(account.accountId, "reconnect", "no_token");
      reconnect++;
      return;
    }
    try {
      rsDropAccessToken_(account.accountId);
      rsAccessTokenFor_(account.accountId, true);
      filled++;
    } catch (err) {
      if (err && err.rsAuth) reconnect++;
      else waiting++;
    }
  });
  if (waiting) {
    rsLog_("identity-migration-waiting", { accounts: waiting });
    return { done: false, ran: true, filled: filled, reconnect: reconnect, waiting: waiting };
  }
  props.setProperty("rs_schema", RS_ACCOUNTS_SCHEMA);
  rsLog_("identity-migrated", { filled: filled, reconnect: reconnect });
  try {
    if (rsSheetId_()) {
      var when = new Date().toISOString();
      rsAppendSheet_("Runs", [["", when, when, "upgrade", "ok", 0, 0, 0, 0, "Accounts now identified by Google account ID (" + RS_BUILD + ")" + (reconnect ? "; " + reconnect + " to reconnect" : "")]]);
    }
  } catch (errRow) {
    rsLog_("run-log-failed", {});
  }
  return { done: true, ran: true, filled: filled, reconnect: reconnect };
}

// For entries that do not already hold the user lock (bootstrap).
function rsMigrateIdentityLocked_() {
  if (rsIdentityMigrated_()) return { done: true, ran: false };
  var lock = LockService.getUserLock();
  if (!lock.tryLock(10000)) return { done: false, ran: false, busy: true };
  rsPropsFresh_();
  try {
    return rsMigrateIdentity_();
  } finally {
    lock.releaseLock();
  }
}
