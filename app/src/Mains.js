// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
//
// 0.3.13e: one main per set of accounts, and what happens when there are two.
//
// RebelSync keeps no shared store between accounts. A second main is seen
// only in data a sync already reads: the rebelsync_id stamps on contacts
// (Plan.js). A sync never rewrites a stamp it did not make on its own. When
// another main's stamps show up, it stops before writing and the user
// chooses (rsResolveMains_):
//   keep   this main writes its own stamps on that account once (state.claim).
//          The other main sees its stamps replaced at its next sync and stops
//          the same way, without rewriting anything.
//   drop   stop syncing that account here (its grant is not revoked: the
//          other main may hold a grant for the same account and client).
//   other  stop this whole sync (rsStandDown_); the other main keeps it.
//
// Change main and "I changed or lost my main account" use the same pieces:
// the old main stops itself (Change main), or stops when it sees the new
// main's stamps (lost main). The new main connects the other accounts again
// (one Google click each) and runs a normal first sync, matched by stamp.

function rsSameEmail_(a, b) {
  return !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function rsMainEmail_(accounts) {
  var list = accounts || rsLoadAccounts_();
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].role === "primary" && list[i].email) return list[i].email;
  try { return Session.getEffectiveUser().getEmail() || ""; } catch (err) { return ""; }
}

// state.claim (one run, cleared by rsFinishReady_):
//   { accountId | "*": "take" }    write this main's stamps there
//   { "*": "relink" }              stamps already there are this sync's own
//                                  (set by Start over), so do not ask
function rsClaimTake_(state) {
  var out = {};
  var claim = (state && state.claim) || {};
  Object.keys(claim).forEach(function (key) { if (claim[key] === "take") out[key] = 1; });
  return out;
}

function rsClaimSkip_(state) {
  var out = {};
  var claim = (state && state.claim) || {};
  Object.keys(claim).forEach(function (key) { out[key] = 1; });
  return out;
}

// Stops this whole sync: triggers off, every other account's token deleted
// here (never revoked: the main that keeps the sync may hold a grant for the
// same account and client, and revoking could end it). Same saved keys as
// the Change main of earlier builds.
function rsStandDown_(toEmail) {
  try { rsClearHandler_("rsPollTrigger"); } catch (errPoll) {}
  try { rsClearResumeTriggers_(); } catch (errResume) {}
  try { rsUserProps_().setProperty("rs_trigger_interval", "none"); } catch (errSig) {}
  rsPropsFresh_();
  var accounts = rsLoadAccounts_();
  accounts.forEach(function (account) {
    if (!account || account.role === "primary") return;
    rsForgetToken_(account.accountId);
    try { CacheService.getUserCache().remove("rs_at_" + account.accountId); } catch (errCache) {}
    account.status = "reconnect";
  });
  rsSaveAccounts_(accounts);
  rsUserProps_().setProperty("rs_move_paused", "1");
  rsUserProps_().setProperty("rs_move_finished", "1");
  if (toEmail) rsUserProps_().setProperty("rs_move_target", String(toEmail));
  else rsUserProps_().deleteProperty("rs_move_target");
  rsLog_("stood-down", { named: toEmail ? 1 : 0 });
}

// The user's choice after a stop for another main's stamps (state.job.foreign).
function rsResolveMains_(choice, accountId) {
  var state = rsLoadState_();
  var job = state.job || {};
  var foreign = job.foreign || {};
  var ids = Object.keys(foreign);
  if (choice === "other") {
    rsStandDown_("");
    delete job.foreign;
    if (job.phase === "error") {
      job.resumePhase = "";
      rsResumeAfterError_(state);
    }
    rsSaveState_(state);
    return { stoodDown: true };
  }
  if (!ids.length) throw new Error("Nothing needs a choice now.");
  var picked = accountId ? ids.filter(function (id) { return id === accountId; }) : ids;
  if (!picked.length) throw new Error("That account was not found.");
  if (choice === "drop") {
    picked.forEach(function (id) { if (id === "primary") throw new Error("Use Stop syncing here instead."); });
    // Run lock held (rsWebCall_). The grant is not revoked.
    picked.forEach(function (id) { rsDisconnect_(id, false, true); });
    state = rsLoadState_();
    picked.forEach(function (id) { if (state.job && state.job.foreign) delete state.job.foreign[id]; });
    rsResumeAfterForeign_(state);
    rsSaveState_(state);
    return { dropped: picked };
  }
  if (choice !== "keep") throw new Error("Choose which main account to keep.");
  state.claim = state.claim || {};
  picked.forEach(function (id) {
    state.claim[id] = "take";
    delete foreign[id];
  });
  rsResumeAfterForeign_(state);
  rsSaveState_(state);
  rsLog_("mains-kept-here", { accounts: picked.length });
  return { kept: picked };
}

// Clears the stop once no account waits for a choice.
function rsResumeAfterForeign_(state) {
  var job = state.job || {};
  if (job.foreign && Object.keys(job.foreign).length) return false;
  delete job.foreign;
  rsResumeAfterError_(state);
  return true;
}

// Help: "I changed or lost my main account". This account becomes the main
// of every account it syncs: its first sync writes its own stamps on all of
// them, so the old main (if it still runs) stops at its next sync. The typed
// address is a check that the user means it; nothing else can verify it.
function rsTakeOverMain_(typedEmail) {
  var typed = String(typedEmail || "").trim();
  var me = rsMainEmail_();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) throw new Error("Type the address of your old main account.");
  if (rsSameEmail_(typed, me)) throw new Error("Type the address of your old main account, not this one.");
  var state = rsLoadState_();
  state.claim = { "*": "take" };
  state.job = state.job || rsEmptyJob_();
  if (state.job.foreign) state.job.foreign = {};
  rsResumeAfterForeign_(state);
  rsSaveState_(state);
  rsClearMoveProps_();
  rsLog_("main-taken-over", {});
  return { ok: true };
}
