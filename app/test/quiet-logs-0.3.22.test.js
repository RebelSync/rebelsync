// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.22: a run that finds nothing to do and has no error logs nothing. A run
// that changes something, retries, skips or fails keeps its full detail and
// ends with one run-summary line. No counter or saved field is added.
// Run: node test/quiet-logs-0.3.22.test.js
const assert = require("assert");
const path = require("path");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = path.join(__dirname, "..", "src");

function person(i) { return { names: [{ givenName: "G" + i, familyName: "F" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }] }; }
const poll = (env) => { env.c.rsResetCallMemory_(); env.logs.length = 0; env.c.rsPollTrigger(); };

for (const accounts of [["a_B"], ["a_B", "a_C", "a_D"]]) {
  const env = makeEnv(SRC, { accounts });
  for (let i = 0; i < 20; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env); env.c.rsStartApprove_({}); runUntilSettled(env);
  for (let i = 0; i < 4; i++) poll(env);

  // Nothing changed: nothing logged, warm cache and cold cache, and no new
  // property beyond the ones 0.3.21 already wrote on every poll.
  const keysBefore = Object.keys(env.props).sort();
  poll(env); assert.equal(env.logs.length, 0, "no-change poll logs nothing");
  assert.deepEqual(Object.keys(env.props).sort(), keysBefore, "no new saved field for logging");
  Object.keys(env.cache).filter((k) => /^rs_core_/.test(k)).forEach((k) => delete env.cache[k]);
  poll(env); assert.equal(env.logs.length, 0, "no-change poll (cold cache) logs nothing");

  // A real change keeps its full detail, starting with the held routine lines.
  env.g.addPerson("primary", person(900));
  poll(env);
  const events = env.logs.map((l) => JSON.parse(l).event);
  assert.ok(events.length > 10, "a changed run logs in full");
  assert.equal(events[0], "run-start", "held lines come out first, in order");
  assert.ok(events.includes("state-save") && events.includes("run-complete"), "change detail present");
  assert.equal(events[events.length - 1], "run-summary", "one summary line, last");
  assert.equal(events.filter((e) => e === "run-summary").length, 1);
  const summary = JSON.parse(env.logs[env.logs.length - 1]);
  assert.equal(summary.build, env.c.RS_BUILD); assert.equal(summary.outcome, "active"); assert.equal(summary.w, 1); assert.equal(summary.kind, "poll"); assert.equal(summary.ok, true);
  assert.equal(typeof summary.ms, "number"); assert.ok(summary.fetches > 0, "fetch count in the summary");
  assert.equal(summary.accounts, accounts.length + 1);
  const full = env.logs.slice();

  // Right after, the echo run is a no-change run again.
  poll(env); assert.equal(env.logs.length, 0, "echo run logs nothing");

  // An error inside an entry flushes what was held and records the error.
  env.logs.length = 0;
  env.c.rsResetCallMemory_();
  assert.throws(() => env.c.rsWithEntry_(() => { env.c.rsLog_("state-load", { kb: 0 }); env.c.rsLog_("step", { phase: "ready" }); throw new Error("boom"); }), /boom/);
  assert.deepEqual(env.logs.map((l) => JSON.parse(l).event), ["state-load", "step", "run-summary"], "a throwing entry flushes its held lines");
  assert.equal(JSON.parse(env.logs[2]).ok, false);

  // run-error path (caught inside rsEnter_) logs in full.
  env.logs.length = 0;
  env.c.rsResetCallMemory_();
  const realRun = env.c.rsRunLocked_;
  env.c.rsRunLocked_ = () => { throw new Error("sync failed"); };
  env.c.rsPollTrigger();
  env.c.rsRunLocked_ = realRun;
  const errEvents = env.logs.map((l) => JSON.parse(l).event);
  assert.ok(errEvents.includes("run-start") && errEvents.includes("run-error"), "caught run error logs run-start and run-error");
  assert.equal(errEvents[errEvents.length - 1], "run-summary");

  // A retry or skip is not routine: it flushes at once and writes through.
  env.logs.length = 0;
  env.c.rsResetCallMemory_();
  env.c.rsWithEntry_(() => { env.c.rsLog_("state-load", {}); env.c.rsLog_("retry", { status: 503 }); env.c.rsLog_("step", {}); });
  assert.deepEqual(env.logs.map((l) => JSON.parse(l).event), ["state-load", "retry", "step", "run-summary"]);

  // A slow run flushes instead of vanishing.
  env.logs.length = 0;
  env.c.rsResetCallMemory_();
  env.c.RS_QUIET_MAX_MS = -1;
  env.c.rsWithEntry_(() => { env.c.rsLog_("state-load", {}); });
  env.c.RS_QUIET_MAX_MS = 60000;
  assert.deepEqual(env.logs.map((l) => JSON.parse(l).event), ["state-load", "run-summary"], "past the quiet window, lines are written");

  // Calls outside an entry point write through as before.
  env.logs.length = 0;
  env.c.rsLog_("anything", {});
  assert.equal(env.logs.length, 1, "no summary outside an entry");
  assert.ok(full.length > 0);
}
console.log("quiet-logs-0.3.22: ok");
