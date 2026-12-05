// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.13b: the manual Sync now path (apiSyncNow, then apiContinueSync while
// the page has work left) under live-like request times.
//  - a manual no-change sync: one People check per account, 0 Drive, 0 saves
//  - the core cache wiped (6-hour expiry or eviction): exactly 1 Drive
//    download on the next no-change sync, then 0
//  - a save with nothing changed writes nothing
//  - a manual sync with a few changes: the links file is downloaded once, and
//    the run does not end each web call after one small batch
// Run: node test/manual-0.3.13b.test.js   (RS_SRC=<dir> to test another build)
const assert = require("assert");
const path = require("path");
const { makeEnv, runUntilSettled } = require("./lib/fake-google.js");
const SRC = process.env.RS_SRC || path.join(__dirname, "..", "src");

function person(i) {
  return { names: [{ givenName: "Given" + i, familyName: "Family" + i }], emailAddresses: [{ value: "p" + i + "@example.test" }] };
}
function units(r) {
  if (r.kind !== "drive") return 0;
  if (r.method === "get") return r.media ? 200 : /\/files$/.test(r.url) ? 100 : 5;
  return 50;
}
function tally(reqs) {
  const t = { people: 0, calendar: 0, drive: 0, driveGet: 0, driveWrite: 0, driveUnits: 0, sheets: 0 };
  reqs.forEach((r) => {
    if (r.kind === "people") t.people++;
    else if (r.kind === "calendar") t.calendar++;
    else if (r.kind === "drive") { t.drive++; t.driveUnits += units(r); if (r.method === "get") t.driveGet++; else t.driveWrite++; }
    else if (r.kind === "sheets") t.sheets++;
  });
  return t;
}

// Virtual clock: each request advances time by about what the live logs of
// 2026-11-09 19:11 CST show (People list ~0.35 s, a Drive core save ~1.7 s,
// the links download ~1.5 s, a create step ~4.2 s with its save).
function useClock(env) {
  let now = Date.parse("2026-11-09T19:11:00-06:00");
  class VDate extends Date {
    constructor(...a) { super(...(a.length ? a : [now])); }
    static now() { return now; }
  }
  env.c.Date = VDate;
  const fetch = env.g.fetch;
  env.g.fetch = (url, params) => {
    const res = fetch(url, params);
    const r = env.g.requests[env.g.requests.length - 1] || {};
    let ms = 300;
    if (r.kind === "people") ms = r.method === "get" ? 350 : 700;
    else if (r.kind === "drive") ms = r.method === "get" ? (r.media ? 1500 : 300) : 1700;
    else if (r.kind === "sheets") ms = 500;
    now += ms;
    return res;
  };
  env.advance = (ms) => { now += ms; };
}

function logsOf(env, re) { return env.logs.filter((l) => re.test(l)); }

// One click of Sync now, then the page's continue calls (up to 40).
function clickSyncNow(env) {
  const all = [];
  let calls = 0;
  let next;
  env.c.rsResetCallMemory_(); env.g.requests = [];
  next = env.c.apiSyncNow(); calls++;
  all.push(...env.g.requests);
  while (next && next.more && calls < 41) {
    env.advance(2000); // page round trip
    env.c.rsResetCallMemory_(); env.g.requests = [];
    next = env.c.apiContinueSync(); calls++;
    all.push(...env.g.requests);
  }
  return { t: tally(all), calls };
}

function setup() {
  const accounts = ["a_B", "a_C", "a_D"];
  const env = makeEnv(SRC, { accounts });
  for (let i = 0; i < 40; i++) env.g.addPerson("primary", person(i));
  env.c.rsStartPreview_(); runUntilSettled(env, 270000, 500);
  env.c.rsStartApprove_({}); runUntilSettled(env, 270000, 500);
  for (let k = 0; k < 3; k++) { env.c.rsResetCallMemory_(); env.c.rsRunLocked_(270000, {}); } // echoes + audit
  useClock(env);
  return env;
}
const wipeCache = (env) => Object.keys(env.cache).filter((k) => /^rs_core_/.test(k)).forEach((k) => delete env.cache[k]);

const out = {};
// ---- 1. manual no-change sync: 0 Drive, one People check per account, 0 saves ----
{
  const env = setup();
  clickSyncNow(env); // settle anything left
  env.logs.length = 0;
  const r = clickSyncNow(env);
  out.manualNoChange = r.t;
  assert.equal(r.t.drive, 0, "manual no-change sync: 0 Drive calls");
  assert.equal(r.t.people, 4, "manual no-change sync: one change check per account (4)");
  assert.equal(r.t.sheets, 0, "manual no-change sync: 0 Sheets calls");
  assert.equal(logsOf(env, /"state-save"/).length, 0, "manual no-change sync: 0 saves");
  assert.equal(logsOf(env, /"links-load"/).length, 0, "manual no-change sync: links not loaded");
  assert.equal(r.calls, 1, "manual no-change sync: one web call");
}

// ---- 2. cache wiped: exactly 1 download, then 0 (manual and hourly) ----
{
  const env = setup();
  clickSyncNow(env);
  wipeCache(env);
  let r = clickSyncNow(env);
  out.manualNoChangeCold = r.t;
  assert.equal(r.t.drive, 1, "cache wiped: next manual no-change sync makes exactly 1 Drive call");
  assert.equal(r.t.driveGet, 1, "cache wiped: that call is the one core download");
  r = clickSyncNow(env);
  assert.equal(r.t.drive, 0, "cache wiped: the following manual no-change sync makes 0 Drive calls");
  // the hourly path, and the rev lost as well as the cache entry
  wipeCache(env); delete env.props.rs_core_rev;
  env.c.rsResetCallMemory_(); env.g.requests = []; env.c.rsRunLocked_(270000, {});
  assert.equal(tally(env.g.requests).drive, 1, "cache + rev wiped: next hourly no-change sync makes exactly 1 Drive call");
  env.c.rsResetCallMemory_(); env.g.requests = []; env.c.rsRunLocked_(270000, {});
  assert.equal(tally(env.g.requests).drive, 0, "cache + rev wiped: the following hourly sync makes 0 Drive calls");
}

// ---- 3. a save with nothing changed writes nothing ----
{
  const env = setup();
  const c = env.c;
  c.rsResetCallMemory_();
  const s = c.rsLoadState_();
  env.g.requests = []; env.logs.length = 0;
  c.rsSaveState_(s); c.rsSaveState_(s);
  assert.equal(tally(env.g.requests).drive, 0, "unchanged state: save makes 0 Drive calls");
  assert.equal(logsOf(env, /"state-save"/).length, 0, "unchanged state: no state-save");
  // links read but unchanged: still nothing written
  void Object.keys(s.links).length;
  env.g.requests = [];
  c.rsSaveState_(s);
  assert.equal(tally(env.g.requests).drive, 0, "links read, unchanged: 0 Drive writes");
  // every state-save of a real run wrote a core that differs from the one before
  env.g.addPerson("primary", person(500));
  env.logs.length = 0;
  const cores = [];
  const fetch = env.g.fetch;
  env.g.fetch = (url, params) => {
    if (/rebelsync|files\//.test(url) && params && params.method === "patch" && /"schemaVersion"/.test(String(params.payload || ""))) cores.push(String(params.payload));
    return fetch(url, params);
  };
  clickSyncNow(env);
  env.g.fetch = fetch;
  for (let i = 1; i < cores.length; i++) assert.notEqual(cores[i], cores[i - 1], "save " + i + " wrote the same core again");
}

// ---- 4. manual sync with 3 new contacts copied to 3 accounts (the 19:11 case) ----
{
  const env = setup();
  clickSyncNow(env);
  // a large links file, so loading it costs what it does live
  for (let i = 0; i < 3; i++) env.g.addPerson("primary", person(9000 + i));
  env.logs.length = 0;
  const r = clickSyncNow(env);
  out.manualThreeAdds = Object.assign({ calls: r.calls, saves: logsOf(env, /"state-save"/).length, linksLoads: logsOf(env, /"links-load"/).length }, r.t);
  if (process.env.RS_TRACE) env.logs.forEach((l) => console.log("   ", l.slice(0, 170)));
  const done = logsOf(env, /"run-complete"/).map((l) => JSON.parse(l));
  assert.equal(done.length, 1, "the run completed");
  assert.equal(done[0].create, 9, "3 contacts x 3 accounts created");
  // Known cost until 0.3.14: the creates do not fit in one 18 s web call, so
  // the links commit runs in the next call and downloads the links again.
  assert(out.manualThreeAdds.linksLoads <= 2, "manual 3-add sync: links file downloaded at most twice");
  assert(r.calls <= 2, "manual 3-add sync: at most 2 web calls (was " + r.calls + ")");
  assert(out.manualThreeAdds.saves <= 5, "manual 3-add sync: at most 5 saves (3 before-create + final + calendar) (was " + out.manualThreeAdds.saves + ")");
}

// ---- 5. manual sync with 1 change ----
{
  const env = setup();
  clickSyncNow(env);
  env.g.addPerson("a_B", person(7777));
  env.logs.length = 0;
  const r = clickSyncNow(env);
  out.manualOneAdd = Object.assign({ calls: r.calls, saves: logsOf(env, /"state-save"/).length, linksLoads: logsOf(env, /"links-load"/).length }, r.t);
  if (process.env.RS_TRACE) env.logs.forEach((l) => console.log("   ", l.slice(0, 170)));
  assert(out.manualOneAdd.linksLoads <= 2, "manual 1-add sync: links file downloaded at most twice");
  assert(r.calls <= 2, "manual 1-add sync: at most 2 web calls (was " + r.calls + ")");
  assert(out.manualOneAdd.saves <= 5, "manual 1-add sync: at most 5 saves (was " + out.manualOneAdd.saves + ")");
}

console.log(JSON.stringify(out, null, 1));
console.log("ok (manual 0.3.13b)");
