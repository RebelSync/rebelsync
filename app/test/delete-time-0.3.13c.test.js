// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.13c: Google's incremental feed dates a deleted contact 1970-01-01.
// Such a delete must trash the copies (not create the contact back), a real
// later edit must still win, and the mass-delete confirmation is unchanged.
// Run: node test/delete-time-0.3.13c.test.js   (RS_SRC=<dir> for another build)
const assert = require("assert");
const path = require("path");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = process.env.RS_SRC || path.join(__dirname, "..", "src");
const ACC = ["a_B", "a_C"];

function person(i) {
  return { names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }] };
}
function run(env) { env.c.rsResetCallMemory_(); env.c.rsRunLocked_(270000, {}); }
function settle(env) { for (let i = 0; i < 4; i++) run(env); }
function setup(n) {
  const env = makeEnv(SRC, { accounts: ACC });
  env.g.epochDeletes = true;
  for (let i = 0; i < n; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  env.c.rsStartApprove_({}); runUntilSettled(env, 270000, 500);
  settle(env);
  return env;
}
const named = (env, acc, i) => env.g.live(acc).filter((p) => (p.names || [])[0] && p.names[0].givenName === "Given" + i);
const completes = (env) => env.logs.filter((l) => /"run-complete"/.test(l)).map((l) => JSON.parse(l));

// 1. Epoch-dated deletes: copies are trashed, nothing is created back.
{
  const env = setup(40);
  [0, 1, 2].forEach((i) => assert.equal(named(env, "a_B", i).length, 1, "copy exists before"));
  [0, 1, 2].forEach((i) => env.g.deletePerson("primary", named(env, "primary", i)[0].resourceName));
  env.logs.length = 0;
  settle(env);
  const done = completes(env);
  const sum = (k) => done.reduce((a, d) => a + (d[k] || 0), 0);
  assert.equal(sum("create"), 0, "epoch delete: nothing created back (0.3.13a created 3)");
  assert.equal(sum("trash"), 6, "epoch delete: 3 copies trashed in each of 2 accounts");
  [0, 1, 2].forEach((i) => {
    assert.equal(named(env, "primary", i).length, 0, "Given" + i + " stays deleted in primary");
    ACC.forEach((acc) => assert.equal(named(env, acc, i).length, 0, "Given" + i + " copy trashed in " + acc));
  });
  const state = env.c.rsLoadState_();
  assert(!state.job.pendingDeletesFileId && state.job.phase !== "needs_delete_confirm", "3 deletes: no mass-delete confirmation");
  console.log("epoch delete trashes copies: ok");
}

// 2. Epoch-dated delete, but a copy was edited after the delete was observed: the edit wins.
{
  const env = setup(10);
  const copy = named(env, "a_B", 4)[0];
  env.g.deletePerson("primary", named(env, "primary", 4)[0].resourceName);
  env.g.editPerson("a_B", copy.resourceName, (p) => { p.phoneNumbers = [{ value: "+1 512 555 0101" }]; });
  copy.metadata.sources[0].updateTime = new Date(Date.now() + 120000).toISOString(); // after the run starts
  env.logs.length = 0;
  settle(env);
  assert.equal(named(env, "primary", 4).length, 1, "a later edit beats an epoch-dated delete: created back in primary");
  assert.equal(named(env, "a_B", 4).length, 1, "the edited copy stays");
  console.log("later edit beats epoch delete: ok");
}

// 3. Real delete times keep the old rule: an edit after the delete wins, an edit before it loses.
{
  const env = setup(10);
  env.g.epochDeletes = false;
  env.g.deletePerson("primary", named(env, "primary", 5)[0].resourceName);
  env.g.editPerson("a_B", named(env, "a_B", 5)[0].resourceName, (p) => { p.phoneNumbers = [{ value: "+1 512 555 0102" }]; });
  env.g.editPerson("a_B", named(env, "a_B", 6)[0].resourceName, (p) => { p.phoneNumbers = [{ value: "+1 512 555 0103" }]; });
  env.g.deletePerson("primary", named(env, "primary", 6)[0].resourceName);
  settle(env);
  assert.equal(named(env, "primary", 5).length, 1, "real time: edit after delete wins");
  assert.equal(named(env, "primary", 6).length, 0, "real time: delete after edit wins");
  ACC.forEach((acc) => assert.equal(named(env, acc, 6).length, 0, "real time: copies of the later delete trashed in " + acc));
  console.log("real delete times unchanged: ok");
}

// 4. Mass delete: epoch-dated deletes over the limit still ask first and trash nothing.
{
  const env = setup(40);
  for (let i = 0; i < 30; i++) env.g.deletePerson("primary", named(env, "primary", i)[0].resourceName);
  settle(env);
  const state = env.c.rsLoadState_();
  assert.equal(state.job.phase, "needs_delete_confirm", "30 of 40 deleted: waits for confirmation");
  ACC.forEach((acc) => assert.equal(env.g.live(acc).length, 40, "nothing trashed in " + acc + " before confirmation"));
  assert.equal(env.g.live("primary").length, 10, "nothing created back in primary");
  console.log("mass delete still asks: ok");
}
console.log("ok (delete time 0.3.13c)");
