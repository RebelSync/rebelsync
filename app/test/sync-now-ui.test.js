// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE).
// 0.3.10: Sync now looks like a primary button and shows Starting sync… before
// the first server round-trip. No Google calls.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

const html = fs.readFileSync(__dirname + "/../src/Ui.html", "utf8");

assert.match(html, /function startSync\(reason\)/);
assert.doesNotMatch(html, /startSync\("automatic"\)/);
assert.match(html, /headline = "Starting sync…"/);
assert.match(html, /nowLabel = syncingNow \? "Syncing…" :/);
assert.match(html, /"primary" \+ \(syncingNow \? " syncing" : ""\)/);
assert.doesNotMatch(html, /"Sync now", "ghost"/);
assert.match(html, /\.primary\.syncing::before/);
assert.match(html, /first progress poll right away/);
const watchSrc = html.slice(html.indexOf("function watch(boot)"), html.indexOf("function appendMovePanel"));
assert.match(watchSrc, /\/\/ 0\.3\.10: first progress poll right away[\s\S]*tick\(\);\s*\n\s*\}/);
assert.equal((watchSrc.match(/pollTimer = setTimeout\(tick, 2000\);/g) || []).length, 1);

function node(tag, text) {
  return {
    tag: tag,
    textContent: text,
    className: "",
    children: [],
    attrs: {},
    disabled: false,
    title: "",
    appendChild(n) { this.children.push(n); return n; },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(k, fn) { this[k] = fn; },
  };
}

(async function () {
  const helpers = vm.createContext({
    state: { busy: false },
    el: node,
    render: () => { helpers.renders = (helpers.renders || 0) + 1; },
    clearError: () => { helpers.cleared = true; },
    retireProgressNotice: () => { helpers.retired = true; },
    applyBoot: (next) => { helpers.booted = next; },
    continueRun: (next, left) => { helpers.continued = [next, left]; },
    showError: (err) => { helpers.error = err; },
    calls: [],
  });
  helpers.call = function (name, a) {
    helpers.calls.push([name, a]);
    return new Promise(function (resolve, reject) {
      helpers.resolve = resolve;
      helpers.reject = reject;
    });
  };

  const start = html.slice(html.indexOf("      function startSync("), html.indexOf("      function applyBoot("));
  vm.runInContext(start, helpers);

  assert.equal(helpers.startSync(), true);
  assert.equal(helpers.state.syncStarting, true);
  assert.equal(helpers.state.busy, true);
  assert.equal(helpers.renders, 1);
  assert.equal(helpers.cleared, true);
  assert.equal(helpers.retired, true);
  assert.deepEqual(helpers.calls[0], ["apiSyncNow", undefined]);
  assert.equal(helpers.startSync(), false);
  assert.equal(helpers.calls.length, 1);

  helpers.resolve({ more: true, progress: { status: "running", message: "Reading contacts…" } });
  await new Promise((r) => setImmediate(r));
  assert.equal(helpers.state.syncStarting, false);
  assert.equal(helpers.state.busy, false);
  assert(helpers.booted);
  assert.deepEqual(helpers.continued[1], 40);

  helpers.state.busy = false;
  helpers.state.syncStarting = false;
  helpers.continued = null;
  helpers.booted = null;
  helpers.calls = [];
  assert.equal(helpers.startSync("automatic"), true);
  assert.deepEqual(helpers.calls[0], ["apiSyncNow", "automatic"]);
  helpers.resolve({ busy: true, message: "Sync is already running." });
  await new Promise((r) => setImmediate(r));
  assert.equal(helpers.state.syncStarting, false);
  assert(helpers.booted && helpers.booted.busy);
  assert.equal(helpers.continued, null);

  helpers.state.busy = false;
  helpers.state.syncStarting = false;
  helpers.renders = 0;
  helpers.error = null;
  helpers.calls = [];
  assert.equal(helpers.startSync(), true);
  helpers.reject(new Error("The request failed."));
  await new Promise((r) => setImmediate(r));
  assert.equal(helpers.state.syncStarting, false);
  assert.equal(helpers.state.busy, false);
  assert.equal(helpers.state.suppressProgress, false);
  assert(helpers.renders >= 1);
  assert.match(String(helpers.error && helpers.error.message), /failed/);

  // Sync now control on an approved page is primary, not ghost.
  const uiSrc = html.slice(html.indexOf("      function renderSync("), html.indexOf("\n      function electionFields("));
  assert.match(uiSrc, /el\("button", nowLabel, "primary"/);

  console.log("ok");
})().catch(function (err) {
  console.error(err);
  process.exit(1);
});
