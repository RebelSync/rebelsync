// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Rewrite ?v= on local script tags from each file's sha256. Run before tests
// and before copying web/app into the site, so a long-cached file cannot keep
// an old hash.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function stampDir(dir) {
  const indexPath = path.join(dir, "index.html");
  if (!fs.existsSync(indexPath)) return;
  let html = fs.readFileSync(indexPath, "utf8");
  html = html.replace(/src="([^"]+\.js)(?:\?v=[0-9a-fA-F]*)?"/g, function (_, src) {
    const file = path.join(dir, src.split("?")[0]);
    if (!fs.existsSync(file)) return 'src="' + src + '"';
    const hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 10);
    return 'src="' + src.split("?")[0] + "?v=" + hash + '"';
  });
  fs.writeFileSync(indexPath, html);
}

const appDir = path.join(__dirname, "../web/app");
const uiHtml = fs.readFileSync(path.join(__dirname, "../src/Ui.html"), "utf8");
const scripts = uiHtml.match(/<script[^>]*>([\s\S]*?)<\/script>/g) || [];
const last = scripts.length ? scripts[scripts.length - 1].replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "").trim() + "\n" : "";
if (last.trim()) fs.writeFileSync(path.join(appDir, "ui.js"), last);
// The hosted page carries the same styles as the Apps Script page.
const uiStyle = uiHtml.match(/<style>[\s\S]*?<\/style>/);
const appIndex = path.join(appDir, "index.html");
if (uiStyle && fs.existsSync(appIndex)) {
  const page = fs.readFileSync(appIndex, "utf8");
  fs.writeFileSync(appIndex, page.replace(/<style>[\s\S]*?<\/style>/, function () { return uiStyle[0]; }));
}
stampDir(appDir);
const siteDir = path.join(__dirname, "../../site/public/app");
if (fs.existsSync(siteDir)) {
  ["config.js", "rpc.js", "host.js", "ui.js", "index.html"].forEach(function (name) {
    const from = path.join(appDir, name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(siteDir, name));
  });
  stampDir(siteDir);
}

module.exports = { stampDir };
