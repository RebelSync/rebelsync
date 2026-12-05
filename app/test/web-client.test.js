// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE).
var fs = require("fs");
var path = require("path");
var assert = require("assert");

var rpc = require("../web/app/rpc.js");
var manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../src/appsscript.json"), "utf8"));
var html = fs.readFileSync(path.join(__dirname, "../src/Ui.html"), "utf8");
var ui = fs.readFileSync(path.join(__dirname, "../web/app/ui.js"), "utf8");
var index = fs.readFileSync(path.join(__dirname, "../web/app/index.html"), "utf8");
var relay = fs.readFileSync(path.join(__dirname, "../web/oauth-relay.html"), "utf8");

assert.deepEqual(rpc.scopes, manifest.oauthScopes);
assert.equal(manifest.executionApi.access, "ANYONE");
assert.equal(manifest.webapp.executeAs, "USER_ACCESSING");
assert.equal(manifest.webapp.access, "ANYONE");
assert.deepEqual(rpc.request("apiBootstrap", []), { function: "apiBootstrap", parameters: [], devMode: false });
assert.deepEqual(rpc.request("apiSyncNow", ["a", 2]).parameters, ["a", 2]);

var ok = rpc.parse(200, { done: true, response: { result: { build: "0.3.0" } } });
assert.equal(ok.ok, true);
assert.equal(ok.result.build, "0.3.0");

var timeout = rpc.parse(200, { done: true, error: { code: 10, message: "The script timed out.", details: [{ errorMessage: "Exceeded maximum execution time" }] } });
assert.equal(timeout.timeout, true);
assert.match(timeout.message, /Keep this page open/);

var thrown = rpc.parse(200, { done: true, error: { code: 3, message: "ScriptError", details: [{ errorMessage: "Reconnect a@example.test." }] } });
assert.equal(thrown.ok, false);
assert.equal(thrown.message, "Reconnect a@example.test.");

var outage = rpc.parse(503, { error: { message: "backend" } });
assert.equal(outage.outage, true);
assert.match(outage.message, /did not answer/);

var disabled = rpc.parse(403, { error: { message: "User has not enabled the Apps Script API." } });
assert.equal(disabled.apiDisabled, true);
assert.match(disabled.message, /script.google.com\/home\/usersettings/);

var mismatch = rpc.parse(403, { error: { message: "The caller does not have permission" } });
assert.match(mismatch.message, /same Google Cloud project/);

var scripts = html.match(/<script[^>]*>([\s\S]*?)<\/script>/g).map(function (block) {
  return block.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
});
assert.equal(ui.trim(), scripts[scripts.length - 1].trim());
assert.doesNotMatch(index, /accounts\.google\.com\/gsi\/client/); // 2026-11-11: redirect sign-in, no Google pop-up library
assert.match(index, /src="rpc\.js\?v=[0-9a-f]{10}"/);
assert.match(index, /src="ui\.js\?v=[0-9a-f]{10}"/);
var crypto = require("crypto");
index.replace(/src="([^"]+\.js)\?v=([0-9a-f]{10})"/g, function (_, src, version) {
  var file = path.join(__dirname, "../web/app", src);
  var hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 10);
  assert.equal(version, hash, src);
  return "";
});
var siteIndex = path.join(__dirname, "../../site/public/app/index.html");
if (fs.existsSync(siteIndex)) {
  var siteHtml = fs.readFileSync(siteIndex, "utf8");
  siteHtml.replace(/src="([^"]+\.js)\?v=([0-9a-f]{10})"/g, function (_, src, version) {
    var file = path.join(__dirname, "../../site/public/app", src);
    var hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 10);
    assert.equal(version, hash, "site " + src);
    return "";
  });
  var hosting = JSON.parse(fs.readFileSync(path.join(__dirname, "../../site/firebase.json"), "utf8"));
  var headers = JSON.stringify(hosting.hosting.headers);
  assert.match(headers, /max-age=31536000, immutable/);
  assert.match(headers, /no-cache/);
}
assert.doesNotMatch(index, /script\.google\.com\/macros/);
assert.doesNotMatch(relay, /\/app\//);
assert.match(index, /--copper:\s*#0b57d0/);

console.log("ok");
