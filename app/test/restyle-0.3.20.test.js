// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.20 restyle: late/overdue state, tablist, switches, Deleted empty state,
// Switch account link, dark mode and the centered column. Markup and CSS only.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

const html = fs.readFileSync(__dirname + "/../src/Ui.html", "utf8");
const index = fs.readFileSync(__dirname + "/../web/app/index.html", "utf8");
const siteIndex = fs.readFileSync(__dirname + "/../../site/public/app/index.html", "utf8");
const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
const ui = scripts[scripts.length - 1][1];

function fakeNode(tag) {
  const n = {
    tagName: String(tag || "div").toUpperCase(), children: [], attrs: {}, style: {}, dataset: {}, value: "", textContent: "", className: "",
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild(k) { this.children.push(k); k.parentNode = this; return k; },
    insertBefore(k) { this.children.unshift(k); return k; },
    removeChild(k) { this.children = this.children.filter((x) => x !== k); k.parentNode = null; },
    remove() {}, setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k]; }, removeAttribute(k) { delete this.attrs[k]; },
    addEventListener() {}, removeEventListener() {}, focus() {}, click() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
  };
  return n;
}
const appRoot = fakeNode("main");
const tabs = ["sync", "deleted", "settings"].map((name) => { const b = fakeNode("button"); b.id = "tab-" + name; b.attrs["data-tab"] = name; return b; });
let deletedReply = { entries: [] };
const doc = {
  createElement: fakeNode, createTextNode: (t) => { const n = fakeNode("#text"); n.textContent = String(t); return n; },
  getElementById: () => appRoot, querySelector: () => fakeNode("div"), querySelectorAll: (sel) => (sel === "nav button" ? tabs : []),
  addEventListener() {}, visibilityState: "visible", hidden: false, body: fakeNode("body"),
};
const ctx = vm.createContext({
  console, document: doc, navigator: {}, location: { href: "https://example.test/app", search: "", hash: "" },
  localStorage: { getItem: () => "1", setItem() {}, removeItem() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, Promise, JSON, Date, Math, Intl, Array,
  google: { script: { run: new Proxy({}, { get: () => function () { return this; } }) } },
});
ctx.window = ctx;
ctx.window.addEventListener = function () {};
ctx.RS_BOOT = function () {};
ctx.RS_RPC = function (name) { return Promise.resolve(name === "apiDeleted" ? deletedReply : {}); };
vm.runInContext(ui, ctx, { filename: "Ui.html" });

function walk(n, out) { out = out || []; out.push(n); (n.children || []).forEach((k) => walk(k, out)); return out; }
function texts(n) { return walk(n).map((x) => x.textContent).filter(Boolean).map(String); }
const MIN = 60 * 1000;
const NOW = Date.now();
const accounts = [
  { accountId: "a", email: "main@example.test", role: "primary", status: "ok", baselined: true },
  { accountId: "b", email: "two@example.test", role: "secondary", status: "ok", baselined: true },
];
function boot(interval, ageMin, extra) {
  return Object.assign({
    configured: true, accounts, approved: true, everSynced: true, needsPreview: false, phase: "ready",
    settings: { intervalMinutes: interval, region: "US" },
    autoSync: { on: interval > 0, intervalMinutes: interval }, progress: {},
    lastSync: ageMin == null ? "" : new Date(NOW - ageMin * MIN).toISOString(), heartbeatStale: false,
  }, extra || {});
}
function status(b) {
  ctx.state.busy = false; ctx.state.syncStarting = false; ctx.state.previewStarting = false; ctx.state.boot = b;
  const root = fakeNode("div");
  ctx.renderSync(root, b);
  const card = walk(root).find((x) => /status-card/.test(x.className));
  const dot = walk(root).find((x) => /^dot /.test(x.className));
  return { card, dot: dot && dot.className.replace("dot ", ""), text: texts(root), overdue: !!(card && card.attrs["data-state"] === "overdue") };
}

// ---- Late / overdue (Andrew Rebele t401u): one rule, computed by the server.
// A scheduled sync is due one interval after the last finished run; it is late
// once it is more than 60 minutes past due. The page only displays the flag.
const cfg = vm.createContext({ console });
vm.runInContext(fs.readFileSync(__dirname + "/../src/Config.js", "utf8"), cfg, { filename: "Config.js" });
assert.equal(cfg.RS_LATE_GRACE_MINUTES, 60);
const stale = (interval, ageMin, ever) => cfg.rsHeartbeatStale_(interval, new Date(NOW - ageMin * MIN).toISOString(), NOW, ever === undefined ? true : ever);
for (const [label, interval] of [["hourly", 60], ["daily", 1440], ["weekly", cfg.RS_WEEK_MINUTES]]) {
  assert.equal(stale(interval, interval + 59), false, label + ": 59 minutes past due is not late");
  assert.equal(stale(interval, interval + 60), false, label + ": exactly 60 minutes past due is not late");
  assert.equal(stale(interval, interval + 61), true, label + ": 61 minutes past due is late");
  assert.equal(stale(interval, interval + 61, false), false, label + ": never before a first sync");
}
assert.equal(stale(5, 119), false); assert.equal(stale(5, 121), true, "a leftover 5-minute setting is late after 2 hours");
assert.equal(stale(60, 119), false); assert.equal(stale(60, 121), true, "hourly: late after 2 hours");
assert.equal(stale(1440, 1440 + 30), false, "daily: 30 minutes past due is fine");
assert.equal(stale(0, 60 * 24 * 365), false, "manual-only is never late");
assert.equal(cfg.rsHeartbeatStale_(0, "", NOW, true), false);
assert.equal(cfg.rsHeartbeatStale_(60, "", NOW, true), true, "after a first sync, no record at all is late");
assert(!/syncOverdue|RS_OVERDUE_FACTOR/.test(html), "no second rule in the page");

let s = status(boot(60, 20));
assert.equal(s.dot, "good"); assert(!s.overdue);
assert.equal(s.text.filter((x) => /^Synced /.test(x)).length, 1, "a fresh sync still says Synced <time>");
s = status(boot(60, 300));
assert.equal(s.dot, "good", "the page does not compute lateness itself"); assert(!s.overdue);

s = status(boot(60, 181, { heartbeatStale: true }));
assert.equal(s.dot, "warn"); assert(s.overdue);
assert(s.text.some((x) => /^Overdue: last synced 3 hours ago$/.test(x)), s.text.join(" | "));
assert(s.text.some((x) => /later than the schedule/.test(x)));
assert(s.text.indexOf("Sync now") >= 0, "Sync now stays available");
s = status(boot(1440, 3 * 1440 + 60, { heartbeatStale: true }));
assert(s.overdue && s.text.some((x) => /last synced 3 days ago/.test(x)));
s = status(boot(60, null, { heartbeatStale: true }));
assert(s.text.indexOf("Scheduled sync may not be running") >= 0, "no time known: the old headline");

s = status(boot(60, 600, { heartbeatStale: true, progress: { status: "running", phase: "delta_fetch", message: "Checking for changes." }, pollNeeded: true }));
assert(!s.overdue, "never during a sync");
s = status(boot(60, 600, { heartbeatStale: true, accounts: [accounts[0], Object.assign({}, accounts[1], { status: "reconnect" })] }));
assert(!s.overdue && s.dot === "bad", "Reconnect outranks overdue");

assert.equal(ctx.agoPhrase(new Date(NOW - 30 * 1000).toISOString(), NOW), "just now");
assert.equal(ctx.agoPhrase(new Date(NOW - 1 * MIN).toISOString(), NOW), "1 minute ago");
assert.equal(ctx.agoPhrase(new Date(NOW - 47 * 60 * MIN).toISOString(), NOW), "47 hours ago");
assert.equal(ctx.agoPhrase(new Date(NOW - 14 * 1440 * MIN).toISOString(), NOW), "14 days ago");
console.log("ok - late: more than 60 minutes past due (hourly, daily, weekly); server decides, page displays");

// ---- Tablist ----
for (const page of [html, index, siteIndex]) {
  assert(/<nav role="tablist" aria-label="RebelSync sections" hidden>/.test(page));
  assert.equal((page.match(/role="tab" id="tab-(sync|deleted|settings)"/g) || []).length, 3);
  assert(!/aria-current="page"/.test(page));
}
ctx.setTab("settings");
assert.deepEqual(tabs.map((b) => b.attrs["aria-selected"]), ["false", "false", "true"]);
assert.deepEqual(tabs.map((b) => b.attrs.tabindex), ["-1", "-1", "0"]);
assert.equal(appRoot.attrs["aria-labelledby"], "tab-settings");
ctx.setTab("sync");
assert.deepEqual(tabs.map((b) => b.attrs["aria-selected"]), ["true", "false", "false"]);
assert(/ArrowLeft: -1, ArrowRight: 1, Home: "first", End: "last"/.test(ui), "arrow keys move between tabs");
console.log("ok - tabs are a tablist with aria-selected and arrow keys");

// ---- 0.3.22: no What to sync ----
assert.equal(typeof ctx.electionFields, "undefined", "What to sync is gone");
console.log("ok - no What to sync switches");

// ---- Deleted empty state ----
(async function () {
  const root = fakeNode("div");
  deletedReply = { entries: [] };
  ctx.renderDeleted(root);
  await new Promise((r) => setImmediate(r));
  const t = texts(root);
  assert(t.indexOf("Nothing deleted yet") >= 0);
  assert(t.indexOf("If a sync ever removes a contact, you can restore it here for about a year.") >= 0);
  assert(!t.some((x) => /^Contacts removed by a sync/.test(x)), "intro hidden when empty");
  assert(walk(root).some((x) => x.className === "empty"));
  const root2 = fakeNode("div");
  deletedReply = { entries: [{ entryId: "e1", name: "Grace Hopper", email: "grace@example.test", deletedAt: new Date(NOW).toISOString() }] };
  ctx.renderDeleted(root2);
  await new Promise((r) => setImmediate(r));
  const t2 = texts(root2);
  assert(t2.indexOf("Grace Hopper") >= 0 && t2.indexOf("Restore") >= 0 && t2.some((x) => /^Contacts removed by a sync/.test(x)));
  console.log("ok - Deleted tab has an empty state; entries unchanged");

  // ---- Danger disclosure, Help bullets ----
  assert(/el\("details", null, "card danger-zone"\)/.test(ui));
  assert(/details\.danger-zone > summary \{ color: var\(--bad\); \}/.test(html));
  assert(/el\("ul", null, "bullets"\)/.test(ui));

  // ---- Switch account is a muted link (hosted page only) ----
  for (const page of [index, siteIndex]) assert(/<button type="button" id="switch-account" class="inline-link" hidden>Switch account<\/button>/.test(page));
  assert(!/id="switch-account"/.test(html), "the Apps Script page still has no Switch account");

  // ---- Layout, dark mode, motion, styles identical on both pages ----
  const css = html.match(/<style>[\s\S]*?<\/style>/)[0];
  assert(/\.wrap \{ max-width: 680px; margin: 0 auto;/.test(css));
  assert(/@media \(prefers-color-scheme: dark\)/.test(css) && /color-scheme: light dark/.test(css));
  assert(/@media \(prefers-reduced-motion: reduce\)/.test(css));
  assert(/:focus-visible \{ outline: 3px solid var\(--copper\)/.test(css));
  assert(!/#fafafa|#f3f3f3|background: white/.test(css), "no fixed light colors left");
  assert.equal(index.match(/<style>[\s\S]*?<\/style>/)[0], css);
  assert.equal(siteIndex.match(/<style>[\s\S]*?<\/style>/)[0], css);

  // ---- Copy rules ----
  const web = [html, index, fs.readFileSync(__dirname + "/../web/app/ui.js", "utf8"), fs.readFileSync(__dirname + "/../web/app/host.js", "utf8")].join("\n");
  assert(!/\bfriends?\b/i.test(web), "users, not friends");
  console.log("ok - Switch account link, centered column, dark mode, copy rules");
})().catch((err) => { console.error(err); process.exit(1); });
