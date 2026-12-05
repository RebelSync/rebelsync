// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Local UI preview only. The product runs in Apps Script.

var http = require("http");
var fs = require("fs");
var path = require("path");

var port = Number(process.env.PORT || 47653);
var html = fs.readFileSync(path.join(__dirname, "../src/Ui.html"), "utf8");
var mock = fs.readFileSync(path.join(__dirname, "mock.js"), "utf8");
var page = html.replace('<script id="rs-preview-slot"></script>', "<script>\n" + mock + "\n</script>");

var server = http.createServer(function (req, res) {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(page);
});

server.listen(port, "0.0.0.0", function () {
  console.log("RebelSync UI preview at http://127.0.0.1:" + port);
});
