// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
//
// Change main account (0.3.13e). Nothing is handed over: RebelSync keeps no
// store that two accounts share. This main stops at once (rsStandDown_) and
// names the new main. There the user connects the other accounts (one Google
// click each) and chooses "I changed or lost my main account" in Help, and
// the first sync matches every contact by its rebelsync_id, so nothing is
// copied twice.

// Which account becomes the main. Nothing else is planned: the new main
// builds its own sync.
function rsPlanMoveMain_(accounts, targetAccountId) {
  var list = accounts || [];
  var primary = list.filter(function (account) { return account && account.role === "primary"; })[0];
  var target = list.filter(function (account) { return account && account.accountId === targetAccountId; })[0];
  if (!primary) return { ok: false, error: "This sync has no main account." };
  if (!target || target.role === "primary") return { ok: false, error: "Choose one of the other accounts." };
  return { ok: true, targetAccountId: target.accountId, targetEmail: target.email || "" };
}

function rsPrepareMoveMain_(targetAccountId) {
  var id = String(targetAccountId || "");
  if (!/^[A-Za-z0-9_\-]{1,80}$/.test(id)) return { ok: false, error: "Choose one of the other accounts." };
  var plan = rsPlanMoveMain_(rsLoadAccounts_(), id);
  if (!plan.ok) return plan;
  // This sync stops now; nothing waits. A run in progress simply ends here.
  rsStandDown_(plan.targetEmail);
  rsLog_("move-prepared", {});
  rsUsage_("change_main", {});
  return { ok: true, finished: true, targetEmail: plan.targetEmail };
}

function rsClearMoveProps_() {
  ["rs_move_paused", "rs_move_target", "rs_move_finished", "rs_move_deadline", "rs_move_key"].forEach(function (key) {
    try { rsUserProps_().deleteProperty(key); } catch (err) {}
  });
}

// "Sync here again": this account is a main again. The accounts whose tokens
// were deleted show Reconnect.
function rsCancelMoveMain_() {
  rsClearMoveProps_();
  rsLog_("move-cancelled", {});
  return { ok: true, pending: false };
}

function rsMoveNotice_() {
  var finished = "";
  var pending = "";
  var target = "";
  try {
    finished = rsUserProps_().getProperty("rs_move_finished") || "";
    pending = rsUserProps_().getProperty("rs_move_paused") || "";
    target = rsUserProps_().getProperty("rs_move_target") || "";
  } catch (err) {}
  if (finished === "1" || pending === "1") return { pending: false, finished: true, targetEmail: target };
  return null;
}
