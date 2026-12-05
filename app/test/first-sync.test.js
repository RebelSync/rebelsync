// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.5 first-sync engine pieces: scheduled-sync warning, progress wording,
// source labels, history rows, review choices, and Don't sync. No Google calls.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

function harness() {
  const props = {};
  const c = vm.createContext({ console: { log: function () {}, error: function () {} }, JSON, Object, Math, Date, String, Number, Error, Array, RegExp });
  ["Config.js", "Usage.js", "Normalize.js", "Match.js", "Merge.js", "Plan.js", "Store.js", "Auth.js", "Engine.js", "Audit.js", "Web.js"].forEach(function (file) {
    vm.runInContext(fs.readFileSync(__dirname + "/../src/" + file, "utf8"), c, { filename: file });
  });
  c.rsUserProps_ = function () {
    return {
      getProperty: function (key) { return props[key] == null ? null : props[key]; },
      setProperty: function (key, value) { props[key] = String(value); },
      deleteProperty: function (key) { delete props[key]; },
    };
  };
  c.rsCalendarBusy_ = function () { return false; };
  c.rsLoadSettings_ = function () { return { intervalMinutes: 60, region: "US" }; };
  c.rsAccountById_ = function (id) { return { a: { email: "main@example.test" }, b: { email: "new@example.test" } }[id] || null; };
  c.rsLog_ = function () {};
  c.props = props;
  return c;
}

// Scheduled-sync warning: never before the first sync has finished.
let h = harness();
h.props.rs_trigger_interval = "hours:1";
h.props.rs_heartbeat = "2026-01-01T00:00:00.000Z"; // left by an old preview run
h.rsLoadState_ = function () { return { approvedAt: "", baselined: {}, job: { phase: "preview_ready", counts: {} }, calendar: { job: {} } }; };
assert.equal(h.rsSyncStatusPayload_().heartbeatStale, false, "no warning before the first sync");
h.rsLoadState_ = function () { return { approvedAt: "2026-01-01T00:00:00Z", baselined: { a: true, b: true }, job: { phase: "ready", counts: {} }, calendar: { job: {} } }; };
assert.equal(h.rsSyncStatusPayload_().heartbeatStale, true, "an old heartbeat after the first sync still warns");

// Granular progress.
const reading = { activeEmail: "main@example.test", cursor: { accountIds: ["a", "b"], accountIndex: 0, counts: { a: 1200 }, totals: { a: 3100 } } };
assert.equal(h.rsPhaseMessage_("preview_fetch", reading), "Reading contacts from main@example.test (1,200 of 3,100) · account 1 of 2.");
assert.equal(h.rsPhaseMessage_("preview_fetch", { activeEmail: "main@example.test", cursor: { accountIds: ["a"], accountIndex: 0, counts: { a: 40 } } }), "Reading contacts from main@example.test (40 so far).");
assert.equal(h.rsPhaseMessage_("preview_plan", {}), "Comparing accounts.");
assert.equal(h.rsPhaseMessage_("apply", { activeEmail: "new@example.test", activeAccountId: "b", cursor: { opDone: { b: 200 }, opTotals: { b: 2970 } } }), "Writing to new@example.test (200 of 2,970).");
assert.match(h.rsPhaseMessage_("backup_fetch", reading), /^Saving a backup of main@example\.test in Drive \(1,200 of 3,100\)/);

// Source labels on writes.
assert.deepEqual(h.rsSourceLabels_({ op: "create", sourceAccountId: "a" }), ["RebelSync from main@example.test"]);
assert.deepEqual(h.rsSourceLabels_({ op: "update", mode: "fill", additions: [{ field: "phones" }], fillFrom: ["a"] }), ["RebelSync filled from main@example.test"]);
assert.deepEqual(h.rsSourceLabels_({ op: "update", mode: "fill", stampOnly: true, additions: [] }), []);
assert.deepEqual(h.rsSourceLabels_({ op: "update", mode: "full" }), []);
assert.ok(h.rsIsMarkerLabel_(h.rsSourceLabels_({ op: "create", sourceAccountId: "b" })[0]), "the label we write is one we never sync");

// History rows for each added detail, with no raw value.
const rows = h.rsAdditionRows_({ job: { runId: "run1" } }, { email: "new@example.test" }, { linkId: "rs_1", resourceName: "people/c1", displayName: "Pat", primaryEmail: "", mode: "fill", additions: [{ field: "phones", key: "15125550101", from: "a" }, { field: "nickname", key: "", from: "a" }] });
assert.equal(rows.length, 2);
assert.equal(rows[0][3], "fill-add");
assert.ok(rows.every(function (row) { return row[9].indexOf("5125550101") < 0; }));
assert.match(rows[0][9], /^phones #[0-9a-f]+ from main@example\.test$/);
assert.equal(h.rsUndoAdditionsPlan_(rows, "run1")[0].remove.length, 2);

// Review choices are bounded strings.
const choices = h.rsFirstSyncChoices_({ dismissed: ["b|people/1|phones|1", "", 5, "x".repeat(900)] });
assert.deepEqual(Object.keys(choices.dismissed).sort(), ["5", "b|people/1|phones|1"]);
assert.deepEqual(h.rsFirstSyncChoices_(null), { dismissed: {} });

// 0.3.7: the message is built after the slice moved the cursor on. It names the
// account just read, with its count, and never says "account 5 of 4".
const four = ["a", "b", "c", "d"];
const afterLast = { activeEmail: "d@example.test", activeIndex: 3, cursor: { accountIds: four, accountIndex: 4, counts: { d: 516 }, totals: { d: 516 } } };
assert.equal(h.rsPhaseMessage_("preview_fetch", afterLast), "Reading contacts from d@example.test (516 of 516) · account 4 of 4.");
const afterThird = { activeEmail: "c@example.test", activeIndex: 2, cursor: { accountIds: four, accountIndex: 3, counts: { c: 831 }, totals: { c: 831 } } };
assert.equal(h.rsPhaseMessage_("backup_fetch", afterThird), "Saving a backup of c@example.test in Drive (831 of 831) · account 3 of 4.");
const midway = { activeEmail: "b@example.test", activeIndex: 1, cursor: { accountIds: four, accountIndex: 1, counts: { b: 400 }, totals: { b: 968 } } };
assert.equal(h.rsPhaseMessage_("preview_fetch", midway), "Reading contacts from b@example.test (400 of 968) · account 2 of 4.");
const fresh = { activeEmail: "", cursor: { accountIds: four, accountIndex: 0, counts: {}, totals: {} } };
assert.equal(h.rsPhaseMessage_("preview_fetch", fresh), "Reading contacts · account 1 of 4.");
const pastEnd = { activeEmail: "d@example.test", cursor: { accountIds: four, accountIndex: 4, counts: { d: 10 }, totals: {} } };
assert(/account 4 of 4\.$/.test(h.rsPhaseMessage_("preview_fetch", pastEnd)), "clamped even without activeIndex");
// The fetch slice records which account it read before moving on.
assert.ok(/job\.activeIndex = cursor\.accountIndex;[\s\S]{0,4000}cursor\.accountIndex\+\+;/.test(fs.readFileSync(__dirname + "/../src/Engine.js", "utf8")));

// Per-account summary for the decision panel.
const plan = h.rsPlanFirstSync({ a: [{ resourceName: "people/x", names: [{ givenName: "Pat", familyName: "Lee" }], metadata: { sources: [{ type: "CONTACT" }] } }], b: [] }, ["a", "b"], "US", {});
assert.deepEqual(h.rsPreviewByAccount_(plan), { b: { create: 1, fill: 0, unlinked: 0, separate: 0 }, a: { create: 0, fill: 0, unlinked: 0, separate: 0 } });

// Don't sync discards the preview and writes nothing.
let saved = null;
const deleted = [];
h.rsLoadState_ = function () { return { approvedAt: "", baselined: {}, preview: { at: "x", listsFileId: "file-1" }, firstSyncChoices: { dismissed: {} }, job: { phase: "preview_ready", counts: {} }, calendar: { job: {} } }; };
h.rsSaveState_ = function (state) { saved = state; };
h.rsPublishProgress_ = function () {};
h.rsDeleteDriveFile_ = function (id) { deleted.push(id); };
h.rsCancelPreview_();
assert.equal(saved.preview, null);
assert.equal(saved.firstSyncChoices, null);
assert.equal(saved.job.phase, "idle");
assert.deepEqual(saved.baselined, {}, "unapproved accounts stay out of automatic sync");
assert.deepEqual(deleted, ["file-1"]);
h.rsLoadState_ = function () { return { approvedAt: "", baselined: {}, job: { phase: "apply" }, calendar: { job: {} } }; };
assert.throws(function () { h.rsCancelPreview_(); }, /A sync is running/);

// 0.3.6: a preview the page will not show is dropped quietly on page open.
saved = null; deleted.length = 0;
const lockLog = [];
h.LockService = { getUserLock: function () { return { tryLock: function () { lockLog.push("lock"); return true; }, releaseLock: function () { lockLog.push("release"); } }; } };
const stale = function () { return { approvedAt: "", baselined: {}, preview: { at: new Date().toISOString(), build: "0.3.4", listsFileId: "old-file" }, job: { phase: "preview_ready", counts: {} }, calendar: { job: {} } }; };
h.rsLoadState_ = stale;
const after = h.rsDropStalePreviewLocked_(stale());
assert.equal(after.preview, null);
assert.equal(after.job.phase, "idle");
assert.deepEqual(deleted, ["old-file"]);
assert.deepEqual(lockLog, ["lock", "release"]);
const current = { approvedAt: "", baselined: {}, preview: { at: new Date().toISOString(), build: h.RS_BUILD }, job: { phase: "preview_ready", counts: {} }, calendar: { job: {} } };
saved = null;
assert.equal(h.rsDropStalePreviewLocked_(current), current, "a current preview stays");
assert.equal(saved, null);
const dayOld = { approvedAt: "x", baselined: { a: true, b: true }, preview: { at: "2020-01-01T00:00:00Z", build: h.RS_BUILD }, job: { phase: "preview_ready", counts: {} }, calendar: { job: {} } };
assert.equal(h.rsDropStalePreview_(dayOld, Date.now()), true);
assert.equal(dayOld.job.phase, "ready", "an approved sync goes back to ready");
// everSynced only after a completed first sync.
h.rsLoadState_ = function () { return { approvedAt: "", baselined: {}, job: { phase: "idle", counts: {} }, calendar: { job: {} } }; };
assert.equal(h.rsSyncStatusPayload_().everSynced, false);
h.rsLoadState_ = function () { return { approvedAt: "2026-01-01T00:00:00Z", baselined: { a: true, b: true }, job: { phase: "ready", counts: {} }, calendar: { job: {} } }; };
assert.equal(h.rsSyncStatusPayload_().everSynced, true);

// 0.3.7: a 200 from members:modify can still list contacts Google could not
// see yet. Those are retried after the apply, and counted only if still missing.
{
  const g = harness();
  const calls = [];
  let notFoundOnce = { "people/new2": 1 };
  g.rsModifyGroupMembers_ = function (token, group, add, remove) {
    calls.push({ group, add: add.slice(), remove: remove.slice() });
    const missing = add.filter(function (m) { return notFoundOnce[m]; });
    return { status: 200, body: missing.length ? { notFoundResourceNames: missing } : {} };
  };
  const dir = { queue: { add: { "contactGroups/from": ["people/new1", "people/new2", "people/new3"] }, remove: {} } };
  assert.equal(g.rsFlushGroups_("t", dir), 0);
  assert.deepEqual(JSON.parse(JSON.stringify(dir.deferred)), [{ group: "contactGroups/from", member: "people/new2", add: true }], "the missing member is deferred, not dropped");
  const st = { job: { counts: {}, groupRetry: {} } };
  g.rsSaveState_ = function () {};
  g.rsAccessTokenFor_ = function () { return "t"; };
  g.rsDeferGroups_(st, "a", dir);
  notFoundOnce = {};
  g.rsRetryDeferredGroups_(st);
  assert.equal(st.job.counts.groupSkipped || 0, 0, "found on the retry");
  assert.deepEqual(calls[calls.length - 1].add, ["people/new2"]);
  // Still missing on the final pass: counted as a skipped label.
  notFoundOnce = { "people/gone": 1 };
  const last = { job: { counts: {}, groupRetry: { a: [{ group: "contactGroups/from", member: "people/gone", add: true }] } } };
  g.rsRetryDeferredGroups_(last);
  assert.equal(last.job.counts.groupSkipped, 1);
  assert.deepEqual(g.rsGroupMembersNotFound_({ status: 200, body: { notFoundResourceNames: ["people/x", "people/other"] } }, ["people/x"]), ["people/x"]);
  // Bounded across resumes: the queue is claimed (removed and saved) before the
  // one retry. If the execution dies mid-retry, a resume does not retry again.
  let savedRetry = null;
  g.rsSaveState_ = function (st2) { savedRetry = JSON.parse(JSON.stringify(st2.job.groupRetry || {})); };
  const dying = { job: { counts: {}, groupRetry: { a: [{ group: "contactGroups/from", member: "people/slow", add: true }] } } };
  const realFlush = g.rsFlushGroups_;
  g.rsFlushGroups_ = function () { throw new Error("time limit"); };
  assert.throws(function () { g.rsRetryDeferredGroups_(dying); });
  assert.deepEqual(savedRetry, {}, "claimed before the retry");
  let flushes = 0;
  g.rsFlushGroups_ = function () { flushes++; return 0; };
  assert.equal(g.rsRetryDeferredGroups_(dying), "done");
  assert.equal(flushes, 0, "a resumed run does not retry the same queue again");
  // Short on time: pause before starting another account, keep its queue for the resume.
  const two = { job: { counts: {}, groupRetry: { a: [{ group: "g", member: "people/1", add: true }], b: [{ group: "g", member: "people/2", add: true }] } } };
  assert.equal(g.rsRetryDeferredGroups_(two, Date.now() - 1000, 20000), "pause");
  assert.equal(flushes, 0);
  assert.deepEqual(Object.keys(two.job.groupRetry).sort(), ["a", "b"]);
  assert.equal(g.rsRetryDeferredGroups_(two, Date.now(), 300000), "done");
  assert.equal(flushes, 2);
  assert.deepEqual(two.job.groupRetry, {});
  // Duplicate entries for one member collapse to one retry call.
  g.rsFlushGroups_ = realFlush;
  const seen = [];
  g.rsModifyGroupMembers_ = function (token, group, add) { seen.push(add.slice()); return { status: 200, body: {} }; };
  g.rsRetryDeferredGroups_({ job: { counts: {}, groupRetry: { a: [{ group: "g", member: "people/d", add: true }, { group: "g", member: "people/d", add: true }] } } });
  assert.deepEqual(seen, [["people/d"]]);
  // The final pass never defers: nothing can re-grow the queue.
  const finalDir = { queue: { add: { g: ["people/n"] }, remove: {} }, finalPass: true };
  g.rsModifyGroupMembers_ = function () { return { status: 200, body: { notFoundResourceNames: ["people/n"] } }; };
  assert.equal(g.rsFlushGroups_("t", finalDir), 1);
  assert.equal(finalDir.deferred, undefined);
  assert.deepEqual(g.rsGroupMembersNotFound_({ status: 200, body: {} }, ["people/x"]), []);

  // A planned fill that needs no write: no label, but a History row and a count.
  const rows = [];
  const queued = [];
  g.rsBatchGetPeople_ = function () { return { "people/f1": { resourceName: "people/f1" } }; };
  g.rsBuildUpdate_ = function () { return { write: false, groupsToAdd: [], groupsToRemove: [] }; };
  g.rsHistoryRow_ = function (state, account, op, name, note) { return [name, note]; };
  g.rsAppendSheet_ = function (tab, list) { list.forEach(function (r) { rows.push(r); }); };
  g.rsQueueGroups_ = function (d, rn, add) { queued.push(add.slice()); };
  g.rsFlushGroups_ = function () { return 0; };
  g.rsDeferGroups_ = function () {};
  const job = { job: { counts: {} } };
  g.rsApplyUpdates_(job, "t", { info: {} }, [{ op: "update", mode: "fill", accountId: "a", resourceName: "people/f1", additions: [{ field: "phones", key: "1", from: "b" }], fillFrom: ["b"] }], "US");
  assert.equal(job.job.counts.fillNoop, 1);
  g.rsFlushHistory_(); // 0.3.11: History rows are appended once per call
  assert(rows.some(function (r) { return r[0] === "fill-noop"; }));
  assert.deepEqual(queued, [[]], "no filled-from label on a fill that wrote nothing");
}
assert.ok(/groupSkipped: counts\.groupSkipped \|\| 0,[\s\S]{0,80}fillNoop/.test(fs.readFileSync(__dirname + "/../src/Engine.js", "utf8")), "run-complete logs skipped labels and no-op fills");

// Engine passes the saved choices and the unlinked list to the planner.
const engine = fs.readFileSync(__dirname + "/../src/Engine.js", "utf8");
assert.ok(/rsPlanChanges\(state\.links, changes, state\.job\.cursor\.accountIds, region, groupInfo, state\.unlinked \|\| \{\}(, take)?\)/.test(engine));
assert.ok(/state\.job\.phase === "plan_apply" \? state\.firstSyncChoices : null/.test(engine));

// Scopes: 0.3.22 dropped calendar.events.owned; nothing added.
const manifest = JSON.parse(fs.readFileSync(__dirname + "/../src/appsscript.json", "utf8"));
assert.deepEqual(manifest.oauthScopes.slice().sort(), JSON.parse(fs.readFileSync(__dirname + "/scopes-0.3.22.json", "utf8")).sort());

console.log("ok");
