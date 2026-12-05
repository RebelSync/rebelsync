// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.13: request counts before/after (0.3.12 snapshot vs this src), same
// final results, calendar batching, no-change runs, crash points.
// Run: node test/compare-0.3.13.test.js [--full]  (--full adds the 3,000-contact first syncs)
const assert = require("assert");
const path = require("path");
const fs = require("fs");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const NEW = path.join(__dirname, "..", "src");
const OLD = process.env.RS_OLD_SRC || "/workspace/rebelsync-src-pre-0.3.13/src";
const HAVE_OLD = fs.existsSync(OLD);
const FULL = process.argv.includes("--full");

function person(i, extra) {
  return Object.assign({ names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }], phoneNumbers: [{ value: "+1 512 555 " + String(1000 + (i % 9000)) }] }, extra || {});
}
function units(r) {
  if (r.kind !== "drive") return 0;
  if (r.method === "get") return r.media ? 200 : /\/files$/.test(r.url) ? 100 : 5;
  return 50;
}
function tally(reqs) {
  const t = { people: 0, calendar: 0, calBatch: 0, drive: 0, driveUnits: 0, sheets: 0, total: reqs.length };
  reqs.forEach((r) => {
    if (r.kind === "people") t.people++;
    else if (r.kind === "calendar") { t.calendar++; if (r.batch) t.calBatch++; }
    else if (r.kind === "drive") { t.drive++; t.driveUnits += units(r); }
    else if (r.kind === "sheets") t.sheets++;
  });
  return t;
}
function oneRun(env, opts) { env.c.rsResetCallMemory_(); env.c.rsRunLocked_(270000, opts || {}); }
function settleAll(env) {
  let n = 0;
  const busy = () => { const s = env.c.rsLoadState_(); return !!((s.job && env.c.RS_BUSY_PHASES[s.job.phase])); };
  do { oneRun(env, { continueOnly: true }); n++; } while (busy() && n < 300);
}
function contactsSnapshot(env, ids) {
  const out = {};
  ids.forEach((id) => {
    out[id] = env.g.live(id).map((p) => JSON.stringify({
      n: (p.names || []).map((x) => [x.givenName, x.familyName]),
      e: (p.emailAddresses || []).map((x) => x.value).sort(),
      ph: (p.phoneNumbers || []).map((x) => x.value).sort(),
    })).sort();
  });
  return out;
}
// Event IDs are not compared: 0.3.13 inserts copies with its own IDs, so the
// fake's counters differ. Originals are named by summary; copies by the
// source account and the source event's summary.
// The copied series is clipped at the window end, which is "now + 12 months"
// to the second, so two runs a second apart differ only there. Compare
// without it (it made this test fail now and then).
// 0.3.13h: a COUNT rule is copied without an UNTIL; the 0.3.12 snapshot
// appended one (invalid COUNT+UNTIL), so that difference is not compared.
const untilFree = (rule) => (/COUNT=/i.test(String(rule)) ? String(rule).replace(/;UNTIL=\d{8}T\d{6}Z/, "") : String(rule).replace(/;UNTIL=\d{8}T\d{6}Z/, ";UNTIL=*"));
function calSnapshot(env, ids) {
  const out = {};
  const nameOf = (acc, id) => { const e = env.g.calAccount(acc).events[id]; return e ? e.summary : "?" + id; };
  ids.forEach((id) => {
    out[id] = env.g.liveEvents(id).map((e) => {
      const priv = (e.extendedProperties && e.extendedProperties.private) || {};
      return JSON.stringify(priv.rsCopy ? { copy: priv.rsSrcAcct + "|" + nameOf(priv.rsSrcAcct, priv.rsSrcId), s: e.start, e: e.end, sum: e.summary, rec: e.recurrence ? e.recurrence.map(untilFree) : null } : { orig: e.summary, s: e.start, e: e.end });
    }).sort();
  });
  return out;
}

// ---------------- contacts ----------------
function contactsEnv(src, accounts, n, overlap) {
  const env = makeEnv(src, { accounts });
  for (let i = 0; i < n; i++) env.g.addPerson("primary", person(i));
  accounts.forEach((acc, k) => {
    for (let i = 0; i < overlap; i++) env.g.addPerson(acc, person(i * (k + 2)));
    for (let i = 0; i < Math.floor(overlap / 2); i++) env.g.addPerson(acc, person(100000 * (k + 1) + i));
  });
  return env;
}
function firstSync(env) {
  env.g.requests = [];
  env.c.apiPreview ? env.c.rsStartPreview_() : null;
  runUntilSettled(env, 270000, 500);
  env.c.rsStartApprove_({});
  runUntilSettled(env, 270000, 500);
  return tally(env.g.requests);
}
function contactsScenario(src) {
  const ids = ["primary", "a_B"];
  const env = contactsEnv(src, ["a_B"], 40, 10);
  firstSync(env);
  oneRun(env); oneRun(env); // echo + first audit
  const res = {};
  env.g.requests = []; oneRun(env); res.noChange = tally(env.g.requests);
  // cold cache: evict every cached core
  Object.keys(env.cache).filter((k) => /^rs_core_/.test(k)).forEach((k) => delete env.cache[k]);
  env.g.requests = []; oneRun(env); res.noChangeCold = tally(env.g.requests);
  // one change: a phone edit in primary, then the run that sees the echo
  const p0 = env.g.live("primary")[3];
  env.g.editPerson("primary", p0.resourceName, (p) => { p.phoneNumbers = [{ value: "+1 512 555 4242" }]; });
  env.g.requests = []; oneRun(env); res.oneChange = tally(env.g.requests);
  env.g.requests = []; oneRun(env); res.oneChangeEcho = tally(env.g.requests);
  // one new contact in B
  env.g.addPerson("a_B", person(777777));
  env.g.requests = []; oneRun(env); res.oneAdd = tally(env.g.requests);
  env.g.requests = []; oneRun(env); res.oneAddEcho = tally(env.g.requests);
  settleAll(env);
  res.snapshot = contactsSnapshot(env, ids);
  return res;
}

// 0.3.22: calendar sync removed; its scenarios are gone.

const rows = [];
function row(label, before, after) {
  rows.push({ label, before, after });
}

// ---- contacts: same results, fewer Drive calls ----
const cNew = contactsScenario(NEW);
assert.equal(cNew.noChange.drive, 0, "no-change contacts run: 0 Drive calls (warm cache)");
assert.equal(cNew.noChangeCold.drive, 1, "no-change contacts run: 1 Drive call (cold cache)");
assert.equal(cNew.noChangeCold.driveUnits, 200, "cold cache: one download");
if (HAVE_OLD) {
  const cOld = contactsScenario(OLD);
  assert.deepEqual(cNew.snapshot, cOld.snapshot, "contacts: same final contacts as 0.3.12");
  ["noChange", "oneChange", "oneChangeEcho", "oneAdd", "oneAddEcho"].forEach((k) => row("contacts " + k, cOld[k], cNew[k]));
  row("contacts noChange (cold cache)", cOld.noChange, cNew.noChangeCold);
}

// ---- core cache: crash-safe ordering, downgrade, kept tokens ----
{
  const env = contactsEnv(NEW, ["a_B"], 10, 0);
  firstSync(env); oneRun(env); oneRun(env);
  const { c, g, props } = env;
  const stateFile = () => Object.entries(g.drive).find(([, f]) => f.name === "rebelsync-state.json");
  // Kept tokens: a no-change run leaves the stored tokens and job as they were.
  const before = stateFile()[1].content;
  oneRun(env);
  assert.equal(stateFile()[1].content, before, "no-change run: core file untouched");
  assert(props.rs_core_rev, "rev on record");
  // Crash after Drive took the new core, before the rev was set again.
  const s1 = c.rsLoadState_(); s1.job.lastError = "marker-1";
  g.crash = { when: (r) => r.kind === "drive" && r.method === "patch" && r.url.indexOf(stateFile()[0]) >= 0, after: true };
  try { c.rsSaveState_(s1); } catch (err) {}
  g.dead = false; g.crash = null;
  assert(!props.rs_core_rev, "crash mid-save: no rev on record");
  c.rsResetCallMemory_();
  g.requests = [];
  assert.equal(c.rsLoadState_().job.lastError, "marker-1", "next load reads Drive, not the old cache copy");
  assert.equal(g.requests.filter((r) => r.kind === "drive").length, 1);
  // Crash before Drive took it: the old core stays, and is downloaded.
  const s2 = c.rsLoadState_(); s2.job.lastError = "marker-2";
  g.crash = { when: (r) => r.kind === "drive" && r.method === "patch" && r.url.indexOf(stateFile()[0]) >= 0, after: false };
  try { c.rsSaveState_(s2); } catch (err) {}
  g.dead = false; g.crash = null;
  assert(!props.rs_core_rev);
  assert.equal(c.rsLoadState_().job.lastError, "marker-1", "unsaved change is not read back from the cache");
  // A normal save sets a new rev and the cache serves it.
  const s3 = c.rsLoadState_(); s3.job.lastError = "marker-3"; c.rsSaveState_(s3);
  const rev = props.rs_core_rev;
  assert(rev);
  g.requests = [];
  assert.equal(c.rsLoadState_().job.lastError, "marker-3");
  assert.equal(g.requests.length, 0, "served from the cache");
  // rsDowngradeState_ clears the rev (older builds do not know the cache).
  c.rsDowngradeState_(2);
  assert(!props.rs_core_rev, "downgrade clears rs_core_rev");
  // Access tokens are cached until 5 minutes before expiry, with their time.
  c.rsCacheAccessToken_("a_X", "tok-x", 3599);
  assert(c.rsTokenFresh_("a_X"), "a token issued now is used as is");
  env.cache.rs_at_t_a_X = String(Date.now() - c.RS_GRANT_RECHECK_MS - 1000);
  assert(!c.rsTokenFresh_("a_X"), "an older token is refreshed by the run");
  console.log("core cache + token cache: ok");
}

// ---- first sync, about 3,000 contacts (2 and 4 accounts) ----
if (FULL && HAVE_OLD) {
  [["a_B"], ["a_B", "a_C", "a_D"]].forEach((accounts) => {
    const n = accounts.length + 1;
    const run = (src) => {
      const env = contactsEnv(src, accounts, 3000 - 600 * accounts.length, 400);
      const t = firstSync(env);
      return { t, snap: contactsSnapshot(env, ["primary"].concat(accounts)) };
    };
    const o = run(OLD), w = run(NEW);
    assert.deepEqual(w.snap, o.snap, "first sync: same contacts (" + n + " accounts)");
    row("contacts first sync ~3,000, " + n + " accounts", o.t, w.t);
  });
}

if (rows.length) {
  console.log("\n| Scenario | 0.3.12 People / Calendar / Drive (units) / Sheets | 0.3.13 People / Calendar / Drive (units) / Sheets |");
  console.log("|---|---|---|");
  rows.forEach((r) => {
    const f = (t) => t.people + " / " + t.calendar + (t.calBatch ? " (" + t.calBatch + " batch)" : "") + " / " + t.drive + " (" + t.driveUnits + ") / " + t.sheets;
    console.log("| " + r.label + " | " + f(r.before) + " | " + f(r.after) + " |");
  });
}
console.log("ok (0.3.13 compare)");
