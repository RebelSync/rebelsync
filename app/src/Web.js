// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Web app entry points: doGet, and every api* function the page calls
// through google.script.run or the Execution API.

function doGet(e) {
  var params = (e && e.parameter) || {};
  var code = String(params.code || "");
  var state = String(params.state || "");
  if (code.length > 512 || state.length > 80) {
    return HtmlService.createHtmlOutput("<p>That sign-in reply was not valid.</p>").setTitle("RebelSync");
  }
  if (code && state && /^[A-Za-z0-9-]{20,80}$/.test(state)) {
    var deposited = false;
    try {
      CacheService.getScriptCache().put("oauth:" + state, code, 300);
      deposited = true;
    } catch (err) {
      deposited = false;
    }
    rsLog_("oauth-deposit", { deposited: deposited ? 1 : 0 });
    return HtmlService.createHtmlOutput(
      "<p>Connected. You can close this tab.</p><script>try{window.close();}catch(e){}</script>",
    ).setTitle("RebelSync");
  }
  if (params.error) {
    var deniedHtml = String(params.error) === "access_denied"
      ? "<p>Google did not grant access. You can close this tab.</p><p>Work or school account? <a href=\"https://rebelsync.com/faq#work-account\" target=\"_blank\" rel=\"noopener\">See what to do</a>.</p>"
      : "<p>Google did not grant access. You can close this tab.</p>";
    return HtmlService.createHtmlOutput(deniedHtml).setTitle("RebelSync");
  }
  if (!rsPageUser_()) {
    return HtmlService.createHtmlOutput(
      "<p>This address receives RebelSync sign-in replies. Open the web app deployed to run as you.</p>",
    ).setTitle("RebelSync");
  }
  try {
    rsEnsureAutoSync_(null, "web");
  } catch (err) {
    try { console.error("[rebelsync-trigger] " + rsRedactText_((err && err.message) || err || "unknown error")); } catch (errLog) {}
  }
  return HtmlService.createHtmlOutputFromFile("Ui")
    .setTitle("RebelSync")
    .setFaviconUrl("https://rebelsync.com/favicon-32.png")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function rsPageUser_() {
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
  return !!(active && effective && active.toLowerCase() === effective.toLowerCase());
}

function apiBootstrap() {
  return rsWithEntry_(function () {
    try {
      rsRequireUser_();
      try {
        rsMigrateIdentityLocked_();
      } catch (errId) {
        if (errId && errId.rsIdentity) throw errId;
        rsLog_("identity-migration-failed", {});
      }
      try {
        rsRecheckReconnect_();
      } catch (err0) {}
      var payload = rsBootstrapPayload_();
      var notice = rsMoveNotice_();
      if (notice) payload.move = notice;
      return payload;
    } catch (err) {
      throw new Error(rsPublicError_(err));
    }
  });
}

// 0.3.9: the 0.3.8 one-time initials fix is gone. Its "done" marker is the
// only thing it stored; remove it once. (Safe to delete this in a later build.)
var RS_RETIRED_PROPS = ["rs_fix_initials-2026-11"];
function rsDropRetiredProps_() {
  RS_RETIRED_PROPS.forEach(function (key) {
    try {
      var props = rsUserProps_();
      if (props.getProperty(key) != null) props.deleteProperty(key);
    } catch (err) {}
  });
}

// 0.3.11: callers that just ran pass the state they hold (no reload).
function rsBootstrapPayload_(loaded) {
  var accounts = rsEnsurePrimary_();
  rsEnsureInstallId_(); // 0.3.23: setup makes the random install ID (switch on)
  var state = rsDropStalePreviewLocked_(loaded || rsLoadState_());
  var creds = rsClientCreds_();
  var heartbeat = rsUserProps_().getProperty("rs_heartbeat") || "";
  var age = heartbeat ? Date.now() - Date.parse(heartbeat) : 999999999;
  var phase = (state.job && state.job.phase) || "idle";
  var baselined = rsBaselinedIds_(state).length;
  var folderId = rsFolderId_();
  var sheetId = rsSheetId_();
  var ownerEmail = rsOwnerEmail_(accounts);
  var settings = rsLoadSettings_();
  var interval = rsNormalizeInterval_(settings.intervalMinutes);
  var autoSync;
  try {
    autoSync = rsEnsureAutoSync_(state, "bootstrap");
  } catch (err) {
    var triggerDetail = String((err && err.message) || err || "unknown error");
    try { console.error("[rebelsync-trigger] " + rsRedactText_(triggerDetail)); } catch (errLog) {}
    autoSync = { ok: false, installed: false, error: rsPollTriggerFailureText_(triggerDetail), on: false, lastRun: "", nextRun: "", intervalMinutes: interval };
  }
  var resumeError = "";
  try { resumeError = rsUserProps_().getProperty("rs_resume_error") || ""; } catch (errResume) { resumeError = ""; }
  rsDropRetiredProps_();
  return {
    build: RS_BUILD,
    more: !!RS_BUSY_PHASES[phase],
    configured: creds.ok,
    relayRedirect: rsRelayRedirect_(),
    appUrl: rsWebAppUrl_(),
    email: ownerEmail,
    ownerEmail: ownerEmail,
    // 0.3.19: the main account's Google account ID, so the hosted page can
    // remember and recognize it (it never sees a token beyond its own).
    ownerGid: rsOwnerGid_(accounts),
    accounts: accounts.map(function (account) {
      return {
        accountId: account.accountId,
        email: account.email,
        role: account.role,
        status: account.status,
        baselined: !!(state.baselined && state.baselined[account.accountId]),
      };
    }),
    foreign: (state.job && state.job.foreign) || null,
    progress: rsClientProgress_(state),
    phase: phase,
    approved: !!state.approvedAt,
    needsPreview: accounts.filter(function (account) { return account.status === "ok"; }).length >= 2 && (!state.approvedAt || accounts.some(function (account) {
      return account.status === "ok" && !(state.baselined && state.baselined[account.accountId]);
    })),
    skipped: {
      contacts: (state.job && state.job.counts && state.job.counts.contactSkipped) || 0,
      groups: (state.job && state.job.counts && state.job.counts.groupSkipped) || 0,
    },
    needsDeleteConfirm: phase === "needs_delete_confirm" ? (state.job.counts && state.job.counts.needsDeleteConfirm) || 0 : 0,
    preview: phase === "preview_ready" ? state.preview : null,
    previewFresh: phase === "preview_ready" && rsPreviewFresh_(state.preview, Date.now(), RS_BUILD),
    pollNeeded: rsPollNeeded_(state),
    heartbeatStale: rsHeartbeatStale_(interval, heartbeat, Date.now(), rsEverSynced_(state, baselined)),
    everSynced: rsEverSynced_(state, baselined),
    lastSync: heartbeat,
    triggerInstalled: !!autoSync.installed,
    autoSync: autoSync,
    resumeError: resumeError,
    settings: settings,
    intervalChoices: rsIntervalChoices_(),
    regions: rsRegionCodes_(),
    folderUrl: folderId ? "https://drive.google.com/drive/folders/" + folderId : "",
    sheetUrl: sheetId ? "https://docs.google.com/spreadsheets/d/" + sheetId : "",
  };
}

function apiStartConnect(loginHint) {
  return rsWithEntry_(function () {
    try {
      rsRequireUser_();
      var hint = String(loginHint || "");
      if (hint && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(hint)) hint = "";
      return rsStartConnect_(hint);
    } catch (err) {
      throw new Error(rsPublicError_(err));
    }
  });
}

function apiPollConnect(state) {
  return rsWithEntry_(function () {
    try {
      rsRequireUser_();
      var token = String(state || "");
      if (!/^[A-Za-z0-9-]{20,80}$/.test(token)) return { pending: false, error: "That connection expired. Try adding the account again." };
      return rsPollConnect_(token);
    } catch (err) {
      throw new Error(rsPublicError_(err));
    }
  });
}

function apiFinishConnect(code, state) {
  return rsWithEntry_(function () {
    try {
      rsRequireUser_();
      var authCode = String(code || "");
      var token = String(state || "");
      if (authCode.length < 8 || authCode.length > 512 || /[\r\n]/.test(authCode) || !/^[A-Za-z0-9-]{20,80}$/.test(token)) {
        return { error: "That connection expired. Try adding the account again." };
      }
      return rsFinishConnect_(authCode, token);
    } catch (err) {
      throw new Error(rsPublicError_(err));
    }
  });
}

function apiDisconnect(accountId) {
  var id = String(accountId || "");
  if (!/^[A-Za-z0-9_\-]{1,80}$/.test(id)) throw new Error("That account was not found.");
  return rsWithEntry_(function () {
    try {
      rsRequireUser_();
      var lock = LockService.getUserLock();
      if (lock.tryLock(4000)) {
        rsPropsFresh_();
        try {
          rsDisconnect_(id);
          return rsBootstrapPayload_();
        } finally {
          lock.releaseLock();
        }
      }
      // 0.3.13e: a run holds the lock. Disconnect anyway; the run skips it.
      var done = rsDisconnect_(id, true);
      return {
        busy: true,
        progress: rsProgressGet_(),
        message: "Disconnected " + (done.email || "the account") + ". The sync in progress finishes without it.",
        accounts: rsLoadAccounts_().map(function (account) {
          return { accountId: account.accountId, email: account.email, role: account.role, status: account.status, baselined: true };
        }),
      };
    } catch (err) {
      throw new Error(rsPublicError_(err));
    }
  });
}

// 0.3.13e: the choice after a stop for another main's stamps (Mains.js).
// choice: "keep" (this main), "drop" (stop syncing that account here),
// "other" (stop this whole sync). accountId empty: every account named.
function apiResolveMains(choice, accountId) {
  var pick = String(choice || "");
  var id = String(accountId || "");
  if (id && !/^[A-Za-z0-9_\-]{1,80}$/.test(id)) throw new Error("That account was not found.");
  return rsWebCall_(function () {
    var result = rsResolveMains_(pick, id);
    var state = rsLoadState_();
    if (result.kept && RS_BUSY_PHASES[(state.job && state.job.phase) || ""]) {
      try { rsEnsureResumeTrigger_(); } catch (errArm) {}
    }
    var payload = rsBootstrapPayload_();
    var notice = rsMoveNotice_();
    if (notice) payload.move = notice;
    return payload;
  });
}

// 0.3.13e: "I changed or lost my main account" (Help page only).
function apiTakeOverMain(typedEmail) {
  var typed = String(typedEmail || "").trim();
  if (typed.length > 320) throw new Error("Type the address of your old main account.");
  return rsWebCall_(function () {
    rsTakeOverMain_(typed);
    var state = rsLoadState_();
    if (RS_BUSY_PHASES[(state.job && state.job.phase) || ""]) {
      try { rsEnsureResumeTrigger_(); } catch (errArm) {}
    }
    return rsBootstrapPayload_();
  });
}

// 0.3.13e: never waits for a run. Stopping touches only this account's
// settings and triggers; a run in progress ends after its current slice.
function apiPrepareMove(targetAccountId) {
  return rsWithEntry_(function () {
    try {
      rsRequireUser_();
      var lock = LockService.getUserLock();
      var locked = lock.tryLock(4000);
      if (locked) rsPropsFresh_();
      try {
        var result = rsPrepareMoveMain_(targetAccountId);
        if (!result.ok) throw new Error(result.error || "Choose one of the other accounts.");
        var move = { pending: false, finished: true, targetEmail: result.targetEmail };
        if (!locked) return { busy: true, progress: rsProgressGet_(), move: move, message: "This account stopped syncing. The sync in progress ends after its current step." };
        var payload = rsBootstrapPayload_();
        payload.move = move;
        return payload;
      } finally {
        if (locked) lock.releaseLock();
      }
    } catch (err) {
      throw new Error(rsPublicError_(err));
    }
  });
}

function apiCancelMove() {
  return rsWebCall_(function () {
    rsCancelMoveMain_();
    return rsBootstrapPayload_();
  });
}

// 0.3.9: the open page calls this right away while a run it started still has
// work left, instead of waiting ~90 s for the resume trigger. It only continues
// a run; it never starts one. The script lock prevents double runs, and the
// resume trigger stays armed as the backstop.
function apiContinueSync() {
  return rsWebCall_(function () {
    var state = rsLoadState_();
    var busy = !!(state.job && RS_BUSY_PHASES[state.job.phase]);
    if (busy) state = rsRunLocked_(RS_WEB_BUDGET_MS, { state: state, continueOnly: true, previewOnly: rsPreviewRun_(state) }) || null;
    return rsBootstrapPayload_(state);
  });
}

function apiPreview() {
  return rsWebCall_(function () {
    var started = rsStartPreview_();
    var state = rsRunLocked_(RS_WEB_BUDGET_MS, { previewOnly: true, state: started && started.job ? started : null });
    return rsBootstrapPayload_(state);
  });
}

// A first sync has finished when it was approved and at least two accounts
// are baselined. Before that the scheduled-sync warning does not apply.
function rsBaselinedCount_(state) {
  return Object.keys((state && state.baselined) || {}).filter(function (id) { return state.baselined[id]; }).length;
}

function rsEverSynced_(state, baselinedCount) {
  return !!(state && state.approvedAt) && (baselinedCount || 0) >= 2;
}

function apiApprove(choices) {
  return rsWebCall_(function () {
    var picked = choices && typeof choices === "object" ? { dismissed: Array.isArray(choices.dismissed) ? choices.dismissed.map(String) : [] } : { dismissed: [] };
    var started = rsStartApprove_(picked);
    var state = rsRunLocked_(RS_WEB_BUDGET_MS, { state: started && started.job ? started : null });
    return rsBootstrapPayload_(state);
  });
}

// "Don't sync": discard the preview. Nothing is written.
function apiCancelPreview() {
  return rsWebCall_(function () {
    rsCancelPreview_();
    return rsBootstrapPayload_();
  });
}

// Full review lists for the saved preview (contacts to add, details to add,
// unlinked cards with reasons).
function apiPreviewDetails() {
  return rsWebCall_(function () {
    return rsPreviewLists_();
  });
}

function apiSyncNow(reason) {
  return rsWebCall_(function () {
    var automatic = String(reason || "") === "automatic";
    var state = rsLoadState_();
    var busy = !!(state.job && RS_BUSY_PHASES[state.job.phase]);
    if (automatic && (busy || rsRecentHeartbeat_(2 * 60 * 1000))) return rsBootstrapPayload_();
    if (!state.approvedAt && !(state.job && state.job.resumePhase)) {
      throw new Error("Preview and approve sync before syncing.");
    }
    rsResumeAfterError_(state);
    // 0.3.9: the loaded state is handed to the run (no extra save and load).
    state = rsRunLocked_(RS_WEB_BUDGET_MS, { state: state });
    return rsBootstrapPayload_(state);
  });
}

function rsWebAppUrl_() {
  try {
    return String(ScriptApp.getService().getUrl() || "").split("?")[0];
  } catch (err) {
    return "";
  }
}

function rsOwnerGid_(accounts) {
  var list = accounts || [];
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].role === "primary" && list[i].gid) return String(list[i].gid);
  try { return rsPrimaryIdentity_().gid || ""; } catch (err) { return ""; }
}

function rsOwnerEmail_(accounts) {
  var email = "";
  try {
    email = Session.getEffectiveUser().getEmail() || "";
  } catch (err) {}
  if (!email) {
    try {
      email = Session.getActiveUser().getEmail() || "";
    } catch (err2) {}
  }
  if (!email) email = rsPrimaryEmail_();
  if (email) return email;
  var list = accounts || rsLoadAccounts_();
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].role === "primary" && list[i].email) return list[i].email;
  }
  return "";
}

// A cheap read for the open page. It does not take the sync lock, install a
// trigger, or start a run. The page calls this on a timer.
function apiSyncStatus() {
  try {
    rsRequireUser_();
    return rsSyncStatusPayload_();
  } catch (err) {
    throw new Error(rsPublicError_(err));
  }
}

function rsSyncStatusPayload_() {
  var state = rsLoadState_();
  var settings = rsLoadSettings_();
  var interval = rsNormalizeInterval_(settings.intervalMinutes);
  var props = rsUserProps_();
  var lastRun = props.getProperty("rs_last_poll_at") || "";
  var signature = props.getProperty("rs_trigger_interval") || "";
  var heartbeat = props.getProperty("rs_heartbeat") || "";
  var triggerError = "";
  if (state.job && state.job.lastError && String(state.job.lastError).indexOf("could not turn on automatic sync") >= 0) {
    triggerError = state.job.lastError;
  }
  var installed = interval !== 0 && rsTriggerSignatureInstalled_(signature) && !triggerError;
  var auto = rsAutoSyncStatus_({
    installed: installed,
    intervalMinutes: interval,
    lastRun: lastRun,
    error: triggerError,
    nowMs: Date.now(),
  });
  var progress = rsClientProgress_(state);
  var active = rsRunIsActive_(state, Date.now());
  if (!active && progress.status !== "error" && progress.status !== "confirm") {
    progress.message = "";
    if (progress.status === "running") progress.status = "idle";
    if (RS_BUSY_PHASES[progress.phase]) progress.phase = "ready";
  }
  progress.active = active;
  return {
    autoSync: {
      on: auto.on,
      installed: installed,
      error: triggerError,
      lastRun: auto.lastRun,
      nextRun: auto.nextRun,
      intervalMinutes: auto.intervalMinutes,
    },
    lastSync: heartbeat,
    heartbeatStale: rsHeartbeatStale_(interval, heartbeat, Date.now(), rsEverSynced_(state, rsBaselinedCount_(state))),
    everSynced: rsEverSynced_(state, rsBaselinedCount_(state)),
    progress: progress,
    phase: progress.phase || (state.job && state.job.phase) || "idle",
    progressActive: active,
  };
}

function rsRunIsActive_(state, nowMs) {
  var phase = state.job && state.job.phase;
  if (!RS_BUSY_PHASES[phase]) return false;
  var updated = 0;
  try {
    updated = Date.parse(JSON.parse(rsUserProps_().getProperty("rs_progress") || "{}").updatedAt) || 0;
  } catch (err) {}
  var now = nowMs || Date.now();
  return !!(updated && now - updated < 3 * 60 * 1000);
}

function apiProgress() {
  try {
    rsRequireUser_();
    rsHealIfStuck_();
    // 0.3.11: answered from the rs_progress property. The state is loaded
    // only for the two pauses that need it (preview details, delete count),
    // or for a progress record written by an older build.
    var record = rsProgressGet_();
    var needsState = !record.jobPhase || record.phase === "preview_ready" || record.phase === "needs_delete_confirm";
    var state = needsState ? rsLoadState_() : null;
    var progress = state ? rsClientProgress_(state) : rsClientProgressFromRecord_(record);
    progress.previewReady = progress.phase === "preview_ready";
    progress.needsDeleteConfirm = progress.phase === "needs_delete_confirm" ? (state && state.job.counts && state.job.counts.needsDeleteConfirm) || 0 : 0;
    if (progress.previewReady) {
      progress.preview = state.preview;
      progress.previewFresh = rsPreviewFresh_(state.preview, Date.now(), RS_BUILD);
    }
    return progress;
  } catch (err) {
    throw new Error(rsPublicError_(err));
  }
}

// Same fields as rsClientProgress_(state), from the stored record.
function rsClientProgressFromRecord_(record) {
  var progress = {
    status: record.status || "idle",
    phase: record.phase || "idle",
    done: record.done || 0,
    total: record.total || 0,
    message: record.message || "",
    clientResume: false,
  };
  try {
    progress.clientResume = !!rsUserProps_().getProperty("rs_resume_error") && progress.status === "running";
  } catch (err) {}
  return progress;
}

function apiDeleted() {
  try {
    rsRequireUser_();
    return { entries: rsListDeleted_() };
  } catch (err) {
    throw new Error(rsPublicError_(err));
  }
}

function apiRestore(entryId) {
  var id = String(entryId || "");
  if (!/^[A-Za-z0-9_\-]{1,80}$/.test(id)) throw new Error("That deleted contact was not found.");
  return rsWebCall_(function () {
    var result = rsRestoreDeleted_(id);
    if (result && result.restored) rsUsage_("restore_used", {});
    result.entries = rsListDeleted_();
    return result;
  });
}

function apiConfirmDeletes() {
  return rsWebCall_(function () {
    rsConfirmDeletes_();
    rsRunLocked_(RS_WEB_BUDGET_MS);
    return rsBootstrapPayload_();
  });
}

function apiDismissDeletes() {
  return rsWebCall_(function () {
    rsDismissDeletes_();
    rsRunLocked_(RS_WEB_BUDGET_MS);
    return rsBootstrapPayload_();
  });
}

// The poll trigger is needed once the first sync was approved.
function rsPollNeeded_(state) {
  return !!(state && state.approvedAt);
}

function apiSaveSettings(settings) {
  return rsWebCall_(function () {
    var saved = rsSaveSettings_(settings || {});
    var payload = rsBootstrapPayload_();
    payload.settings = saved;
    return payload;
  });
}

function apiRepairTrigger() {
  return rsWebCall_(function () {
    try { rsUserProps_().deleteProperty("rs_trigger_interval"); } catch (err) {}
    rsClearHandler_("rsPollTrigger");
    return rsBootstrapPayload_();
  });
}

function apiDiagnostics() {
  try {
    rsRequireUser_();
    var state = rsLoadState_();
    var accounts = rsLoadAccounts_().map(function (account) {
      return { role: account.role, status: account.status, email: rsRedactEmail_(account.email), baselined: !!(state.baselined && state.baselined[account.accountId]) };
    });
    return {
      build: RS_BUILD,
      configured: rsClientCreds_().ok,
      relayHost: rsRelayRedirect_().replace(/^https:\/\//, "").split("/")[0],
      accounts: accounts,
      phase: (state.job && state.job.phase) || "idle",
      approved: !!state.approvedAt,
      links: rsLinkCount_(state),
      triggerInstalled: rsTriggerInstalled_(),
      lastSync: rsUserProps_().getProperty("rs_heartbeat") || "",
    };
  } catch (err) {
    throw new Error(rsPublicError_(err));
  }
}

function apiResetContacts(confirmText) {
  return rsWebCall_(function () {
    if (confirmText !== "RESET") throw new Error("Type RESET to start contacts sync over.");
    rsResetContactsSync_();
    return rsBootstrapPayload_();
  });
}

function apiExpireSyncTokens() {
  return rsWebCall_(function () {
    var owner = rsOwnerEmail_(rsLoadAccounts_());
    var effective = "";
    try { effective = Session.getEffectiveUser().getEmail() || ""; } catch (err) { effective = ""; }
    if (effective && owner && effective.toLowerCase() !== owner.toLowerCase()) {
      throw new Error("Only the account that owns this sync can expire sync tokens.");
    }
    var state = rsLoadState_();
    state.syncTokens = {};
    rsSaveState_(state);
    rsLog_("sync-tokens-expired", {});
    var payload = rsBootstrapPayload_();
    payload.tokensExpired = true;
    return payload;
  });
}

function apiDeleteAll(confirmText) {
  return rsWebCall_(function () {
    if (confirmText !== "DELETE") throw new Error("Type DELETE to remove RebelSync data.");
    return rsDeleteAllData_();
  });
}
