// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 2026-11-11: a finished Add account / Reconnect updates the Accounts list in
// place (no reload), from either the poll or the relay message. No Google calls.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");
const html = fs.readFileSync(__dirname + "/../src/Ui.html", "utf8");
const src = html.slice(html.indexOf("      function startConnect("), html.indexOf('      document.addEventListener("visibilitychange"'));
assert(src.indexOf("function finishConnect") > 0 && src.indexOf('addEventListener("message"') > 0);

function page(replies) {
  const ctx = {
    state: { busy: false, connectState: "", boot: { accounts: [
      { accountId: "primary", email: "main@example.test", role: "primary", status: "ok", baselined: true },
      { accountId: "a_r", email: "other@example.test", role: "secondary", status: "reconnect", baselined: true },
    ] } },
    calls: [], timers: [], errors: [], renders: 0, booted: null, listeners: {},
    popup: { closed: false, close() { this.closed = true; }, location: "" },
  };
  ctx.window = { open: () => ctx.popup, addEventListener: (t, f) => { ctx.listeners[t] = f; } };
  ctx.clearError = () => {};
  ctx.showError = (e) => ctx.errors.push(e && e.message);
  ctx.render = () => { ctx.renders++; };
  ctx.applyBoot = (b) => { ctx.booted = b; ctx.state.boot = b; };
  ctx.setTimeout = (f, ms) => { ctx.timers.push({ f, ms }); return ctx.timers.length; };
  ctx.call = (name, a, b) => {
    ctx.calls.push(name);
    const r = replies[name] ? replies[name].shift() : undefined;
    if (r instanceof Error) return Promise.reject(r);
    return Promise.resolve(typeof r === "function" ? r(a, b) : r);
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  ctx.runTimers = async () => { const t = ctx.timers.splice(0); for (const x of t) x.f(); await flush(); };
  return ctx;
}
const flush = () => new Promise((r) => setImmediate(r));
const S = "s".repeat(30);
const done = { pending: false, via: "opener", account: { accountId: "a_r", email: "other@example.test", role: "secondary", status: "ok", baselined: false } };
const bootOk = { accounts: [{ accountId: "primary", status: "ok", role: "primary" }, { accountId: "a_r", email: "other@example.test", status: "ok", role: "secondary", baselined: true }] };
const bootStale = { accounts: [{ accountId: "primary", status: "ok", role: "primary" }, { accountId: "a_r", email: "other@example.test", status: "reconnect", role: "secondary", baselined: true }] };
const status = (p, id) => p.state.boot.accounts.filter((a) => a.accountId === id)[0].status;

(async () => {
  {
    // Reconnect finished by the relay message; the poll is still pending.
    const p = page({ apiStartConnect: [{ state: S, authUrl: "https://accounts.google.com/x" }], apiPollConnect: [{ pending: true }, done], apiFinishConnect: [done], apiBootstrap: [bootOk] });
    vm.runInContext('startConnect("other@example.test")', p);
    await flush();
    assert.equal(p.state.connectState, S);
    p.listeners.message({ origin: "https://rebelsync.com", data: { type: "rebelsync-oauth", code: "c".repeat(20), state: S } });
    await flush();
    assert.equal(status(p, "a_r"), "ok", "shown as connected at once");
    assert(p.renders >= 1);
    assert.equal(p.popup.closed, true);
    await flush();
    assert.deepEqual(p.booted, bootOk, "then the full status from the server");
    await p.runTimers(); // the pending poll's next tick: nothing more to do
    assert.equal(p.calls.filter((c) => c === "apiBootstrap").length, 1, "refreshed once");
    assert.equal(p.errors.length, 0);
    console.log("ok - reconnect via relay message: Accounts list updates in place");
  }
  {
    // No message (Google cut the window off): the poll finishes it, even after the window closed.
    const p = page({ apiStartConnect: [{ state: S, authUrl: "u" }], apiPollConnect: [{ pending: true }, { pending: true }, done], apiBootstrap: [bootOk] });
    vm.runInContext('startConnect("")', p);
    await flush();
    p.popup.closed = true;
    await p.runTimers();
    await p.runTimers();
    assert.equal(status(p, "a_r"), "ok");
    await flush();
    assert.deepEqual(p.booted, bootOk);
    console.log("ok - add/reconnect via poll: updates in place after the window closed");
  }
  {
    // A read right after the write still says reconnect: read again, keep showing connected meanwhile.
    const p = page({ apiStartConnect: [{ state: S, authUrl: "u" }], apiPollConnect: [done], apiBootstrap: [bootStale, bootOk] });
    vm.runInContext('startConnect("")', p);
    await flush(); await flush();
    assert.equal(status(p, "a_r"), "ok");
    assert.equal(p.booted, null, "stale status not applied");
    assert.equal(p.timers[p.timers.length - 1].ms, 1500);
    await p.runTimers();
    assert.deepEqual(p.booted, bootOk);
    console.log("ok - stale status after the write is read again, not shown");
  }
  {
    // A failed poll is tried again instead of ending the wait.
    const p = page({ apiStartConnect: [{ state: S, authUrl: "u" }], apiPollConnect: [new Error("Lock timeout"), done], apiBootstrap: [bootOk] });
    vm.runInContext('startConnect("")', p);
    await flush(); await flush();
    assert.equal(p.errors.length, 0, "no error shown for one failed poll");
    await p.runTimers();
    await flush();
    assert.equal(status(p, "a_r"), "ok");
    console.log("ok - a failed poll is retried");
  }
  {
    // A new account (Add Google account) is added to the list in place.
    const fresh = { pending: false, account: { accountId: "a_new", email: "new@example.test", role: "secondary", status: "ok", baselined: false } };
    const p = page({ apiStartConnect: [{ state: S, authUrl: "u" }], apiPollConnect: [fresh], apiBootstrap: [{ accounts: [{ accountId: "primary", status: "ok" }, { accountId: "a_r", status: "reconnect" }, { accountId: "a_new", status: "ok" }] }] });
    vm.runInContext('startConnect("")', p);
    await flush(); await flush();
    assert.equal(p.state.boot.accounts.length, 3);
    assert.equal(status(p, "a_new"), "ok");
    console.log("ok - add account: new row appears in place");
  }
  {
    // An error result is shown and ends the wait.
    const p = page({ apiStartConnect: [{ state: S, authUrl: "u" }], apiPollConnect: [{ pending: false, error: "That is already the account you are signed in with. Choose a different account." }] });
    vm.runInContext('startConnect("")', p);
    await flush(); await flush();
    assert.equal(p.errors.length, 1);
    assert.equal(p.state.connectState, "");
    assert.equal(status(p, "a_r"), "reconnect");
    console.log("ok - connect errors are shown, list unchanged");
  }
  assert(html.indexOf("For the main account, reopen RebelSync and sign in again with that account.") > 0);
  assert(html.indexOf("For the main account, sign out of Google and reopen RebelSync.") < 0);
  console.log("connect-web-2026-11-11: ok");
})().catch((e) => { console.error(e); process.exit(1); });
