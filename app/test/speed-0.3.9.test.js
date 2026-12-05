// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.9: split state (core + links base/log), skip-on-no-deltas, page
// continuation, token age, daily audit, INITIALS nicknames, crash ordering.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { makeEnv, runUntilSettled, clone } = require("./lib/fake-google.js");
const SRC = path.join(__dirname, "..", "src");

function person(i, extra) {
  return Object.assign({
    names: [{ givenName: "Given" + i, familyName: "Family" + i }],
    emailAddresses: [{ value: "p" + i + "@example.test", type: i % 2 ? "home" : "work" }, { value: "no-at-entry-" + i }],
    phoneNumbers: [{ value: "+1 512 555 " + String(1000 + i), type: "mobile" }, { value: "Skype: handle" + i }],
    organizations: i % 3 ? [{ name: "Org " + i, title: "Title" }] : undefined,
    biographies: i % 4 ? undefined : [{ value: "Note " + i, contentType: "TEXT_PLAIN" }],
    birthdays: i % 5 ? undefined : [{ date: { month: 2, day: 3 }, text: "Feb 3" }],
  }, extra || {});
}
function seed(env, n) {
  for (let i = 0; i < n; i++) env.g.addPerson("primary", person(i, i === 2 ? { nicknames: [{ value: "G.F.", type: "INITIALS" }] } : i === 3 ? { nicknames: [{ value: "Fam" }] } : {}));
}
function fresh(n) {
  const env = makeEnv(SRC);
  seed(env, n || 30);
  env.c.rsStartPreview_(); runUntilSettled(env);
  env.c.rsStartApprove_({}); runUntilSettled(env);
  return env;
}
function sync(env) { if (env.c.rsResetCallMemory_) env.c.rsResetCallMemory_(); env.c.rsRunLocked_(270000, {}); return runUntilSettled(env); }
const events = (env, name) => env.logs.map((l) => { try { return JSON.parse(l); } catch (e) { return {}; } }).filter((e) => e.event === name);
const fileNamed = (env, name) => Object.entries(env.g.drive).filter(([, f]) => f.name === name);
const core = (env) => JSON.parse(fileNamed(env, "rebelsync-state.json")[0][1].content);

// Invariants after any run: every A contact has exactly one copy in B, each
// link points at live contacts, no contact is linked twice.
function check(env, n, label) {
  const A = env.g.live("primary"), B = env.g.live("a_B");
  assert.equal(B.length, A.length, label + ": B has one copy per A contact");
  assert.equal(A.length, n, label + ": A count");
  const links = env.c.rsLoadState_().links;
  const seen = {};
  Object.values(links).forEach((l) => ["primary", "a_B"].forEach((acc) => {
    const m = l.members[acc];
    assert(m && m.resourceName, label + ": link has both members");
    assert(env.g.account(acc).people[m.resourceName] && !env.g.account(acc).people[m.resourceName]._deleted, label + ": member is live");
    assert(!seen[acc + m.resourceName], label + ": contact linked once"); seen[acc + m.resourceName] = 1;
  }));
  assert.equal(Object.keys(links).length, n, label + ": link count");
  const emails = (acc) => env.g.live(acc).map((p) => p.emailAddresses[0].value).sort().join();
  assert.equal(emails("a_B"), emails("primary"), label + ": same contacts on both sides");
}

// ---- 1. Encoding round trip and the split files ----
{
  const env = fresh(30);
  const { c } = env;
  check(env, 30, "first sync");
  const st = core(env);
  assert.equal(st.schemaVersion, 3); // 0.3.11
  assert.equal(st.compat, 3);
  assert(!("links" in st), "core file has no links");
  assert(st.linkStore && st.linkStore.baseId && st.linkStore.logId);
  const links = c.rsLoadState_().links;
  Object.values(links).forEach((l) => {
    const enc = c.rsEncodeLink_(l);
    assert(!enc.raw, "slim encoding used");
    assert.equal(c.rsCanonJson_(c.rsDecodeLink_(enc)), c.rsCanonJson_(l));
  });
  // An odd link that slim encoding cannot express falls back to raw.
  const odd = { linkId: "x", substance: { names: null, weird: [{ type: "", sig: "custom" }] }, members: { a: { snapshot: { names: null } } } };
  assert.equal(c.rsCanonJson_(c.rsDecodeLink_(c.rsEncodeLink_(odd))), c.rsCanonJson_(odd));
  // Core is small; links base holds the rest.
  assert(fileNamed(env, "rebelsync-state.json")[0][1].content.length < 20000);
  // 0.3.8 and older refuse a version-2 folder (they would read "no links").
  const old = fs.readFileSync(path.join(SRC, "Store.js"), "utf8");
  assert(/schemaVersion !== 1\) throw|schemaVersion 2 makes 0\.3\.8 and older refuse this folder/.test(old), "0.3.8 rejects schemaVersion 2");
  assert(/function rsCheckCompat_[\s\S]{0,500}throw new Error\("This RebelSync folder was written by a newer version/.test(old), "a newer schema is refused");
  // Rollback helper writes a version-1 file with every link inside.
  const before = c.rsCanonJson_(c.rsLoadState_().links);
  c.rsDowngradeState_(1);
  const v1 = core(env);
  assert.equal(v1.schemaVersion, 1);
  assert.equal(c.rsCanonJson_(v1.links), before);
  // ... and 0.3.9 reads that version-1 file and migrates it on the next save.
  const again = c.rsLoadState_();
  assert.equal(c.rsCanonJson_(again.links), before);
  c.rsSaveState_(again);
  assert.equal(core(env).schemaVersion, 3);
  assert.equal(c.rsCanonJson_(c.rsLoadState_().links), before);
}

// ---- 2. Legacy (0.3.8, version 1) state migrates without changes ----
{
  const env = fresh(12);
  const { c } = env;
  c.rsDowngradeState_(1);
  env.g.addPerson("primary", person(100));
  sync(env);
  check(env, 13, "after migration");
  assert.equal(core(env).schemaVersion, 3);
}

// ---- 3. C: no deltas = no plan, no links read; E/F bookkeeping ----
{
  const env = fresh(20);
  const { c, g } = env;
  sync(env); // echo + first audit
  env.logs.length = 0; g.requests = [];
  sync(env);
  assert(events(env, "no-changes").length >= 1, "no-change run skips planning");
  const st = core(env);
  const linkFiles = new Set([st.linkStore.baseId, st.linkStore.logId]);
  assert.equal(g.requests.filter((r) => r.kind === "drive" && r.method === "get" && linkFiles.has(r.name)).length, 0, "links never read");
  assert.equal(g.requests.filter((r) => r.kind === "drive" && /ops-|links-/.test((g.drive[r.name] || {}).name || "")).length, 0);
  assert(Object.values(st.syncTokens).every((t) => t.token && t.at), "token time stored");
  assert(st.lastAuditAt, "audit ran once");
  // RebelSync's own write is still confirmed as a no-op (an echo is planned).
  g.addPerson("primary", person(200));
  env.logs.length = 0;
  sync(env);
  check(env, 21, "one added");
  env.logs.length = 0;
  c.rsRunLocked_(270000, {}); // the echo was already confirmed inside sync(); this run sees nothing
  // 0.3.13: a run that sees nothing keeps the job and tokens as they were.
  assert(events(env, "run-complete").length === 1 || events(env, "no-changes").some((e) => e.kept === 1));
  check(env, 21, "echo");
}

// ---- 4. E: a token older than 6 days forces a full read; expired fallback ----
{
  const env = fresh(10);
  const { c, g } = env;
  sync(env);
  const s = c.rsLoadState_();
  Object.values(s.syncTokens).forEach((t) => { t.at = new Date(Date.now() - 6.5 * 864e5).toISOString(); });
  c.rsSaveState_(s);
  env.logs.length = 0;
  sync(env);
  assert.equal(events(env, "token-aged").length, 2);
  assert(events(env, "read-mode").some((e) => e.full === 1));
  check(env, 10, "aged");
  assert(Object.values(core(env).syncTokens).every((t) => Date.now() - Date.parse(t.at) < 864e5), "fresh tokens");
  // An old token without a time does not force anything.
  const t = c.rsLoadState_(); Object.values(t.syncTokens).forEach((x) => delete x.at); c.rsSaveState_(t);
  env.logs.length = 0; sync(env);
  assert.equal(events(env, "token-aged").length, 0);
  // EXPIRED_SYNC_TOKEN still falls back to a full read.
  g.expired.a_B = true;
  g.addPerson("a_B", person(300));
  env.logs.length = 0; c.rsRunLocked_(270000, {}); g.expired.a_B = false; runUntilSettled(env);
  assert.equal(events(env, "sync-token-expired").length, 1);
  check(env, 11, "expired");
  // The empty-read safety check still stops a run.
  const saved = g.accounts.a_B.people; g.accounts.a_B.people = {};
  const s2 = c.rsLoadState_(); delete s2.syncTokens.a_B; c.rsSaveState_(s2);
  c.rsRunLocked_(270000, {});
  assert.equal(core(env).job.phase, "error");
  assert(/came back empty/.test(core(env).job.lastError));
  g.accounts.a_B.people = saved;
}

// ---- 5. F: the daily audit finds drift the delta read missed ----
{
  const env = fresh(15);
  const { c, g } = env;
  sync(env);
  // Clean audit: nothing re-read.
  let s = c.rsLoadState_(); s.lastAuditAt = ""; c.rsSaveState_(s);
  env.logs.length = 0; sync(env);
  assert(events(env, "audit").length === 2 && events(env, "audit").every((e) => e.drift === 0), "clean audit");
  assert.equal(events(env, "audit-reread").length, 0);
  // Drift: a stored etag no longer matches (an edit the token missed).
  s = c.rsLoadState_();
  const l = Object.values(s.links)[4];
  l.members.a_B.etag = "%Estale"; s.lastAuditAt = ""; c.rsSaveState_(s);
  // An edit Google's token "lost": change B silently (no new seq).
  const rn = l.members.a_B.resourceName;
  const p = g.accounts.a_B.people[rn]; p.phoneNumbers.push({ value: "+1 512 555 9999", type: "work" }); // no stamp(): invisible to the token
  env.logs.length = 0; sync(env);
  assert.equal(events(env, "audit-reread").length, 1, "drift forces a full read");
  const a = Object.values(g.accounts.primary.people).find((x) => (x.clientData || []).some((d) => d.value === l.linkId));
  assert(a.phoneNumbers.some((x) => x.value === "+1 512 555 9999"), "the missed edit was synced");
  check(env, 15, "audit");
  // Not due again for a day.
  env.logs.length = 0; sync(env);
  assert.equal(events(env, "audit").length, 0);
  // A failed listing skips the audit instead of failing the run.
  s = c.rsLoadState_(); s.lastAuditAt = ""; c.rsSaveState_(s);
  const orig = g.fetch; g.fetch = (url, params) => /personFields=metadata&/.test(url) ? { getResponseCode: () => 500, getContentText: () => "{}", getAllHeaders: () => ({}) } : orig(url, params);
  env.logs.length = 0; sync(env);
  g.fetch = orig;
  assert.equal(core(env).job.phase, "ready");
}

// ---- 6. G: INITIALS nicknames are never copied or overwritten ----
{
  const env = fresh(6);
  const { g } = env;
  const copyOf = (i) => g.live("a_B").find((p) => p.emailAddresses[0].value === "p" + i + "@example.test");
  assert(!(copyOf(2).nicknames || []).length, "INITIALS not copied");
  assert.equal(copyOf(3).nicknames[0].value, "Fam", "normal nickname copied");
  // A nickname set in B lands in A next to the INITIALS row, which stays.
  g.editPerson("a_B", copyOf(2).resourceName, (p) => { p.nicknames = [{ value: "Gee" }]; });
  sync(env);
  const a2 = g.live("primary").find((p) => p.emailAddresses[0].value === "p2@example.test");
  assert.deepEqual(a2.nicknames.map((n) => [n.value, n.type || ""]), [["G.F.", "INITIALS"], ["Gee", ""]]);
}

// ---- 7. B: the open page continues a paused run right away ----
{
  const env = fresh(8);
  const { c, g } = env;
  for (let i = 0; i < 3; i++) g.addPerson("primary", person(400 + i));
  c.rsBeginDelta_(c.rsLoadState_()); // not saved: start through the page
  const st = c.rsLoadState_(); c.rsBeginDelta_(st); c.rsSaveState_(st);
  let calls = 0;
  let boot = c.apiContinueSync(); calls++;
  while (boot.more && calls < 30) { boot = c.apiContinueSync(); calls++; }
  assert.equal(boot.more, false);
  check(env, 11, "continued");
  // It never starts a run by itself.
  env.logs.length = 0;
  c.apiContinueSync();
  assert.equal(events(env, "read-mode").length, 0);
  const ui = fs.readFileSync(path.join(SRC, "Ui.html"), "utf8");
  // 0.3.10: Sync now + automatic share startSync (one continueRun); Approve and Preview keep theirs.
  assert(/function continueRun\(next, left\)/.test(ui) && /function startSync\(reason\)/.test(ui) && (ui.match(/continueRun\(next, 40\)/g) || []).length === 3);
  // apiSyncNow no longer saves before running.
  assert(!/rsResumeAfterError_\(state\);\s*rsSaveState_\(state\);/.test(fs.readFileSync(path.join(SRC, "Web.js"), "utf8")));
}

// ---- 8. Interrupted runs at each boundary ----
const nameOf = (env, req) => {
  if (req.kind !== "drive") return "";
  const m = req.url.match(/files\/([^/?]+)/);
  if (m) return (env.g.drive[m[1]] || {}).name || "";
  const meta = String((req.params && req.params.payload) || "").match(/"name":"([^"]+)"/);
  return meta ? meta[1] : "";
};
// 0.3.11 boundaries: the merged saves. opts: after (crash after the request
// was applied), compact (force a links compaction), files (force plan/page
// spill files instead of inline), batch (create batch size), nth (which
// matching request), adds (contacts added in A).
const corePatch = (env, r) => r.method === "patch" && nameOf(env, r) === "rebelsync-state.json";
const payload = (r) => String((r.params && r.params.payload) || "");
const boundaries = [
  ["after a contact create", (env, r) => r.kind === "people" && /batchCreateContacts/.test(r.url), { after: true }],
  ["after a contact update", (env, r) => r.kind === "people" && /batchUpdateContacts/.test(r.url), { after: true }],
  ["before the pre-create save", (env, r) => corePatch(env, r) && /"createPending"/.test(payload(r)), { after: false }],
  ["after the pre-create save", (env, r) => corePatch(env, r) && /"createPending"/.test(payload(r)), { after: true }],
  ["before the 2nd create batch's save", (env, r) => corePatch(env, r) && /"createPending"/.test(payload(r)), { after: false, batch: 1, nth: 2, adds: 3 }],
  ["after the 2nd create batch", (env, r) => r.kind === "people" && /batchCreateContacts/.test(r.url), { after: true, batch: 1, nth: 2, adds: 3 }],
  ["after the 3rd create batch, before any save", (env, r) => r.kind === "people" && /batchCreateContacts/.test(r.url), { after: true, batch: 1, nth: 3, adds: 3 }],
  ["before the plan's save (update-only plan)", (env, r) => corePatch(env, r) && /"phase":"apply"/.test(payload(r)), { after: false, adds: 0 }],
  ["after the plan's save (update-only plan)", (env, r) => corePatch(env, r) && /"phase":"apply"/.test(payload(r)), { after: true, adds: 0 }],
  ["after the ops file (spilled plan)", (env, r) => r.method === "post" && /^ops-/.test(nameOf(env, r)), { after: true, files: true }],
  ["after the links patch file (spilled plan)", (env, r) => r.method === "post" && /^links-/.test(nameOf(env, r)), { after: true, files: true }],
  ["after a page spill file", (env, r) => r.method === "post" && /^delta-/.test(nameOf(env, r)), { after: true, files: true, budget: 9000 }],
  ["page kept inline across a pause", (env, r) => r.kind === "people" && /batchCreateContacts/.test(r.url), { after: true, budget: 9000 }],
  ["before the links log", (env, r) => r.method === "patch" && nameOf(env, r) === "rebelsync-links-log.json", { after: false }],
  ["after the links log, before the core", (env, r) => r.method === "patch" && nameOf(env, r) === "rebelsync-links-log.json", { after: true }],
  ["during compaction (new base written)", (env, r) => r.method === "post" && nameOf(env, r) === "rebelsync-links.json", { after: true, compact: true }],
  ["after the token commit", (env, r) => corePatch(env, r) && /"syncTokens"/.test(payload(r)) && !/"phase":"(delta_fetch|delta_plan|apply|commit_token)"/.test(payload(r)), { after: true }],
  // 0.3.22: History and Runs rows go out in one batchUpdate.
  ["before the History append", (env, r) => r.kind === "sheets" && r.method === "post" && (/:batchUpdate$/.test(r.url.split("?")[0]) || (/History/.test(decodeURIComponent(r.url)) && /append/.test(r.url))), { after: false }],
  ["after the History + Runs write (reply lost)", (env, r) => r.kind === "sheets" && r.method === "post" && /:batchUpdate$/.test(r.url.split("?")[0]), { after: true }],
];
boundaries.forEach(([label, when, o]) => {
  const env = fresh(10);
  const { c, g } = env;
  sync(env); // settle the echo
  const adds = o.adds === undefined ? 2 : o.adds;
  for (let i = 0; i < adds; i++) g.addPerson("primary", person(500 + i));
  const b0 = g.live("a_B")[1];
  g.editPerson("a_B", b0.resourceName, (p) => { p.phoneNumbers.push({ value: "+1 512 555 7777", type: "work" }); });
  if (o.compact) c.RS_LINK_LOG_MAX_BYTES = 1;
  if (o.files) c.RS_INLINE_MAX = 1;
  if (o.batch) c.RS_BATCH_SIZE = o.batch;
  let crashed = false, seen = 0;
  g.crash = { when: (req) => { const hit = when(env, req) && ++seen === (o.nth || 1); if (hit) crashed = true; return hit; }, after: o.after };
  try {
    c.rsResetCallMemory_();
    c.rsRunLocked_(o.budget || 270000, {});
    if (o.budget) assert(c.rsLoadState_().job.phase === "delta_plan", label + ": paused after the read");
    runUntilSettled(env);
  } catch (err) { if (err && err.code === "ERR_ASSERTION") throw err; /* the crash */ }
  assert(crashed, label + ": crash point reached");
  g.dead = false; g.crash = null;
  c.RS_LINK_LOG_MAX_BYTES = 1500000;
  c.RS_INLINE_MAX = 48 * 1024;
  c.RS_BATCH_SIZE = 200;
  runUntilSettled(env);
  sync(env); sync(env);
  check(env, 10 + adds, label);
  const a = g.live("primary").find((p) => p.resourceName === Object.values(c.rsLoadState_().links).find((l) => l.members.a_B.resourceName === b0.resourceName).members.primary.resourceName);
  assert(a.phoneNumbers.some((x) => x.value === "+1 512 555 7777"), label + ": edit synced");
  assert.equal(core(env).job.phase, "ready", label + ": settled");
});

// ---- 9. A create whose response is lost is not sent twice ----
{
  const env = fresh(10);
  const { c, g } = env;
  sync(env);
  g.addPerson("primary", person(600));
  const orig = g.fetch;
  let lost = 0, creates = 0;
  g.fetch = (url, params) => {
    if (/batchCreateContacts/.test(url)) {
      creates++;
      const res = orig(url, params); // Google applies it...
      if (!lost++) throw new Error("Timeout"); // ...but the reply is lost once
      return res;
    }
    return orig(url, params);
  };
  try { c.rsResetCallMemory_(); c.rsRunLocked_(270000, {}); } catch (err) {}
  runUntilSettled(env); sync(env);
  g.fetch = orig;
  assert.equal(creates, 1, "no automatic resend of a create");
  assert(events(env, "create-recovered").some((e) => e.found === 1));
  check(env, 11, "lost reply");
}

console.log("ok (0.3.9 speed)");
