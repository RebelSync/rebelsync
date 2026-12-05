// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.13g: every app page links to the privacy policy and terms from its static footer.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const pages = ["../src/Ui.html", "../web/app/index.html", "../../site/public/app/index.html"]
  .map(function (p) { return path.join(__dirname, p); })
  .filter(function (p) { return fs.existsSync(p); });
assert(pages.length >= 2, "expected Ui.html and web/app/index.html");
pages.forEach(function (p) {
  const html = fs.readFileSync(p, "utf8");
  const footer = (html.match(/<footer>[\s\S]*?<\/footer>/) || [""])[0];
  assert(footer, p + ": footer missing");
  // Static markup outside #main, so it shows on signed-out and signed-in screens alike.
  assert(html.indexOf("</main>") < html.indexOf("<footer>"), p + ": footer must sit outside #main");
  assert(/<footer>(?![\s\S]*hidden[^>]*>[^<]*Privacy)/.test(footer), p + ": privacy link must not be hidden");
  ["privacy", "terms"].forEach(function (name) {
    const re = new RegExp('<a href="https://rebelsync\\.com/' + name + '" target="_blank" rel="noopener">');
    assert(re.test(footer), p + ": footer link to /" + name);
  });
  assert(/id="footer-tip" hidden/.test(footer), p + ": tip stays hidden until a first sync");
});
console.log("footer-0.3.13g: ok (" + pages.length + " pages)");
