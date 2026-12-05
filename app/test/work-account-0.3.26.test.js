// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.26: access_denied sign-in errors include a work/school FAQ link.
var assert = require("assert");
var crypto = require("crypto");
var fs = require("fs");
var path = require("path");

var FAQ = "https://rebelsync.com/faq#work-account";
var root = path.join(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

function scriptBody(html) {
  var m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert(m, "inline script");
  return m[1];
}

function cspHash(script) {
  return "sha256-" + crypto.createHash("sha256").update(script, "utf8").digest("base64");
}

var web = read("src/Web.js");
assert.match(web, /params\.error/);
assert.match(web, /access_denied/);
assert(web.indexOf('href=\\"https://rebelsync.com/faq#work-account\\"') >= 0 || web.indexOf('href="https://rebelsync.com/faq#work-account"') >= 0 || web.indexOf("faq#work-account") >= 0);
assert.match(web, /Work or school account\?/);
assert.match(web, /See what to do/);
// Non-access_denied receiver errors keep the original sentence and omit the FAQ line.
assert.match(web, /String\(params\.error\) === "access_denied"/);

var host = read("web/app/host.js");
assert.match(host, /Google sign-in was cancelled/);
assert.match(host, /workAccountHelp/);
assert(host.indexOf(FAQ) >= 0);
assert.match(host, /Work or school account\?/);

var tmpl = read("web/oauth-relay.html");
assert.match(tmpl, /Google did not grant access\. You can close this tab\./);
assert(tmpl.indexOf(FAQ) >= 0);
assert.match(tmpl, /Work or school account\?/);
assert.match(tmpl, /PUT_ANONYMOUS_DEPLOYMENT_ID/);
assert(!/AKfycbyoKdhGWi0VEr8_jgcYe0XTZCJUPj3R7qDLSJR6ZQuOuHEPar_XnPunEs8Yilqb8Aru8A/.test(tmpl));

var siteRelay = path.join(root, "../site/public/oauth-relay.html");
if (fs.existsSync(siteRelay)) {
  var site = fs.readFileSync(siteRelay, "utf8");
  var hash = cspHash(scriptBody(site));
  assert(site.indexOf("script-src '" + hash + "'") >= 0, "site relay meta CSP matches script");
  var firebase = JSON.parse(fs.readFileSync(path.join(root, "../site/firebase.json"), "utf8"));
  var relayHeaders = firebase.hosting.headers.filter(function (h) { return h.source === "/oauth-relay.html"; });
  assert.equal(relayHeaders.length, 1);
  var csp = relayHeaders[0].headers.filter(function (h) { return h.key === "Content-Security-Policy"; })[0].value;
  assert(csp.indexOf("script-src '" + hash + "'") >= 0, "firebase CSP matches site relay script");
  assert(site.indexOf(FAQ) >= 0);
  assert.match(site, /Work or school account\?/);
}

var tmplHash = cspHash(scriptBody(tmpl));
assert(tmpl.indexOf("script-src '" + tmplHash + "'") >= 0, "template relay meta CSP matches script");

var cfg = read("src/Config.js");
assert.match(cfg, /var RS_BUILD = "0\.3\.27";/);

console.log("ok - 0.3.26 work-account FAQ copy and relay CSP hashes");
