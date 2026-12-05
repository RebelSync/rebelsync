// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.8: narrow update masks, honest stage names, prompt counts.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");
const c = vm.createContext({ console, JSON, Object, Math, Date, String, Number, Error, Array, RegExp });
["Config.js", "Usage.js", "Normalize.js", "Match.js", "Merge.js", "Plan.js", "Store.js", "Auth.js", "Engine.js", "Audit.js"].forEach(function (f) {
  vm.runInContext(fs.readFileSync(__dirname + "/../src/" + f, "utf8"), c, { filename: f });
});
const src = { type: "CONTACT", id: "x", etag: "e1" };
const m = { source: src };
const person = {
  resourceName: "people/c1", etag: "e1", metadata: { sources: [src] },
  names: [{ metadata: m, givenName: "Zoe", familyName: "Smith", phoneticGivenName: "Zo-ay" }],
  nicknames: [{ metadata: m, value: "Zo" }, { metadata: m, value: "Z" }],
  birthdays: [{ metadata: m, text: "around 1990" }],
  emailAddresses: [{ metadata: { source: src, primary: true }, value: "zoe@work.test", type: "work", displayName: "Zoe at work" }, { metadata: m, value: "a@home.test", type: "home" }],
  phoneNumbers: [{ metadata: { source: src, primary: true }, value: "(512) 555-0199", type: "mobile" }],
};
const sub = c.rsExtractSubstance(person, "US", {});

// Stamp only: clientData alone. Nothing else on the contact is sent.
const stamp = c.rsBuildUpdate_({ op: "update", mode: "fill", linkId: "link-1", desired: sub, stampOnly: true }, person, "US", {});
assert.equal(stamp.write, true);
assert.equal(stamp.mask, "clientData");
assert.deepEqual(Object.keys(stamp.body).sort(), ["clientData", "etag", "metadata", "resourceName"]);

// Already stamped and nothing to add: no write at all.
const stamped = JSON.parse(JSON.stringify(person));
stamped.clientData = [{ key: "rebelsync_id", value: "link-1" }];
assert.equal(c.rsBuildUpdate_({ op: "update", mode: "fill", linkId: "link-1", desired: sub }, stamped, "US", {}).write, false);

// A fill that adds a phone sends phoneNumbers (and the stamp), not names, birthdays, or emails.
const more = JSON.parse(JSON.stringify(sub));
more.phones = more.phones.concat(c.rsExtractSubstance({ phoneNumbers: [{ metadata: m, value: "512-555-0100", type: "home" }] }, "US", {}).phones);
const fill = c.rsBuildUpdate_({ op: "update", mode: "fill", linkId: "link-1", desired: more }, stamped, "US", {});
assert.equal(fill.mask, "phoneNumbers");
assert.equal(fill.body.phoneNumbers.length, 2);
assert.equal(fill.body.birthdays, undefined, "a text birthday is never rewritten");
assert.equal(fill.body.names, undefined);

// Ops are batched by kind: creates, fills, links, trash.
const ops = c.rsGroupRemainingOps([
  { op: "update", stampOnly: true, accountId: "a" }, { op: "update", accountId: "a" }, { op: "create", accountId: "b" }, { op: "trash", accountId: "a" },
], 0);
assert.deepEqual(Array.from(ops, c.rsOpKind_), ["create", "update", "stamp", "trash"]);

// Honest stage names, per kind.
const cursor = { kindTotals: { "a|stamp": 3106, "b|create": 3106 }, kindDone: { "a|stamp": 200, "b|create": 3106 }, opTotals: { a: 3106, b: 3106 }, opDone: {} };
assert.equal(c.rsPhaseMessage_("apply", { activeEmail: "main@example.test", activeAccountId: "a", activeKind: "stamp", cursor }), "Linking contacts in main@example.test (200 of 3,106). This adds a hidden RebelSync id. Names, numbers, and other details are not changed.");
assert.equal(c.rsPhaseMessage_("apply", { activeEmail: "new@example.test", activeAccountId: "b", activeKind: "create", cursor }), "Adding contacts to new@example.test (3,106 of 3,106).");
assert.equal(c.rsPhaseMessage_("apply", { activeEmail: "x@example.test", activeAccountId: "a", activeKind: "update", activeMode: "fill", cursor: { kindTotals: { "a|update": 8 }, kindDone: { "a|update": 3 } } }), "Adding missing details in x@example.test (3 of 8).");

// The count moves as soon as Google accepts a batch, once per batch.
const published = [];
c.rsPublishProgress_ = function (st) { published.push(JSON.parse(JSON.stringify(st.job.cursor.kindDone))); };
const st = { job: { activeAccountId: "b", activeKind: "create", cursor: {} } };
c.rsNoteWritten_(st, 106);
c.rsNoteWritten_(st, 106);
assert.deepEqual(published, [{ "b|create": 106 }]);
console.log("ok");
