// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.19: returning users on rebelsync.com/app. The main account's Google
// account ID and email are remembered in localStorage; Welcome back /
// Continue; failed quiet sign-in lands on Welcome back; the no-hint account
// check; offer the remembered main; Switch account forgets it.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const APP = path.join(__dirname, "../web/app");
const SCOPES = require("../web/app/rpc.js").scopes;

function node(tag) {
  return { tag, children: [], hidden: false, handlers: {}, className: "", type: "", _t: "",
    get textContent() { return this._t; }, set textContent(v) { this._t = v; if (v === "") this.children = []; },
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, f) { this.handlers[t] = f; } };
}
function text(n) { return (n.textContent || "") + " " + n.children.map(text).join(" "); }
function find(n, pred) { if (pred(n)) return n; for (const c of n.children) { const f = find(c, pred); if (f) return f; } return null; }

// One page load. `session` carries sessionStorage across loads (same tab).
function load(hash, session, replies) {
  const main = node("main");
  const sw = node("button"); sw.hidden = true;
  const docHandlers = {};
  const runs = [];
  const timers = [];
  const assigned = [];
  const replaced = [];
  const location = { hash: hash || "", pathname: "/app/", search: "", assign(url) { assigned.push(url); } };
  const ctx = {
    console: { info() {}, log: console.log, error: console.error },
    Promise, Date, Uint8Array,
    setTimeout: (f, ms) => { timers.push(ms); Promise.resolve().then(f); return 0; },
    crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 37 + session.n) & 255; session.n++; return a; } },
    sessionStorage: { getItem: (k) => (k in session.store ? session.store[k] : null), setItem: (k, v) => { session.store[k] = String(v); }, removeItem: (k) => { delete session.store[k]; } },
    // 0.3.19: localStorage persists across tabs (session.local).
    localStorage: { getItem: (k) => (k in (session.local || {}) ? session.local[k] : null), setItem: (k, v) => { session.local = session.local || {}; session.local[k] = String(v); }, removeItem: (k) => { if (session.local) delete session.local[k]; } },
    history: { replaceState: (s, t, url) => { replaced.push(url); location.hash = ""; } },
    location,
    document: { getElementById: (id) => (id === "main" ? main : id === "switch-account" ? sw : null), createElement: node, addEventListener: (t, f) => { docHandlers[t] = f; } },
    fetch: (url, opts) => {
      runs.push(JSON.parse(opts.body).function);
      const r = (replies || []).shift() || { status: 200, body: { done: true, response: { result: BOOT } } };
      return Promise.resolve({ status: r.status, text: () => Promise.resolve(JSON.stringify(r.body)) });
    },
  };
  ctx.window = ctx;
  ctx.RS_CONFIG = { clientId: "id.apps.googleusercontent.com", apiDeploymentId: "AKfyc-test" };
  ctx.booted = null;
  ctx.applyBoot = (boot) => { ctx.booted = boot; main.textContent = ""; main.children = [node("app")]; };
  vm.createContext(ctx);
  ["rpc.js", "host.js"].forEach((f) => vm.runInContext(fs.readFileSync(path.join(APP, f), "utf8"), ctx, { filename: f }));
  docHandlers.DOMContentLoaded && docHandlers.DOMContentLoaded();
  ctx.RS_BOOT();
  const click = (label) => { const b = find(main, (n) => n.textContent === (label || "Choose Google account")); assert(b, "button " + label); b.handlers.click(); };
  return { ctx, main, sw, runs, timers, assigned, replaced, location, click };
}
const flush = () => new Promise((r) => setTimeout(r, 20));
const newSession = () => ({ store: {}, n: 1 });
function q(url) { return Object.fromEntries(new URL(url).searchParams); }
function reply(fields) { return "#" + Object.entries(fields).map(([k, v]) => k + "=" + encodeURIComponent(v)).join("&"); }
const ALL = SCOPES.join(" ");
// A main account with a sync (0.3.19 remembers it).
const BOOT = { build: "test", ownerEmail: "owner@example.test", ownerGid: "111", approved: true };


const { makeEnv } = require("./lib/fake-google.js");
const ok = (result) => ({ status: 200, body: { done: true, response: { result } } });
const NOSYNC = (email, gid) => ({ build: "test", ownerEmail: email, ownerGid: gid, approved: false, accounts: [{ accountId: "primary", email, role: "primary" }] });
// Sign in once (click -> reply) and return the landing page.
async function signInWith(session, boot, startClick) {
  const first = load("", session);
  (startClick || ((p) => p.click()))(first);
  const state = q(first.assigned[0]).state;
  const back = load(reply({ access_token: "tok", scope: ALL, state }), session, [ok(boot)]);
  await flush();
  return { first, back, url: first.assigned[0] };
}

(async () => {
  {
    const session = newSession();
    const { back } = await signInWith(session, BOOT);
    assert.deepEqual(back.ctx.booted, BOOT);
    assert.deepEqual(Object.keys(session.local), ["rs_main"], "one key");
    assert.deepEqual(JSON.parse(session.local.rs_main), { sub: "111", email: "owner@example.test" }, "ID and email only, never a token");
    // Next visit: Welcome back, no redirect and no call until Continue.
    const again = load("", session);
    assert(/Welcome back/.test(text(again.main)));
    assert.equal(again.assigned.length, 0, "no automatic redirect");
    assert.equal(again.runs.length, 0);
    again.click("Continue as owner@example.test");
    const url = q(again.assigned[0]);
    assert.equal(url.prompt, "none");
    assert.equal(url.login_hint, "owner@example.test", "email sent as the hint until sub is checked live");
    const opened = load(reply({ access_token: "tok2", scope: ALL, state: url.state }), session, [ok(BOOT)]);
    await flush();
    assert.deepEqual(opened.ctx.booted, BOOT);
    assert.equal(opened.sw.hidden, false);
    console.log("ok - returning main: remembered (ID + email), Welcome back, Continue signs in quietly");
  }
  {
    // Quiet sign-in fails: Welcome back again, then Google asks what it needs.
    const session = newSession();
    await signInWith(session, BOOT);
    const again = load("", session);
    again.click("Continue as owner@example.test");
    const state = q(again.assigned[0]).state;
    const failed = load(reply({ error: "login_required", state }), session);
    assert(/Welcome back/.test(text(failed.main)) && /sign in again/.test(text(failed.main)));
    assert(!/Choose the account that owns this sync/.test(text(failed.main)), "not the new-user card");
    assert(!/Work or school account/.test(text(failed.main)), "login_required has no work-account FAQ");
    failed.click("Continue as owner@example.test");
    assert.equal(q(failed.assigned[0]).prompt, undefined);
    assert.equal(q(failed.assigned[0]).login_hint, "owner@example.test");
    // A cancel lands there too, with the work/school FAQ.
    const st2 = q(failed.assigned[0]).state;
    const cancelled = load(reply({ error: "access_denied", state: st2 }), session);
    assert(/Welcome back/.test(text(cancelled.main)) && /cancelled/.test(text(cancelled.main)));
    assert(/Work or school account\?\s*See what to do/.test(text(cancelled.main)));
    const faq = find(cancelled.main, (n) => n.textContent === "See what to do");
    assert(faq && faq.href === "https://rebelsync.com/faq#work-account");
    console.log("ok - a failed quiet sign-in or a cancel lands on Welcome back");
  }
  {
    // "Use a different account" and Switch account forget the account.
    const session = newSession();
    await signInWith(session, BOOT);
    const again = load("", session);
    again.click("Use a different account");
    assert.equal(session.local.rs_main, undefined);
    assert.equal(q(again.assigned[0]).prompt, "select_account");
    const s2 = newSession();
    const { back } = await signInWith(s2, BOOT);
    assert(s2.local.rs_main);
    back.sw.handlers.click();
    assert.equal(s2.local.rs_main, undefined, "Switch account clears it");
    assert.equal(q(back.assigned[0]).prompt, "select_account");
    console.log("ok - Use a different account and Switch account clear the remembered account");
  }
  {
    // Nothing remembered and no sync here: confirm the account first.
    const session = newSession();
    const { back } = await signInWith(session, NOSYNC("new@example.test", "222"));
    assert(/Is this the account that should run RebelSync\?/.test(text(back.main)));
    assert(/new@example\.test/.test(text(back.main)));
    assert.equal(back.ctx.booted, null);
    back.click("No, choose another");
    assert.equal(q(back.assigned[0]).prompt, "select_account");
    assert.equal((session.local || {}).rs_main, undefined, "No saves nothing");
    const s2 = newSession();
    const r2 = await signInWith(s2, NOSYNC("new@example.test", "222"));
    r2.back.click("Yes");
    assert(r2.back.ctx.booted);
    assert.deepEqual(JSON.parse(s2.local.rs_main), { sub: "222", email: "new@example.test" });
    console.log("ok - no remembered account and no sync: 'Is this the account that should run RebelSync?' Yes / No");
  }
  {
    // Remembered main, but another account with no sync signed in: offer the main.
    const session = newSession();
    session.local = { rs_main: JSON.stringify({ sub: "111", email: "owner@example.test" }) };
    const first = load("", session);
    first.click("Continue as owner@example.test");
    const st = q(first.assigned[0]).state;
    const wrong = load(reply({ access_token: "tok", scope: ALL, state: st }), session, [ok(NOSYNC("other@example.test", "222"))]);
    await flush();
    assert(/Your sync runs in owner@example\.test/.test(text(wrong.main)));
    assert(/other@example\.test has no RebelSync sync/.test(text(wrong.main)));
    assert.equal(wrong.ctx.booted, null);
    wrong.click("Switch to owner@example.test");
    assert.equal(q(wrong.assigned[0]).prompt, "none");
    assert.equal(q(wrong.assigned[0]).login_hint, "owner@example.test");
    console.log("ok - remembered main + a different account with no sync: offer to switch to the main");
  }
  {
    // ... or set up here instead: this account is remembered from now on.
    const session = newSession();
    session.local = { rs_main: JSON.stringify({ sub: "111", email: "owner@example.test" }) };
    const first = load("", session);
    first.click("Continue as owner@example.test");
    const p = load(reply({ access_token: "tok", scope: ALL, state: q(first.assigned[0]).state }), session, [ok(NOSYNC("other@example.test", "222"))]);
    await flush();
    p.click("Set up RebelSync in other@example.test");
    assert(p.ctx.booted);
    assert.equal(JSON.parse(session.local.rs_main).sub, "222");
    // Another main with its own sync replaces the remembered one.
    const s2 = newSession();
    s2.local = { rs_main: JSON.stringify({ sub: "111", email: "owner@example.test" }) };
    const r = await signInWith(s2, Object.assign({}, BOOT, { ownerEmail: "second@example.test", ownerGid: "333" }), (pg) => pg.click("Continue as owner@example.test"));
    assert(r.back.ctx.booted);
    assert.deepEqual(JSON.parse(s2.local.rs_main), { sub: "333", email: "second@example.test" });
    // The remembered main with no sync any more (data deleted): opens as is.
    const s3 = newSession();
    s3.local = { rs_main: JSON.stringify({ sub: "111", email: "owner@example.test" }) };
    const r3 = await signInWith(s3, NOSYNC("owner@example.test", "111"), (pg) => pg.click("Continue as owner@example.test"));
    assert(r3.back.ctx.booted);
    // An older API build without ownerGid: opens as before, nothing remembered.
    const s4 = newSession();
    const r4 = await signInWith(s4, { build: "old", ownerEmail: "owner@example.test", approved: true });
    assert(r4.back.ctx.booted);
    assert.equal((s4.local || {}).rs_main, undefined);
    console.log("ok - set up here, another main, deleted data, and an older API build");
  }
  {
    // Expiry mid-session for a remembered main sends the ID's email as the hint.
    const session = newSession();
    const first = load("", session); first.click();
    const st = q(first.assigned[0]).state;
    const p = load(reply({ access_token: "tok", scope: ALL, state: st }), session, [ok(BOOT), { status: 401, body: { error: { message: "expired" } } }]);
    await flush();
    await p.ctx.RS_RPC("apiStatus").catch(() => {});
    const silent = q(p.assigned[0]);
    assert.equal(silent.prompt, "none");
    assert.equal(silent.login_hint, "owner@example.test");
    assert.equal(JSON.parse(session.store.rs_oauth_pending).hint.sub, "111");
    console.log("ok - expiry carries the account to welcome back");
  }
  {
    // Server: bootstrap gives the main account's Google account ID.
    const env = makeEnv(path.join(__dirname, "..", "src"));
    const boot = env.c.apiBootstrap();
    assert.equal(boot.ownerGid, "sub-primary");
    console.log("ok - bootstrap returns ownerGid");
  }
  {
    const privacy = fs.readFileSync(path.join(__dirname, "../../site/public/privacy.html"), "utf8");
    assert(/main account's Google account ID and email address, so the page can welcome you back\. Switch account clears/.test(privacy));
    assert(!/loads Google's sign-in tool/.test(privacy), "the page loads no Google script");
    assert(/email address and Google account ID tell your accounts apart/.test(privacy));
    console.log("ok - privacy policy describes the browser storage");
  }
  console.log("returning-0.3.19: ok");
})().catch((e) => { console.error(e); process.exit(1); });
