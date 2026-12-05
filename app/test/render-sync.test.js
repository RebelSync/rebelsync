// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE).
// 0.3.7: render the real Sync page with a tiny fake DOM and check what shows
// in each state. No Google calls or real account data.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

const html = fs.readFileSync(__dirname + "/../src/Ui.html", "utf8");
const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
const ui = scripts[scripts.length - 1][1];

function fakeNode(tag) {
  const n = {
    tagName: String(tag || "div").toUpperCase(), children: [], attrs: {}, style: {}, dataset: {}, value: "", textContent: "",
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild(k) { this.children.push(k); return k; },
    insertBefore(k) { this.children.unshift(k); return k; },
    prepend(k) { this.children.unshift(k); },
    append() { for (const k of arguments) this.children.push(k); },
    replaceChildren() { this.children = Array.from(arguments); },
    removeChild(k) { this.children = this.children.filter((x) => x !== k); },
    remove() {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] || null; }, removeAttribute(k) { delete this.attrs[k]; },
    addEventListener() {}, removeEventListener() {}, focus() {}, scrollIntoView() {}, click() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
  };
  Object.defineProperty(n, "innerHTML", { get() { return ""; }, set() { n.children = []; } });
  return n;
}
const appRoot = fakeNode("main");
const doc = {
  createElement: fakeNode, createTextNode: (t) => { const n = fakeNode("#text"); n.textContent = String(t); return n; },
  getElementById: () => appRoot, querySelector: () => fakeNode("div"), querySelectorAll: () => [],
  addEventListener() {}, visibilityState: "visible", hidden: false, body: fakeNode("body"),
};
const ctx = vm.createContext({
  console, document: doc, navigator: {}, location: { href: "https://example.test/app", search: "", hash: "" },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, Promise, JSON, Date, Math, Intl,
  google: { script: { run: new Proxy({}, { get: () => function () { return this; } }) } },
});
ctx.window = ctx;
ctx.window.addEventListener = function () {};
ctx.RS_BOOT = function () {};
vm.runInContext(ui, ctx, { filename: "Ui.html" });

function texts(n, out) { out = out || []; if (n.textContent) out.push(String(n.textContent)); (n.children || []).forEach((k) => texts(k, out)); return out; }
function render(boot) {
  ctx.state.busy = false; ctx.state.previewStarting = false; ctx.state.boot = boot;
  const root = fakeNode("div");
  ctx.renderSync(root, boot);
  return texts(root);
}
const accounts = [
  { accountId: "a", email: "main@example.test", role: "primary", status: "ok", baselined: false },
  { accountId: "b", email: "two@example.test", role: "secondary", status: "ok", baselined: false },
];
const base = { configured: true, accounts, settings: { intervalMinutes: 60, region: "US" }, intervals: [], autoSync: { on: true, intervalMinutes: 60 }, progress: {}, lastSync: new Date(Date.now() - 20 * 60 * 1000).toISOString() }; // 0.3.20: recent, so not overdue
const hasControls = (t) => t.indexOf("Sync now") >= 0;

// After Start over: approval cleared, preview ready.
const afterStartOver = Object.assign({}, base, {
  approved: false, needsPreview: true, phase: "preview_ready", previewFresh: true,
  preview: { at: "t", build: "0.3.7", counts: {}, accountIds: ["a", "b"], byAccount: {} },
});
let t = render(afterStartOver);
assert(t.indexOf("Approve and sync") >= 0, "the decision panel shows");
assert(!hasControls(t), "no How often / Sync now after Start over");
assert(!t.some((x) => /leave a tip/.test(x)), "no tip before a completed first sync");

// Before any preview.
t = render(Object.assign({}, afterStartOver, { phase: "idle", preview: null }));
assert(t.indexOf("Preview sync") >= 0 && !hasControls(t));

// Approved contacts sync: controls are back.
t = render(Object.assign({}, base, { approved: true, everSynced: true, needsPreview: false, phase: "ready" }));
assert(hasControls(t), "How often and Sync now after approval");

// 0.3.22: a stale page payload from 0.3.21 (election, calendar) changes nothing.
t = render(Object.assign({}, base, { approved: false, needsPreview: true, phase: "idle", election: { syncContacts: false, syncCalendar: true }, calendar: { enabled: true, approved: true } }));
assert(!hasControls(t) && t.indexOf("Preview sync") >= 0, "contacts setup shows; no calendar-only controls");

// A first run that stopped before approval was recorded still offers Try again, but no interval.
t = render(Object.assign({}, base, { approved: false, needsPreview: true, phase: "error", progress: { status: "error", message: "Reconnect the account, then use Try again." } }));
assert(t.indexOf("Try again") >= 0 && !t.some((x) => /How often/.test(x)));

// 0.3.11 UI: one account before setup shows the numbered steps, not "Ready to preview".
t = render(Object.assign({}, base, { accounts: [accounts[0]], approved: false, needsPreview: true, phase: "idle" }));
assert(t.indexOf("Add your other Google accounts") >= 0 && t.indexOf("Add another Google account first.") >= 0 && t.indexOf("Ready to preview") < 0);
// Idle after a sync: "Synced …" once, and no repeated delete warning or decision pointer.
t = render(Object.assign({}, base, { approved: true, everSynced: true, needsPreview: false, phase: "ready" }));
assert.equal(t.filter((x) => /^Synced /.test(x)).length, 1);
assert(!t.some((x) => /deletes it everywhere|at the top of the page/.test(x)));

console.log("ok");
