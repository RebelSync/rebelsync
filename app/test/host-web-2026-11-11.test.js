// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 2026-11-11 (web only): main sign-in on rebelsync.com/app is a full-page
// OAuth token redirect (no pop-up). Fake location, sessionStorage and history.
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

(async () => {
  {
    // Round trip: click -> Google -> back with #access_token -> app.
    const session = newSession();
    const p = load("", session);
    assert(/Choose the account that owns this sync/.test(text(p.main)));
    assert.equal(p.runs.length, 0, "no call before sign-in");
    p.click();
    assert.equal(p.assigned.length, 1, "went to Google");
    const url = p.assigned[0];
    assert(url.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"));
    const params = q(url);
    assert.equal(params.client_id, "id.apps.googleusercontent.com");
    assert.equal(params.redirect_uri, "https://rebelsync.com/app/");
    assert.equal(params.response_type, "token");
    assert.equal(params.scope, ALL);
    assert.equal(params.include_granted_scopes, "true");
    assert.equal(params.prompt, "select_account");
    assert(/^[0-9a-f]{32}$/.test(params.state));
    assert.deepEqual(Object.keys(session.store), ["rs_oauth_pending"], "only the state is stored");
    const back = load(reply({ access_token: "tok", token_type: "Bearer", expires_in: "3599", scope: ALL, state: params.state }), session);
    assert.deepEqual(back.replaced, ["/app/"], "the reply is removed from the address bar");
    assert.equal(back.location.hash, "");
    assert.deepEqual(session.store, {}, "the state is used once and removed; no token stored");
    await flush();
    assert.deepEqual(back.runs, ["apiBootstrap"]);
    assert.deepEqual(back.ctx.booted, BOOT, "the app opened");
    assert.equal(back.sw.hidden, false);
    assert.deepEqual(back.timers, [], "no waits");
    console.log("ok - redirect round trip: one pass lands in the app, hash stripped, nothing but the state stored");
  }
  {
    // State mismatch (or no pending sign-in) is rejected.
    const session = newSession();
    load("", session).click();
    const p = load(reply({ access_token: "tok", scope: ALL, state: "not-ours" }), session);
    await flush();
    assert.equal(p.runs.length, 0, "token not used");
    assert(/did not come from this page/.test(text(p.main)));
    assert.deepEqual(p.replaced, ["/app/"]);
    const p2 = load(reply({ access_token: "tok", scope: ALL, state: "x" }), newSession());
    await flush();
    assert.equal(p2.runs.length, 0);
    assert(/did not come from this page/.test(text(p2.main)));
    console.log("ok - a reply with the wrong or no state is rejected");
  }
  {
    // access_denied: cancel message plus work/school FAQ link.
    const session = newSession();
    const first = load("", session); first.click();
    const state = q(first.assigned[0]).state;
    const p = load(reply({ error: "access_denied", state }), session);
    assert(/Google sign-in was cancelled/.test(text(p.main)));
    assert(/Work or school account\?\s*See what to do/.test(text(p.main)));
    const faq = find(p.main, (n) => n.textContent === "See what to do");
    assert(faq, "FAQ link present");
    assert.equal(faq.href, "https://rebelsync.com/faq#work-account");
    assert.equal(faq.target, "_blank");
    assert.equal(p.runs.length, 0);
    assert.equal(p.location.hash, "");
    console.log("ok - access_denied: cancel message and work-account FAQ");
  }
  {
    // A generic sign-in error does not add the work-account FAQ.
    const session = newSession();
    const first = load("", session); first.click();
    const state = q(first.assigned[0]).state;
    const p = load(reply({ error: "server_error", state }), session);
    assert(/Google sign-in did not finish/.test(text(p.main)));
    assert(!/Work or school account/.test(text(p.main)));
    assert(!find(p.main, (n) => n.textContent === "See what to do"));
    console.log("ok - generic sign-in error has no work-account FAQ");
  }
  {
    // Boxes left unticked: tick-every-box message and a button that goes to Google again.
    const session = newSession();
    const first = load("", session); first.click();
    const state = q(first.assigned[0]).state;
    const p = load(reply({ access_token: "tok", scope: SCOPES.slice(0, 3).join(" "), state }), session);
    await flush();
    assert.equal(p.runs.length, 0);
    assert(/tick every box/.test(text(p.main)));
    p.click();
    assert.equal(p.assigned.length, 1, "the button redirects again");
    console.log("ok - missing permissions: tick-every-box message, button redirects again");
  }
  {
    // Google may say "email" for userinfo.email; extra scopes are fine.
    const session = newSession();
    const first = load("", session); first.click();
    const state = q(first.assigned[0]).state;
    const granted = SCOPES.filter((s) => !/userinfo\.email/.test(s)).concat(["email", "openid"]).join(" ");
    const p = load(reply({ access_token: "tok", scope: granted, state }), session);
    await flush();
    assert.deepEqual(p.runs, ["apiBootstrap"]);
    console.log("ok - 'email' alias and extra scopes accepted");
  }
  {
    // A refused brand-new token is tried again, then the app opens.
    const session = newSession();
    const first = load("", session); first.click();
    const state = q(first.assigned[0]).state;
    const p = load(reply({ access_token: "tok", scope: ALL, state }), session, [{ status: 401, body: { error: { message: "x" } } }]);
    await flush();
    assert.deepEqual(p.runs, ["apiBootstrap", "apiBootstrap"]);
    assert.deepEqual(p.timers, [700]);
    assert(p.ctx.booted);
    assert.equal(p.assigned.length, 0, "no refresh redirect before the app opened");
    console.log("ok - refused first token: retried, then the app opens");
  }
  {
    // Token expiry during a session: prompt=none for the same account; Google
    // needing the user falls back to the normal chooser.
    const session = newSession();
    const first = load("", session); first.click();
    const state = q(first.assigned[0]).state;
    const p = load(reply({ access_token: "tok", scope: ALL, state }), session, [{ status: 200, body: { done: true, response: { result: BOOT } } }, { status: 401, body: { error: { message: "expired" } } }]);
    await flush();
    await p.ctx.RS_RPC("apiStatus").catch(() => {});
    assert.equal(p.assigned.length, 1);
    const silent = q(p.assigned[0]);
    assert.equal(silent.prompt, "none");
    assert.equal(silent.login_hint, "owner@example.test");
    // 0.3.19: Google needing the user lands on Welcome back, not a redirect.
    const back = load(reply({ error: "interaction_required", state: silent.state }), session);
    assert.equal(back.assigned.length, 0, "no automatic redirect");
    assert(/Welcome back/.test(text(back.main)) && /Google needs you to sign in again/.test(text(back.main)));
    back.click("Continue as owner@example.test");
    assert.equal(q(back.assigned[0]).prompt, undefined, "Google asks only what it needs");
    assert.equal(q(back.assigned[0]).login_hint, "owner@example.test");
    const again = load(reply({ access_token: "tok2", scope: ALL, state: silent.state }), session);
    await flush();
    assert.equal(again.runs.length, 0, "a reused state is rejected");
    console.log("ok - expiry: silent prompt=none for the owner, then Welcome back if Google needs the user");
  }
  {
    // A lasting failure is shown on the card itself, with the button.
    const session = newSession();
    const first = load("", session); first.click();
    const state = q(first.assigned[0]).state;
    const fail = { status: 401, body: { error: { message: "x" } } };
    const p = load(reply({ access_token: "tok", scope: ALL, state }), session, [fail, fail, fail, fail, fail]);
    await flush();
    assert.equal(p.runs.length, 5);
    assert.equal(p.ctx.booted, null);
    assert(/Choose the Google account that owns this sync again/.test(text(p.main)));
    assert(find(p.main, (n) => n.textContent === "Choose Google account"), "no remembered account: the new-user card");
    console.log("ok - lasting failure: message on the sign-in card");
  }
  {
    // Script errors are shown once, not retried.
    const session = newSession();
    const first = load("", session); first.click();
    const state = q(first.assigned[0]).state;
    const p = load(reply({ access_token: "tok", scope: ALL, state }), session, [{ status: 200, body: { done: true, error: { code: 3, details: [{ errorMessage: "Reconnect a@example.test." }] } } }]);
    await flush();
    assert.equal(p.runs.length, 1);
    assert(/Reconnect a@example.test/.test(text(p.main)));
    console.log("ok - script errors are shown once, not retried");
  }
  {
    // The pop-up code is gone.
    const src = fs.readFileSync(path.join(APP, "host.js"), "utf8");
    assert(!/initTokenClient|popup_closed|error_callback/.test(src));
    const index = fs.readFileSync(path.join(APP, "index.html"), "utf8");
    assert(!/gsi\/client/.test(index));
    console.log("ok - no Google pop-up library or pop-up handling left");
  }
  // Site buttons open the hosted app, not the Apps Script /exec page.
  const site = path.join(__dirname, "../../site/public");
  if (fs.existsSync(site)) {
    fs.readdirSync(site).filter((f) => /\.html$/.test(f) && f !== "oauth-relay.html").forEach((f) => {
      const html = fs.readFileSync(path.join(site, f), "utf8");
      assert(!/script\.google\.com\/macros\/s\/[^"]+\/exec/.test(html), f + " links to /exec");
    });
    assert(/href="\/app\/">Open RebelSync/.test(fs.readFileSync(path.join(site, "index.html"), "utf8")));
    console.log("ok - site buttons open /app/");
  }
  console.log("host-web-2026-11-11: ok");
})().catch((e) => { console.error(e); process.exit(1); });
