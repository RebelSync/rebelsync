// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// One user lock covers preview, apply, the hourly poll, and the one-time resume.
// Trigger runs stop around 4.5 minutes and continue on rsResumeTrigger. Web calls
// only start a short slice so google.script.run stays inside its 30 second limit.

var RS_BUSY_PHASES = {
  preview_fetch: 1,
  preview_plan: 1,
  backup_fetch: 1,
  plan_apply: 1,
  delta_fetch: 1,
  delta_plan: 1,
  apply: 1,
  mint_token: 1,
  commit_token: 1,
};

function rsPollTrigger() {
  if (rsMovePaused_() || rsAuthHoldActive_()) {
    rsLog_("poll-skipped", { hold: rsAuthHoldActive_() ? 1 : 0, move: rsMovePaused_() ? 1 : 0 });
    return;
  }
  rsEnter_("poll", RS_TRIGGER_BUDGET_MS, 5000);
}

function rsResumeTrigger() {
  rsEnter_("resume", RS_TRIGGER_BUDGET_MS, 20000, { continueOnly: true });
}

function rsEnter_(kind, budget, wait, opts) {
  return rsWithEntry_(function () {
  var lock = LockService.getUserLock();
  if (!lock.tryLock(wait)) {
    rsLog_("lock-busy", { kind: kind });
    return { busy: true };
  }
  rsPropsFresh_(); // what other executions saved before the lock was ours
  try {
    rsLog_("run-start", { kind: kind });
    if (kind === "poll") {
      try {
        rsNotePollRun_();
      } catch (errPoll) {
        try { console.error("[rebelsync-trigger] could not record the automatic run"); } catch (errLog) {}
      }
      try {
        rsRecheckReconnect_();
      } catch (err0) {}
    }
    rsMigrateIdentityEntry_();
    rsRunLocked_(budget, opts);
    return { busy: false };
  } catch (err) {
    rsRecordRunError_(err, kind);
    return { busy: false };
  } finally {
    lock.releaseLock();
  }
  });
}

// 0.3.18: the account-ID migration before a run (lock already held). A
// different Google ID than on record throws and stops the run; anything else
// leaves the migration for the next entry.
function rsMigrateIdentityEntry_() {
  try {
    rsMigrateIdentity_();
  } catch (err) {
    if (err && err.rsIdentity) throw err;
    rsLog_("identity-migration-failed", {});
  }
}

function rsMovePaused_() {
  try { return rsUserProps_().getProperty("rs_move_paused") === "1"; } catch (err) { return false; }
}

function rsAuthHoldActive_() {
  try { return rsUserProps_().getProperty("rs_auth_hold") === "1"; } catch (err) { return false; }
}

// Backoff for automatic retries after a non-sign-in failure: 15, 30, 60, 120
// minutes, then it waits for Try again. Sign-in failures wait for Reconnect.
var RS_AUTO_RESUME_MAX = 4;
var RS_AUTO_RESUME_BASE_MS = 15 * 60 * 1000;

function rsAutoResumeDelay_(job) {
  if (!job || job.phase !== "error" || !job.resumePhase || job.authError) return -1;
  var n = job.autoResumes || 0;
  if (n >= RS_AUTO_RESUME_MAX) return -1;
  var wait = RS_AUTO_RESUME_BASE_MS * Math.pow(2, n);
  var since = Date.now() - (Date.parse(job.erroredAt || "") || 0);
  return Math.max(0, wait - since);
}

function rsRecordRunError_(err, kind) {
  rsLog_("run-error", { kind: kind, auth: !!(err && err.rsAuth) });
  rsUsage_("run_error", { reason: rsUsageReason_(err) });
  rsFlushHistory_(); // rows for writes that did happen before the error
  RS_PLAN_UNSAVED = false;
  try {
    var state = rsLoadState_();
    state.job = state.job || rsEmptyJob_();
    var phase = state.job.phase;
    state.job.failures = (state.job.failures || 0) + 1;
    state.job.lastError = rsPublicError_(err);
    if (err && err.rsAuth) {
      // Retrying cannot fix a sign-in problem. Stop, resumable, until Reconnect.
      if (RS_BUSY_PHASES[phase]) state.job.resumePhase = phase;
      state.job.phase = "error";
      state.job.authError = true;
    } else if (state.job.failures >= 3 || !RS_BUSY_PHASES[phase]) {
      if (RS_BUSY_PHASES[phase]) state.job.resumePhase = phase;
      state.job.phase = "error";
      state.job.authError = false;
    }
    if (state.job.phase === "error") {
      state.job.erroredAt = new Date().toISOString();
      rsNotifyFailureOnce_(state.job.lastError);
      if (!state.job.runRowError && String(state.job.resumePhase || "").indexOf("preview") !== 0) {
        rsWriteRunRow_(state, "error");
        state.job.runRowError = true;
      }
    }
    rsSaveState_(state);
    rsPublishProgress_(state);
    if (state.job.phase !== "error") rsEnsureResumeTrigger_();
    else {
      var delay = rsAutoResumeDelay_(state.job);
      if (delay >= 0) rsEnsureResumeTrigger_(Math.max(60 * 1000, delay));
    }
  } catch (inner) {
    rsProgressSet_({ status: "error", phase: "error", message: rsPublicError_(err) });
  }
}

// Called at the start of every run. A run that stopped on a non-sign-in error
// picks up where it left off once its backoff has passed.
function rsMaybeAutoResume_(state) {
  var job = state.job;
  if (rsAutoResumeDelay_(job) !== 0) return false;
  var count = (job.autoResumes || 0) + 1;
  rsResumeAfterError_(state);
  state.job.autoResumes = count;
  rsLog_("auto-resume", { attempt: count, phase: state.job.phase });
  return true;
}

function rsWebCall_(fn) {
  return rsWithEntry_(function () {
    rsRequireUser_();
    var lock = LockService.getUserLock();
    if (!lock.tryLock(4000)) {
      return { busy: true, progress: rsProgressGet_(), message: "Sync is already running." };
    }
    rsPropsFresh_();
    try {
      return fn();
    } catch (err) {
      throw new Error(rsPublicError_(err));
    } finally {
      lock.releaseLock();
    }
  });
}

function rsRequireUser_() {
  var active = "";
  var effective = "";
  try {
    active = Session.getActiveUser().getEmail() || "";
  } catch (err) {
    active = "";
  }
  try {
    effective = Session.getEffectiveUser().getEmail() || "";
  } catch (err2) {
    effective = "";
  }
  if (active && effective && active.toLowerCase() !== effective.toLowerCase()) {
    throw new Error("Open the web app that runs as you, not the OAuth receiver.");
  }
  if (!effective) throw new Error("Sign in to Google, then open RebelSync again.");
}

function rsResumeAfterError_(state) {
  if (!state.job || state.job.phase !== "error") return;
  state.job.phase = state.job.resumePhase || (state.approvedAt ? "ready" : "idle");
  state.job.resumePhase = "";
  state.job.failures = 0;
  state.job.lastError = "";
  state.job.authError = false;
  state.job.erroredAt = "";
  state.job.autoResumes = 0;
}

// A reconnect notice is stored on the last run. Once no account still needs
// reconnect, that copy must go away. Account rows and the banner would disagree.
function rsClearAuthStopIfHealed_(state) {
  if (!state || !state.job || !state.job.authError) return false;
  var stuck = false;
  rsLoadAccounts_().forEach(function (account) {
    if (account && account.status === "reconnect") stuck = true;
  });
  if (stuck) return false;
  if (state.job.phase === "error") rsResumeAfterError_(state);
  else {
    state.job.authError = false;
    if (String(state.job.lastError || "").indexOf("Reconnect") === 0) state.job.lastError = "";
  }
  try { rsUserProps_().deleteProperty("rs_auth_hold"); } catch (errHold) {}
  return true;
}

// 0.3.13e: Disconnect and Change main never wait for a run. An account that
// leaves mid-run is taken out of the run here: its reads, bookmarks, pending
// creates and label retries are dropped, and every later step
// skips its writes (rsAccountGone_). The run then finishes with the others.
// A change it missed is picked up by the next sync of that account, if it
// comes back. Nothing is requested from Google.
function rsAccountGone_(accountId) {
  if (!accountId || accountId === "primary") return false;
  try {
    var accounts = rsLoadAccounts_();
    // A list without its main is unreadable or mid-write: never drop on that.
    if (!accounts.some(function (account) { return account && account.role === "primary"; })) return false;
    return !accounts.some(function (account) { return account && account.accountId === accountId; });
  } catch (err) {
    return false; // cannot tell: treat it as connected
  }
}

function rsDropIdFromCursor_(cursor, accountId, indexField, pageField) {
  if (!cursor || !Array.isArray(cursor.accountIds)) return;
  var at = cursor.accountIds.indexOf(accountId);
  if (at < 0) return;
  cursor.accountIds.splice(at, 1);
  var index = cursor[indexField] || 0;
  if (at < index) cursor[indexField] = index - 1;
  else if (at === index && pageField) cursor[pageField] = "";
}

function rsDropAccountFromJobs_(state, accountId) {
  var job = state.job;
  if (job) {
    var cursor = job.cursor || null;
    if (cursor) {
      rsDropIdFromCursor_(cursor, accountId, "accountIndex", "pageToken");
      if (job.phase === "mint_token") {
        // mintIndex walks the same list; its page token belongs to that account.
        var mintAt = (cursor.mintIndex || 0);
        cursor.mintIndex = Math.min(mintAt, cursor.accountIds.length);
        cursor.mintPage = "";
      }
      ["pages", "counts", "totals", "fullReconcile", "fetched"].forEach(function (field) {
        if (cursor[field]) delete cursor[field][accountId];
      });
      if (cursor.audit && cursor.audit.drift) delete cursor.audit.drift[accountId];
    }
    if (job.pendingTokens) delete job.pendingTokens[accountId];
    if (job.groupRetry) delete job.groupRetry[accountId];
    if (job.createPending && job.createPending.accountId === accountId) delete job.createPending;
    [job.created, job.failedCreates].forEach(function (map) {
      Object.keys(map || {}).forEach(function (linkId) { if (map[linkId]) delete map[linkId][accountId]; });
    });
    // A large delete waiting for approval may have come from this account
    // (for example it was emptied). Drop it: nothing is deleted anywhere.
    if (job.phase === "needs_delete_confirm") {
      job.pendingDeletesFileId = "";
      job.counts = job.counts || {};
      job.counts.needsDeleteConfirm = 0;
      job.phase = rsCommitsSyncToken_(job.mode) || state.approvedAt ? "commit_token" : "mint_token";
    }
    // A preview that included it is out of date; the page offers a new one.
    if (job.phase === "preview_ready" && state.preview && (state.preview.accountIds || []).indexOf(accountId) >= 0) {
      if (state.preview.listsFileId) { try { rsDeleteDriveFile_(state.preview.listsFileId); } catch (err) {} }
      state.preview = null;
      state.firstSyncChoices = null;
      state.job = rsEmptyJob_();
      state.job.phase = state.approvedAt ? "ready" : "idle";
    }
    if (state.job.foreign) delete state.job.foreign[accountId];
  }
  if (state.claim) delete state.claim[accountId];
}

// A preview, or a trigger resuming one, only finishes that preview. It never
// starts a scheduled sync.
function rsPreviewRun_(state, opts) {
  if (opts && opts.previewOnly) return true;
  var phase = String((state.job && state.job.phase) || "");
  return phase === "preview_fetch" || phase === "preview_plan";
}

function rsStopForRevoked_(state, emails) {
  state.job = state.job || rsEmptyJob_();
  if (RS_BUSY_PHASES[state.job.phase]) state.job.resumePhase = state.job.phase;
  state.job.phase = "error";
  state.job.authError = true;
  var different = typeof RS_IDENTITY_MISMATCH !== "undefined" ? RS_IDENTITY_MISMATCH : [];
  var plain = emails.filter(function (email) { return different.indexOf(email) < 0; });
  var parts = different.map(function (email) { return email + " is a different Google account now. Reconnect it."; });
  if (plain.length) parts.push("Reconnect " + plain.join(", ") + ".");
  state.job.lastError = parts.join(" ");
  try { rsUserProps_().setProperty("rs_auth_hold", "1"); } catch (errHold) {}
  rsNotifyFailureOnce_(state.job.lastError);
  rsSaveState_(state);
  rsPublishProgress_(state);
  return state;
}

function rsRecentHeartbeat_(withinMs) {
  var raw = "";
  try { raw = rsUserProps_().getProperty("rs_heartbeat") || ""; } catch (err) { return false; }
  var at = Date.parse(raw);
  if (!(at > 0)) return false;
  return Date.now() - at < withinMs;
}

function rsRunLocked_(budget, opts) {
  var started = Date.now();
  var state = (opts && opts.state) || rsLoadState_();
  // 0.3.13e: this account stopped syncing (Change main, or the user picked
  // the other main), possibly while the previous slice ran. Nothing more runs.
  if (rsMovePaused_()) {
    try { rsClearResumeTriggers_(); } catch (errResume) {}
    return state;
  }
  var revoked = rsRefreshSecondaryGrants_();
  if (revoked.length) return rsStopForRevoked_(state, revoked);
  var pruned = rsPruneGoneAccounts_(state);
  if (rsClearAuthStopIfHealed_(state) || pruned) {
    rsSaveState_(state);
    rsPublishProgress_(state);
  }
  var guard = 0;
  if (!(opts && opts.previewOnly)) rsMaybeAutoResume_(state);
  var stallBefore = rsStallSignatures_(state);
  var previewRun = rsPreviewRun_(state, opts);
  var didContacts = previewRun;
  while (Date.now() - started < budget && guard < 80) {
    guard++;
    if (budget - (Date.now() - started) < 4000) break;
    var phase = (state.job && state.job.phase) || "idle";
    var action = "break";
    var stepAt = Date.now();
    if (phase === "preview_fetch" || phase === "backup_fetch" || phase === "delta_fetch") action = rsFetchSlice_(state, started, budget);
    else if (phase === "preview_plan" || phase === "plan_apply" || phase === "delta_plan") action = rsPlanSlice_(state, started, budget);
    else if (phase === "apply") action = rsApplySlice_(state, started, budget);
    else if (phase === "mint_token") action = rsMintSlice_(state, started, budget);
    else if (phase === "commit_token") action = rsCommitSlice_(state, started, budget);
    else if (rsWaitsForMainChoice_(state)) break;
    else if (!(opts && opts.continueOnly) && !didContacts && (phase === "ready" || phase === "idle") && state.approvedAt && rsBaselinedIds_(state).length >= 2) {
      if (budget - (Date.now() - started) < 8000) break;
      didContacts = true;
      rsBeginDelta_(state);
      action = "continue";
    } else break;
    rsLog_("step", { phase: phase, next: (state.job && state.job.phase) || "", action: action, ms: Date.now() - stepAt });
    rsPublishProgress_(state, true);
    if (action !== "continue") break;
  }
  rsNoteStall_(state, stallBefore, budget);
  if (rsMovePaused_()) {
    // Stopped while this slice ran: no trigger is armed again.
    try { rsClearResumeTriggers_(); } catch (errResume) {}
    try { rsClearHandler_("rsPollTrigger"); } catch (errPoll) {}
  } else rsTouchTriggers_(state);
  state.job.failures = 0;
  if (state.job.phase !== "error" && !state.autoSyncError && !state.resumeError) state.job.lastError = "";
  // 0.3.11: no mid-run Runs row; History rows of this call go in one append.
  if (state.job.phase === "error" && state.job.runId && !state.job.runRowError && String(state.job.resumePhase || "").indexOf("preview") !== 0) {
    rsWriteRunRow_(state, "error");
    state.job.runRowError = true;
  }
  rsFlushHistory_();
  rsSaveState_(state);
  rsPublishProgress_(state);
  var heartbeatBefore = "";
  try { heartbeatBefore = rsUserProps_().getProperty("rs_heartbeat") || ""; } catch (errBeat) {}
  var heartbeatNow = new Date().toISOString();
  rsUserProps_().setProperty("rs_heartbeat", heartbeatNow);
  rsUsageActiveDay_(heartbeatBefore, heartbeatNow, state); // 0.3.23 (Usage.js)
  rsLog_("slice", { phase: (state.job && state.job.phase) || "", ms: Date.now() - started, budget: budget });
  return state;
}

// 0.3.13e: a run is judged by progress, never by the clock. A run keeps going
// for as long as each slice gets something done, however slow Google is. It
// stops only after RS_STALL_MAX trigger slices in a row change nothing. Web
// calls (short budget) neither count nor reset: one can end before its first
// step while a trigger slice has the time it needs.
var RS_STALL_MAX = 3;
var RS_STALL_MIN_BUDGET_MS = 60000;
var RS_STALL_SKIP = { lastError: 1, failures: 1, stalls: 1, message: 1, activeEmail: 1, activeIndex: 1, activeAccountId: 1, activeKind: 1, activeMode: 1, batchCounted: 1, erroredAt: 1, autoResumes: 1 };

function rsStallSignature_(job) {
  if (!job) return "";
  return JSON.stringify(job, function (key, value) { return RS_STALL_SKIP[key] ? undefined : value; });
}

function rsStallSignatures_(state) {
  return {
    contacts: RS_BUSY_PHASES[(state.job && state.job.phase) || ""] ? rsStallSignature_(state.job) : "",
  };
}

function rsNoteStall_(state, before, budget) {
  if (!before || !(budget >= RS_STALL_MIN_BUDGET_MS)) return;
  var job = state.job || {};
  if (before.contacts && RS_BUSY_PHASES[job.phase || ""]) {
    job.stalls = rsStallSignature_(job) === before.contacts ? (job.stalls || 0) + 1 : 0;
    if (job.stalls >= RS_STALL_MAX) {
      rsLog_("run-stalled", { phase: job.phase, slices: job.stalls });
      job.resumePhase = job.phase;
      job.phase = "error";
      job.authError = false;
      job.stalls = 0;
      job.autoResumes = RS_AUTO_RESUME_MAX; // Try again resumes it; nothing retries on its own
      job.erroredAt = new Date().toISOString();
      job.lastError = "RebelSync stopped because this sync made no progress " + RS_STALL_MAX + " times in a row. Use Try again; if it stops again, use Settings → Start contacts sync over.";
      rsNotifyFailureOnce_(job.lastError);
    }
  } else if (job.stalls) job.stalls = 0;
}

// 0.3.13: the job as it was before this call began a delta run (memory only).
var RS_PRE_DELTA_JOB = null;

function rsBeginDelta_(state) {
  var accountIds = rsBaselinedIds_(state);
  var priorJob = JSON.stringify(state.job || rsEmptyJob_());
  var missingToken = accountIds.some(function (accountId) {
    return !(state.syncTokens[accountId] && state.syncTokens[accountId].token);
  });
  state.job = rsEmptyJob_();
  state.job.phase = "delta_fetch";
  state.job.mode = rsDeltaReadMode_(missingToken);
  state.job.runId = Utilities.getUuid();
  state.job.startedAt = new Date().toISOString();
  state.job.cursor = rsCursor_(accountIds);
  state.job.counts = { done: 0, total: 0, create: 0, fill: 0, update: 0, trash: 0 };
  RS_PRE_DELTA_JOB = { runId: state.job.runId, text: priorJob };
  rsProbeContacts_(state);
}

// 0.3.22: the first sync-token page of every account is read in one
// UrlFetchApp.fetchAll round trip when a delta run begins, so a run with no
// changes waits for one round trip instead of one per account. rsFetchSlice_
// takes a reply instead of asking again only for the same account, the same
// sync token and the first page, once, in this call. Only 200 replies are
// kept; anything else (401, 410, 429, 5xx) is asked again by the slice code,
// which handles it as before. Memory only.
var RS_PROBE = {};
function rsProbeKey_(accountId, syncToken) {
  return accountId + "|" + syncToken;
}

function rsProbeContacts_(state) {
  RS_PROBE = {};
  var job = state && state.job;
  var cursor = job && job.cursor;
  if (!cursor || job.phase !== "delta_fetch") return;
  var requests = [];
  var keys = [];
  (cursor.accountIds || []).forEach(function (accountId) {
    var record = state.syncTokens && state.syncTokens[accountId];
    var token = record && record.token;
    if (!token || (cursor.fullReconcile && cursor.fullReconcile[accountId]) || rsTokenTooOld_(record)) return;
    if (rsAccountGone_(accountId)) return;
    var access = "";
    try { access = rsAccessTokenFor_(accountId); } catch (err) { return; }
    if (!access) return;
    requests.push({ url: rsConnectionsUrl_("", token), method: "get", muteHttpExceptions: true, headers: { Authorization: "Bearer " + access } });
    keys.push(rsProbeKey_(accountId, token));
  });
  if (requests.length < 2) return; // one account: no gain over the normal path
  var responses;
  rsNoteFetch_(requests.length);
  try { responses = UrlFetchApp.fetchAll(requests); } catch (err) { return; }
  (responses || []).forEach(function (raw, i) {
    var response;
    try { response = rsReadResponse_(raw); } catch (errRead) { return; }
    if (response.status === 200 && response.body) RS_PROBE[keys[i]] = response;
  });
}

function rsTakeProbe_(accountId, pageToken, syncToken) {
  if (pageToken || !syncToken) return null;
  var key = rsProbeKey_(accountId, syncToken);
  var response = RS_PROBE[key] || null;
  if (response) delete RS_PROBE[key];
  return response;
}

function rsCursor_(accountIds) {
  return {
    accountIndex: 0,
    pageToken: "",
    pages: {},
    counts: {},
    accountIds: accountIds,
    fullReconcile: {},
    opIndex: 0,
    mintIndex: 0,
    mintPage: "",
  };
}

function rsStartPreview_() {
  var accounts = rsOkAccounts_();
  if (accounts.length < 2) throw new Error("Connect at least two Google accounts first.");
  var state = rsLoadState_();
  if (RS_BUSY_PHASES[(state.job && state.job.phase) || ""]) return state;
  if (state.job && state.job.phase === "error" && state.job.resumePhase) {
    if (state.job.resumePhase.indexOf("preview") !== 0) {
      throw new Error("A sync stopped partway. Use Try again on the Sync page.");
    }
    rsResumeAfterError_(state);
    rsSaveState_(state);
    return state;
  }
  state.preview = null;
  state.job = rsEmptyJob_();
  state.job.phase = "preview_fetch";
  state.job.mode = "first";
  state.job.runId = Utilities.getUuid();
  state.job.startedAt = new Date().toISOString();
  state.job.cursor = rsCursor_(accounts.map(function (account) { return account.accountId; }));
  state.job.counts = { done: 0, total: 0 };
  rsSaveState_(state);
  rsPublishProgress_(state);
  return state;
}

// choices.dismissed lists review detail ids the person dismissed. Everything
// else on the review screen is approved ("Add all" sends an empty list).
function rsStartApprove_(choices) {
  var state = rsLoadState_();
  if (RS_BUSY_PHASES[(state.job && state.job.phase) || ""]) return state;
  if (!state.preview || !state.preview.at) throw new Error("Preview the sync before approving it.");
  if (Date.now() - Date.parse(state.preview.at) > 24 * 60 * 60 * 1000) throw new Error("That preview is out of date. Preview again.");
  if (state.preview.build !== RS_BUILD) throw new Error("RebelSync was updated since that preview. Preview again.");
  var ids = rsOkAccounts_().map(function (account) { return account.accountId; }).sort();
  if (JSON.stringify(ids) !== JSON.stringify((state.preview.accountIds || []).slice().sort())) {
    throw new Error("The connected accounts changed. Preview again.");
  }
  rsEnsureFolder_(true);
  rsEnsureSheet_(true);
  state.firstSyncChoices = rsFirstSyncChoices_(choices);
  // 0.3.13e: a new sync that stops partway leaves its own stamps behind; a
  // later preview must not take them for another main's (Mains.js).
  if (!state.links || !Object.keys(state.links).length) {
    state.claim = state.claim || {};
    if (!state.claim["*"]) state.claim["*"] = "relink";
  }
  state.job = rsEmptyJob_();
  state.job.phase = "backup_fetch";
  state.job.mode = "first";
  state.job.runId = Utilities.getUuid();
  state.job.startedAt = new Date().toISOString();
  state.job.cursor = rsCursor_(ids);
  state.job.counts = { done: 0, total: 0, create: 0, fill: 0, update: 0, trash: 0 };
  var appended = rsAppendSheet_("Runs", [[state.job.runId, state.job.startedAt, "", "first", "backup", 0, 0, 0, 0, "Backup started before any contact write"]]);
  state.job.runsRow = rsRowFromRange_(appended && appended.updates && appended.updates.updatedRange);
  rsSaveState_(state);
  rsPublishProgress_(state);
  rsUsage_("approve", { accounts: rsUsageBucket_(ids.length) });
  return state;
}

function rsFirstSyncChoices_(choices) {
  var dismissed = {};
  var list = (choices && choices.dismissed) || [];
  if (!Array.isArray(list)) list = [];
  list.slice(0, 50000).forEach(function (id) {
    var text = String(id || "");
    if (text && text.length <= 800) dismissed[text] = 1;
  });
  return { dismissed: dismissed };
}

// Discards a ready preview without writing anything. Accounts that were never
// approved stay out of automatic sync; an already approved sync keeps running.
function rsCancelPreview_() {
  var state = rsLoadState_();
  var phase = (state.job && state.job.phase) || "idle";
  if (RS_BUSY_PHASES[phase]) throw new Error("A sync is running. Wait for it to finish.");
  if (state.preview && state.preview.listsFileId) {
    try { rsDeleteDriveFile_(state.preview.listsFileId); } catch (err) {}
  }
  state.preview = null;
  state.firstSyncChoices = null;
  if (phase === "preview_ready" || phase === "idle" || phase === "ready") {
    state.job = rsEmptyJob_();
    state.job.phase = state.approvedAt ? "ready" : "idle";
  }
  rsSaveState_(state);
  rsPublishProgress_(state);
  rsLog_("preview-cancelled", {});
  return state;
}

// A preview from an older build or older than a day is never shown. Drop it
// quietly so the page just offers a new preview. Nothing in Contacts changes.
function rsDropStalePreview_(state, nowMs) {
  var phase = (state && state.job && state.job.phase) || "idle";
  if (phase !== "preview_ready" || rsPreviewFresh_(state.preview, nowMs || Date.now(), RS_BUILD)) return false;
  if (state.preview && state.preview.listsFileId) {
    try { rsDeleteDriveFile_(state.preview.listsFileId); } catch (err) {}
  }
  state.preview = null;
  state.firstSyncChoices = null;
  state.job = rsEmptyJob_();
  state.job.phase = state.approvedAt ? "ready" : "idle";
  rsSaveState_(state);
  rsPublishProgress_(state);
  rsLog_("preview-expired", {});
  return true;
}

// Page-open wrapper: only drop under the user lock, after re-reading state, so a
// run that is starting cannot race it. Returns the state to render.
function rsDropStalePreviewLocked_(state) {
  var phase = (state && state.job && state.job.phase) || "idle";
  if (phase !== "preview_ready" || rsPreviewFresh_(state.preview, Date.now(), RS_BUILD)) return state;
  var lock = LockService.getUserLock();
  if (!lock.tryLock(2000)) return state;
  rsPropsFresh_();
  try {
    var fresh = rsLoadState_();
    rsDropStalePreview_(fresh, Date.now());
    return fresh;
  } finally {
    lock.releaseLock();
  }
}

// The full review lists for the saved preview, read from Drive.
function rsPreviewLists_() {
  var state = rsLoadState_();
  if (!state.preview || !state.preview.listsFileId) return { create: [], fill: [], unlinked: [], separate: [] };
  return rsReadJsonFile_(state.preview.listsFileId) || { create: [], fill: [], unlinked: [], separate: [] };
}

function rsFetchSlice_(state, started, budget) {
  var job = state.job;
  var cursor = job.cursor;
  while (cursor.fetched && cursor.accountIndex < cursor.accountIds.length && cursor.fetched[cursor.accountIds[cursor.accountIndex]]) cursor.accountIndex++;
  if (cursor.accountIndex >= cursor.accountIds.length) {
    if (job.phase === "delta_fetch") {
      // F: the daily metadata audit (once per run, after the delta read).
      if (!cursor.audit && rsAuditDue_(state) && !rsAnyFull_(cursor)) cursor.audit = { index: 0, drift: {} };
      if (cursor.audit && !cursor.audit.done) return rsAuditSlice_(state, started, budget);
      // C: nothing changed anywhere. Skip planning and the links copy; the
      // new sync tokens are committed as usual.
      if (!rsAnyFull_(cursor) && !rsCountedPeople_(cursor) && !job.pendingDeletesFileId) {
        // 0.3.13: when this call started the run, put the job back as it was
        // and keep the stored sync tokens (they still return every later
        // change). Nothing is written; only rs_heartbeat records the check.
        if (RS_PRE_DELTA_JOB && RS_PRE_DELTA_JOB.runId === job.runId && !rsPageFileIds_([].concat.apply([], Object.keys(cursor.pages || {}).map(function (id) { return cursor.pages[id] || []; }))).length) {
          state.job = JSON.parse(RS_PRE_DELTA_JOB.text);
          RS_PRE_DELTA_JOB = null;
          rsLog_("no-changes", { kept: 1 });
          return "pause";
        }
        rsDeleteCursorFiles_(state);
        job.counts.total = 0;
        job.noChanges = true;
        job.phase = rsCommitsSyncToken_(job.mode) ? "commit_token" : "mint_token";
        rsLog_("no-changes", {});
        return "continue";
      }
    }
    job.phase = job.phase === "preview_fetch" ? "preview_plan" : job.phase === "backup_fetch" ? "plan_apply" : "delta_plan";
    return "continue";
  }
  if (budget - (Date.now() - started) < 8000) return "pause";
  var accountId = cursor.accountIds[cursor.accountIndex];
  var account = rsAccountById_(accountId);
  job.activeEmail = account ? account.email : "";
  job.activeIndex = cursor.accountIndex;
  var storedToken = (state.syncTokens[accountId] && state.syncTokens[accountId].token) || "";
  if (job.phase === "delta_fetch" && !storedToken) cursor.fullReconcile[accountId] = true;
  // E: Google expires sync tokens after about 7 days. Read in full before that.
  if (job.phase === "delta_fetch" && storedToken && !cursor.pageToken && !cursor.fullReconcile[accountId] && rsTokenTooOld_(state.syncTokens[accountId])) {
    cursor.fullReconcile[accountId] = true;
    job.mode = "full re-read";
    rsLog_("token-aged", { index: cursor.accountIndex });
  }
  var mode = rsFullReread_(job.phase, !!cursor.fullReconcile[accountId], storedToken);
  if (job.phase === "delta_fetch" && mode.full) job.mode = "full re-read";
  if (job.phase === "delta_fetch" && !cursor.pageToken) rsLog_("read-mode", { full: mode.full ? 1 : 0, index: cursor.accountIndex });
  var syncToken = mode.token;
  var response = (job.phase === "delta_fetch" && rsTakeProbe_(accountId, cursor.pageToken || "", syncToken)) ||
    rsWithAccountToken_(accountId, function (token) {
      return rsListConnectionPage_(token, cursor.pageToken || "", syncToken);
    });
  if (rsSyncTokenExpired_(response)) {
    rsPageFileIds_(cursor.pages[accountId]).forEach(rsDeleteDriveFile_);
    cursor.pages[accountId] = [];
    cursor.counts[accountId] = 0;
    cursor.fullReconcile[accountId] = true;
    cursor.pageToken = "";
    delete state.syncTokens[accountId];
    if (job.phase === "delta_fetch") job.mode = "full re-read";
    rsLog_("sync-token-expired", {});
    return "continue";
  }
  if (response.status !== 200 || !response.body) {
    var who = account && account.email ? " for " + account.email : "";
    if (rsAuthFailure_(response)) {
      // A real sign-in problem: mark the account, keep the run resumable.
      rsMarkStatus_(accountId, "reconnect", "auth_failed");
      job.resumePhase = job.phase;
      job.phase = "error";
      job.authError = true;
      job.lastError = "Reconnect the account" + who + ", then use Try again.";
      rsNotifyFailureOnce_(job.lastError);
      return "pause";
    }
    // Anything else is retried by the next run and never touches the connection.
    rsLog_("read-failed", { status: response.status, reason: rsErrorReasons_(response.body).join(",") });
    throw new Error("RebelSync could not read contacts" + who + ". It will try again.");
  }
  var people = response.body.connections || [];
  var prefix = job.phase === "preview_fetch" ? "preview" : job.phase === "backup_fetch" ? "backup" : "delta";
  var pageNumber = cursor.pages[accountId] ? cursor.pages[accountId].length : 0;
  if (!cursor.pages[accountId]) cursor.pages[accountId] = [];
  cursor.pages[accountId].push(rsKeepPage_(job, prefix, accountId, pageNumber, account, people));
  cursor.counts[accountId] = (cursor.counts[accountId] || 0) + people.length;
  if (!cursor.totals) cursor.totals = {};
  var reported = Number(response.body.totalItems || response.body.totalPeople || 0);
  if (reported > 0 && !syncToken) cursor.totals[accountId] = reported;
  cursor.pageToken = response.body.nextPageToken || "";
  if (response.body.nextSyncToken) job.pendingTokens[accountId] = response.body.nextSyncToken;
  job.counts.done = rsCountedPeople_(cursor);
  if (!cursor.pageToken) {
    var completedFull = job.phase !== "delta_fetch" || !!cursor.fullReconcile[accountId];
    if (completedFull && !(cursor.counts[accountId] || 0) && state.baselined[accountId] && rsMemberCount_(state, accountId) > 0) {
      job.phase = "error";
      job.lastError = "RebelSync stopped because an account that already had contacts came back empty. Nothing was deleted.";
      rsNotifyFailureOnce_(job.lastError);
      return "pause";
    }
    cursor.accountIndex++;
    cursor.pageToken = "";
  }
  // 0.3.11: no save per page. Nothing is committed until the tokens are, so a
  // crash here reads again from the last saved point.
  if (prefix === "backup") rsSaveState_(state); // the first sync's backup files must be on record
  return "continue";
}

// ---- Fetched pages (0.3.11) ---------------------------------------------------
// A page is kept in memory ({m}) during the call. A save turns it into {p}
// (inline in the core, when small) or a Drive file ID (spill). First-sync
// backup pages are always files: they are the backup.
var RS_PAGE_MEM = {};
var RS_INLINE_MAX = 48 * 1024;

function rsKeepPage_(job, prefix, accountId, pageNumber, account, people) {
  var name = prefix + "-" + job.runId + "-" + accountId + "-" + pageNumber + ".json";
  if (prefix === "backup") {
    var fileId = rsDriveCreateJson_(name, { accountId: accountId, email: account ? account.email : "", fetchedAt: new Date().toISOString(), people: people });
    RS_PAGE_MEM[fileId] = people;
    return fileId;
  }
  RS_PAGE_MEM[name] = people;
  return { m: name };
}

function rsPagePeople_(entry) {
  if (!entry) return [];
  if (typeof entry === "string") {
    if (RS_PAGE_MEM[entry]) return RS_PAGE_MEM[entry];
    var file = rsReadJsonFile_(entry);
    return (file && file.people) || [];
  }
  if (entry.p) return entry.p;
  if (entry.m && RS_PAGE_MEM[entry.m]) return RS_PAGE_MEM[entry.m];
  throw new Error("RebelSync lost a page it had read. It will read again.");
}

function rsPageFileIds_(list) {
  return (list || []).filter(function (entry) { return typeof entry === "string"; });
}

// Called by rsSaveState_: every page the saved core points at must be durable.
function rsSpillPages_(state) {
  var job = state && state.job;
  var pages = job && job.cursor && job.cursor.pages;
  if (!pages) return;
  var inline = 0;
  Object.keys(pages).forEach(function (accountId) {
    (pages[accountId] || []).forEach(function (entry) { if (entry && entry.p) inline += JSON.stringify(entry.p).length; });
  });
  Object.keys(pages).forEach(function (accountId) {
    pages[accountId] = (pages[accountId] || []).map(function (entry) {
      if (!entry || typeof entry === "string" || !entry.m) return entry;
      var people = RS_PAGE_MEM[entry.m];
      if (!people) throw new Error("RebelSync lost a page it had read. It will read again.");
      var size = JSON.stringify(people).length;
      if (inline + size <= RS_INLINE_MAX) {
        inline += size;
        return { p: people };
      }
      var fileId = rsDriveCreateJson_(entry.m, { accountId: accountId, fetchedAt: new Date().toISOString(), people: people });
      RS_PAGE_MEM[fileId] = people;
      return fileId;
    });
  });
}

// ---- Plan blobs (ops, links patch) (0.3.11) ------------------------------------
// Small ones live in the core (job.opsInline / job.linksInline); big ones in a
// Drive file. Either way the copy in memory is used for the rest of the call.
var RS_BLOB_MEM = {};

function rsPutJobBlob_(job, kind, value, fileName) {
  var text = JSON.stringify(value);
  var idField = kind + "FileId";
  var inlineField = kind + "Inline";
  if (text.length <= RS_INLINE_MAX) {
    job[inlineField] = value;
    job[idField] = "";
  } else {
    job[inlineField] = null;
    job[idField] = rsDriveCreateJson_(fileName, value);
  }
  RS_BLOB_MEM[job.runId + "|" + kind] = value;
}

function rsGetJobBlob_(job, kind) {
  var key = job.runId + "|" + kind;
  if (RS_BLOB_MEM[key]) return RS_BLOB_MEM[key];
  if (job[kind + "Inline"]) return job[kind + "Inline"];
  var fileId = job[kind + "FileId"];
  if (!fileId) return null;
  var value = rsReadJsonFile_(fileId);
  if (value) RS_BLOB_MEM[key] = value;
  return value;
}

function rsHasJobBlob_(job, kind) {
  return !!(job[kind + "FileId"] || job[kind + "Inline"] || RS_BLOB_MEM[job.runId + "|" + kind]);
}

function rsDropJobBlobs_(job) {
  ["ops", "links"].forEach(function (kind) {
    var fileId = job[kind + "FileId"];
    if (fileId) { try { rsDeleteDriveFile_(fileId); } catch (err) {} }
    delete RS_BLOB_MEM[job.runId + "|" + kind];
  });
}

// Set after planning; the first write batch saves the plan (one save, merged).
var RS_PLAN_UNSAVED = false;

// Per-call memory. Apps Script starts every call fresh; this makes the test
// harness (one VM, many calls) behave the same way.
function rsResetCallMemory_() {
  RS_PAGE_MEM = {};
  RS_BLOB_MEM = {};
  RS_PLAN_UNSAVED = false;
  RS_GROUP_DIR_MEM = {};
  RS_HISTORY_BUF = [];
  RS_RUNS_BUF = [];
  RS_CONTACT_FULL = {};
  RS_VERIFY_STORE = false;
  RS_TRIGGERS_MEM = null;
  RS_PROGRESS_LAST = null;
  RS_PRE_DELTA_JOB = null;
  RS_PROBE = {};
}

function rsPlanSlice_(state, started, budget) {
  if (budget - (Date.now() - started) < 12000) return "pause";
  var loaded = rsLoadFetchedPeople_(state);
  var region = rsLoadSettings_().region;
  var groupInfo = rsLoadGroupInfo_(state.job.cursor.accountIds || []);
  rsMigrateBornOn_(state);
  var changes = state.job.phase === "delta_plan" ? rsChangesFromFetch_(state, loaded) : null;
  if (changes) changes = rsConfirmMergeAbsences_(state.links, changes, region);
  state.job.activeEmail = "";
  RS_PLAN_OBSERVED_AT = Date.parse(state.job.startedAt || "") || Date.now();
  // 0.3.13e: never rewrite another RebelSync main's stamps (no ping-pong).
  // A claim (Mains.js) is the user's choice to write this main's stamps.
  var skip = rsClaimSkip_(state);
  var take = rsClaimTake_(state);
  var foreign = state.job.phase === "delta_plan" ? [] : rsForeignInRead_(loaded, state.links, skip);
  if (foreign.length) return rsStopForForeign_(state, foreign);
  var plan = state.job.phase === "delta_plan"
    ? rsPlanChanges(state.links, changes, state.job.cursor.accountIds, region, groupInfo, state.unlinked || {}, take)
    : rsPlanFirstSync(loaded, state.job.cursor.accountIds, region, groupInfo, state.links, state.job.phase === "plan_apply" ? state.firstSyncChoices : null, take);
  foreign = rsForeignAccounts_(plan.foreign, skip);
  if (foreign.length) return rsStopForForeign_(state, foreign);
  if (state.job.phase === "preview_plan") {
    if (state.preview && state.preview.listsFileId) {
      try { rsDeleteDriveFile_(state.preview.listsFileId); } catch (errOld) {}
    }
    // Full lists can be thousands of rows. They live in a Drive file in the
    // RebelSync folder (drive.file), not in the saved state.
    var listsFileId = rsDriveCreateJson_("preview-" + state.job.runId + ".json", plan.lists);
    state.preview = {
      at: new Date().toISOString(),
      build: RS_BUILD,
      counts: plan.counts,
      byAccount: rsPreviewByAccount_(plan),
      samples: plan.samples,
      note: plan.note,
      listsFileId: listsFileId,
      accountIds: (state.job.cursor.accountIds || []).slice().sort(),
    };
    rsDeleteCursorFiles_(state);
    state.job.phase = "preview_ready";
    state.job.counts = plan.counts || {};
    rsUsage_("preview_shown", { accounts: rsUsageBucket_(state.preview.accountIds.length), added: rsUsageBucket_((plan.counts || {}).create), filled: rsUsageBucket_((plan.counts || {}).fill) });
    return "pause";
  }
  rsPutJobBlob_(state.job, "ops", plan.ops, "ops-" + state.job.runId + ".json");
  // 0.3.9: only the links this run changes (the full map was ~10 MB).
  rsPutJobBlob_(state.job, "links", rsLinksPatch_(state.links, plan.links), "links-" + state.job.runId + ".json");
  state.job.pendingDeletesFileId = plan.pendingDeletes
    ? rsDriveCreateJson_("deletes-" + state.job.runId + ".json", plan.pendingDeletes.trashes)
    : "";
  state.job.unlinked = plan.unlinked || {};
  state.job.cursor.opIndex = 0;
  state.job.cursor.opTotals = rsOpTotals_(plan.ops);
  state.job.cursor.kindTotals = rsKindTotals_(plan.ops);
  state.job.cursor.opDone = {};
  state.job.cursor.kindDone = {};
  state.job.counts.total = plan.ops.length;
  state.job.counts.done = 0;
  state.job.counts.create = plan.counts.create || 0;
  state.job.counts.fill = plan.counts.fill || 0;
  state.job.counts.update = plan.counts.update || 0;
  state.job.counts.trash = plan.counts.trash || 0;
  state.job.counts.needsDeleteConfirm = plan.pendingDeletes ? plan.pendingDeletes.total : 0;
  state.job.cursor.grouped = true;
  if (state.job.phase === "delta_plan") rsDeleteCursorFiles_(state);
  if (plan.ops.length) state.job.phase = "apply";
  else if (plan.pendingDeletes) {
    state.job.phase = "needs_delete_confirm";
    rsUsage_("breaker_tripped", { contacts: rsUsageBucket_(plan.pendingDeletes.total) });
  }
  else {
    // 0.3.9: a plan with nothing to write still updates links (refreshed
    // etags from echoes, unlinked cards, a remaining duplicate taking over a
    // deleted card). 0.3.8 dropped those; commit them before the token.
    rsCommitLinks_(state);
    state.job.phase = rsCommitsSyncToken_(state.job.mode) ? "commit_token" : "mint_token";
  }
  // 0.3.11: no save here. The first write batch saves the plan before it
  // writes; a plan that needs the user (delete confirm) is saved at the end
  // of the call.
  RS_PLAN_UNSAVED = plan.ops.length > 0;
  return "continue";
}

// Stops the run before any write and names the account. The fix is one
// choice in Accounts (Mains.js). Reads are kept, so Try again after the
// choice re-plans without reading again.
function rsStopForForeign_(state, accountIds) {
  var job = state.job;
  job.foreign = {};
  var names = [];
  accountIds.forEach(function (accountId) {
    var email = accountId === "primary" ? rsMainEmail_() : rsEmailFor_(accountId);
    job.foreign[accountId] = email || "";
    if (accountId !== "primary") names.push(email || "a connected account");
  });
  job.resumePhase = job.phase;
  job.phase = "error";
  job.autoResumes = RS_AUTO_RESUME_MAX;
  job.erroredAt = new Date().toISOString();
  if (job.foreign.primary && !state.approvedAt) {
    // This account's own contacts carry another main's stamps: it is most
    // likely that main's secondary.
    job.lastError = "This account is already synced by another RebelSync main account. Open RebelSync there, or see Help if you changed or lost that main account.";
  } else {
    if (job.foreign.primary) names.unshift(rsMainEmail_() || "This account");
    job.lastError = names.join(", ") + (names.length > 1 ? " are" : " is") + " also synced by another RebelSync main account. Open Accounts and choose which main account to keep.";
  }
  rsLog_("foreign-stamps", { accounts: accountIds.length });
  rsSaveState_(state);
  return "pause";
}

// While the contacts sync waits for that choice, no new sync starts.
function rsWaitsForMainChoice_(state) {
  var job = state && state.job;
  return !!(job && job.phase === "error" && job.foreign && Object.keys(job.foreign).length);
}

function rsKindTotals_(ops) {
  var totals = {};
  (ops || []).forEach(function (op) { var key = op.accountId + "|" + rsOpKind_(op); totals[key] = (totals[key] || 0) + 1; });
  return totals;
}

// 0.3.8: count a batch as soon as Google has accepted the write and
// publish it, before labels and the History sheet, so the page keeps up.
function rsNoteWritten_(state, count) {
  var job = state.job;
  if (!job || job.batchCounted) return;
  job.batchCounted = count;
  var cursor = job.cursor || {};
  var acct = job.activeAccountId || "";
  cursor.opDone = cursor.opDone || {};
  cursor.kindDone = cursor.kindDone || {};
  cursor.opDone[acct] = (cursor.opDone[acct] || 0) + count;
  var key = acct + "|" + (job.activeKind || "");
  cursor.kindDone[key] = (cursor.kindDone[key] || 0) + count;
  try { rsPublishProgress_(state, true); } catch (err) {}
}

function rsOpTotals_(ops) {
  var totals = {};
  (ops || []).forEach(function (op) { totals[op.accountId] = (totals[op.accountId] || 0) + 1; });
  return totals;
}

// Per account for the decision panel: contacts to add, contacts that gain
// details, and cards left unlinked in that account.
function rsPreviewByAccount_(plan) {
  var out = {};
  function row(accountId) {
    if (!out[accountId]) out[accountId] = { create: 0, fill: 0, unlinked: 0, separate: 0 };
    return out[accountId];
  }
  Object.keys(plan.byAccount || {}).forEach(function (accountId) {
    row(accountId).create = plan.byAccount[accountId].create || 0;
    row(accountId).fill = plan.byAccount[accountId].fill || 0;
  });
  ((plan.lists && plan.lists.unlinked) || []).forEach(function (item) { row(item.accountId).unlinked++; });
  ((plan.lists && plan.lists.separate) || []).forEach(function (item) { row(item.accountId).separate++; });
  return out;
}

// A survivor in this batch may be the only trace of a Merge & fix. Read the
// other same-account card that shares its email or phone. Append a delete
// only when that card is already gone, so two live contacts are never merged here.
function rsConfirmMergeAbsences_(links, changes, region) {
  var probes = rsSuspectMergeAbsences_(links, changes, region);
  if (!probes.length) return changes || [];
  var names = {};
  probes.forEach(function (probe) {
    if (!names[probe.accountId]) names[probe.accountId] = [];
    names[probe.accountId].push(probe.resourceName);
  });
  var foundByAccount = {};
  var failed = false;
  Object.keys(names).forEach(function (accountId) {
    if (failed) return;
    try {
      foundByAccount[accountId] = rsWithAccountToken_(accountId, function (token) {
        return rsBatchGetPresence_(token, names[accountId]);
      }) || {};
    } catch (err) {
      failed = true;
      rsLog_("merge-probe-failed", {});
    }
  });
  if (failed) return changes || [];
  var extra = rsMergeDeletesFromProbe_(probes, foundByAccount);
  if (extra.length) rsLog_("merge-absent", { count: extra.length });
  return (changes || []).concat(extra);
}

function rsApplySlice_(state, started, budget) {
  var ops = rsGetJobBlob_(state.job, "ops") || [];
  var index = state.job.cursor.opIndex || 0;
  if (!state.job.cursor.grouped) {
    ops = rsGroupRemainingOps(ops, index);
    if (state.job.opsFileId) rsDriveUpdateJson_(state.job.opsFileId, ops);
    else state.job.opsInline = ops;
    RS_BLOB_MEM[state.job.runId + "|ops"] = ops;
    state.job.cursor.grouped = true;
    rsSaveState_(state);
    rsLog_("ops-grouped", { done: index, total: ops.length });
  }
  if (index >= ops.length) {
    if (rsRetryDeferredGroups_(state, started, budget) === "pause") return "pause";
    return rsAfterApply_(state);
  }
  if (rsAccountGone_(ops[index].accountId)) {
    var gone = ops[index].accountId;
    while (index < ops.length && ops[index].accountId === gone) index++;
    state.job.cursor.opIndex = index;
    state.job.counts.done = index;
    rsLog_("ops-skipped-gone", { to: index });
    return "continue";
  }
  var accountId = ops[index].accountId;
  var opName = ops[index].op;
  var kind = rsOpKind_(ops[index]);
  var batch = [];
  while (index + batch.length < ops.length && batch.length < RS_BATCH_SIZE) {
    var candidate = ops[index + batch.length];
    if (candidate.accountId !== accountId || rsOpKind_(candidate) !== kind) break;
    batch.push(candidate);
  }
  // 0.3.13b: the time a batch needs scales with its size (15 s for a full
  // batch of 200). A small batch no longer ends a web call early: every extra
  // call costs a core save, and a call that ends before the links commit
  // downloads the links file again.
  if (budget - (Date.now() - started) < rsApplyNeedMs_(batch.length)) return "pause";
  var region = rsLoadSettings_().region;
  var writing = rsAccountById_(accountId);
  state.job.activeEmail = writing ? writing.email : "";
  state.job.activeAccountId = accountId;
  state.job.activeKind = kind;
  state.job.activeMode = (ops[index].mode || "full");
  state.job.batchCounted = 0;
  if (!state.job.cursor.opTotals || !state.job.cursor.kindTotals) {
    state.job.cursor.opTotals = rsOpTotals_(ops.slice(index));
    state.job.cursor.kindTotals = rsKindTotals_(ops.slice(index));
  }
  if (!state.job.cursor.opDone) state.job.cursor.opDone = {};
  if (!state.job.cursor.kindDone) state.job.cursor.kindDone = {};
  rsPublishProgress_(state, true);
  // 0.3.11: the one save before writing. Creates always (createPending is set
  // inside rsApplyCreates_ and saved there); other batches only when the plan
  // itself is not on record yet.
  if (opName !== "create" && RS_PLAN_UNSAVED) {
    rsSaveState_(state);
    RS_PLAN_UNSAVED = false;
  }
  var token = rsAccessTokenFor_(accountId);
  var directory = rsGroupDirectoryCached_(accountId, token);
  if (opName === "create") rsApplyCreates_(state, token, directory, batch, region);
  else if (opName === "update") rsApplyUpdates_(state, token, directory, batch, region);
  else if (opName === "trash") rsApplyTrashes_(state, token, batch);
  state.job.cursor.opIndex = index + batch.length;
  // Batches that wrote nothing (all already done) still count once.
  if (!state.job.batchCounted) rsNoteWritten_(state, batch.length);
  state.job.batchCounted = 0;
  state.job.counts.done = state.job.cursor.opIndex;
  state.job.counts.total = ops.length;
  // 0.3.11: no save after a create or update batch. Its results ride on the
  // next batch's save (or the final one); updates and labels are safe to
  // repeat. A trash batch is saved: repeating it would add its Deleted rows
  // (the restore list) twice.
  if (opName === "trash") rsSaveState_(state);
  Utilities.sleep(200);
  return "continue";
}

var RS_APPLY_NEED_MIN_MS = 6000;
var RS_APPLY_NEED_PER_OP_MS = 45;
function rsApplyNeedMs_(size) {
  return Math.min(15000, RS_APPLY_NEED_MIN_MS + RS_APPLY_NEED_PER_OP_MS * (size || 0));
}

// Contact group list, once per call per account.
var RS_GROUP_DIR_MEM = {};
function rsGroupDirectoryCached_(accountId, token) {
  if (!RS_GROUP_DIR_MEM[accountId]) RS_GROUP_DIR_MEM[accountId] = rsGroupDirectory_(token);
  return RS_GROUP_DIR_MEM[accountId];
}

// History rows are buffered and appended once per call.
var RS_HISTORY_BUF = [];
// 0.3.13h: accounts Google said are at the contact limit, for this run only
// (memory, never saved). The next run tries once again.
var RS_CONTACT_FULL = {};
function rsQueueHistory_(rows) {
  (rows || []).forEach(function (row) { RS_HISTORY_BUF.push(row); });
}
// 0.3.22: a finished run's Runs row waits here too, so a call that changed
// something writes its History rows and its Runs row in one request.
var RS_RUNS_BUF = [];
function rsFlushHistory_() {
  if (!RS_HISTORY_BUF.length && !RS_RUNS_BUF.length) return;
  var rows = RS_HISTORY_BUF;
  var runs = RS_RUNS_BUF;
  RS_HISTORY_BUF = [];
  RS_RUNS_BUF = [];
  try {
    rsAppendSheets_([{ title: "History", rows: rows }, { title: "Runs", rows: runs }]);
  } catch (err) {
    if (rows.length) rsLog_("history-failed", { rows: rows.length });
    if (runs.length) rsLog_("run-log-failed", {});
  }
}

// 0.3.9: creates are not idempotent. Before a create request the link ids are
// saved as pending; if the run stops before the result is saved (crash,
// timeout, lost response), the next run finds contacts already carrying those
// RebelSync ids in that account and adopts them instead of creating again.
function rsRecoverCreates_(state, token) {
  var pending = state.job.createPending;
  if (!pending || !pending.accountId) return;
  var wanted = {};
  (pending.linkIds || []).forEach(function (id) { wanted[id] = 1; });
  var found = 0;
  var pageToken = "";
  do {
    var url = "https://people.googleapis.com/v1/people/me/connections?personFields=metadata,clientData,userDefined&pageSize=1000&sources=READ_SOURCE_TYPE_CONTACT" + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
    var response = rsFetch_(url, { token: token });
    if (rsAuthFailure_(response)) throw rsAuthError_("A connected account needs to be reconnected to add contacts.");
    if (response.status !== 200 || !response.body) throw new Error("RebelSync could not check for contacts it may have added. It will try again.");
    (response.body.connections || []).forEach(function (person) {
      var linkId = rsContactStamp(person);
      if (!linkId || !wanted[linkId] || (person.metadata && person.metadata.deleted)) return;
      if (!state.job.created[linkId]) state.job.created[linkId] = {};
      if (state.job.created[linkId][pending.accountId]) return;
      state.job.created[linkId][pending.accountId] = { resourceName: person.resourceName, etag: rsContactSourceEtag(person), updated: rsPersonUpdatedMs(person) || Date.now() };
      found++;
    });
    pageToken = response.body.nextPageToken || "";
  } while (pageToken);
  rsLog_("create-recovered", { pending: (pending.linkIds || []).length, found: found });
  delete state.job.createPending;
  // 0.3.11: no save here; the next save carries it (repeating this is safe).
}

function rsApplyCreates_(state, token, directory, batch) {
  var todo = [];
  var region = rsLoadSettings_().region;
  if (!state.job.created) state.job.created = {};
  if (state.job.createPending && state.job.createPending.accountId === batch[0].accountId) rsRecoverCreates_(state, token);
  batch.forEach(function (op) {
    var prior = state.job.created && state.job.created[op.linkId] && state.job.created[op.linkId][op.accountId];
    if (prior && prior.resourceName) {
      var already = rsProject(null, op.desired, op.linkId, "fill", region, directory.info);
      rsQueueGroups_(directory, prior.resourceName, already.groupsToAdd.concat(rsSourceLabels_(op)), []);
      return;
    }
    todo.push(op);
  });
  var history = [];
  var failed = 0;
  if (todo.length) {
    var created;
    var notes = [];
    var accountId = todo[0].accountId;
    if (RS_CONTACT_FULL[accountId]) {
      // 0.3.13h: Google already said this account is full in this run: no request.
      created = todo.map(function () { return null; });
      todo.forEach(function (op, i) { notes[i] = "limit"; });
    } else {
      state.job.createPending = { accountId: accountId, linkIds: todo.map(function (op) { return op.linkId; }) };
      // The one save per create batch: the plan, earlier results and the
      // pending creates go on record before Google is asked to create.
      rsSaveState_(state);
      RS_PLAN_UNSAVED = false;
      var response = rsBatchCreatePeople_(token, todo.map(function (op) {
        return rsSubstanceToPerson(op.desired, op.linkId);
      }));
      var full = false;
      if (response.status === 200 && response.body) created = response.body.createdPeople || [];
      else if (rsAuthFailure_(response)) throw rsAuthError_("A connected account needs to be reconnected to add contacts.");
      else if (rsContactLimit_(response)) {
        // 0.3.13h: the account is at Google's contact limit. Skip every create
        // to it for the rest of this run; updates and other accounts go on.
        full = true;
        created = todo.map(function () { return null; });
        todo.forEach(function (op, i) { notes[i] = "limit"; });
      } else if (rsRetryable_(response)) throw new Error("Google did not accept new contacts right now. RebelSync will try again.");
      else {
        // One unacceptable contact rejects the whole batch. Create one at a
        // time so only that contact is skipped.
        rsLog_("create-batch-rejected", { status: response.status, reason: rsErrorReasons_(response.body).join(","), size: todo.length });
        created = todo.map(function (op, i) {
          if (full) {
            notes[i] = "limit";
            return null;
          }
          var one = rsBatchCreatePeople_(token, [rsSubstanceToPerson(op.desired, op.linkId)]);
          if (rsAuthFailure_(one)) throw rsAuthError_("A connected account needs to be reconnected to add contacts.");
          if (one.status !== 200 && rsRetryable_(one)) throw new Error("Google did not accept new contacts right now. RebelSync will try again.");
          if (one.status !== 200) {
            if (rsContactLimit_(one)) full = true;
            notes[i] = rsWriteRefusal_(one) || "other";
          }
          return one.status === 200 && one.body ? (one.body.createdPeople || [])[0] : null;
        });
      }
      rsNoteWritten_(state, batch.length);
      if (full) {
        RS_CONTACT_FULL[accountId] = true;
        rsLog_("create-contact-limit", { accountId: accountId });
        // One History row for the account, not one per contact.
        history.push(rsHistoryRow_(state, rsAccountById_(accountId), {}, "create-failed", rsSkipNote_("limit", "create")));
      }
    }
    var account = rsAccountById_(todo[0].accountId);
    todo.forEach(function (op, i) {
      var item = created[i];
      if (!rsContactWriteOk_(item)) {
        failed++;
        if (!state.job.failedCreates) state.job.failedCreates = {};
        if (!state.job.failedCreates[op.linkId]) state.job.failedCreates[op.linkId] = {};
        state.job.failedCreates[op.linkId][op.accountId] = true;
        if (notes[i] !== "limit") history.push(rsHistoryRow_(state, account, op, "create-failed", rsSkipNote_(notes[i] === "other" ? "" : notes[i] || "", "create")));
        return;
      }
      if (!state.job.created[op.linkId]) state.job.created[op.linkId] = {};
      state.job.created[op.linkId][op.accountId] = {
        resourceName: item.person.resourceName,
        etag: rsContactSourceEtag(item.person),
        updated: rsPersonUpdatedMs(item.person) || Date.now(),
      };
      var projected = rsProject(null, op.desired, op.linkId, "fill", region, directory.info);
      rsQueueGroups_(directory, item.person.resourceName, projected.groupsToAdd.concat(rsSourceLabels_(op)), []);
      history.push(rsHistoryRow_(state, account, op, "create", "Added" + (op.sourceAccountId ? " from " + rsEmailFor_(op.sourceAccountId) : "")));
    });
  }
  rsNoteSkipped_(state, "contact", failed);
  delete state.job.createPending;
  // 0.3.11: the results are saved by the next batch's save or the final one.
  // A crash before that leaves createPending on record: rsRecoverCreates_.
  rsQueueHistory_(history);
  rsNoteSkipped_(state, "group", rsFlushGroups_(token, directory));
  rsDeferGroups_(state, batch[0].accountId, directory);
}

function rsApplyUpdates_(state, token, directory, batch, region) {
  var fresh = rsBatchGetPeople_(token, batch.map(function (op) { return op.resourceName; }).filter(Boolean));
  var contacts = {};
  var pending = [];
  batch.forEach(function (op) {
    var person = fresh[op.resourceName];
    if (!person) {
      pending.push({ op: op, missing: true });
      return;
    }
    var built = rsBuildUpdate_(op, person, region, directory.info);
    pending.push({ op: op, built: built, skip: !built.write && !built.groupsOnly });
    if (built.write) {
      if (!contacts[built.mask]) contacts[built.mask] = {};
      contacts[built.mask][op.resourceName] = built.body;
    }
  });
  if (Object.keys(contacts).length) {
    // One request per distinct field mask: a mask applies to every contact in a request.
    var results = {};
    Object.keys(contacts).forEach(function (mask) {
      var response = rsBatchUpdatePeople_(token, contacts[mask], mask);
      if (rsAuthFailure_(response)) throw rsAuthError_("A connected account needs to be reconnected to update contacts.");
      var got = response.status === 200 && response.body ? response.body.updateResult || {} : {};
      Object.keys(got).forEach(function (name) { results[name] = got[name]; });
    });
    rsNoteWritten_(state, batch.length);
    pending.forEach(function (item) {
      if (item.skip || item.missing || !item.built.write) return;
      var result = results && results[item.op.resourceName];
      if (result && rsContactWriteOk_(result)) return;
      rsRetryUpdate_(token, item, region, directory);
    });
  }
  var history = [];
  var failed = 0;
  var account = rsAccountById_(batch[0].accountId);
  pending.forEach(function (item) {
    var built = item.built || { groupsToAdd: [], groupsToRemove: [] };
    if (item.failed) {
      failed++;
      history.push(rsHistoryRow_(state, account, item.op, "update-failed", item.failNote || "The contact was not updated."));
      return;
    }
    if (!item.missing) rsQueueGroups_(directory, item.op.resourceName, built.groupsToAdd.concat(item.skip ? [] : rsSourceLabels_(item.op)), built.groupsToRemove);
    if (!item.skip) history.push(rsHistoryRow_(state, account, item.op, item.missing ? "missing" : "update", item.missing ? "Contact was already gone" : "Updated"));
    // A planned fill that needed no write gets no "filled from" label. Say so,
    // so the History sheet explains a label count below the preview count.
    if (item.skip && !item.missing && (item.op.additions || []).length) {
      state.job.counts.fillNoop = (state.job.counts.fillNoop || 0) + 1;
      history.push(rsHistoryRow_(state, account, item.op, "fill-noop", "The details were already there. Nothing written, no label."));
    }
    if (!item.skip && !item.missing) history = history.concat(rsAdditionRows_(state, account, item.op));
  });
  rsNoteSkipped_(state, "contact", failed);
  rsQueueHistory_(history);
  rsNoteSkipped_(state, "group", rsFlushGroups_(token, directory));
  rsDeferGroups_(state, batch[0].accountId, directory);
}

function rsEmailFor_(accountId) {
  var account = accountId ? rsAccountById_(accountId) : null;
  return account && account.email ? account.email : "";
}

// The source label a write adds in its own account: "RebelSync from <email>"
// on a created copy, "RebelSync filled from <email>" on a first-sync fill.
function rsSourceLabels_(op) {
  if (!op) return [];
  if (op.op === "create") return [rsMarkerLabel_("from", rsEmailFor_(op.sourceAccountId))];
  if (op.op === "update" && op.mode === "fill" && !op.stampOnly && (op.additions || []).length) {
    var from = (op.fillFrom && op.fillFrom.length) ? op.fillFrom : [""];
    return from.map(function (accountId) { return rsMarkerLabel_("filled", rsEmailFor_(accountId)); });
  }
  return [];
}

// One History row per detail a first sync added, so each one can be found and
// undone. The value itself is not written: the note holds the field, a short
// hash of the normalized value, and the account it came from.
function rsAdditionRows_(state, account, op) {
  return (op.additions || []).map(function (addition) {
    return rsHistoryRow_(state, account, op, "fill-add", rsAdditionNote_(addition, rsEmailFor_(addition.from)));
  });
}

// 0.3.8: send only the fields that change (plus clientData for the
// hidden id). A stamp-only write is "clientData" alone, so names, numbers,
// birthdays, notes, and their order are never rewritten.
function rsBuildUpdate_(op, person, region, groupInfo) {
  var projected = rsProject(person, op.desired, op.linkId, op.mode || "full", region, groupInfo);
  var current = rsExtractSubstance(person, region, groupInfo);
  var fields = rsChangedApiFields_(current, projected.resulting);
  if (rsContactStamp(person) !== op.linkId) fields.push("clientData");
  var etag = rsContactSourceEtag(person);
  var body = { resourceName: person.resourceName, etag: person.etag || etag, metadata: { sources: [{ type: "CONTACT", etag: etag }] } };
  fields.forEach(function (field) { body[field] = projected.body[field]; });
  projected.body = body;
  projected.mask = fields.join(",");
  projected.write = !!(etag && fields.length);
  projected.groupsOnly = !!(etag && !fields.length && (projected.groupsToAdd.length || projected.groupsToRemove.length));
  return projected;
}

function rsRetryUpdate_(token, item, region, directory) {
  var person = rsBatchGetPeople_(token, [item.op.resourceName])[item.op.resourceName];
  if (!person) return;
  var fresh = rsExtractSubstance(person, region, directory.info);
  var merged = rsMergeOngoing(
    item.op.base || item.op.desired || rsEmptySubstance(),
    item.op.desired || rsEmptySubstance(),
    fresh,
    true,
    true,
    item.op.updated || 0,
    rsPersonUpdatedMs(person) || Date.now(),
  );
  var retry = rsClone_(item.op);
  retry.desired = merged;
  var built = rsBuildUpdate_(retry, person, region, directory.info);
  item.built = built;
  if (!built.write) {
    item.skip = true;
    item.failed = false;
    return;
  }
  var response = rsBatchUpdatePeople_(token, rsOneContact_(item.op.resourceName, built.body), built.mask);
  var result = response && response.status === 200 && response.body && response.body.updateResult
    ? response.body.updateResult[item.op.resourceName]
    : null;
  if (response && rsAuthFailure_(response)) throw rsAuthError_("A connected account needs to be reconnected to update contacts.");
  if (response && response.status !== 200 && rsRetryable_(response)) throw new Error("Google did not accept contact updates right now. RebelSync will try again.");
  if (!response || response.status !== 200 || !rsContactWriteOk_(result)) {
    item.failed = true;
    item.failNote = rsDataTooLarge_(response)
      ? "Too large for Google Contacts with the other account's details. This account keeps its own version."
      : rsContactLimit_(response)
        ? rsSkipNote_("limit", "update")
        : "The contact was not updated.";
    return;
  }
  item.failed = false;
  item.built = built;
}

// 0.3.13h: why Google refused one contact write ("" = no known reason).
function rsWriteRefusal_(response) {
  if (rsDataTooLarge_(response)) return "large";
  if (rsContactLimit_(response)) return "limit";
  return "";
}

// 0.3.13h: the plain History note for a contact Google would not save. The
// contact stays as it is in its own account; editing it there, or Start
// contacts sync over, tries again.
function rsSkipNote_(why, kind) {
  if (why === "large") return "Google wouldn't save this contact: it is too large. Skipped; the rest of the sync continued.";
  if (why === "limit" && kind === "update") return "Google wouldn't update this contact: this account has reached Google's 25,000-contact limit (contacts in Google Contacts trash count too). Skipped; the rest of the sync continued.";
  if (why === "limit") return "This account has reached Google's 25,000-contact limit (contacts in Google Contacts trash count too). RebelSync is not adding contacts to it for the rest of this sync; the Sync page shows how many were skipped. Updates and the other accounts continue. The next sync tries once again.";
  return kind === "update" ? "The contact was not updated." : "The contact was not created. Skipped.";
}

function rsOneContact_(resourceName, body) {
  var contacts = {};
  contacts[resourceName] = body;
  return contacts;
}

function rsApplyTrashes_(state, token, batch) {
  var names = batch.map(function (op) { return op.resourceName; });
  var response = rsBatchTrashPeople_(token, names);
  if (response.status !== 200) {
    names.forEach(function (resourceName) {
      var one = rsBatchTrashPeople_(token, [resourceName]);
      if (one.status !== 200 && one.status !== 404) throw new Error("RebelSync could not move a contact to trash.");
    });
  }
  rsNoteWritten_(state, batch.length);
  var account = rsAccountById_(batch[0].accountId);
  var deletedRows = [];
  var history = [];
  var when = new Date();
  batch.forEach(function (op) {
    var entryId = "del_" + Utilities.getUuid().replace(/-/g, "").slice(0, 12);
    var person = rsSubstanceToPerson(op.desired || rsEmptySubstance(), op.linkId);
    var groups = ((op.desired && op.desired.groups) || []).map(function (item) { return item.value || item.key; });
    deletedRows.push([
      entryId,
      when.toISOString(),
      account && account.email ? account.email : "",
      op.linkId || "",
      op.resourceName || "",
      op.displayName || "",
      op.primaryEmail || "",
      rsStorePersonPayload_({ person: person, groups: groups, accountId: (account && account.accountId) || op.accountId || "" }),
      new Date(when.getTime() + RS_DELETE_HOLD_MS).toISOString(),
      "",
    ]);
    history.push(rsHistoryRow_(state, account, op, "trash", "Moved to Google Contacts trash"));
  });
  // The restore copies are written after the trash. A crash in between loses
  // only the Deleted-tab rows; the contacts stay in Google Contacts trash.
  rsAppendSheet_("Deleted", deletedRows);
  rsQueueHistory_(history);
}

function rsQueueGroups_(directory, resourceName, add, remove) {
  directory.queue = directory.queue || { add: {}, remove: {} };
  (add || []).forEach(function (name) {
    var group = directory.ensure(name);
    if (!group) {
      // The contact is already written; only this label is missing. Count it
      // and keep going rather than failing the whole batch.
      directory.skipped = (directory.skipped || 0) + 1;
      return;
    }
    if (!directory.queue.add[group.resourceName]) directory.queue.add[group.resourceName] = [];
    directory.queue.add[group.resourceName].push(resourceName);
  });
  (remove || []).forEach(function (name) {
    var key = rsFold_(name).toLowerCase();
    var resource = "";
    Object.keys(directory.info).forEach(function (candidate) {
      var info = directory.info[candidate];
      if (info && !info.system && rsFold_(info.name).toLowerCase() === key) resource = candidate;
    });
    if (!resource) return;
    if (!directory.queue.remove[resource]) directory.queue.remove[resource] = [];
    directory.queue.remove[resource].push(resourceName);
  });
}

function rsFlushGroups_(token, directory) {
  var queue = directory.queue || { add: {}, remove: {} };
  var skipped = 0;
  var names = {};
  Object.keys(queue.add || {}).concat(Object.keys(queue.remove || {})).forEach(function (id) {
    names[id] = 1;
  });
  Object.keys(names).forEach(function (resourceName) {
    var add = queue.add[resourceName] || [];
    var remove = queue.remove[resourceName] || [];
    var step = 200;
    var length = Math.max(add.length, remove.length, 1);
    for (var i = 0; i < length; i += step) {
      var addSlice = add.slice(i, i + step);
      var removeSlice = remove.slice(i, i + step);
      if (!addSlice.length && !removeSlice.length) continue;
      var response = rsModifyGroupMembers_(token, resourceName, addSlice, removeSlice);
      if (rsGroupModifyOk_(response)) {
        // A 200 can still leave members out: Google lists contacts it could
        // not see yet (often ones created a moment ago) in notFoundResourceNames.
        var missing = rsGroupMembersNotFound_(response, addSlice.concat(removeSlice));
        if (!missing.length) continue;
        rsLog_("group-members-not-found", { count: missing.length, finalPass: directory.finalPass ? 1 : 0 });
        if (directory.finalPass) {
          missing.forEach(function (member) {
            var isAdd = addSlice.indexOf(member) >= 0;
            var again = rsModifyGroupMembers_(token, resourceName, isAdd ? [member] : [], isAdd ? [] : [member]);
            if (!rsGroupModifyOk_(again) || rsGroupMembersNotFound_(again, [member]).length) skipped++;
          });
        } else {
          directory.deferred = directory.deferred || [];
          missing.forEach(function (member) {
            directory.deferred.push({ group: resourceName, member: member, add: addSlice.indexOf(member) >= 0 });
          });
        }
        continue;
      }
      if (rsAuthFailure_(response)) throw rsAuthError_("A connected account needs to be reconnected to update its labels.");
      rsLog_("group-modify-failed", {
        status: response ? response.status : 0,
        reason: rsErrorReasons_(response && response.body).join(","),
        add: addSlice.length,
        remove: removeSlice.length,
      });
      if (directory.finalPass) {
        // Last chance: one contact at a time so one bad member cannot block the rest.
        addSlice.concat(removeSlice).forEach(function (member) {
          var isAdd = addSlice.indexOf(member) >= 0;
          var one = rsModifyGroupMembers_(token, resourceName, isAdd ? [member] : [], isAdd ? [] : [member]);
          if (!rsGroupModifyOk_(one) || rsGroupMembersNotFound_(one, [member]).length) skipped++;
        });
      } else {
        // Freshly created contacts can take a moment to be visible to label
        // changes. Defer these and retry them after the rest of the apply.
        directory.deferred = directory.deferred || [];
        addSlice.forEach(function (member) { directory.deferred.push({ group: resourceName, member: member, add: true }); });
        removeSlice.forEach(function (member) { directory.deferred.push({ group: resourceName, member: member, add: false }); });
      }
    }
  });
  directory.queue = { add: {}, remove: {} };
  var total = skipped + (directory.skipped || 0);
  directory.skipped = 0;
  return total;
}

function rsDeferGroups_(state, accountId, directory) {
  var deferred = directory.deferred || [];
  directory.deferred = [];
  if (!deferred.length) return;
  state.job.groupRetry = state.job.groupRetry || {};
  state.job.groupRetry[accountId] = (state.job.groupRetry[accountId] || []).concat(deferred);
}

// After every op is applied, retry deferred label assignments once per
// account. Whatever still fails is counted as skipped; the contacts are kept.
// Bounded: each account's queue is removed from state and saved before its one
// retry, so a run that stops mid-retry and resumes never retries it again, and
// the final pass never defers anything. The queue lives in state.job, so the
// next run starts empty.
function rsRetryDeferredGroups_(state, started, budget) {
  var pending = state.job.groupRetry || {};
  var accounts = Object.keys(pending);
  for (var i = 0; i < accounts.length; i++) {
    if (started && budget && budget - (Date.now() - started) < 30000) return "pause";
    var accountId = accounts[i];
    var items = pending[accountId] || [];
    delete pending[accountId];
    state.job.groupRetry = pending;
    if (rsAccountGone_(accountId)) continue;
    rsSaveState_(state);
    var token = rsAccessTokenFor_(accountId);
    var directory = { queue: { add: {}, remove: {} }, finalPass: true };
    items.forEach(function (item) {
      var side = item.add ? directory.queue.add : directory.queue.remove;
      if (!side[item.group]) side[item.group] = [];
      if (side[item.group].indexOf(item.member) < 0) side[item.group].push(item.member);
    });
    rsNoteSkipped_(state, "group", rsFlushGroups_(token, directory));
    rsSaveState_(state);
  }
  return "done";
}

function rsGroupModifyOk_(response) {
  return !!response && (response.status === 200 || response.status === 204);
}

// Members of this request that Google reported as not found.
function rsGroupMembersNotFound_(response, members) {
  var body = response && response.body;
  var missing = (body && body.notFoundResourceNames) || [];
  if (!missing.length) return [];
  var asked = {};
  (members || []).forEach(function (member) { asked[member] = 1; });
  return missing.filter(function (member) { return asked[member]; });
}


function rsNoteSkipped_(state, kind, count) {
  if (!count) return;
  state.job.counts = state.job.counts || {};
  var key = kind === "group" ? "groupSkipped" : "contactSkipped";
  state.job.counts[key] = (state.job.counts[key] || 0) + count;
}

function rsAfterApply_(state) {
  if (state.job.pendingDeletesFileId) {
    rsCommitLinks_(state);
    state.job.phase = "needs_delete_confirm";
    rsUsage_("breaker_tripped", { contacts: rsUsageBucket_(state.job.counts && state.job.counts.needsDeleteConfirm) });
    return "pause";
  }
  if (state.job.afterTrash) {
    var trashes = rsGetJobBlob_(state.job, "ops") || [];
    trashes.forEach(function (op) {
      if (op && op.op === "trash" && op.linkId) delete state.links[op.linkId];
    });
  } else {
    rsCommitLinks_(state);
  }
  state.job.phase = rsCommitsSyncToken_(state.job.mode) ? "commit_token" : "mint_token";
  return "continue";
}

function rsCommitLinks_(state) {
  if (!rsHasJobBlob_(state.job, "links")) return;
  if (state.job.unlinked) state.unlinked = state.job.unlinked;
  if (state.job.mode === "first") {
    if (state.preview && state.preview.listsFileId) {
      try { rsDeleteDriveFile_(state.preview.listsFileId); } catch (err) {}
    }
    state.preview = null;
    state.firstSyncChoices = null;
  }
  var saved = rsGetJobBlob_(state.job, "links") || {};
  var links = saved.kind === "rebelsync-links-patch" ? rsApplyLinksPatch_(state.links, saved) : saved;
  state.links = rsRetireGoneAccounts_(rsDropFailedCreates_(rsMergeCreatedMembers_(links, state.job.created || {}), state.job.failedCreates || {}));
}

// A plan made before an account left still lists it; drop it on commit.
function rsRetireGoneAccounts_(links) {
  var gone = {};
  Object.keys(links || {}).forEach(function (linkId) {
    Object.keys((links[linkId] && links[linkId].members) || {}).forEach(function (accountId) {
      if (gone[accountId] === undefined) gone[accountId] = rsAccountGone_(accountId);
    });
  });
  var out = links;
  Object.keys(gone).forEach(function (accountId) { if (gone[accountId]) out = rsRetireContactAccount_(out, accountId); });
  return out;
}

function rsLinksPatch_(before, after) {
  var upserts = {};
  var deletes = [];
  var prior = before || {};
  Object.keys(after || {}).forEach(function (id) {
    if (!prior[id] || JSON.stringify(prior[id]) !== JSON.stringify(after[id])) upserts[id] = after[id];
  });
  Object.keys(prior).forEach(function (id) { if (!(after && id in after)) deletes.push(id); });
  return { kind: "rebelsync-links-patch", upserts: upserts, deletes: deletes };
}

// Applies a plan's patch to a copy of the current links (idempotent, so a
// repeated commit after a crash gives the same result).
function rsApplyLinksPatch_(current, patch) {
  var next = {};
  Object.keys(current || {}).forEach(function (id) { next[id] = current[id]; });
  (patch.deletes || []).forEach(function (id) { delete next[id]; });
  Object.keys(patch.upserts || {}).forEach(function (id) { next[id] = rsClone_(patch.upserts[id]); });
  return next;
}

function rsAnyFull_(cursor) {
  var full = (cursor && cursor.fullReconcile) || {};
  return Object.keys(full).some(function (id) { return !!full[id]; });
}

function rsEmailsByAccount_() {
  var map = {};
  rsLoadAccounts_().forEach(function (account) {
    if (account && account.accountId && account.email) map[account.accountId] = account.email;
  });
  return map;
}

function rsReadHistoryForBirth_() {
  var sheetId = rsSheetId_();
  if (!sheetId) return { ok: true, rows: [] };
  try {
    var response = rsFetch_(
      "https://sheets.googleapis.com/v4/spreadsheets/" +
        encodeURIComponent(sheetId) +
        "/values/" +
        encodeURIComponent("History!A1:E20000"),
      { token: rsPrimaryToken_() },
    );
    if (response.status !== 200 || !response.body) return { ok: false, rows: [] };
    return { ok: true, rows: response.body.values || [] };
  } catch (err) {
    return { ok: false, rows: [] };
  }
}

function rsMigrateBornOn_(state) {
  if (!state) return;
  var emails = rsEmailsByAccount_();
  rsRewriteEmailBornOn_(state.links, emails);
  if (state.bornOnMigrated) return;
  if (!rsSheetId_()) {
    if (!state.links || !Object.keys(state.links).length) state.bornOnMigrated = true;
    return;
  }
  var read = rsReadHistoryForBirth_();
  if (!read.ok) return;
  var patches = rsBirthFromHistory_(state.links || {}, read.rows, emails);
  Object.keys(patches).forEach(function (linkId) {
    var members = state.links[linkId] && state.links[linkId].members;
    if (!members) return;
    Object.keys(patches[linkId]).forEach(function (accountId) {
      if (!members[accountId] || members[accountId].bornOn) return;
      members[accountId].bornOn = patches[linkId][accountId];
    });
  });
  state.bornOnMigrated = true;
}

function rsMintSlice_(state, started, budget) {
  var cursor = state.job.cursor;
  var accountIds = cursor.accountIds || [];
  if (cursor.mintIndex >= accountIds.length) {
    rsFinishReady_(state);
    return "pause";
  }
  if (budget - (Date.now() - started) < 8000) return "pause";
  var accountId = accountIds[cursor.mintIndex];
  if (rsAccountGone_(accountId)) {
    accountIds.splice(cursor.mintIndex, 1);
    cursor.mintPage = "";
    return "continue";
  }
  var response = rsListConnectionPage_(rsAccessTokenFor_(accountId), cursor.mintPage || "", "");
  if (response.status !== 200 || !response.body) {
    state.job.phase = "error";
    state.job.lastError = "Contacts were saved, but the next sync bookmark was not. Use Sync now.";
    rsNotifyFailureOnce_(state.job.lastError);
    return "pause";
  }
  cursor.mintPage = response.body.nextPageToken || "";
  if (response.body.nextSyncToken) state.job.pendingTokens[accountId] = response.body.nextSyncToken;
  rsRefreshEtags_(state, accountId, response.body.connections || []);
  if (!cursor.mintPage) {
    if (state.job.pendingTokens[accountId]) {
      state.syncTokens[accountId] = rsTokenRecord_(state.job.pendingTokens[accountId]);
      state.baselined[accountId] = true;
    }
    cursor.mintIndex++;
    cursor.mintPage = "";
  }
  // 0.3.11: no save per page; the call's final save keeps the position.
  return "continue";
}

// 0.3.9: this listing comes after every write of the run (stamps, labels), so
// it has each contact's current etag. Record them so the daily audit does not
// mistake RebelSync's own writes for outside changes. Only etags change.
function rsRefreshEtags_(state, accountId, people) {
  if (!people.length) return;
  var byName = {};
  var links = state.links || {};
  Object.keys(links).forEach(function (linkId) {
    var member = links[linkId].members && links[linkId].members[accountId];
    if (member && member.resourceName) byName[member.resourceName] = member;
  });
  var n = 0;
  people.forEach(function (person) {
    var member = person && byName[person.resourceName];
    var etag = member && rsContactSourceEtag(person);
    if (etag && member.etag !== etag) { member.etag = etag; n++; }
  });
  if (n) rsLog_("etags-refreshed", { count: n });
}

function rsCommitSlice_(state, started, budget) {
  var tokens = state.job.pendingTokens || {};
  var own = rsOwnWrites_(state);
  if (Object.keys(own).length && budget && budget - (Date.now() - started) < 8000) return "pause";
  Object.keys(tokens).forEach(function (accountId) {
    if (rsAccountGone_(accountId)) return;
    var token = own[accountId] ? rsPastOwnWrites_(state, accountId, tokens[accountId], own[accountId]) : tokens[accountId];
    state.syncTokens[accountId] = rsTokenRecord_(token);
    state.baselined[accountId] = true;
  });
  rsFinishReady_(state);
  return "pause";
}

// 0.3.13d: the token above comes from the run's read, taken before its writes.
// Google drops a contact created and deleted after a token from that token's
// feed, so a copy this run created and the user deletes before the next run
// left no tombstone. For each account this run created or updated contacts
// in: resourceName -> "write" | "trash". The ops list is read from memory or
// the core only, never Drive; without it only creates count as own writes
// (an update echo then reads as foreign and the old token is kept).
function rsOwnWrites_(state) {
  var job = state.job || {};
  var ops = RS_BLOB_MEM[job.runId + "|ops"] || job.opsInline;
  var out = {};
  var created = job.created || {};
  var wrote = {};
  Object.keys(created).forEach(function (linkId) {
    Object.keys(created[linkId] || {}).forEach(function (accountId) {
      var rn = created[linkId][accountId] && created[linkId][accountId].resourceName;
      if (!rn) return;
      (out[accountId] = out[accountId] || {})[rn] = "write";
      wrote[accountId] = 1;
    });
  });
  (ops || []).forEach(function (op) {
    if (!op || !op.accountId || !op.resourceName) return;
    if (op.op === "update") { wrote[op.accountId] = 1; (out[op.accountId] = out[op.accountId] || {})[op.resourceName] = "write"; }
    else if (op.op === "trash") (out[op.accountId] = out[op.accountId] || {})[op.resourceName] = "trash";
  });
  Object.keys(out).forEach(function (accountId) { if (!wrote[accountId]) delete out[accountId]; });
  return out;
}

// One more change check from the pre-write token (same request as the read).
// Only this run's own writes came back: the newer token. Anything else, or
// any failure: the pre-write token, so the next run sees it.
function rsPastOwnWrites_(state, accountId, fromToken, own) {
  var pageToken = "";
  var echoes = [];
  try {
    do {
      var response = rsWithAccountToken_(accountId, function (token) {
        return rsListConnectionPage_(token, pageToken, fromToken);
      });
      if (response.status !== 200 || !response.body) {
        rsLog_("post-write-check", { kept: 1, status: response.status });
        return fromToken;
      }
      var people = response.body.connections || [];
      for (var i = 0; i < people.length; i++) {
        var person = people[i] || {};
        var deleted = !!(person.metadata && person.metadata.deleted);
        if (own[person.resourceName] !== (deleted ? "trash" : "write")) {
          rsLog_("post-write-check", { kept: 1, foreign: 1 });
          return fromToken;
        }
        if (!deleted) echoes.push(person);
      }
      pageToken = response.body.nextPageToken || "";
      if (!pageToken && !response.body.nextSyncToken) return fromToken;
    } while (pageToken);
  } catch (err) {
    rsLog_("post-write-check", { kept: 1, failed: 1 });
    return fromToken;
  }
  rsRefreshEtags_(state, accountId, echoes);
  rsLog_("post-write-check", { advanced: 1, echoes: echoes.length });
  return response.body.nextSyncToken;
}

function rsFinishReady_(state) {
  rsFinishRun_(state, "done");
  if (state.job && state.job.mode === "first" && !state.approvedAt) {
    var firstCounts = state.job.counts || {};
    rsUsage_("first_sync_done", { added: rsUsageBucket_(firstCounts.create), filled: rsUsageBucket_(firstCounts.fill), mins: rsUsageMinutesSinceInstall_() });
  }
  rsDropJobBlobs_(state.job);
  var runId = state.job.runId;
  var done = state.job.counts || {};
  state.approvedAt = state.approvedAt || new Date().toISOString();
  delete state.claim;
  state.job = rsEmptyJob_();
  state.job.phase = "ready";
  state.job.runId = runId;
  // 0.3.13h: keep the skipped counts (existing keys) so the Sync page's
  // "Skipped in the last run" line still shows after the run ends.
  if (done.contactSkipped) state.job.counts.contactSkipped = done.contactSkipped;
  if (done.groupSkipped) state.job.counts.groupSkipped = done.groupSkipped;
  rsClearFailureIfHealthy_(state);
}

function rsNotifyFailureOnce_(message) {
  rsLog_("needs-attention", {});
}

function rsClearFailureIfHealthy_(state) {}

function rsConfirmDeletes_() {
  var state = rsLoadState_();
  if (state.job.phase !== "needs_delete_confirm" || !state.job.pendingDeletesFileId) {
    throw new Error("There is no delete waiting for approval.");
  }
  var trashes = rsGroupRemainingOps((rsReadJsonFile_(state.job.pendingDeletesFileId) || []).filter(function (op) { return op && !rsAccountGone_(op.accountId); }), 0);
  var oldFiles = [state.job.pendingDeletesFileId, state.job.opsFileId];
  rsPutJobBlob_(state.job, "ops", trashes, "trash-ops-" + state.job.runId + ".json");
  state.job.cursor.grouped = true;
  state.job.pendingDeletesFileId = "";
  state.job.afterTrash = true;
  state.job.cursor.opIndex = 0;
  state.job.counts.total = trashes.length;
  state.job.counts.done = 0;
  state.job.counts.trash = trashes.length;
  state.job.phase = "apply";
  rsSaveState_(state);
  oldFiles.forEach(function (id) { if (id) { try { rsDeleteDriveFile_(id); } catch (err) {} } });
  return state;
}

function rsDismissDeletes_() {
  var state = rsLoadState_();
  if (state.job.phase !== "needs_delete_confirm") throw new Error("There is no delete waiting.");
  state.job.pendingDeletesFileId = "";
  state.job.counts.needsDeleteConfirm = 0;
  state.job.phase = rsCommitsSyncToken_(state.job.mode) || state.approvedAt ? "commit_token" : "mint_token";
  rsSaveState_(state);
  return state;
}

function rsLoadFetchedPeople_(state) {
  var people = {};
  var pages = (state.job.cursor && state.job.cursor.pages) || {};
  Object.keys(pages).forEach(function (accountId) {
    if (rsAccountGone_(accountId)) return;
    people[accountId] = [];
    (pages[accountId] || []).forEach(function (entry) {
      people[accountId] = people[accountId].concat(rsPagePeople_(entry));
    });
  });
  return people;
}

function rsChangesFromFetch_(state, peopleByAccount) {
  var changes = [];
  var cursor = state.job.cursor;
  (cursor.accountIds || []).forEach(function (accountId) {
    var list = peopleByAccount[accountId] || [];
    if (cursor.fullReconcile && cursor.fullReconcile[accountId]) {
      var seen = {};
      list.forEach(function (person) {
        if (!person || !person.resourceName || (person.metadata && person.metadata.deleted)) return;
        seen[person.resourceName] = true;
        changes.push({ accountId: accountId, person: person });
      });
      Object.keys(state.links || {}).forEach(function (linkId) {
        var link = state.links[linkId];
        var member = link.members && link.members[accountId];
        var tracked = (member ? [member] : []).concat((link.duplicates && link.duplicates[accountId]) || []);
        tracked.forEach(function (member) {
          if (!member || !member.resourceName || seen[member.resourceName]) return;
          changes.push({
            accountId: accountId,
            deleted: true,
            resourceName: member.resourceName,
            person: {
              resourceName: member.resourceName,
              metadata: { deleted: true, sources: [{ type: "CONTACT", updateTime: new Date().toISOString() }] },
            },
          });
        });
      });
      return;
    }
    list.forEach(function (person) {
      changes.push({ accountId: accountId, person: person, deleted: !!(person.metadata && person.metadata.deleted) });
    });
  });
  return changes;
}

function rsLoadGroupInfo_(accountIds) {
  var map = {};
  (accountIds || []).forEach(function (accountId) {
    // 0.3.11: the same per-call list the writes use (one read per account).
    map[accountId] = rsGroupDirectoryCached_(accountId, rsAccessTokenFor_(accountId)).info;
  });
  return map;
}

function rsHistoryRow_(state, account, op, opName, note) {
  return [
    new Date().toISOString(),
    state.job.runId || "",
    account && account.email ? account.email : "",
    opName,
    op.linkId || "",
    op.resourceName || "",
    op.displayName || "",
    op.primaryEmail || "",
    op.mode || "",
    note || "",
  ];
}

function rsRowFromRange_(range) {
  var match = String(range || "").match(/![A-Z]+(\d+)/i);
  return match ? Number(match[1]) : 0;
}

function rsWriteRunRow_(state, status) {
  try {
    if (!state.job || !state.job.runId || !rsSheetId_()) return;
    var counts = state.job.counts || {};
    var ended = status === "done" || status === "error" ? new Date().toISOString() : "";
    var note = state.job.lastError || "";
    if (!note && status === "done") note = "Finished";
    else if (!note && counts.total) note = (counts.done || 0) + " of " + counts.total;
    var row = [
      state.job.runId,
      state.job.startedAt || "",
      ended,
      state.job.mode || "",
      status,
      counts.create || 0,
      counts.fill || 0,
      counts.update || 0,
      counts.trash || 0,
      note,
    ];
    // 0.3.11: one row per run, at the end, only for runs that changed
    // something or failed. No lookup: the first sync knows its row (written
    // when its backup started); every other run appends.
    var changed = (counts.create || 0) + (counts.fill || 0) + (counts.update || 0) + (counts.trash || 0);
    if (status === "done" && !changed && !state.job.runsRow) return;
    if (status !== "done" && status !== "error") return;
    var sheetId = rsSheetId_();
    if (state.job.runsRow) {
      rsPutValues_(sheetId, "Runs!A" + state.job.runsRow + ":J" + state.job.runsRow, [row]);
    } else if (status === "done") {
      // 0.3.22: written with this call's History rows (rsFlushHistory_). A
      // finished run never updates its row again, so it needs no row number.
      RS_RUNS_BUF.push(row);
    } else {
      var appended = rsAppendSheet_("Runs", [row]);
      state.job.runsRow = rsRowFromRange_(appended && appended.updates && appended.updates.updatedRange);
    }
  } catch (err) {
    rsLog_("run-log-failed", {});
  }
}

function rsFinishRun_(state, status) {
  rsWriteRunRow_(state, status);
  var counts = (state.job && state.job.counts) || {};
  var reconciled = (state.job && state.job.cursor && state.job.cursor.fullReconcile) || {};
  var full = 0;
  Object.keys(reconciled).forEach(function (accountId) {
    if (reconciled[accountId]) full++;
  });
  rsLog_("run-complete", {
    kind: (state.job && state.job.mode) || "",
    status: status,
    create: counts.create || 0,
    fill: counts.fill || 0,
    update: counts.update || 0,
    trash: counts.trash || 0,
    full: full,
    contactSkipped: counts.contactSkipped || 0,
    groupSkipped: counts.groupSkipped || 0,
    fillNoop: counts.fillNoop || 0,
  });
}

function rsDeleteCursorFiles_(state) {
  var pages = (state.job.cursor && state.job.cursor.pages) || {};
  Object.keys(pages).forEach(function (accountId) {
    if (String(accountId).indexOf("backup") === 0) return;
    rsPageFileIds_(pages[accountId]).forEach(rsDeleteDriveFile_);
  });
  if (state.job.cursor) state.job.cursor.pages = {};
}

function rsBaselinedIds_(state) {
  return rsOkAccounts_()
    .map(function (account) { return account.accountId; })
    .filter(function (accountId) { return state.baselined && state.baselined[accountId]; });
}

function rsMemberCount_(state, accountId) {
  var count = 0;
  Object.keys(state.links || {}).forEach(function (linkId) {
    var member = state.links[linkId].members && state.links[linkId].members[accountId];
    if (member && member.resourceName) count++;
  });
  return count;
}

function rsCountedPeople_(cursor) {
  var total = 0;
  Object.keys(cursor.counts || {}).forEach(function (accountId) {
    total += cursor.counts[accountId] || 0;
  });
  return total;
}

function rsProgressSnapshot_(state) {
  var job = (state && state.job) || {};
  if (job.phase === "error" && job.authError) {
    return {
      status: "error",
      phase: "error",
      done: 0,
      total: 0,
      message: job.lastError || "Reconnect this account.",
    };
  }
  job = state.job || rsEmptyJob_();
  var phase = job.phase || "idle";
  var status = "idle";
  if (phase === "error") status = "error";
  else if (phase === "needs_delete_confirm") status = "confirm";
  else if (RS_BUSY_PHASES[phase]) status = "running";
  var message = job.lastError || rsPhaseMessage_(phase, job);
  if (status !== "running" && status !== "error" && status !== "confirm") message = "";
  return {
    status: status,
    phase: phase,
    done: (job.counts && job.counts.done) || 0,
    total: (job.counts && job.counts.total) || 0,
    message: message,
  };
}

// What the page should display for this saved state. Ignores the progress
// property, which a finishing slice can update before the idle job is saved.
function rsClientProgress_(state) {
  var progress = rsProgressSnapshot_(state);
  progress.clientResume = false;
  try {
    progress.clientResume = !!rsUserProps_().getProperty("rs_resume_error") && progress.status === "running";
  } catch (err) {}
  return progress;
}

// 0.3.11: the progress property carries everything apiProgress returns, so a
// poll does not load the state. Never rewritten unchanged. In-loop updates
// (throttle) are written when the phase changes, else at most once a second;
// all others (end of call, errors) always.
var RS_PROGRESS_LAST = null;
function rsPublishProgress_(state, throttle) {
  var snap = rsProgressRecord_(state);
  var text = JSON.stringify(snap);
  var now = Date.now();
  var last = RS_PROGRESS_LAST;
  if (last && last.text === text) return;
  if (throttle && last && last.phase === snap.phase && now - last.at < 1000) return;
  rsProgressSet_(snap);
  RS_PROGRESS_LAST = { text: text, phase: snap.phase, at: now };
}

function rsProgressRecord_(state) {
  var snap = rsProgressSnapshot_(state);
  snap.jobPhase = (state.job && state.job.phase) || "idle";
  return snap;
}

function rsCountText_(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function rsPhaseMessage_(phase, job) {
  var cursor = (job && job.cursor) || {};
  var email = (job && job.activeEmail) || "";
  // The message is built after a slice may have moved the cursor on; name the
  // account that was just read (activeIndex), never one past the end.
  var ids = cursor.accountIds || [];
  var index = job && typeof job.activeIndex === "number" ? job.activeIndex : (cursor.accountIndex || 0);
  index = Math.max(0, Math.min(index, ids.length - 1));
  var accountId = ids[index] || "";
  if (phase === "preview_fetch" || phase === "delta_fetch" || phase === "backup_fetch") {
    var read = (cursor.counts && cursor.counts[accountId]) || 0;
    var total = (cursor.totals && cursor.totals[accountId]) || 0;
    var of = total ? " (" + rsCountText_(Math.min(read, total)) + " of " + rsCountText_(total) + ")" : read ? " (" + rsCountText_(read) + " so far)" : "";
    var step = ids.length > 1 ? " · account " + (index + 1) + " of " + ids.length : "";
    if (phase === "backup_fetch") return (email ? "Saving a backup of " + email + " in Drive" : "Saving a backup in Drive") + of + step + ".";
    if (phase === "delta_fetch" && !(cursor.fullReconcile && cursor.fullReconcile[accountId])) return (email ? "Checking " + email + " for changes" : "Checking for changes") + step + ".";
    return (email ? "Reading contacts from " + email : "Reading contacts") + of + step + ".";
  }
  if (phase === "preview_plan" || phase === "plan_apply" || phase === "delta_plan") return "Comparing accounts.";
  if (phase === "apply") {
    var target = (job && job.activeAccountId) || "";
    var kind = (job && job.activeKind) || "";
    var key = target + "|" + kind;
    var done = kind && cursor.kindTotals ? (cursor.kindDone && cursor.kindDone[key]) || 0 : (cursor.opDone && cursor.opDone[target]) || 0;
    var size = kind && cursor.kindTotals ? cursor.kindTotals[key] || 0 : (cursor.opTotals && cursor.opTotals[target]) || 0;
    var count = size ? " (" + rsCountText_(Math.min(done, size)) + " of " + rsCountText_(size) + ")" : "";
    var where = email || "your account";
    if (kind === "create") return "Adding contacts to " + where + count + ".";
    if (kind === "stamp") return "Linking contacts in " + where + count + ". This adds a hidden RebelSync id. Names, numbers, and other details are not changed.";
    if (kind === "update") return ((job && job.activeMode) === "fill" ? "Adding missing details in " : "Updating contacts in ") + where + count + ".";
    if (kind === "trash") return "Moving deleted contacts to trash in " + where + count + ".";
    return (email ? "Writing to " + email : "Updating contacts") + count + ".";
  }
  if (phase === "mint_token" || phase === "commit_token") return "Finishing this sync.";
  if (phase === "needs_delete_confirm") return "A large delete is waiting for you.";
  if (phase === "preview_ready") return "Contacts preview is ready.";
  if (phase === "error") return (job && job.lastError) || "Something went wrong.";
  return "";
}

function rsScriptAppMissing_(err) {
  return /script\.scriptapp|do not have permission to call ScriptApp/i.test(String((err && err.message) || err || ""));
}

function rsScriptAppNotice_() {
  return "RebelSync needs permission to run the hourly check in this account. Open RebelSync and approve access again.";
}

// One log per account, with the entry point and not an email address.
function rsNoteScriptAppMissing_(caller) {
  var seen = "";
  try { seen = rsUserProps_().getProperty("rs_scriptapp_denied") || ""; } catch (err) { seen = ""; }
  if (seen !== "1") {
    try { rsUserProps_().setProperty("rs_scriptapp_denied", "1"); } catch (errSet) {}
    rsLog_("trigger-permission", { caller: caller || "app", grant: "scriptapp" });
  }
  return rsScriptAppNotice_();
}

function rsReportTriggerError_(err, caller) {
  if (rsScriptAppMissing_(err)) return rsNoteScriptAppMissing_(caller);
  var detail = rsRedactText_((err && err.message) || err || "unknown error");
  try { console.error("[rebelsync-trigger] " + detail); } catch (logErr) {}
  rsLog_("trigger-ensure-failed", { detail: detail.slice(0, 180) });
  return detail;
}

function rsNotePollRun_() {
  var at = new Date().toISOString();
  rsUserProps_().setProperty("rs_last_poll_at", at);
  return at;
}

// 0.3.11: getProjectTriggers() at most once per call; creates and deletes
// keep the cached list current.
var RS_TRIGGERS_MEM = null;
function rsProjectTriggers_() {
  if (!RS_TRIGGERS_MEM) RS_TRIGGERS_MEM = ScriptApp.getProjectTriggers().slice();
  return RS_TRIGGERS_MEM;
}

function rsHandlersNamed_(name) {
  var found = [];
  rsProjectTriggers_().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === name) found.push(trigger);
  });
  return found;
}

function rsDeleteTriggers_(triggers) {
  (triggers || []).slice().forEach(function (trigger) {
    ScriptApp.deleteTrigger(trigger);
    if (RS_TRIGGERS_MEM) RS_TRIGGERS_MEM = RS_TRIGGERS_MEM.filter(function (t) { return t !== trigger; });
  });
}

function rsNoteTriggerCreated_(trigger) {
  if (RS_TRIGGERS_MEM && trigger) RS_TRIGGERS_MEM.push(trigger);
  return trigger;
}

function rsCreatePollTrigger_(plan) {
  var builder = ScriptApp.newTrigger("rsPollTrigger").timeBased();
  if (plan.schedule.kind === "hours") builder.everyHours(plan.schedule.every);
  else if (plan.schedule.kind === "days") builder.everyDays(plan.schedule.every);
  else if (plan.schedule.kind === "at") builder.at(new Date(plan.at));
  else builder.everyMinutes(plan.schedule.every);
  return rsNoteTriggerCreated_(builder.create());
}

function rsTouchTriggers_(state) {
  state.job = state.job || rsEmptyJob_();
  var resumeError = "";
  var autoDelay = rsAutoResumeDelay_(state.job);
  if (RS_BUSY_PHASES[state.job.phase]) {
    var armed = rsEnsureResumeTrigger_();
    if (armed && armed.error) resumeError = armed.error;
  } else if (autoDelay >= 0) {
    var delayed = rsEnsureResumeTrigger_(Math.max(60 * 1000, autoDelay));
    if (delayed && delayed.error) resumeError = delayed.error;
  } else rsClearResumeTriggers_();
  var poll = rsEnsurePollTrigger_(state, "run");
  state.autoSyncError = (poll && poll.error) || "";
  state.resumeError = resumeError;
  if (state.job.phase !== "error") {
    if (state.autoSyncError) state.job.lastError = state.autoSyncError;
    else if (resumeError) state.job.lastError = resumeError;
  }
}

// Exactly one rsPollTrigger for the saved interval, or none when sync is off
// or not approved yet. Creates the new trigger before deleting an old one, so
// a failed create does not leave the account with zero clocks. Errors are
// returned and logged; they are not replaced with a fixed sentence.
// 0.3.11: the full check (listing triggers) runs when the wanted schedule
// differs from the stored one, once a day, or when a recurring schedule has
// not run for twice its interval. Otherwise the stored signature is trusted.
var RS_POLL_CHECK_MS = 24 * 60 * 60 * 1000;
function rsPollFastPath_(current) {
  var props = rsUserProps_();
  var stored = props.getProperty("rs_trigger_interval") || "";
  var checked = Number(props.getProperty("rs_poll_checked_at") || 0);
  if (!stored || !checked || Date.now() - checked > RS_POLL_CHECK_MS) return null;
  if (!rsPollNeeded_(current)) return stored === "none" ? { ok: true, installed: false, error: "", removed: 0, fast: true } : null;
  var schedule = rsPollSchedule_(rsLoadSettings_().intervalMinutes);
  if (schedule.kind === "none") return null;
  if (schedule.kind === "at") {
    var parts = stored.split(":");
    if (parts[0] !== "at" || !(Number(parts[1]) > Date.now() + 60 * 1000)) return null;
    return { ok: true, installed: true, error: "", removed: 0, fast: true };
  }
  if (stored !== rsPollSignature_(schedule)) return null;
  var lastRun = Date.parse(props.getProperty("rs_last_poll_at") || "") || 0;
  var everyMs = rsNormalizeInterval_(rsLoadSettings_().intervalMinutes) * 60 * 1000;
  if (everyMs > 0 && Date.now() - Math.max(lastRun, checked) > 2 * everyMs + 5 * 60 * 1000) return null;
  return { ok: true, installed: true, error: "", removed: 0, fast: true };
}

function rsEnsurePollTrigger_(state, caller) {
  var current = state || rsLoadState_();
  var fast = rsPollFastPath_(current);
  if (fast) return fast;
  var result = rsEnsurePollTriggerFull_(current, caller);
  if (result.ok) {
    try { rsUserProps_().setProperty("rs_poll_checked_at", String(Date.now())); } catch (err) {}
  }
  return result;
}

function rsEnsurePollTriggerFull_(current, caller) {
  var result = { ok: true, installed: false, error: "", removed: 0 };
  try {
    var existing = rsHandlersNamed_("rsPollTrigger");
    if (!rsPollNeeded_(current)) {
      rsDeleteTriggers_(existing);
      result.removed = existing.length;
      rsUserProps_().setProperty("rs_trigger_interval", "none");
      return result;
    }
    var plan = rsPollTriggerPlan_(
      rsUserProps_().getProperty("rs_trigger_interval") || "",
      existing.length > 0,
      rsLoadSettings_().intervalMinutes
    );
    if (plan.action === "keep") {
      if (existing.length > 1) {
        rsDeleteTriggers_(existing.slice(1));
        result.removed = existing.length - 1;
      }
      result.installed = existing.length > 0;
      return result;
    }
    if (plan.action === "remove") {
      rsDeleteTriggers_(existing);
      result.removed = existing.length;
      rsUserProps_().setProperty("rs_trigger_interval", plan.signature);
      return result;
    }
    var created = rsCreatePollTrigger_(plan);
    rsDeleteTriggers_(existing);
    result.removed = existing.length;
    rsUserProps_().setProperty("rs_trigger_interval", plan.signature);
    try { rsUserProps_().deleteProperty("rs_api_trigger_blocked"); } catch (errClear) {}
    result.installed = !!created;
    try { rsUserProps_().deleteProperty("rs_scriptapp_denied"); } catch (errOk) {}
    rsLog_("poll-trigger-installed", { schedule: plan.signature });
    return result;
  } catch (err) {
    result.ok = false;
    result.installed = false;
    var detail = rsReportTriggerError_(err, caller);
    result.error = rsScriptAppMissing_(err) ? detail : rsPollTriggerFailureText_(detail);
    return result;
  }
}

function rsEnsureAutoSync_(state, caller) {
  if (rsMovePaused_()) {
    return { ok: true, installed: false, error: "", on: false, lastRun: "", nextRun: "", intervalMinutes: rsNormalizeInterval_(rsLoadSettings_().intervalMinutes) };
  }
  var current = state || rsLoadState_();
  var poll = rsEnsurePollTrigger_(current, caller);
  var lastRun = "";
  try { lastRun = rsUserProps_().getProperty("rs_last_poll_at") || ""; } catch (err) { lastRun = ""; }
  var status = rsAutoSyncStatus_({
    installed: !!(poll && poll.installed),
    intervalMinutes: rsLoadSettings_().intervalMinutes,
    lastRun: lastRun,
    error: (poll && poll.error) || "",
    nowMs: Date.now(),
  });
  return {
    ok: !!(poll && poll.ok),
    installed: !!(poll && poll.installed),
    error: (poll && poll.error) || "",
    on: status.on,
    lastRun: status.lastRun,
    nextRun: status.nextRun,
    intervalMinutes: status.intervalMinutes,
  };
}

// 0.3.11: armed once and kept while it is still ahead (at least 30 s left);
// re-armed only when it fired, went stale, or a different delay is needed.
var RS_RESUME_DELAY_MS = 2 * 60 * 1000;
function rsEnsureResumeTrigger_(delayMs) {
  // A one-shot trigger stays in getProjectTriggers() after it fires, marked
  // disabled. Delete every rsResumeTrigger, then create one fresh chain link.
  var result = { ok: true, error: "" };
  var delay = delayMs || RS_RESUME_DELAY_MS;
  try {
    var armed = null;
    try { armed = JSON.parse(rsUserProps_().getProperty("rs_resume_armed") || "null"); } catch (errParse) { armed = null; }
    var fireAt = armed && Number(armed.fireAt || 0);
    var wantAt = Date.now() + delay;
    if (fireAt && fireAt - Date.now() > 30 * 1000 && Math.abs(fireAt - wantAt) <= Math.max(delay, RS_RESUME_DELAY_MS) && !rsUserProps_().getProperty("rs_resume_error")) {
      return result;
    }
    rsDeleteTriggers_(rsHandlersNamed_("rsResumeTrigger"));
    var created = rsNoteTriggerCreated_(ScriptApp.newTrigger("rsResumeTrigger").timeBased().after(delay).create());
    rsUserProps_().setProperty("rs_resume_armed", JSON.stringify({ id: created.getUniqueId(), at: Date.now(), fireAt: wantAt }));
    try { rsUserProps_().deleteProperty("rs_resume_error"); } catch (errClear) {}
    rsLog_("resume-armed", {});
  } catch (err) {
    result.ok = false;
    result.error = rsResumeTriggerFailureText_(rsReportTriggerError_(err, "resume"));
    try { rsUserProps_().setProperty("rs_resume_error", result.error); } catch (errSave) {}
  }
  return result;
}

function rsResumeIsFresh_() {
  var raw = "";
  try {
    raw = rsUserProps_().getProperty("rs_resume_armed") || "";
  } catch (err) {
    return false;
  }
  if (!raw) return false;
  var armed;
  try {
    armed = JSON.parse(raw);
  } catch (err2) {
    return false;
  }
  if (!armed.id || !armed.at) return false;
  // 0.3.11 records when it should fire; fresh until 90 s past that.
  if (armed.fireAt ? Date.now() - Number(armed.fireAt) > 90 * 1000 : Date.now() - Number(armed.at) > 3 * 60 * 1000) return false;
  var live = false;
  try {
    rsProjectTriggers_().forEach(function (trigger) {
      if (trigger.getHandlerFunction() === "rsResumeTrigger" && trigger.getUniqueId() === armed.id) live = true;
    });
  } catch (errList) {
    return false;
  }
  return live;
}

function rsHealIfStuck_() {
  var progress = rsProgressGet_();
  if (progress.status !== "running" || rsResumeIsFresh_()) return;
  var lock = LockService.getUserLock();
  if (!lock.tryLock(300)) return;
  rsPropsFresh_();
  try {
    var state = rsLoadState_();
    var phase = state.job && state.job.phase;
    if (!RS_BUSY_PHASES[phase] || rsResumeIsFresh_()) return;
    rsLog_("heal-stuck", {
      phase: phase,
      done: state.job.counts && state.job.counts.done,
      total: state.job.counts && state.job.counts.total,
    });
    try {
      rsRunLocked_(RS_WEB_BUDGET_MS, { continueOnly: true });
    } catch (err) {
      rsRecordRunError_(err, "heal");
    }
  } finally {
    lock.releaseLock();
  }
}

function rsClearResumeTriggers_() {
  // 0.3.11: nothing to list when no resume trigger was armed.
  if (!rsUserProps_().getProperty("rs_resume_armed") && !rsUserProps_().getProperty("rs_resume_error")) return;
  rsClearHandler_("rsResumeTrigger");
  try {
    rsUserProps_().deleteProperty("rs_resume_armed");
    rsUserProps_().deleteProperty("rs_resume_error");
  } catch (err) {}
}

function rsClearHandler_(name) {
  rsDeleteTriggers_(rsHandlersNamed_(name));
}

function rsTriggerInstalled_() {
  var found = false;
  rsProjectTriggers_().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === "rsPollTrigger") found = true;
  });
  return found;
}

function rsListDeleted_() {
  var rows = rsReadSheet_("Deleted");
  var entries = [];
  for (var i = 1; i < rows.length; i++) {
    var row = rows[i];
    if (!row || !row[0]) continue;
    var restoreBefore = row[8] || "";
    entries.push({
      entryId: row[0],
      deletedAt: row[1] || "",
      accountEmail: row[2] || "",
      name: row[5] || "",
      email: row[6] || "",
      restoreBefore: restoreBefore,
      restoredAt: row[9] || "",
      expired: !!(restoreBefore && Date.parse(restoreBefore) < Date.now()),
      rowNumber: i + 1,
    });
  }
  entries.sort(function (a, b) { return String(b.deletedAt).localeCompare(String(a.deletedAt)); });
  return entries.slice(0, 100).map(function (entry) {
    return {
      entryId: entry.entryId,
      deletedAt: entry.deletedAt,
      accountEmail: entry.accountEmail,
      name: entry.name,
      email: entry.email,
      restoreBefore: entry.restoreBefore,
      restoredAt: entry.restoredAt,
      expired: entry.expired,
    };
  });
}

function rsRestoreAccount_(payload, email, deletedAt, byId, byEmail) {
  if (payload && payload.accountId) return byId[payload.accountId] || null;
  var account = byEmail[String(email || "").toLowerCase()] || null;
  if (!account) return null;
  var added = Date.parse(account.addedAt || "");
  var deleted = Date.parse(deletedAt || "");
  if (added > 0 && deleted > 0 && added > deleted) return null;
  return account;
}

function rsRestoreDeleted_(entryId) {
  var rows = rsReadSheet_("Deleted");
  var found = null;
  for (var i = 1; i < rows.length; i++) {
    if (rows[i] && rows[i][0] === entryId) {
      found = { row: rows[i], rowNumber: i + 1 };
      break;
    }
  }
  if (!found) throw new Error("That deleted contact is not on the history sheet.");
  if (found.row[8] && Date.parse(found.row[8]) < Date.now()) throw new Error("That restore copy is older than a year.");
  var linkId = found.row[3] || "";
  if (!linkId) throw new Error("That deleted contact is missing its link.");
  var siblings = [];
  for (var s = 1; s < rows.length; s++) {
    if (rows[s] && rows[s][3] === linkId) siblings.push({ row: rows[s], rowNumber: s + 1 });
  }
  if (!siblings.length) siblings = [found];
  // 0.3.18: the restore copy names its account by accountId. Rows written
  // before 0.3.18 have only the address: they match by address, and never an
  // account connected after the delete (a reused address is another account).
  var byId = {};
  var byEmail = {};
  rsOkAccounts_().forEach(function (account) {
    byId[account.accountId] = account;
    if (account.email) byEmail[String(account.email).toLowerCase()] = account;
  });
  var state = rsLoadState_();
  var region = rsLoadSettings_().region;
  if (!state.links[linkId]) {
    var seed = rsReadPersonPayload_(found.row[7]);
    state.links[linkId] = { linkId: linkId, substance: rsExtractSubstance((seed && seed.person) || {}, region, {}), members: {} };
  }
  var restored = 0;
  var failed = [];
  var sheetId = rsEnsureSheet_();
  var when = new Date().toISOString();
  siblings.forEach(function (entry) {
    if (entry.row[9]) return;
    if (entry.row[8] && Date.parse(entry.row[8]) < Date.now()) return;
    var email = String(entry.row[2] || "");
    var payload = rsReadPersonPayload_(entry.row[7]);
    var account = rsRestoreAccount_(payload, email, entry.row[1], byId, byEmail);
    if (!account) {
      failed.push(email || "a disconnected account");
      return;
    }
    var existing = state.links[linkId].members[account.accountId];
    if (existing && existing.resourceName) {
      rsPutValues_(sheetId, "Deleted!J" + entry.rowNumber, [[when]]);
      restored++;
      return;
    }
    if (!payload || !payload.person) {
      failed.push(account.email);
      return;
    }
    payload.person.clientData = rsClientData_(payload.person.clientData, linkId);
    var token = rsAccessTokenFor_(account.accountId);
    var response = rsBatchCreatePeople_(token, [payload.person]);
    var item = response.body && response.body.createdPeople && response.body.createdPeople[0];
    if (response.status !== 200 || !rsContactWriteOk_(item)) {
      failed.push(account.email);
      return;
    }
    state.links[linkId].members[account.accountId] = {
      resourceName: item.person.resourceName,
      etag: rsContactSourceEtag(item.person),
      updated: rsPersonUpdatedMs(item.person) || Date.now(),
      snapshot: rsExtractSubstance(payload.person, region, {}),
    };
    if (payload.groups && payload.groups.length) {
      var directory = rsGroupDirectory_(token);
      rsQueueGroups_(directory, item.person.resourceName, payload.groups, []);
      rsFlushGroups_(token, directory);
    }
    rsPutValues_(sheetId, "Deleted!J" + entry.rowNumber, [[when]]);
    restored++;
  });
  rsSaveState_(state);
  var message = "Restored on " + restored + " account" + (restored === 1 ? "" : "s") + ".";
  if (failed.length) message += " Still needs restore: " + failed.join(", ") + ".";
  rsAppendSheet_("History", [[when, "", "", "restore", linkId, "", found.row[5] || "", found.row[6] || "", "", message]]);
  if (!restored) throw new Error(message || "RebelSync could not recreate that contact.");
  return { restored: restored, failed: failed, message: message };
}

// Owner-only "start contacts over". Clears the saved first-sync approval, the
// in-sync account set, contact links (stamps, etags, snapshots), sync tokens,
// any saved preview, and the contacts job with its resume trigger. Keeps
// connected accounts, settings, the history sheet and backups. It never reads
// or writes a contact.
var RS_RESET_REFUSE_PHASES = {
  backup_fetch: 1,
  plan_apply: 1,
  apply: 1,
  mint_token: 1,
  commit_token: 1,
  delta_fetch: 1,
  delta_plan: 1,
};

function rsResetContactsSync_() {
  var state = rsLoadState_();
  var job = state.job || rsEmptyJob_();
  if (RS_RESET_REFUSE_PHASES[job.phase]) throw new Error("A contacts sync is running. Wait for it to finish, then start over.");
  var cleared = {
    approved: !!state.approvedAt,
    baselined: Object.keys(state.baselined || {}).length,
    links: Object.keys(state.links || {}).length,
    syncTokens: Object.keys(state.syncTokens || {}).length,
    preview: !!state.preview,
    phase: job.phase || "idle",
  };
  var files = [job.opsFileId, job.linksFileId, job.pendingDeletesFileId];
  var pages = (job.cursor && job.cursor.pages) || {};
  Object.keys(pages).forEach(function (accountId) {
    if (String(accountId).indexOf("backup") === 0) return;
    files = files.concat(pages[accountId] || []);
  });
  var next = rsDefaultState_();
  // 0.3.13e: the stamps already on the contacts are this sync's own.
  next.claim = { "*": "relink" };
  rsSaveState_(next);
  files.forEach(function (fileId) {
    if (!fileId) return;
    try {
      rsDeleteDriveFile_(fileId);
    } catch (err) {}
  });
  rsClearResumeTriggers_();
  rsPublishProgress_(next);
  rsLog_("contacts-reset", cleared);
  return cleared;
}

function rsDeleteAllData_() {
  rsUsage_("delete_data", {}); // 0.3.23: before rs_install_id is deleted below
  rsClearHandler_("rsPollTrigger");
  rsClearHandler_("rsResumeTrigger");
  rsRevokeSecondaries_();
  try {
    rsDeleteFolderTree_();
  } catch (err) {
    rsLog_("delete-folder-failed", {});
  }
  var props = rsUserProps_();
  var keys = props.getKeys();
  keys.forEach(function (key) {
    if (key.indexOf("rs_") === 0 || key.indexOf("oauthdone:") === 0) props.deleteProperty(key);
  });
  return {
    ok: true,
    primaryRevokeUrl: "https://myaccount.google.com/permissions",
    note: "Connected accounts were revoked and the RebelSync Drive folder was removed. Contacts already written stay in Google Contacts. Remove RebelSync from the signed-in account at the permissions page.",
  };
}
