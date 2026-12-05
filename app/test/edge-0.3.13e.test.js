// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
//
// 0.3.13e edge cases (docs/edge-cases-2026-11-10.md), in the fake-google harness.
// Run: node test/edge-0.3.13e.test.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = path.join(__dirname, "..", "src");
const ok = (name) => console.log("ok - " + name);

function person(i, extra) {
  return Object.assign({ names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }] }, extra || {});
}
function run(env, budget) { env.c.rsResetCallMemory_(); env.c.rsRunLocked_(budget || 270000, {}); }
function settle(env) { for (let i = 0; i < 4; i++) run(env); }
function approve(env) {
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  env.c.rsStartApprove_({}); runUntilSettled(env, 270000, 500);
}
const named = (env, acc, i) => env.g.live(acc).filter((p) => (p.names || [])[0] && p.names[0].givenName === "Given" + i);
const state = (env) => env.c.rsLoadState_();
const accounts = (env) => JSON.parse(env.props.rs_accounts);
// The real Auth.js token path (the harness stubs it).
function realTokens(env) { vm.runInContext(fs.readFileSync(path.join(SRC, "Auth.js"), "utf8"), env.c, { filename: "Auth.js" }); }

// ---- 1. Disconnect never waits and never refuses --------------------------------
{
  const env = makeEnv(SRC, { accounts: ["a_B", "a_C"] });
  for (let i = 0; i < 30; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  env.c.rsStartApprove_({});
  // Stop the run mid-apply (a crash right after the first write to a_B).
  env.g.crash = { when: (r) => r.kind === "people" && /batchCreateContacts/.test(r.url) && /tok-a_B/.test(JSON.stringify(r.params.headers || {})), after: true };
  try { runUntilSettled(env, 270000, 500); } catch (e) { /* the crash */ }
  env.g.dead = false;
  assert.equal(state(env).job.phase, "apply", "run is mid-apply");
  const before = env.g.live("a_C").length;
  env.c.rsDisconnect_("a_C");
  const mid = state(env);
  assert(!(mid.job.cursor.accountIds || []).includes("a_C"), "a_C left the run's account list");
  assert(!mid.baselined || !mid.baselined.a_C, "a_C not baselined");
  runUntilSettled(env, 270000, 500);
  const done = state(env);
  assert.equal(done.job.phase, "ready", "run finished with the others (" + done.job.phase + " " + (done.job.lastError || "") + ")");
  assert.equal(env.g.live("a_C").length, before, "no writes to a_C after disconnect");
  for (let i = 0; i < 30; i++) assert.equal(named(env, "a_B", i).length, 1, "a_B got Given" + i);
  assert(!Object.values(done.links).some((l) => l.members && l.members.a_C), "no link keeps a_C");
  assert(!JSON.stringify(done.syncTokens || {}).includes('"a_C"'), "no token kept for a_C");
  ok("disconnect mid-apply: the run drops that account and finishes");
}
{
  // Disconnect from the page while the run is writing (another execution).
  const env = makeEnv(SRC, { accounts: ["a_B", "a_C"] });
  for (let i = 0; i < 30; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  env.c.rsStartApprove_({});
  const fetch = env.g.fetch;
  let fired = false;
  env.g.fetch = function (url, params) {
    const res = fetch(url, params);
    if (!fired && /batchCreateContacts/.test(url) && /tok-a_B/.test(JSON.stringify(params.headers || {}))) { fired = true; env.c.rsDisconnect_("a_C", true); }
    return res;
  };
  runUntilSettled(env, 270000, 500);
  env.g.fetch = fetch;
  assert(fired, "disconnect happened mid-run");
  assert.equal(state(env).job.phase, "ready", "finished: " + state(env).job.phase + " " + (state(env).job.lastError || ""));
  assert.equal(env.g.live("a_C").length, 0, "nothing was written to a_C after it left");
  assert(!state(env).baselined.a_C, "a_C pruned");
  for (let i = 0; i < 30; i++) assert.equal(named(env, "a_B", i).length, 1, "a_B complete");
  ok("disconnect from the page during a run: never waits, run skips it and finishes");
}
{
  // Disconnect while a run holds the lock (unlocked path): the next run prunes it.
  const env = makeEnv(SRC, { accounts: ["a_B", "a_C"] });
  for (let i = 0; i < 5; i++) env.g.addPerson("primary", person(i));
  approve(env); settle(env);
  env.c.rsDisconnect_("a_C", true);
  assert(state(env).baselined.a_C, "unlocked disconnect leaves state for the run");
  assert(!accounts(env).some((a) => a.accountId === "a_C"), "account removed at once");
  run(env);
  assert(!state(env).baselined.a_C, "next locked run pruned a_C");
  assert.equal(state(env).job.phase, "ready");
  ok("disconnect while a run holds the lock: pruned by the next run");
}
{
  // Disconnect during a large delete waiting for approval: nothing is deleted, no stuck state.
  const env = makeEnv(SRC, { accounts: ["a_B", "a_C"] });
  for (let i = 0; i < 40; i++) env.g.addPerson("primary", person(i));
  approve(env); settle(env);
  env.g.live("a_C").forEach((p) => env.g.deletePerson("a_C", p.resourceName));
  settle(env);
  assert.equal(state(env).job.phase, "needs_delete_confirm", "mass delete waits");
  env.c.rsDisconnect_("a_C");
  runUntilSettled(env, 270000, 500);
  assert.equal(state(env).job.phase, "ready", "not stuck after disconnect");
  assert.equal(env.g.live("primary").length, 40, "nothing deleted in the main");
  assert.equal(env.g.live("a_B").length, 40, "nothing deleted in a_B");
  ok("disconnect during needs_delete_confirm: pending deletes dropped, sync continues");
}
{
  // A token request for an account that is gone is a plain error, never an auth stop.
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  realTokens(env);
  assert.throws(() => env.c.rsAccessTokenFor_("a_gone"), (e) => !e.rsAuth && /no longer connected/.test(e.message));
  ok("token for a disconnected account: not an auth stop (no stuck loop)");
}

// ---- 2. Progress-based run limit --------------------------------------------------
{
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  const c = env.c;
  const s = { job: c.rsEmptyJob_(), calendar: null };
  s.job.phase = "apply";
  s.job.cursor = { accountIds: ["primary", "a_B"], opIndex: 5 };
  s.job.counts = { done: 5 };
  for (let i = 0; i < 2; i++) { c.rsNoteStall_(s, c.rsStallSignatures_(s), 270000); assert.equal(s.job.phase, "apply", "two stalls: still running"); }
  // Progress resets the count.
  const sig = c.rsStallSignatures_(s); s.job.cursor.opIndex = 6; c.rsNoteStall_(s, sig, 270000);
  for (let i = 0; i < 2; i++) c.rsNoteStall_(s, c.rsStallSignatures_(s), 270000);
  assert.equal(s.job.phase, "apply", "progress reset the stall count");
  // Short web calls never count.
  for (let i = 0; i < 5; i++) c.rsNoteStall_(s, c.rsStallSignatures_(s), 18000);
  assert.equal(s.job.phase, "apply", "web calls do not count as stalls");
  c.rsNoteStall_(s, c.rsStallSignatures_(s), 270000);
  assert.equal(s.job.phase, "error", "third stall in a row stops");
  assert.equal(s.job.resumePhase, "apply", "Try again resumes where it stopped");
  assert(/no progress 3 times in a row/.test(s.job.lastError) && /Try again/.test(s.job.lastError), "message names the fix: " + s.job.lastError);
  assert.equal(c.rsAutoResumeDelay_(s.job), -1, "no automatic retry loop");
  // A long run that keeps making progress never stops (no time limit).
  const long = { job: c.rsEmptyJob_() }; long.job.phase = "apply"; long.job.cursor = { opIndex: 0 }; long.job.counts = {};
  for (let i = 0; i < 500; i++) { const b = c.rsStallSignatures_(long); long.job.cursor.opIndex = i + 1; c.rsNoteStall_(long, b, 270000); }
  assert.equal(long.job.phase, "apply", "500 slices with progress: still running");
  ok("run limit: stops only after 3 slices in a row with no progress, never on time");
}

// ---- 3. Merge too large -----------------------------------------------------------
function bigEmails(tag, n) { const out = []; for (let i = 0; i < n; i++) out.push({ value: tag + "-" + i + "-" + "x".repeat(60) + "@example.test" }); return out; }
{
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  env.g.maxContactBytes = 132000;
  // The same person in both accounts (shared email), each about 70 KB: merged > limit.
  env.g.addPerson("primary", person(1, { emailAddresses: [{ value: "same@example.test" }].concat(bigEmails("m", 900)) }));
  env.g.addPerson("a_B", person(1, { emailAddresses: [{ value: "same@example.test" }].concat(bigEmails("b", 900)) }));
  for (let i = 2; i < 6; i++) env.g.addPerson("primary", person(i));
  env.g.requests = [];
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  const preview = state(env).preview;
  assert.equal(preview.counts.tooLarge, 1, "preview counts one match kept apart");
  assert(preview.counts.separate >= 2, "both versions listed as separate");
  env.c.rsStartApprove_({}); runUntilSettled(env, 270000, 500); settle(env);
  const s = state(env);
  assert.equal(s.job.phase, "ready", "sync continued: " + s.job.phase + " " + (s.job.lastError || ""));
  assert.equal(named(env, "primary", 1).length, 2, "main has its own version and the copy");
  assert.equal(named(env, "a_B", 1).length, 2, "a_B has its own version and the copy");
  for (let i = 2; i < 6; i++) assert.equal(named(env, "a_B", i).length, 1, "others synced");
  ok("merge too large: not merged, both versions copied across, sync continues (0 extra requests)");
}
{
  // Google's reply: 429 DATA_TOO_LARGE is not retried and skips just that contact.
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  const tl = { status: 429, body: { error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ subject: "DATA_TOO_LARGE", description: "FBS data size too large to write." }] }] } }, headers: {} };
  assert.equal(env.c.rsDataTooLarge_(tl), true);
  assert.equal(env.c.rsRetryable_(tl), false, "DATA_TOO_LARGE is not retryable");
  assert.equal(env.c.rsRetryable_({ status: 429, body: { error: { status: "RESOURCE_EXHAUSTED" } }, headers: {} }), true, "a plain 429 still retries");
  // Below the planner's limit but over Google's: the write fails per contact.
  env.g.maxContactBytes = 20000;
  env.g.addPerson("primary", person(1, { emailAddresses: bigEmails("m", 300) }));
  for (let i = 2; i < 6; i++) env.g.addPerson("primary", person(i));
  approve(env); settle(env);
  const s = state(env);
  assert.equal(s.job.phase, "ready", "one oversized contact does not block the sync");
  assert.equal(named(env, "a_B", 1).length, 0, "the oversized contact was skipped");
  for (let i = 2; i < 6; i++) assert.equal(named(env, "a_B", i).length, 1, "the rest synced");
  ok("429 DATA_TOO_LARGE: not retried, that contact skipped, the run finishes");
}
{
  // Delta: an edit that would make another account's copy too large is not written there.
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  env.g.addPerson("primary", person(1, { emailAddresses: [{ value: "same@example.test" }] }));
  approve(env); settle(env);
  const rn = named(env, "a_B", 1)[0].resourceName;
  env.g.editPerson("a_B", rn, (p) => { p.emailAddresses = p.emailAddresses.concat(bigEmails("b", 1800)); });
  settle(env);
  assert.equal(state(env).job.phase, "ready");
  assert.equal((named(env, "primary", 1)[0].emailAddresses || []).length, 1, "main keeps its own version");
  ok("delta: a change too large for the other account is kept apart");
}


// ---- Two mains over the same Google data -----------------------------------------
// Each env is one RebelSync main (its own user properties, nothing shared).
// share() points an account of one env at another env's Google data, so both
// mains read and write the same contacts. tick() keeps one change clock.
function share(to, toId, from, fromId) { to.g.accounts[toId] = from.g.account(fromId); }
function tick(envs) { const top = Math.max.apply(null, envs.map((e) => e.g.seq)); envs.forEach((e) => { e.g.seq = top; }); }
function writes(env) { return env.g.requests.filter((r) => r.kind === "people" && /batch(Create|Update|Delete)Contacts|members:modify|updateContact|deleteContact|createContact/.test(r.url)).length; }
const stampsOf = (env, acc) => env.g.live(acc).map((p) => ((p.clientData || []).find((d) => d.key === "rebelsync_id") || {}).value || "");
function noSharedStore(env) {
  assert(!Object.keys(env.props).some((k) => /^rs_(sec|box)_/.test(k)), "no shared-store keys");
}
function oldMainWithTwo(n) {
  const env = makeEnv(SRC, { accounts: ["a_B", "a_C"], primaryEmail: "main@example.test" });
  env.props.rs_refresh_a_B = "refresh-B"; env.props.rs_refresh_a_C = "refresh-C";
  env.revoked = [];
  env.c.rsFormPost_ = (url, fields) => { env.revoked.push(fields.token); return { status: 200, body: {} }; };
  for (let i = 0; i < n; i++) env.g.addPerson("primary", person(i));
  approve(env); settle(env);
  return env;
}
// The new main is the account a_B of the old sync; it connects a_C again.
function newMainFrom(old) {
  const env = makeEnv(SRC, { accounts: ["a_C"], primaryEmail: "a_b@example.test" });
  share(env, "primary", old, "a_B");
  share(env, "a_C", old, "a_C");
  tick([old, env]);
  return env;
}

// ---- 4. Change main: this main stops at once; nothing is handed over --------
{
  const oldMain = oldMainWithTwo(8);
  const boot = oldMain.c.apiPrepareMove("a_B");
  assert.equal(boot.move.finished, true, "stops at once (no waiting period)");
  assert.equal(boot.move.targetEmail, "a_b@example.test", "names the new main");
  assert.equal(oldMain.props.rs_move_finished, "1");
  assert(!oldMain.props.rs_refresh_a_B && !oldMain.props.rs_refresh_a_C, "tokens forgotten here");
  assert.deepEqual(oldMain.revoked, [], "nothing revoked (another main may hold the same grant)");
  noSharedStore(oldMain);
  oldMain.g.requests = [];
  oldMain.c.rsPollTrigger();
  assert.equal(oldMain.g.requests.length, 0, "a stopped main makes no requests");
  // The new main: a normal first sync, matched by stamp.
  const newMain = newMainFrom(oldMain);
  newMain.c.rsStartPreview_(); runUntilSettled(newMain, 270000, 500);
  let s = state(newMain);
  assert.equal(s.job.phase, "error", "a secondary starting its own sync stops first");
  assert.equal(s.job.lastError, "This account is already synced by another RebelSync main account. Open RebelSync there, or see Help if you changed or lost that main account.");
  assert.equal(writes(newMain), 0, "nothing written before the choice");
  newMain.c.apiTakeOverMain("main@example.test");
  runUntilSettled(newMain, 270000, 500);
  s = state(newMain);
  assert.equal(s.job.phase, "preview_ready", "preview after the choice: " + s.job.phase + " " + (s.job.lastError || ""));
  assert.equal(s.preview.counts.create, 0, "matched by stamp: nothing copied twice");
  newMain.c.rsStartApprove_({}); runUntilSettled(newMain, 270000, 500); settle(newMain);
  assert.equal(state(newMain).job.phase, "ready");
  for (let i = 0; i < 8; i++) {
    assert.equal(named(newMain, "primary", i).length, 1, "one card per person in the new main");
    assert.equal(named(newMain, "a_C", i).length, 1, "one card per person in a_C");
  }
  const oldIds = Object.keys(state(oldMain).links);
  assert(stampsOf(newMain, "a_C").every((st) => st && !oldIds.includes(st)), "the new main's own stamps everywhere");
  assert(!state(newMain).claim, "the choice lasts one sync");
  noSharedStore(newMain);
  ok("change main: old main stops at once, new main matches by stamp, no shared store");
}

{
  // Change main while a run holds the lock: never refused; the run ends after its slice.
  const env = makeEnv(SRC, { accounts: ["a_B", "a_C"] });
  for (let i = 0; i < 30; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  env.c.rsStartApprove_({});
  const fetch = env.g.fetch;
  let boot = null;
  env.g.fetch = function (url, params) {
    const res = fetch(url, params);
    if (!boot && /batchCreateContacts/.test(url)) {
      const get = env.c.LockService.getUserLock;
      env.c.LockService.getUserLock = () => ({ tryLock: () => false, waitLock: () => {}, releaseLock: () => {}, hasLock: () => false });
      try { boot = env.c.apiPrepareMove("a_B"); } finally { env.c.LockService.getUserLock = get; }
    }
    return res;
  };
  run(env);
  env.g.fetch = fetch;
  assert(boot && boot.busy && boot.move.finished, "answered at once: " + JSON.stringify(boot && boot.message));
  env.g.requests = [];
  run(env); env.c.rsResumeTrigger(); env.c.rsPollTrigger();
  assert.equal(env.g.requests.length, 0, "no further requests after the stop");
  ok("change main during a run: never refused, the run stops after its slice");
}

// ---- 5. (0.3.22: calendar sync removed) ----

// ---- 6. Two RebelSync mains on one secondary --------------------------------------
{
  const c = makeEnv(SRC, { accounts: ["a_B"] }).c;
  const card = (rn, stamp) => ({ resourceName: rn, etag: "e2", names: [{ givenName: "G" + rn }], emailAddresses: [{ value: rn.replace("/", "") + "@x.test" }], clientData: [{ key: "rebelsync_id", value: stamp }], metadata: { sources: [{ type: "CONTACT", etag: "e2", updateTime: "2026-11-09T00:00:00Z" }] } });
  const links = {};
  for (let i = 0; i < 4; i++) links["L" + i] = { linkId: "L" + i, substance: c.rsExtractSubstance(card("people/" + i, "L" + i), "US", {}), members: { primary: { resourceName: "people/m" + i, etag: "e", snapshot: c.rsExtractSubstance(card("people/" + i, "L" + i), "US", {}) }, a_B: { resourceName: "people/" + i, etag: "e", snapshot: c.rsExtractSubstance(card("people/" + i, "L" + i), "US", {}) } } };
  const restamped = [0, 1, 2, 3].map((i) => ({ accountId: "a_B", person: card("people/" + i, "OTHER" + i) }));
  const plan = c.rsPlanChanges(links, restamped, ["primary", "a_B"], "US", {}, {});
  assert.equal(plan.foreign.a_B, 4, "restamps by another main are seen");
  assert.equal(plan.ops.length, 0, "and never rewritten (no ping-pong)");
  assert.deepEqual(c.rsForeignAccounts_(plan.foreign, {}), ["a_B"]);
  assert.deepEqual(c.rsForeignAccounts_({ a_B: 1 }, {}), [], "one stray stamp never stops a sync");
  const mixed = c.rsPlanChanges(links, [{ accountId: "a_B", person: Object.assign(card("people/0", "L0"), { clientData: [{ key: "rebelsync_id", value: "OTHER" }, { key: "rebelsync_id", value: "L0" }] }) }], ["primary", "a_B"], "US", {}, {});
  assert.equal(mixed.foreign.a_B || 0, 0, "a Google merge keeping our stamp is not foreign");
  ok("delta: another main's stamps are never rewritten");
}
{
  // Preview stops with a plain message naming the account; keeping this main resumes.
  const env = makeEnv(SRC, { accounts: ["a_B"], secondEmail: "second@example.test" });
  for (let i = 0; i < 8; i++) env.g.addPerson("a_B", Object.assign(person(i), { clientData: [{ key: "rebelsync_id", value: "rs_other_" + i }] }));
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  const s = state(env);
  assert.equal(s.job.phase, "error");
  assert(/a_b@example\.test is also synced by another RebelSync main account\. Open Accounts and choose which main account to keep\./.test(s.job.lastError), s.job.lastError);
  assert.deepEqual(Object.keys(s.job.foreign), ["a_B"]);
  assert.equal(env.c.rsAutoResumeDelay_(s.job), -1, "no automatic retry");
  assert(!env.g.live("a_B").some((p) => (p.clientData || []).some((d) => !/^rs_other_/.test(d.value))), "nothing restamped");
  const boot = env.c.apiResolveMains("keep", "a_B");
  assert(boot.foreign == null, "choice clears the stop");
  runUntilSettled(env, 270000, 500);
  assert.equal(state(env).job.phase, "preview_ready", "preview finished after the choice");
  ok("preview: another main's stamps stop with one plain line; Keep resumes");
}
{
  // Two mains share a_S. The second one (fresh) stops on the first one's
  // stamps; the user keeps it; the first one sees its stamps replaced and
  // stops by itself, writing nothing; then it stops syncing a_S (no revoke).
  const one = makeEnv(SRC, { accounts: ["a_S"], primaryEmail: "one@example.test" });
  for (let i = 0; i < 8; i++) one.g.addPerson("primary", person(i));
  approve(one); settle(one);
  const two = makeEnv(SRC, { accounts: ["a_S"], primaryEmail: "two@example.test" });
  share(two, "a_S", one, "a_S");
  for (let i = 20; i < 23; i++) two.g.addPerson("primary", person(i));
  tick([one, two]);
  two.c.rsStartPreview_(); runUntilSettled(two, 270000, 500);
  let s2 = state(two);
  assert.equal(s2.job.phase, "error");
  assert.equal(s2.job.lastError, "a_s@example.test is also synced by another RebelSync main account. Open Accounts and choose which main account to keep.");
  assert.deepEqual(Object.keys(two.c.apiBootstrap().foreign), ["a_S"], "the page offers the choice");
  two.c.apiResolveMains("keep", "a_S");
  runUntilSettled(two, 270000, 500);
  assert.equal(state(two).job.phase, "preview_ready");
  two.c.rsStartApprove_({}); runUntilSettled(two, 270000, 500); settle(two);
  assert.equal(state(two).job.phase, "ready", state(two).job.lastError || "");
  const twoIds = Object.keys(state(two).links);
  assert(stampsOf(two, "a_S").every((st) => twoIds.includes(st)), "a_S now carries the kept main's stamps");
  // The first main's next sync.
  tick([one, two]);
  one.g.requests = [];
  one.c.rsResetCallMemory_(); one.c.rsEnter_("poll", 270000, 0);
  let s1 = state(one);
  assert.equal(s1.job.phase, "error", "the other main stops by itself");
  assert.equal(s1.job.lastError, "a_s@example.test is also synced by another RebelSync main account. Open Accounts and choose which main account to keep.");
  assert.equal(writes(one), 0, "it wrote nothing (no ping-pong)");
  assert(stampsOf(two, "a_S").every((st) => twoIds.includes(st)), "and rewrote no stamp");
  one.g.requests = [];
  one.c.rsResetCallMemory_(); one.c.rsEnter_("poll", 270000, 0);
  assert.equal(writes(one), 0, "still stopped at the next run");
  // The user there: Stop syncing it here. Not revoked; the rest keeps syncing.
  const revoked = [];
  one.c.rsFormPost_ = (u, f) => { revoked.push(f.token); return { status: 200, body: {} }; };
  one.props.rs_refresh_a_S = "one-S";
  one.c.apiResolveMains("drop", "a_S");
  assert.deepEqual(revoked, [], "the grant is not revoked");
  assert(!accounts(one).some((a) => a.accountId === "a_S"));
  assert(!state(one).job.foreign, "stop cleared");
  noSharedStore(one); noSharedStore(two);
  ok("two mains: stop on foreign stamps, keep one, the other stops itself, then drops the account");
}
{
  // Delta: an established main finds its stamps replaced on a_B. Keep: it
  // writes its own stamps back once (then another main would stop), and the
  // choice lasts one sync.
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  for (let i = 0; i < 6; i++) env.g.addPerson("primary", person(i));
  approve(env); settle(env);
  const mine = Object.keys(state(env).links);
  env.g.live("a_B").forEach((p, i) => env.g.editPerson("a_B", p.resourceName, (q) => { q.clientData = [{ key: "rebelsync_id", value: "rs_theirs_" + i }]; }));
  settle(env);
  assert.equal(state(env).job.phase, "error");
  assert(/a_b@example\.test is also synced by another RebelSync main account/.test(state(env).job.lastError));
  env.c.apiResolveMains("keep", "a_B");
  runUntilSettled(env, 270000, 500); settle(env);
  assert.equal(state(env).job.phase, "ready", state(env).job.lastError || "");
  assert(stampsOf(env, "a_B").every((st) => mine.includes(st)), "own stamps written back");
  assert(!state(env).claim, "one sync only");
  for (let i = 0; i < 6; i++) assert.equal(named(env, "a_B", i).length, 1, "no duplicates");
  ok("delta: Keep writes this main's stamps back once");
}
{
  // "Stop syncing here": this main stops at once; nothing is revoked.
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  for (let i = 0; i < 8; i++) env.g.addPerson("a_B", Object.assign(person(i), { clientData: [{ key: "rebelsync_id", value: "rs_other_" + i }] }));
  env.props.rs_refresh_a_B = "r-B";
  const revoked = [];
  env.c.rsFormPost_ = (u, f) => { revoked.push(f.token); return { status: 200, body: {} }; };
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  const boot = env.c.apiResolveMains("other", "");
  assert.equal(boot.move.finished, true);
  assert.deepEqual(revoked, []);
  assert(!env.props.rs_refresh_a_B);
  ok("two mains: Stop syncing here ends this sync at once, nothing revoked");
}
{
  // A secondary opening RebelSync: its own contacts carry its main's stamps,
  // so its first preview stops (no make-main button on that card).
  const ui = fs.readFileSync(path.join(SRC, "Ui.html"), "utf8");
  const panel = ui.slice(ui.indexOf("function renderMainsPanel"), ui.indexOf("function mainsChoice"));
  assert(panel.includes('"This account is already synced by another RebelSync main account. Open RebelSync there."'));
  const first = panel.slice(0, panel.indexOf("ids.forEach"));
  assert(!/Make this|Keep syncing/.test(first), "no make-main button there; Help only");
  ok("secondary: first preview stops with Open RebelSync there");
}

// ---- 7. Lost main account takeover ----------------------------------------------
{
  const lost = oldMainWithTwo(8);
  const s = newMainFrom(lost);
  assert.throws(() => s.c.apiTakeOverMain("a_b@example.test"), /not this one/);
  assert.throws(() => s.c.apiTakeOverMain("nope"), /Type the address/);
  const ui = fs.readFileSync(path.join(SRC, "Ui.html"), "utf8");
  assert(ui.includes('"Only do this if you can no longer sign in to your main account, or you changed the main account to this one. It will stop syncing everywhere else."'), "warning text");
  assert(/renderAbout[\s\S]*takeoverDetails\(\)/.test(ui) && (ui.match(/takeoverDetails\(\)/g) || []).length === 2, "only on the Help card");
  s.c.apiTakeOverMain("main@example.test");
  s.c.rsStartPreview_(); runUntilSettled(s, 270000, 500);
  assert.equal(state(s).job.phase, "preview_ready", "switched at once (no waiting period)");
  s.c.rsStartApprove_({}); runUntilSettled(s, 270000, 500); settle(s);
  assert.equal(state(s).job.phase, "ready");
  // The lost main still runs on Google's servers: it stops at its next run.
  tick([lost, s]);
  lost.g.requests = [];
  lost.c.rsResetCallMemory_(); lost.c.rsEnter_("poll", 270000, 0);
  const sl = state(lost);
  assert.equal(sl.job.phase, "error", "old main stopped: " + sl.job.phase);
  assert(/also synced by another RebelSync main account/.test(sl.job.lastError));
  assert.equal(writes(lost), 0, "old main wrote nothing");
  for (let i = 0; i < 8; i++) assert.equal(named(s, "a_C", i).length, 1, "no duplicates");
  noSharedStore(s); noSharedStore(lost);
  ok("lost main: type the old address, switch at once, the old main stops by itself");
}
{
  // Start over and a first sync that stopped partway relink their own stamps without asking.
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  for (let i = 0; i < 8; i++) env.g.addPerson("primary", person(i));
  approve(env); settle(env);
  env.c.rsResetContactsSync_();
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  assert.equal(state(env).job.phase, "preview_ready", "start over: no stop");
  assert.equal(state(env).preview.counts.create, 0);
  const fresh = makeEnv(SRC, { accounts: ["a_B"] });
  for (let i = 0; i < 8; i++) fresh.g.addPerson("primary", person(i));
  fresh.c.rsStartPreview_(); runUntilSettled(fresh, 270000, 500);
  fresh.c.rsStartApprove_({});
  assert.equal(state(fresh).claim["*"], "relink", "approval marks this sync's stamps as its own");
  ok("start over / partial first sync: own stamps relinked, no stop");
}
{
  // Budget: a no-change scheduled run: 0 Drive calls, one change check per account.
  const env = makeEnv(SRC, { accounts: ["a_B", "a_C"] });
  for (let i = 0; i < 5; i++) env.g.addPerson("primary", person(i));
  approve(env); settle(env);
  env.c.rsEnter_("poll", 270000, 0); env.c.rsEnter_("poll", 270000, 0);
  env.g.requests = [];
  env.c.rsResetCallMemory_();
  env.c.rsEnter_("poll", 270000, 0);
  const kinds = env.g.requests.reduce((o, r) => { o[r.kind] = (o[r.kind] || 0) + 1; return o; }, {});
  assert.equal(kinds.drive || 0, 0, "0 Drive calls: " + JSON.stringify(kinds));
  assert.equal(kinds.people || 0, 3, "one change check per account: " + JSON.stringify(kinds));
  assert.equal(Object.keys(kinds).filter((k) => k !== "people").length, 0, "nothing else: " + JSON.stringify(kinds));
  ok("budget: no-change scheduled run is unchanged (0 Drive, 1 check per account)");
}
console.log("ok (0.3.13e edge cases)");
