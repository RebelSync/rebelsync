// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
//
// 0.3.13h: (1) calendar part removed in 0.3.22;
// (2) an account at Google's 25,000-contact limit skips just those contacts.
// Run: node test/fixes-0.3.13h.test.js
const assert = require("assert");
const path = require("path");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = process.env.RS_SRC || path.join(__dirname, "..", "src");
const ok = (name) => console.log("ok - " + name);

// ---- 1. (0.3.22: calendar sync removed) ----

// ---- 2. Contact limit (25,000) and too-large replies ---------------------------
function person(i, extra) {
  return Object.assign({ names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }] }, extra || {});
}
function run(env) { env.c.rsResetCallMemory_(); env.c.rsRunLocked_(270000, {}); }
function settle(env) { for (let i = 0; i < 4; i++) run(env); }
function approve(env) {
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  env.c.rsStartApprove_({}); runUntilSettled(env, 270000, 500);
}
const named = (env, acc, i) => env.g.live(acc).filter((p) => (p.names || [])[0] && p.names[0].givenName === "Given" + i);
const state = (env) => env.c.rsLoadState_();
const sheetsText = (env) => JSON.stringify(env.g.sheets);
{
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  const c = env.c;
  const limit = { status: 429, body: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted (e.g. check quota).", details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ subject: "QUOTA_EXCEEDED", description: "FBS quota limit exceeded." }] }] } }, headers: {} };
  const rate = { status: 429, body: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded for quota metric 'Critical write requests' and limit 'Critical write requests per minute per user' of service 'people.googleapis.com' for consumer 'project_number:1'.", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "RATE_LIMIT_EXCEEDED", domain: "googleapis.com", metadata: { service: "people.googleapis.com" } }] } }, headers: {} };
  const both = { status: 429, body: { error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "RATE_LIMIT_EXCEEDED" }, { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ subject: "QUOTA_EXCEEDED", description: "FBS quota limit exceeded." }] }] } }, headers: {} };
  const plain = { status: 429, body: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted (e.g. check quota)." } }, headers: {} };
  const tooLarge = { status: 429, body: { error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ subject: "DATA_TOO_LARGE", description: "FBS data size too large to write." }] }] } }, headers: {} };
  assert.equal(c.rsContactLimit_(limit), true);
  assert.equal(c.rsRetryable_(limit), false, "contact limit is not retried");
  assert.equal(c.rsContactLimit_(rate), false);
  assert.equal(c.rsRetryable_(rate), true, "a real rate limit still retries");
  assert.equal(c.rsRetryable_(both), true, "in doubt (rate reason present): retried");
  assert.equal(c.rsRetryable_(plain), true, "a bare 429 still retries");
  assert.equal(c.rsRetryable_({ status: 403, body: { error: { errors: [{ reason: "userRateLimitExceeded" }] } }, headers: {} }), true);
  assert.equal(c.rsContactLimit_({ status: 400, body: limit.body, headers: {} }), false, "only a 429");
  assert.equal(c.rsRetryable_(tooLarge), false, "too large still not retried");
  assert.equal(c.rsWriteRefusal_(tooLarge), "large");
  assert.equal(c.rsWriteRefusal_(limit), "limit");
  assert(/too large/.test(c.rsSkipNote_("large", "create")));
  assert(/25,000-contact limit/.test(c.rsSkipNote_("limit", "create")));
  ok("classifier: limit and too-large skip; rate limits, bare 429s and mixed replies still retry");
}
function countCreates(env, acc) {
  const box = { n: 0 };
  const fetch0 = env.g.fetch;
  env.g.fetch = function (url, params) {
    if (/batchCreateContacts/.test(url) && new RegExp("tok-" + acc + "\"").test(JSON.stringify((params && params.headers) || {}))) box.n++;
    return fetch0.apply(this, arguments);
  };
  return box;
}
{
  // An account at the limit with 1,000 pending creates: exactly 1 create request in the run.
  const env = makeEnv(SRC, { accounts: ["a_B", "a_C"] });
  for (let i = 1; i <= 1000; i++) env.g.addPerson("primary", person(i));
  env.g.addPerson("a_B", person(5000));
  env.g.maxContacts = { a_B: 1 };
  const toB = countCreates(env, "a_B");
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  toB.n = 0;
  // The apply in one execution (one call memory), as the 1,000 creates fit one run.
  env.c.rsStartApprove_({});
  for (let i = 0; i < 50 && env.c.RS_BUSY_PHASES[state(env).job.phase]; i++) env.c.rsRunLocked_(270000, {});
  const s = state(env);
  assert.equal(s.job.phase, "ready", "sync finished: " + s.job.phase + " " + (s.job.lastError || ""));
  assert.equal(toB.n, 1, "exactly one create request to the full account: " + toB.n);
  assert.equal(env.g.live("a_B").length, 1, "nothing added to a_B");
  assert.equal(env.g.live("a_C").length, 1001, "a_C got everything");
  assert.equal(named(env, "primary", 5000).length, 1, "a_B's own contact still synced out");
  const text = sheetsText(env);
  const rows = (text.match(/25,000-contact limit/g) || []).length;
  assert.equal(rows, 1, "one History row for the full account, not one per contact: " + rows);
  assert.equal(s.job.counts.contactSkipped, 1000, "the Sync page count shows 1000 skipped after the run");
  // The next run makes at most one create attempt (only if it has creates for a_B).
  env.c.rsResetCallMemory_();
  toB.n = 0;
  const rn = named(env, "primary", 1)[0].resourceName;
  env.g.editPerson("primary", rn, (p) => { p.phoneNumbers = [{ value: "+1 512 555 0101" }]; });
  env.g.editPerson("primary", named(env, "primary", 2)[0].resourceName, (p) => { p.phoneNumbers = [{ value: "+1 512 555 0102" }]; });
  run(env);
  for (let i = 0; i < 20 && env.c.RS_BUSY_PHASES[state(env).job.phase]; i++) env.c.rsRunLocked_(270000, {});
  assert(toB.n <= 1, "next run: at most one create attempt: " + toB.n);
  // Updates to a full account still go through.
  env.c.rsResetCallMemory_();
  const bRn = named(env, "a_B", 5000)[0].resourceName;
  env.g.editPerson("primary", named(env, "primary", 5000)[0].resourceName, (p) => { p.phoneNumbers = [{ value: "+1 512 555 0199" }]; });
  settle(env);
  assert.equal((env.g.account("a_B").people[bRn].phoneNumbers || [])[0].value, "+1 512 555 0199", "an update to the full account went through");
  // Not lost: once there is room, an edit adds a skipped contact.
  env.g.maxContacts = null;
  env.g.editPerson("primary", named(env, "primary", 3)[0].resourceName, (p) => { p.phoneNumbers = [{ value: "+1 512 555 0103" }]; });
  settle(env);
  assert.equal(named(env, "a_B", 3).length, 1, "a skipped contact is added once it changes and there is room");
  assert.equal(named(env, "primary", 3).length, 1, "and not duplicated at home");
  ok("full account: 1,000 creates -> 1 create request, 1 History row, Sync page count 1000; other account and updates continue; next run probes once; retried later");
}
{
  // A single too-large contact in a batch still falls back to one at a time (as in 0.3.13e).
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  env.g.maxContactBytes = 20000;
  env.g.addPerson("primary", person(1, { emailAddresses: Array.from({ length: 300 }, (_, i) => ({ value: "m-" + i + "-" + "x".repeat(60) + "@example.test" })) }));
  for (let i = 2; i < 6; i++) env.g.addPerson("primary", person(i));
  approve(env); settle(env);
  assert.equal(named(env, "a_B", 1).length, 0);
  for (let i = 2; i < 6; i++) assert.equal(named(env, "a_B", i).length, 1);
  assert(/Given1/.test(sheetsText(env)) && /it is too large/.test(sheetsText(env)), "the too-large contact is named in History");
  ok("too large: only that contact skipped and named");
}
{
  // A real rate limit is still retried and succeeds.
  const env = makeEnv(SRC, { accounts: ["a_B"] });
  for (let i = 1; i <= 3; i++) env.g.addPerson("primary", person(i));
  const fetch = env.g.fetch;
  let hits = 0;
  const realSleep = env.c.Utilities.sleep;
  env.c.Utilities.sleep = () => {};
  env.g.fetch = function (url, params) {
    if (/batchCreateContacts/.test(url) && hits < 2) {
      hits++;
      return { getResponseCode: () => 429, getContentText: () => JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded for quota metric 'Critical write requests'", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "RATE_LIMIT_EXCEEDED" }] } }), getHeaders: () => ({}) };
    }
    return fetch.apply(this, arguments);
  };
  approve(env); settle(env);
  env.c.Utilities.sleep = realSleep;
  assert.equal(hits, 2, "the rate limit was hit");
  for (let i = 1; i <= 3; i++) assert.equal(named(env, "a_B", i).length, 1, "created after the retry");
  ok("rate limit 429: retried with backoff, then created");
}
console.log("fixes-0.3.13h: ok");
