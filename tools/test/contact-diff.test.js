// Synthetic only. Simulates the deployed 0.3.7 stamp rewrite with the real code.
const fs = require("fs"), vm = require("vm"), os = require("os"), path = require("path"), assert = require("assert");
const tool = require("../contact-diff.js");
const app = __dirname + "/../../app/src/";
const c = vm.createContext({ console, JSON, Object, Math, Date, String, Number, Error, Array, RegExp });
["Config.js", "Normalize.js", "Match.js", "Merge.js", "Plan.js"].forEach((f) => vm.runInContext(fs.readFileSync(app + f, "utf8"), c, { filename: f }));
const src = { type: "CONTACT", id: "x" }, m = { source: src };
const P = (rn, extra) => Object.assign({ resourceName: rn, etag: "e", metadata: { sources: [src] }, names: [{ metadata: m, givenName: "Pat" + rn.slice(-1), familyName: "Lee" }], emailAddresses: [{ metadata: { source: src, primary: true }, value: rn.slice(-1) + "@x.test", type: "home" }] }, extra || {});
const before = [
  P("people/1"),                                                                              // plain: safe
  P("people/2", { names: [{ metadata: m, givenName: "Zoe", familyName: "Ng", phoneticGivenName: "Zo-ay" }] }),
  P("people/3", { nicknames: [{ metadata: m, value: "A" }, { metadata: m, value: "B" }] }),
  P("people/4", { birthdays: [{ metadata: m, text: "around 1990" }] }),
  P("people/5", { emailAddresses: [{ metadata: { source: src, primary: true }, value: "z@x.test", type: "work", displayName: "Work me" }, { metadata: m, value: "a@x.test", type: "home" }] }),
  P("people/6", { biographies: [{ metadata: m, value: "<b>x</b>", contentType: "TEXT_HTML" }] }),
  P("people/7", { phoneNumbers: [{ metadata: { source: src, primary: true }, value: "512-555-0199" }, { metadata: m, value: "512-555-0100" }] }),
];
// What Google holds after a 0.3.7 stamp write: masked fields replaced by the body.
function rewrite(p) {
  const sub = c.rsExtractSubstance(p, "US", {});
  const body = JSON.parse(JSON.stringify(c.rsProject(p, sub, "link", "fill", "US", {}).body));
  const out = JSON.parse(JSON.stringify(p));
  c.rsUpdateMask_().split(",").forEach((f) => {
    if (f === "clientData") { out.clientData = body.clientData; return; }
    out[f] = (body[f] || []).map((r, i) => Object.assign({ metadata: { source: src, primary: i === 0 } }, r));
    if (!out[f].length) delete out[f];
  });
  return out;
}
const after = before.map(rewrite);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rsdiff-"));
fs.writeFileSync(dir + "/backup-r-a-0.json", JSON.stringify({ people: before }));
fs.writeFileSync(dir + "/now.json", JSON.stringify(after));
const log = console.log; const lines = []; console.log = (s) => lines.push(String(s));
const r = tool.main(["risk", dir + "/backup-r-a-0.json"]);
const d = tool.main(["diff", "--before", dir + "/backup-r-a-0.json", "--after", dir + "/now.json", "--ids"]);
console.log = log;
assert.equal(r.total, 7);
assert.equal(r.atRisk, 6, "everything but the plain contact is at risk");
assert(r.counts["names: phonetic name"] === 1 && r.counts["nicknames: more than one"] === 1 && r.counts["birthday: text or year-only (would be removed)"] === 1);
assert(r.counts["notes: HTML format"] === 1 && r.counts["emailAddresses: extra detail 'displayName'"] === 1);
assert.equal(d.altered, 6, "the diff finds each altered contact");
assert.equal(d.missing, 0);
assert(d.counts["birthdays: item removed"] === 1 && d.counts["nicknames: item removed"] === 1);
assert(d.counts["names: lost 'phoneticGivenName'"] === 1 && d.counts["biographies: lost 'contentType'"] === 1);
assert(d.counts["emailAddresses: order changed"] === 1 || d.counts["emailAddresses: lost 'displayName'"] === 1);
assert(d.counts["phoneNumbers: order changed"] === 1);
assert(!lines.some((l) => /@x\.test|Zoe|Pat|512-555/.test(l)), "no values printed");
// Unchanged contacts compare equal (metadata ignored).
assert.deepEqual(tool.diffPerson(before[0], JSON.parse(JSON.stringify(before[0]))), []);

// CSV mode: Google CSV conventions (" ::: " multi values, "* " primary).
const head = "First Name,Middle Name,Last Name,Phonetic First Name,Phonetic Middle Name,Phonetic Last Name,Nickname,Birthday,E-mail 1 - Label,E-mail 1 - Value,Phone 1 - Label,Phone 1 - Value";
const csv = [head,
  'Zoe,,Ng,,,,,,* Home,2@x.test,,',                  // phonetic gone
  'Pat3,,Lee,,,,A,,* Home,3@x.test,,',                // a nickname gone
  'Pat4,,Lee,,,,,,* Home,4@x.test,,',                 // text birthday gone
  'Pat1,,Lee,,,,,,* Home,1@x.test,,',                 // unchanged
  'Pat7,,Lee,,,,,,* Home,7@x.test,Mobile ::: * Other,512-555-0100 ::: 512-555-0199', // order + primary
].join("\n");
fs.writeFileSync(dir + "/now.csv", csv);
console.log = () => {};
const cr = tool.main(["csv", "--before", dir + "/backup-r-a-0.json", "--after", dir + "/now.csv"]);
const ck = tool.main(["csvrisk", dir + "/now.csv"]);
console.log = log;
assert.equal(cr.paired, 5);
assert.equal(cr.altered, 4);
assert(cr.counts["names: phonetic name gone"] === 1 && cr.counts["nicknames: fewer"] === 1 && cr.counts["birthday: text birthday gone"] === 1);
assert(cr.counts["phones: order changed"] === 1 && cr.counts["phones: primary changed"] === 1);
assert.equal(ck.total, 5);
fs.rmSync(dir, { recursive: true, force: true });
console.log("ok");
