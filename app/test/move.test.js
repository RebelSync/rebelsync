// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Main-account move. No Google calls.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");
const context = vm.createContext({ console: console, JSON: JSON, Object: Object, Array: Array, String: String, Date: Date, Math: Math });
["Config.js", "Normalize.js", "Plan.js", "Move.js"].forEach(function (file) {
  vm.runInContext(fs.readFileSync(__dirname + "/../src/" + file, "utf8"), context, { filename: file });
});

const accounts = [
  { accountId: "primary", email: "owner@example.com", role: "primary", status: "ok" },
  { accountId: "a_new", email: "next@example.com", role: "secondary", status: "ok" },
  { accountId: "a_other", email: "other@example.com", role: "secondary", status: "ok" },
];
assert.equal(context.rsPlanMoveMain_(accounts, "primary").ok, false);
assert.equal(context.rsPlanMoveMain_(accounts, "missing").ok, false);
const reconnect = accounts.map(function (account) {
  return account.accountId === "a_new" ? Object.assign({}, account, { status: "reconnect" }) : account;
});
// 0.3.13e: nothing is handed over, so the new main need not be connected here.
const moved = context.rsPlanMoveMain_(reconnect, "a_new");
assert.equal(moved.ok, true);
assert.equal(moved.targetEmail, "next@example.com");
assert.equal(typeof context.rsApplyMove_, "undefined", "no contact state is packed for a move");
assert.equal(typeof context.rsCachePutJson_, "undefined", "a move never depends on the cache");
assert.equal(typeof context.rsClaimMove_, "undefined", "nothing to claim: no shared store");

const html = fs.readFileSync(__dirname + "/../src/Ui.html", "utf8");
const relay = fs.readFileSync(__dirname + "/../web/oauth-relay.html", "utf8");
assert.equal(relay.indexOf('postMessage({ type: "rebelsync-oauth"'), -1);
assert.ok(relay.indexOf("https://rebelsync.com") > 0);
assert.ok(html.indexOf('event.origin !== "https://rebelsync.com"') > 0);
assert.ok(html.indexOf("Change main account") > 0);
assert.equal(html.indexOf("watch(state.boot);\n          armStatusRefresh"), -1);

console.log("ok");
