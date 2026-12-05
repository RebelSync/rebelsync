// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.13d: after a run writes to an account, one more change check from the
// pre-write token. Only the run's own echoes: the newer token is kept, so a
// contact RebelSync just created and the user deletes before the next run
// still shows as a delete. Anything foreign: the pre-write token stays.
// Run: node test/post-write-0.3.13d.test.js   (RS_SRC=<dir> for another build)
const assert = require("assert");
const path = require("path");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = process.env.RS_SRC || path.join(__dirname, "..", "src");
const ACC = ["a_B", "a_C"];
const ALL = ["primary"].concat(ACC);

function person(i) {
  return { names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }] };
}
function run(env) { env.c.rsResetCallMemory_(); env.c.rsRunLocked_(270000, {}); }
function settle(env) { for (let i = 0; i < 4; i++) run(env); }
function setup(n) {
  const env = makeEnv(SRC, { accounts: ACC });
  env.g.epochDeletes = true;
  env.g.dropCreateDelete = true; // live Google
  for (let i = 0; i < n; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  env.c.rsStartApprove_({}); runUntilSettled(env, 270000, 500);
  settle(env);
  return env;
}
const named = (env, acc, i) => env.g.live(acc).filter((p) => (p.names || [])[0] && p.names[0].givenName === "Given" + i);
const count = (env, kind) => env.g.requests.filter((r) => r.kind === kind).length;
const lists = (env) => env.g.requests.filter((r) => r.kind === "people" && /people\/me\/connections$/.test(r.url)).length;
const checks = (env) => env.logs.filter((l) => /"post-write-check"/.test(l)).map((l) => JSON.parse(l));
function wipeCache(env) { Object.keys(env.cache).forEach((k) => delete env.cache[k]); }

// 1. A copy RebelSync created, deleted before the next run: the delete goes everywhere.
function createdThenDeleted(wipe) {
  const env = setup(10);
  env.g.addPerson("primary", person(500));
  env.logs.length = 0;
  run(env); // creates the copies in a_B and a_C
  ACC.forEach((acc) => assert.equal(named(env, acc, 500).length, 1, "copy created in " + acc));
  const done = checks(env);
  if (wipe) wipeCache(env);
  env.g.deletePerson("a_B", named(env, "a_B", 500)[0].resourceName); // the user deletes the new copy
  settle(env);
  ALL.forEach((acc) => assert.equal(named(env, acc, 500).length, 0, "Given500 deleted in " + acc + (wipe ? " (cache wiped)" : "")));
  [0, 1, 2].forEach((i) => ALL.forEach((acc) => assert.equal(named(env, acc, i).length, 1, "others untouched in " + acc)));
  assert(done.length >= 2 && done.every((d) => d.advanced === 1), "post-write check advanced the written accounts: " + JSON.stringify(done));
  return env;
}
createdThenDeleted(false);
console.log("created-then-deleted copy propagates as a delete: ok");

// 4. Same after a full cache wipe between the runs (correctness never rests on the cache).
createdThenDeleted(true);
console.log("cache wipe: ok");

// 2. A foreign change between the read and the post-write check keeps the old token.
{
  const env = setup(10);
  env.g.addPerson("primary", person(600));
  const fetch = env.g.fetch;
  let injected = false;
  env.g.fetch = function (url, params) {
    const res = fetch(url, params);
    if (!injected && /batchCreateContacts/.test(url) && /tok-a_B/.test(JSON.stringify(params.headers || {}))) {
      injected = true;
      env.g.editPerson("a_B", named(env, "a_B", 3)[0].resourceName, (p) => { p.phoneNumbers = [{ value: "+1 512 555 0199" }]; });
    }
    return res;
  };
  env.logs.length = 0;
  run(env);
  assert(injected, "foreign edit injected during the write");
  assert(checks(env).some((d) => d.kept === 1 && d.foreign === 1), "foreign change seen: token kept");
  env.g.fetch = fetch;
  settle(env);
  ["primary", "a_C"].forEach((acc) => {
    const p = named(env, acc, 3)[0];
    assert.equal(((p.phoneNumbers || [])[0] || {}).value, "+1 512 555 0199", "foreign edit reached " + acc);
  });
  console.log("foreign change prevents the token advance: ok");
}

// 2b. A contact this run updated and the user deletes before the check is foreign too.
{
  const env = setup(10);
  env.g.editPerson("primary", named(env, "primary", 4)[0].resourceName, (p) => { p.phoneNumbers = [{ value: "+1 512 555 0144" }]; });
  const fetch = env.g.fetch;
  let injected = false;
  env.g.fetch = function (url, params) {
    const res = fetch(url, params);
    if (!injected && /batchUpdateContacts/.test(url) && /tok-a_B/.test(JSON.stringify(params.headers || {}))) {
      injected = true;
      env.g.deletePerson("a_B", named(env, "a_B", 4)[0].resourceName);
    }
    return res;
  };
  env.logs.length = 0;
  run(env);
  env.g.fetch = fetch;
  assert(injected, "delete injected during the update");
  assert(checks(env).some((d) => d.kept === 1 && d.foreign === 1), "deleted own write: token kept");
  settle(env);
  ALL.forEach((acc) => assert.equal(named(env, acc, 4).length, 0, "Given4 deleted in " + acc));
  console.log("deleted own write prevents the token advance: ok");
}

// Paging: echoes over several pages advance; a foreign item on the last page does not.
{
  const env = setup(6);
  env.c.RS_PAGE_SIZE = 2;
  for (let i = 700; i < 705; i++) env.g.addPerson("primary", person(i));
  env.logs.length = 0; env.g.requests = [];
  run(env);
  assert(checks(env).filter((d) => d.advanced === 1 && d.echoes === 5).length >= 2, "5 echoes over 3 pages in each written account: " + JSON.stringify(checks(env)));
  env.g.addPerson("primary", person(710));
  const fetch = env.g.fetch;
  let injected = false;
  env.g.fetch = function (url, params) {
    const res = fetch(url, params);
    if (!injected && /batchCreateContacts/.test(url) && /tok-a_C/.test(JSON.stringify(params.headers || {}))) {
      injected = true;
      env.g.addPerson("a_C", Object.assign(person(799), { resourceName: "people/zz_last" })); // sorts last
    }
    return res;
  };
  env.logs.length = 0;
  run(env);
  env.g.fetch = fetch;
  assert(injected && checks(env).some((d) => d.kept === 1 && d.foreign === 1), "foreign item after the echoes: token kept");
  env.c.RS_PAGE_SIZE = 1000;
  settle(env);
  assert.equal(named(env, "primary", 799).length, 1, "the foreign add reached primary");
  console.log("paging: ok");
}

// 3. Budgets: a no-change sync makes 0 Drive calls and one change check per
// account; a write run adds one list per written account; its echo run is a no-change run.
{
  const env = setup(10);
  env.g.requests = []; run(env);
  assert.equal(count(env, "drive"), 0, "no-change: 0 Drive calls");
  assert.equal(count(env, "people"), ALL.length, "no-change: one change check per account");
  assert.equal(lists(env), ALL.length);
  env.g.addPerson("primary", person(800));
  env.logs.length = 0; env.g.requests = []; run(env);
  const written = checks(env).length;
  assert(written >= 2 && written <= ALL.length, "post-write check only for written accounts: " + written);
  assert.equal(lists(env), ALL.length + written, "write run: one extra list per written account");
  env.g.requests = []; run(env);
  assert.equal(count(env, "drive"), 0, "echo run is a no-change run: 0 Drive calls");
  assert.equal(count(env, "people"), ALL.length, "echo run: one change check per account");
  wipeCache(env);
  env.g.requests = []; run(env);
  assert.equal(lists(env), ALL.length, "cold no-change: one change check per account");
  assert(count(env, "drive") <= 1, "cold no-change: at most the core download");
  console.log("budgets: ok");
}
console.log("ok (post-write 0.3.13d)");
