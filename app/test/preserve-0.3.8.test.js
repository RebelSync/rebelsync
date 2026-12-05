// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.8: RebelSync never removes or rewrites data in a field it isn't
// intentionally changing. Shapes are anonymized from a real 3,106-contact list.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");
const c = vm.createContext({ console, JSON, Object, Math, Date, String, Number, Error, Array, RegExp });
["Config.js", "Usage.js", "Normalize.js", "Match.js", "Merge.js", "Plan.js", "Store.js", "Auth.js", "Engine.js", "Audit.js"].forEach(function (f) {
  vm.runInContext(fs.readFileSync(__dirname + "/../src/" + f, "utf8"), c, { filename: f });
});
const clone = (x) => JSON.parse(JSON.stringify(x));
const src = { type: "CONTACT", id: "c0ffee", etag: "e1" };
const m = () => ({ source: { type: "CONTACT", id: "c0ffee" } });
const pm = () => ({ primary: true, sourcePrimary: true, source: { type: "CONTACT", id: "c0ffee" } });
const real = {
  resourceName: "people/c1", etag: "e1", metadata: { sources: [src] },
  names: [{ metadata: pm(), displayName: "Pat Lee", givenName: "Pat", familyName: "Lee", phoneticGivenName: "Paht", unstructuredName: "Pat Lee" }],
  nicknames: [{ metadata: pm(), value: "P.L.", type: "INITIALS" }],
  biographies: [{ metadata: pm(), value: "Met at the 2019 offsite", contentType: "TEXT_PLAIN" }],
  birthdays: [{ metadata: pm(), date: { year: 1987, month: 6, day: 4 }, text: "06/04/1987" }],
  emailAddresses: [
    { metadata: m(), value: "pat.lee@gmail.com", type: "other", formattedType: "Other" },
    { metadata: pm(), value: "rowe@work.test", type: "work", formattedType: "Work", displayName: "Pat at work" },
    { metadata: m(), value: "patlee@gmail.com", type: "other", formattedType: "Other" },
    { metadata: m(), value: "Rowe@Work.test", type: "Obsolete", formattedType: "Obsolete" },
    { metadata: m(), value: "eliana", type: "other", formattedType: "Other" },
    { metadata: m(), value: "plee castlerock.test", type: "home", formattedType: "Home" },
  ],
  phoneNumbers: [
    { metadata: pm(), value: "(212) 555-0100", canonicalForm: "+12125550100", type: "work", formattedType: "Work" },
    { metadata: m(), value: "Skype: patlee", type: "home", formattedType: "Home" },
    { metadata: m(), value: "pat_lee@oldjob.test", type: "pager", formattedType: "Pager" },
    { metadata: m(), value: "+1 (929) 555-0111", canonicalForm: "+19295550111", type: "mobile", formattedType: "Mobile" },
    { metadata: m(), value: "+1  929-555-0111", canonicalForm: "+19295550111", type: "mobile", formattedType: "Mobile" },
  ],
  addresses: [
    { metadata: pm(), formattedValue: "1 Main St\nGolden, CO 80403", streetAddress: "1 Main St", city: "Golden", region: "CO", postalCode: "80403", countryCode: "US", type: "home", formattedType: "Home" },
    { metadata: m(), formattedValue: "Surin\nSurin\nTH", city: "Surin", region: "Surin", country: "TH", countryCode: "TH" },
  ],
  events: [
    { metadata: pm(), date: { year: 1989, month: 5, day: 25 }, type: "Birthdate", formattedType: "Birthdate" },
    { metadata: m(), date: { year: 2024, month: 4, day: 24 }, type: "anniversary", formattedType: "Anniversary" },
  ],
  urls: [
    { metadata: m(), value: "http://www.google.com/profiles/1", type: "profile", formattedType: "Profile" },
    { metadata: m(), value: "http://www.google.com/profiles/1", type: "profile", formattedType: "Profile" },
  ],
  clientData: [{ metadata: m(), key: "other_app", value: "keep" }],
};
const textBirthday = clone(real);
textBirthday.resourceName = "people/c2";
textBirthday.birthdays = [{ metadata: pm(), text: "around 1990" }];
const yearBirthday = clone(real);
yearBirthday.resourceName = "people/c3";
yearBirthday.birthdays = [{ metadata: pm(), date: { year: 1975 } }];

const FIELDS = ["names", "nicknames", "biographies", "birthdays", "emailAddresses", "phoneNumbers", "addresses", "events", "urls", "organizations", "relations", "imClients", "userDefined"];
const build = (op, person) => c.rsBuildUpdate_(Object.assign({ op: "update", linkId: "link-1" }, op), person, "US", {});
const sub = (p) => c.rsExtractSubstance(p, "US", {});
const extra = (field, rows) => sub({ [field]: rows.map((r) => Object.assign({ metadata: m() }, r)) });
// Every field not in the mask is untouched; every field in the mask keeps the
// original entries verbatim (same order, labels, types, metadata) unless named.
function preserved(person, built, allowed) {
  const mask = built.mask ? built.mask.split(",") : [];
  FIELDS.forEach((f) => {
    if (mask.indexOf(f) < 0) { assert.equal(built.body[f], undefined, f + " must not be sent"); return; }
    if (allowed[f]) return allowed[f](built.body[f], person[f] || []);
    assert.deepEqual(clone(built.body[f]), clone(person[f] || []), f + " must be sent back exactly");
  });
}
const startsWith = (n) => (sent, orig) => assert.deepEqual(clone(sent.slice(0, orig.length)), clone(orig).slice(0, orig.length), "original entries first, unchanged") || assert.equal(sent.length, orig.length + n);

[real, textBirthday, yearBirthday].forEach((person) => {
  const own = sub(person);
  // 1. Stamp (first sync link): only the hidden id.
  const stamp = build({ mode: "fill", desired: own, stampOnly: true }, person);
  assert.equal(stamp.mask, "clientData");
  preserved(person, stamp, {});
  assert.deepEqual(clone(stamp.body.clientData), [{ key: "other_app", value: "keep" }, { key: "rebelsync_id", value: "link-1" }]);
  const stamped = clone(person);
  stamped.clientData.push({ metadata: m(), key: "rebelsync_id", value: "link-1" });

  // 2. A fill from another account with nothing new: no write.
  assert.equal(build({ mode: "fill", desired: own }, stamped).write, false);
  // ... and an ongoing update with nothing changed: no write.
  assert.equal(build({ mode: "full", desired: own }, stamped).write, false);

  // 3. A fill that brings a birthday, a nickname, a phone and an email.
  const incoming = c.rsMergeFirst(extra("phoneNumbers", [{ value: "415-555-0123", type: "mobile" }]), extra("emailAddresses", [{ value: "pat@new.test", type: "home" }]));
  incoming.birthday = { year: 1990, month: 1, day: 2 };
  incoming.nickname = "Patty";
  const fill = build({ mode: "fill", desired: c.rsMergeFirst(own, incoming) }, stamped);
  // 0.3.9 (G): the INITIALS nickname is invisible to RebelSync, so the incoming
  // nickname is added after it; the INITIALS row is sent back untouched.
  assert.deepEqual(fill.mask.split(",").sort(), ["emailAddresses", "nicknames", "phoneNumbers"]);
  preserved(stamped, fill, { emailAddresses: startsWith(1), phoneNumbers: startsWith(1), nicknames: startsWith(1) });

  // 4. Ongoing: the other account added a phone. Only phones are sent; all five
  // originals (Skype, pager email, both 929 forms) stay, in order.
  const added = clone(own);
  added.phones = c.rsMergeFirst(own, extra("phoneNumbers", [{ value: "415-555-0199", type: "home" }])).phones;
  const up = build({ mode: "full", desired: added }, stamped);
  assert.equal(up.mask, "phoneNumbers");
  preserved(stamped, up, { phoneNumbers: startsWith(1) });

  // 5. Ongoing: the other account deleted the work number. Only that entry goes.
  const removed = clone(own);
  removed.phones = own.phones.filter((p) => p.key !== "12125550100");
  const del = build({ mode: "full", desired: removed }, stamped);
  assert.equal(del.mask, "phoneNumbers");
  assert.deepEqual(clone(del.body.phoneNumbers), clone(person.phoneNumbers.slice(1)));

  // 6. Ongoing: an email's label changed. Same order, same metadata, display
  // name kept; dot, case and no-@ variants untouched.
  const relabel = clone(own);
  relabel.emails = own.emails.map((e) => (e.key === "patlee@gmail.com" ? Object.assign({}, e, { type: "home", formattedType: "Home", sig: "home|home" }) : e));
  const rl = build({ mode: "full", desired: relabel }, stamped);
  assert.equal(rl.mask, "emailAddresses");
  assert.equal(rl.body.emailAddresses.length, person.emailAddresses.length);
  rl.body.emailAddresses.forEach((row, i) => {
    const orig = person.emailAddresses[i];
    assert.equal(row.value, orig.value);
    assert.deepEqual(row.metadata, orig.metadata);
    if (i === 0) assert.equal(row.type, "home", "the entry carrying the label is relabeled");
    else assert.deepEqual(row, orig, "variants and unreadable entries are untouched");
  });

  // 7. Ongoing: the name changed. Phonetic name kept; nothing else sent.
  const renamed = clone(own);
  renamed.names = Object.assign({}, own.names, { familyName: "Lee-Smith" });
  const rn = build({ mode: "full", desired: renamed }, stamped);
  assert.equal(rn.mask, "names");
  assert.equal(rn.body.names[0].familyName, "Lee-Smith");
  assert.equal(rn.body.names[0].phoneticGivenName, "Paht");
  assert.deepEqual(rn.body.names[0].metadata, person.names[0].metadata);

  // 8. Ongoing: the other account changed a custom label-free field only (notes).
  const noted = clone(own);
  noted.biography = "New note";
  const nb = build({ mode: "full", desired: noted }, stamped);
  assert.equal(nb.mask, "biographies");
  assert.equal(nb.body.biographies[0].value, "New note");
});

// 9. Unreadable birthdays are never replaced by a fill.
[textBirthday, yearBirthday].forEach((person) => {
  const fill = build({ mode: "fill", desired: c.rsMergeFirst(sub(person), Object.assign(c.rsEmptySubstance(), { birthday: { year: 1990, month: 1, day: 2 } })) }, person);
  assert.equal(fill.mask, "clientData", "text-only / year-only birthday kept");
  assert.equal(fill.resulting.birthday, null);
});

// 10. The initials nickname survives every kind of write untouched, and the
// address with a country code but no country keeps its code.
const own = sub(real);
const anyFill = build({ mode: "fill", desired: c.rsMergeFirst(own, extra("addresses", [{ city: "Austin", region: "TX" }])) }, real);
assert.equal(anyFill.body.nicknames, undefined);
assert.deepEqual(clone(anyFill.body.addresses.slice(0, 2)), clone(real.addresses));
assert.equal(anyFill.body.addresses[0].countryCode, "US");

// 11. New contacts are still built from scratch (no metadata copied).
const created = c.rsSubstanceToPerson(own, "link-9");
assert.equal(created.emailAddresses[0].metadata, undefined);
console.log("ok");
// 12. The preview never offers to replace an unreadable birthday.
const held = c.rsExtractSubstance(textBirthday, "US", {});
assert.equal(held.birthdayHeld, true);
const offer = Object.assign(c.rsEmptySubstance(), { birthday: { year: 1990, month: 1, day: 2 } });
assert.equal(c.rsAdditions_(held, c.rsMergeFirst(held, offer), []).filter((a) => a.field === "birthday").length, 0);
console.log("ok (preview)");
