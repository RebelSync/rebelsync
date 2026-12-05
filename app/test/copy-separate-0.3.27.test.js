// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.27: a card whose name alone matches more than one contact in another
// account is copied as its own contact instead of being held as not linked.
var assert = require("assert");
var fs = require("fs");
var path = require("path");
var vm = require("vm");

var root = path.join(__dirname, "..");
var c = vm.createContext({ console: console, JSON: JSON, Date: Date, Math: Math, Object: Object, Array: Array, String: String, Number: Number, RegExp: RegExp, Error: Error, parseInt: parseInt });
["Config.js", "Normalize.js", "Match.js", "Merge.js", "Plan.js"].forEach(function (file) {
  vm.runInContext(fs.readFileSync(path.join(root, "src", file), "utf8"), c, { filename: file });
});

function card(id, given, family, emails, phones) {
  var p = { resourceName: id, etag: "etag", metadata: { sources: [{ type: "CONTACT", etag: "etag", updateTime: "2026-01-01T00:00:00Z" }] } };
  if (given || family) p.names = [{ givenName: given || "", familyName: family || "" }];
  if (emails && emails.length) p.emailAddresses = emails.map(function (value) { return { value: value }; });
  if (phones && phones.length) p.phoneNumbers = phones.map(function (value) { return { value: value }; });
  return p;
}
function creates(plan, accountId) { return plan.ops.filter(function (op) { return op.op === "create" && (!accountId || op.accountId === accountId); }); }

var joeA = card("people/joe-a", "Joe", "Smith", ["joe@one.test"], ["5125550101"]);
var joeB = card("people/joe-b", "Joe", "Smith", ["joe@two.test"], ["5125550202"]);
var joeC = card("people/joe-c", "Joe", "Smith", [], []);

// Same name, different emails and phones: already copied as separate (unchanged).
var pair = c.rsPlanFirstSync({ a: [joeA], b: [joeB] }, ["a", "b"], "US", {});
assert.equal(creates(pair).length, 2, "each Joe is copied to the other account");
assert.equal(pair.lists.unlinked.length, 0);
assert.equal(pair.lists.separate.length, 1, "the second Joe is listed as copied separately");
assert.equal(Object.keys(pair.links).length, 2);

// A name-only card that ties with two different Joes: copied as its own contact,
// and both Joes are still copied to its account.
var tie = c.rsPlanFirstSync({ a: [joeA], b: [joeB], c: [joeC] }, ["a", "b", "c"], "US", {});
assert.equal(tie.counts.ambiguous, 0, "nothing is held as not linked");
assert.equal(tie.lists.unlinked.length, 0);
assert.equal(Object.keys(tie.links).length, 3, "three separate contacts");
assert.equal(creates(tie).length, 6, "each of the three Joes is copied to the other two accounts");
assert.equal(creates(tie, "c").length, 2, "both Joes reach account c");
assert.equal(creates(tie, "a").length, 2);
var cRow = tie.lists.separate.filter(function (row) { return row.accountId === "c"; })[0];
assert(cRow, "the name-only card is listed as copied separately");
assert.equal(cRow.reason, "same name as more than one contact in another account");
assert.equal(cRow.outcome, "Copied as its own contact.");
assert.equal(tie.ops.filter(function (op) { return op.op === "trash"; }).length, 0, "a first sync never deletes");

// A unique same name with no conflicting email or phone still links (unchanged).
var link = c.rsPlanFirstSync({ a: [joeA], b: [joeC] }, ["a", "b"], "US", {});
assert.equal(Object.keys(link.links).length, 1);
assert.equal(creates(link).length, 0);

// A tie on a shared email is still not linked and not copied (unchanged).
var patA = card("people/pat-a", "Pat", "Lee", ["pat1@x.test"]);
var patB = card("people/pat-b", "Pat", "Lee", ["pat2@x.test"]);
var patC = card("people/pat-c", "Pat", "Lee", ["pat1@x.test", "pat2@x.test"]);
var emailTie = c.rsPlanFirstSync({ a: [patA], b: [patB], c: [patC] }, ["a", "b", "c"], "US", {});
assert(emailTie.lists.unlinked.some(function (row) { return row.accountId === "c" && row.reason === "could match more than one contact"; }), "email tie stays not linked");
assert.equal(creates(emailTie, "c").length, 0, "nothing is copied into c for an email tie");

// Ongoing sync: a new name-only card that ties with two linked contacts is copied.
var later = c.rsPlanFirstSync({ a: [joeA], b: [joeB] }, ["a", "b", "c"], "US", {});
var laterLinks = JSON.parse(JSON.stringify(later.links));
Object.keys(laterLinks).forEach(function (id) { laterLinks[id].members.c.resourceName = "people/copy-" + id; });
var news = c.rsPlanChanges(laterLinks, [{ accountId: "c", person: card("people/joe-new", "Joe", "Smith", [], []) }], ["a", "b", "c"], "US", {}, {});
assert.equal(news.counts.ambiguous, 0, "the new card is not held");
assert.equal(creates(news, "a").length, 1);
assert.equal(creates(news, "b").length, 1);
var patLinks = c.rsPlanFirstSync({ a: [patA], b: [patB] }, ["a", "b"], "US", {}).links;
var patNew = c.rsPlanChanges(patLinks, [{ accountId: "c", person: patC }], ["a", "b", "c"], "US", {}, {});
assert.equal(patNew.counts.ambiguous, 1, "an ongoing email tie is still not linked");
assert.equal(creates(patNew).length, 0);

// Copy on the page (Apps Script page and the hosted ui.js generated from it).
[fs.readFileSync(path.join(root, "src/Ui.html"), "utf8"), fs.readFileSync(path.join(root, "web/app/ui.js"), "utf8")].forEach(function (ui) {
  assert(ui.indexOf("so it copies them as separate contacts. If any are the same person, merge them once in Google Contacts (Merge & fix) in any one account, and RebelSync updates your other accounts on the next sync.") >= 0, "separate section copy");
  assert(ui.indexOf("use Merge & fix in Google Contacts afterward") < 0, "old separate copy is gone");
  assert(ui.indexOf("These match more than one contact in another account by email or phone") >= 0, "not linked copy");
  assert(ui.indexOf("If you just merged duplicates in Google Contacts, this is expected: RebelSync removes the extra copies from your other accounts. Each one goes to Google Contacts trash and can be restored from the Deleted tab of the History sheet.") >= 0, "large-delete note");
});
assert.equal(vm.runInContext("RS_BUILD", c), "0.3.27");
assert.equal(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version, "0.3.27");

// FAQ.
var faq = fs.readFileSync(path.join(root, "../site/public/faq.html"), "utf8");
assert(faq.indexOf("open Google Contacts in each account and run") < 0, "no merge-in-each-account advice");
assert(faq.indexOf("Two contacts that only share a name are left alone") < 0);
assert(faq.indexOf("merge them once in Google Contacts with") >= 0);
assert(faq.indexOf("in any one account, and RebelSync updates your other accounts on the next sync") >= 0);

console.log("copy-separate 0.3.27 ok");
