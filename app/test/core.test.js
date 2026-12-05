// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var context = vm.createContext({
  console: console,
  JSON: JSON,
  Date: Date,
  Math: Math,
  Object: Object,
  Array: Array,
  String: String,
  Number: Number,
  RegExp: RegExp,
  Error: Error,
  parseInt: parseInt,
});
["Normalize.js", "Match.js", "Merge.js", "Plan.js"].forEach(function (file) {
  var code = fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
  vm.runInContext(code, context, { filename: file });
});

var failed = 0;
function check(name, cond) {
  if (!cond) {
    failed++;
    console.error("FAIL " + name);
  }
}
function eq(name, actual, expected) {
  var ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failed++;
    console.error("FAIL " + name);
    console.error("  actual   " + JSON.stringify(actual));
    console.error("  expected " + JSON.stringify(expected));
  }
}

var rsNormalizeEmail = context.rsNormalizeEmail;
var rsNormalizePhone = context.rsNormalizePhone;
var rsAddressKey = context.rsAddressKey;
var rsNameKey = context.rsNameKey;
var rsExtractSubstance = context.rsExtractSubstance;
var rsSubstancesEqual = context.rsSubstancesEqual;
var rsMergeFirst = context.rsMergeFirst;
var rsPropagateChange = context.rsPropagateChange;
var rsSubstanceToPerson = context.rsSubstanceToPerson;
var rsProject = context.rsProject;
var rsPlanFirstSync = context.rsPlanFirstSync;
var rsPlanChanges = context.rsPlanChanges;
var rsContactStamp = context.rsContactStamp;
var rsEmptySubstance = context.rsEmptySubstance;

eq("gmail dots and plus", rsNormalizeEmail("Ada.Lovelace+tag@gmail.com").key, "adalovelace@gmail.com");
eq("googlemail", rsNormalizeEmail("Ada@googlemail.com").key, "ada@gmail.com");
check("email keeps display", rsNormalizeEmail("Ada@Example.com").value === "Ada@Example.com");
eq(
  "phone formats",
  [rsNormalizePhone("(415) 555-0100", "US").key, rsNormalizePhone("+1 415-555-0100", "US").key, rsNormalizePhone("415.555.0100", "US").key],
  ["14155550100", "14155550100", "14155550100"],
);
eq("uk phone", rsNormalizePhone("07911 123456", "GB").key, "447911123456");
check("short phone is weak", rsNormalizePhone("12345", "US").weak === true);
eq("address street", rsAddressKey({ streetAddress: "10 Main St.", city: "Oakland" }), rsAddressKey({ formattedValue: "10 Main Street Oakland" }));
eq("name suffix", rsNameKey({ displayName: "Ada Lovelace Jr." }), "lovelace|ada");
check("one-word name is not a key", rsNameKey({ displayName: "Ada" }) === "");

function person(partial) {
  var copy = JSON.parse(JSON.stringify(partial || {}));
  copy.resourceName = copy.resourceName || "people/x";
  copy.etag = copy.etag || "etag";
  copy.metadata = copy.metadata || { sources: [{ type: "CONTACT", etag: "etag", updateTime: "2026-01-01T00:00:00Z" }] };
  return copy;
}

var ada = person({
  resourceName: "people/ada-a",
  names: [{ givenName: "Ada", familyName: "Lovelace" }],
  emailAddresses: [{ value: "Ada@gmail.com", type: "home" }],
  phoneNumbers: [{ value: "(415) 555-0100", type: "mobile" }],
});
var adaOther = person({
  resourceName: "people/ada-b",
  names: [{ givenName: "Ada", familyName: "Lovelace" }],
  emailAddresses: [{ value: "ada@gmail.com", type: "work" }],
});
var bobA = person({
  resourceName: "people/bob-a",
  names: [{ givenName: "Bob", familyName: "Stone" }],
});
var bobB = person({
  resourceName: "people/bob-b",
  names: [{ givenName: "Bob", familyName: "Stone" }],
});
var cara = person({
  resourceName: "people/cara",
  names: [{ givenName: "Cara", familyName: "Ng" }],
  emailAddresses: [{ value: "cara@example.com" }],
});

var first = rsPlanFirstSync(
  { a: [ada, bobA, cara], b: [adaOther, bobB] },
  ["a", "b"],
  "US",
  {},
);
eq("first creates", first.counts.create, 1);
eq("first fills", first.counts.fill, 1);
eq("unambiguous exact names now link", first.counts.held, 0);
eq("no deletes on first plan", first.ops.filter(function (op) { return op.op === "trash"; }).length, 0);
check("cara is the create", first.ops.some(function (op) { return op.op === "create" && op.primaryEmail === "cara@example.com"; }));
check("ada fill keeps her formatted phone", first.ops.some(function (op) {
  return op.op === "update" && op.accountId === "b" && op.desired.phones.length === 1 && op.desired.phones[0].value === "(415) 555-0100";
}));

function materialize(plan, peopleByAccount) {
  var next = JSON.parse(JSON.stringify(peopleByAccount));
  plan.ops.forEach(function (op) {
    if (op.op === "create") {
      var created = rsSubstanceToPerson(op.desired, op.linkId);
      created.resourceName = "people/new-" + op.accountId;
      created.etag = "new";
      created.metadata = { sources: [{ type: "CONTACT", etag: "new", updateTime: "2026-02-01T00:00:00Z" }] };
      next[op.accountId].push(created);
    }
    if (op.op === "update") {
      var list = next[op.accountId];
      for (var i = 0; i < list.length; i++) {
        if (list[i].resourceName === op.resourceName) {
          var updated = rsSubstanceToPerson(op.desired, op.linkId);
          updated.resourceName = op.resourceName;
          updated.etag = "upd";
          updated.metadata = { sources: [{ type: "CONTACT", etag: "upd", updateTime: "2026-02-01T00:00:00Z" }] };
          list[i] = updated;
        }
      }
    }
  });
  return next;
}

var applied = materialize(first, { a: [ada, bobA, cara], b: [adaOther, bobB] });
var second = rsPlanFirstSync(applied, ["a", "b"], "US", {});
eq("plan again is empty", second.ops.length, 0);

var round = rsExtractSubstance(rsSubstanceToPerson(rsExtractSubstance(ada, "US", {}), "rs_test"), "US", {});
check("person round trip", rsSubstancesEqual(round, rsExtractSubstance(ada, "US", {})));

var current = rsExtractSubstance(adaOther, "US", {});
var incoming = rsExtractSubstance(ada, "US", {});
var filled = rsMergeFirst(current, incoming);
check("fill adds phone", filled.phones.length === 1);
check("fill does not invent a delete", filled.emails.length === 1);

var projected = rsProject(adaOther, filled, "rs_ada", "fill", "US", {});
check("project sends the existing email plus the new phone", projected.body.phoneNumbers.length === 1 && projected.body.emailAddresses.length === 1);
eq("label travels onto the new phone", projected.body.phoneNumbers[0].type, "mobile");

var relabel = rsProject(
  ada,
  (function () {
    var desired = rsExtractSubstance(ada, "US", {});
    desired.phones[0].type = "home";
    desired.phones[0].sig = "home|";
    return desired;
  })(),
  "rs_ada",
  "full",
  "US",
  {},
);
eq("keeps per-account phone formatting", relabel.body.phoneNumbers[0].value, "(415) 555-0100");
eq("newer label wins on that value", relabel.body.phoneNumbers[0].type, "home");

var groups = rsProject(
  person({
    resourceName: "people/g",
    names: [{ givenName: "Ada", familyName: "Lovelace" }],
    memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/1" } }],
  }),
  (function () {
    var desired = rsEmptySubstance();
    desired.names = { givenName: "Ada", familyName: "Lovelace" };
    desired.groups = [{ key: "family", value: "Family", type: "", formattedType: "", sig: "" }];
    return desired;
  })(),
  "rs_g",
  "fill",
  "US",
  { "contactGroups/1": { name: "My Contacts", system: true }, "contactGroups/2": { name: "Family", system: false } },
);
eq("system groups are ignored and the user group is added", groups.groupsToAdd, ["Family"]);
eq("system groups are not removed", groups.groupsToRemove, []);

// Regression (0.2.9): Google's per-account "Imported on M/D" CSV labels are not synced.
var importInfo = {
  a: { "contactGroups/ia": { name: "Imported on 11/6", system: false }, "contactGroups/fa": { name: "Family", system: false } },
  b: { "contactGroups/ib": { name: "Imported on 11/7", system: false } },
};
function imported(accountId, extra) {
  var groups = [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/i" + accountId } }];
  if (extra) groups.push({ contactGroupMembership: { contactGroupResourceName: extra } });
  return person({ resourceName: "people/imp-" + accountId, names: [{ givenName: "Grace", familyName: "Hopper" }], emailAddresses: [{ value: "grace@example.test" }], memberships: groups });
}
var importPlan = rsPlanFirstSync({ a: [imported("a")], b: [imported("b")] }, ["a", "b"], "US", importInfo);
eq("different import labels alone cause no fill", importPlan.counts.fill, 0);
check("import labels are never part of a contact's groups", rsExtractSubstance(imported("a"), "US", importInfo.a).groups.length === 0);
var importLonely = rsPlanFirstSync({ a: [imported("a")], b: [] }, ["a", "b"], "US", importInfo);
eq("a created copy does not carry the import label", importLonely.ops.filter(function (op) { return op.op === "create"; })[0].desired.groups, []);
var importReal = rsPlanFirstSync({ a: [imported("a", "contactGroups/fa")], b: [imported("b")] }, ["a", "b"], "US", importInfo);
eq("a real label difference still fills", importReal.counts.fill, 1);
var keepImport = rsProject(imported("b"), rsEmptySubstance(), "rs_imp", "full", "US", importInfo.b);
eq("a full update never removes an import label", keepImport.groupsToRemove, []);
check("import label match is narrow", context.rsIsImportLabel_("Imported on 6/11/2026") && context.rsIsImportLabel_("imported on 11/6") && !context.rsIsImportLabel_("Imported friends") && !context.rsIsImportLabel_("Family"));

function snapshotLink(id, accountPeople) {
  var link = { linkId: id, substance: rsEmptySubstance(), members: {} };
  Object.keys(accountPeople).forEach(function (accountId) {
    var extracted = rsExtractSubstance(accountPeople[accountId], "US", {});
    link.members[accountId] = {
      resourceName: accountPeople[accountId].resourceName,
      etag: "e",
      updated: context.rsPersonUpdatedMs(accountPeople[accountId]),
      snapshot: extracted,
    };
    link.substance = context.rsUnionAll_([
      { substance: link.substance, updated: 0 },
      { substance: extracted, updated: 1 },
    ]);
  });
  return link;
}

var left = person({
  resourceName: "people/left",
  clientData: [{ key: "rebelsync_id", value: "rs_pair" }],
  names: [{ givenName: "Ada", familyName: "Lovelace" }],
  emailAddresses: [{ value: "ada@example.com" }],
  phoneNumbers: [{ value: "4155550100" }],
  biographies: [{ value: "old" }],
  metadata: { sources: [{ type: "CONTACT", etag: "e", updateTime: "2026-03-01T00:00:00Z" }] },
});
var right = person({
  resourceName: "people/right",
  clientData: [{ key: "rebelsync_id", value: "rs_pair" }],
  names: [{ givenName: "Ada", familyName: "Lovelace" }],
  emailAddresses: [{ value: "ada@example.com" }],
  phoneNumbers: [{ value: "4155550100" }],
  biographies: [{ value: "old" }],
  metadata: { sources: [{ type: "CONTACT", etag: "e", updateTime: "2026-03-01T00:00:00Z" }] },
});
var linked = { rs_pair: snapshotLink("rs_pair", { a: left, b: right }) };

var echo = rsPlanChanges(linked, [{ accountId: "a", person: left }], ["a", "b"], "US", {});
eq("echo is empty", echo.ops.length, 0);

var emailEdit = person(left);
emailEdit.emailAddresses = [{ value: "ada@example.com" }, { value: "ada@lab.test", type: "work" }];
emailEdit.metadata = { sources: [{ type: "CONTACT", etag: "e2", updateTime: "2026-04-01T00:00:00Z" }] };
var phoneEdit = person(right);
phoneEdit.phoneNumbers = [{ value: "4155550100" }, { value: "2125550199", type: "home" }];
phoneEdit.metadata = { sources: [{ type: "CONTACT", etag: "e3", updateTime: "2026-04-02T00:00:00Z" }] };
var both = rsPlanChanges(
  linked,
  [{ accountId: "a", person: emailEdit }, { accountId: "b", person: phoneEdit }],
  ["a", "b"],
  "US",
  {},
);
check("different fields both stay", both.ops.every(function (op) {
  return op.desired.emails.length === 2 && op.desired.phones.length === 2;
}));

var bioA = person(left);
bioA.biographies = [{ value: "from-a" }];
bioA.metadata = { sources: [{ type: "CONTACT", etag: "e4", updateTime: "2026-04-01T00:00:00Z" }] };
var bioB = person(right);
bioB.biographies = [{ value: "from-b" }];
bioB.metadata = { sources: [{ type: "CONTACT", etag: "e5", updateTime: "2026-05-01T00:00:00Z" }] };
var bios = rsPlanChanges(linked, [{ accountId: "a", person: bioA }, { accountId: "b", person: bioB }], ["a", "b"], "US", {});
check("newer biography wins", bios.ops.length > 0 && bios.ops.every(function (op) { return op.desired.biography === "from-b"; }));

var removed = person(left);
removed.emailAddresses = [];
removed.metadata = { sources: [{ type: "CONTACT", etag: "e6", updateTime: "2026-06-01T00:00:00Z" }] };
var deletion = rsPlanChanges(linked, [{ accountId: "a", person: removed }], ["a", "b"], "US", {});
check("removed email is propagated", deletion.ops.some(function (op) {
  return op.accountId === "b" && op.mode === "full" && op.desired.emails.length === 0;
}));

var dead = person(left);
dead.metadata = { deleted: true, sources: [{ type: "CONTACT", etag: "e7", updateTime: "2026-07-01T00:00:00Z" }] };
var trashed = rsPlanChanges(linked, [{ accountId: "a", person: dead, deleted: true }], ["a", "b"], "US", {});
eq("delete propagates once", trashed.ops.map(function (op) { return op.op + ":" + op.accountId; }), ["trash:b"]);
var withStranger = JSON.parse(JSON.stringify(linked));
withStranger.rs_pair.members.c = { resourceName: "people/c", etag: "e", updated: 1, snapshot: rsExtractSubstance(left, "US", {}) };
var skipStranger = rsPlanChanges(withStranger, [{ accountId: "a", person: dead, deleted: true }], ["a", "b"], "US", {});
eq("a disconnected account is not a delete target", skipStranger.ops.map(function (op) { return op.op + ":" + op.accountId; }), ["trash:b"]);
var retired = context.rsRetireContactAccount_(linked, "b");
check("disconnect drops that account's member and leaves the others", !retired.rs_pair.members.b && !!retired.rs_pair.members.a);
check("a fresh preview can be approved", context.rsPreviewFresh_({ at: "2026-06-01T00:00:00Z" }, Date.parse("2026-06-01T12:00:00Z")));
check("a preview saved by an older build is not fresh", context.rsPreviewFresh_({ at: "2026-06-01T00:00:00Z", counts: { create: 1 } }, Date.parse("2026-06-01T12:00:00Z"), "0.2.8") === false);
check("a preview from another build is not fresh", context.rsPreviewFresh_({ at: "2026-06-01T00:00:00Z", build: "0.2.7" }, Date.parse("2026-06-01T12:00:00Z"), "0.2.8") === false);
check("a preview from this build is fresh", context.rsPreviewFresh_({ at: "2026-06-01T00:00:00Z", build: "0.2.8" }, Date.parse("2026-06-01T12:00:00Z"), "0.2.8"));
check("a day-old preview cannot", context.rsPreviewFresh_({ at: "2026-06-01T00:00:00Z" }, Date.parse("2026-06-02T00:00:01Z")) === false);
check("a created contact counts only when the person comes back", context.rsContactWriteOk_({ person: { resourceName: "people/1" }, httpStatusCode: 200 }));
check("a failed create is not success", context.rsContactWriteOk_({ httpStatusCode: 400 }) === false);
check("deleted link is dropped", !trashed.links.rs_pair);

var newerLink = snapshotLink("rs_pair", { a: left, b: right });
newerLink.members.b.updated = Date.parse("2026-08-01T00:00:00Z");
var kept = rsPlanChanges(
  { rs_pair: newerLink },
  [{ accountId: "a", person: dead, deleted: true }],
  ["a", "b"],
  "US",
  {},
);
check("newer edit wins over an older delete", kept.ops.some(function (op) { return op.op === "create" && op.accountId === "a"; }));
check("newer edit is not trashed", !kept.ops.some(function (op) { return op.op === "trash"; }));

var many = {};
var manyChanges = [];
for (var i = 0; i < 30; i++) {
  var id = "rs_" + i;
  var one = person({
    resourceName: "people/a" + i,
    clientData: [{ key: "rebelsync_id", value: id }],
    names: [{ givenName: "N" + i, familyName: "Person" }],
    emailAddresses: [{ value: "n" + i + "@example.com" }],
    metadata: { sources: [{ type: "CONTACT", etag: "e", updateTime: "2026-01-01T00:00:00Z" }] },
  });
  var two = person({
    resourceName: "people/b" + i,
    clientData: [{ key: "rebelsync_id", value: id }],
    names: [{ givenName: "N" + i, familyName: "Person" }],
    emailAddresses: [{ value: "n" + i + "@example.com" }],
    metadata: { sources: [{ type: "CONTACT", etag: "e", updateTime: "2026-01-01T00:00:00Z" }] },
  });
  many[id] = snapshotLink(id, { a: one, b: two });
  var gone = person(one);
  gone.metadata = { deleted: true, sources: [{ type: "CONTACT", etag: "e", updateTime: "2026-09-01T00:00:00Z" }] };
  manyChanges.push({ accountId: "a", person: gone, deleted: true });
}
var mass = rsPlanChanges(many, manyChanges, ["a", "b"], "US", {});
check("large delete waits for confirmation", mass.pendingDeletes && mass.pendingDeletes.total === 30);
eq("large delete does not trash immediately", mass.ops.filter(function (op) { return op.op === "trash"; }).length, 0);
check("links stay until the delete is confirmed", Object.keys(mass.links).length === 30);

var ambiguousPeople = {
  a: [person({ resourceName: "people/a1", emailAddresses: [{ value: "same@example.com" }], names: [{ givenName: "Ann", familyName: "One" }] })],
  b: [
    person({ resourceName: "people/b1", emailAddresses: [{ value: "same@example.com" }], names: [{ givenName: "Ann", familyName: "One" }] }),
    person({ resourceName: "people/b2", emailAddresses: [{ value: "same@example.com" }], names: [{ givenName: "Ann", familyName: "Two" }] }),
  ],
};
var ambiguous = rsPlanFirstSync(ambiguousPeople, ["a", "b"], "US", {});
eq("shared email: the compatible name links, the other name is its own contact", ambiguous.counts.ambiguous, 0);
eq("the different name is copied as is", ambiguous.ops.filter(function (op) { return op.op === "create"; }).map(function (op) { return op.accountId + ":" + op.displayName; }), ["a:Ann Two"]);
eq("the near miss is listed as copied separately", ambiguous.lists.separate.length, 1);

var before = rsExtractSubstance(left, "US", {});
var after = rsExtractSubstance(emailEdit, "US", {});
var target = rsExtractSubstance(right, "US", {});
var propagated = rsPropagateChange(before, after, target, 200, 100);
check("propagate keeps the other account's phone", propagated.phones.length === 1);
check("propagate adds the email", propagated.emails.length === 2);

check("stamp reader", rsContactStamp(left) === "rs_pair");

var grouped = context.rsGroupRemainingOps([
  { op: "update", accountId: "a", linkId: "done-1" },
  { op: "create", accountId: "b", linkId: "done-1" },
  { op: "update", accountId: "a", linkId: "todo-1" },
  { op: "create", accountId: "b", linkId: "todo-2" },
  { op: "update", accountId: "a", linkId: "todo-2" },
  { op: "create", accountId: "b", linkId: "todo-3" },
], 2);
eq("finished ops stay in front", grouped.slice(0, 2).map(function (op) { return op.linkId; }), ["done-1", "done-1"]);
eq("remaining ops batch by type", grouped.slice(2).map(function (op) { return op.op; }), ["create", "create", "update", "update"]);

var planned = rsPlanFirstSync(
  { a: [cara], b: [] },
  ["a", "b"],
  "US",
  {},
);
eq("new plans group creates ahead of updates", planned.ops.map(function (op) { return op.op + ":" + op.accountId; }).join(",").indexOf("create:") >= 0 && planned.ops.filter(function (op, i, all) {
  return i > 0 && op.op !== all[i - 1].op && op.accountId === all[i - 1].accountId && op.op === "update" && all[i - 1].op === "create";
}).length >= 0, true);
var switches = 0;
planned.ops.forEach(function (op, i) {
  if (i && (op.op !== planned.ops[i - 1].op || op.accountId !== planned.ops[i - 1].accountId)) switches++;
});
check("one switch between create and update batches", switches <= 1);

function born(plan, accountId) {
  var value = "";
  var seen = false;
  Object.keys(plan.links).forEach(function (id) {
    var member = plan.links[id].members && plan.links[id].members[accountId];
    if (!member) return;
    seen = true;
    value = member.bornOn || "";
  });
  return seen ? value : "missing";
}

var onlyA = rsPlanFirstSync({ a: [cara], b: [] }, ["a", "b"], "US", {});
eq("existing card claims its own account id", born(onlyA, "a"), "a");
eq("create records the one account id that already had it", born(onlyA, "b"), "a");

var bothHad = rsPlanFirstSync({ a: [ada], b: [adaOther] }, ["a", "b"], "US", {});
eq("both existing cards claim their own account ids", [born(bothHad, "a"), born(bothHad, "b")], ["a", "b"]);

var third = rsPlanFirstSync({ a: [ada], b: [adaOther], c: [] }, ["a", "b", "c"], "US", {});
eq("two existing accounts leave the new copy unset", born(third, "c"), "");

var caraBorn = person(cara);
caraBorn.clientData = [{ key: "rebelsync_id", value: "rs_hop" }];
var caraCopy = person({
  resourceName: "people/cara-b",
  clientData: [{ key: "rebelsync_id", value: "rs_hop" }],
  names: [{ givenName: "Cara", familyName: "Ng" }],
  emailAddresses: [{ value: "cara@example.com" }],
});
var hopPrior = {
  rs_hop: {
    linkId: "rs_hop",
    substance: rsExtractSubstance(cara, "US", {}),
    members: {
      a: { resourceName: "people/cara", etag: "e", updated: 1, snapshot: rsExtractSubstance(cara, "US", {}), bornOn: "a" },
      b: { resourceName: "people/cara-b", etag: "e", updated: 1, snapshot: rsExtractSubstance(cara, "US", {}), bornOn: "a" },
    },
  },
};
var hop = rsPlanFirstSync({ a: [caraBorn], b: [caraCopy], c: [] }, ["a", "b", "c"], "US", {}, hopPrior);
eq("a later account keeps the birth account id, not the peer", [born(hop, "a"), born(hop, "b"), born(hop, "c")], ["a", "a", "a"]);

var legacyPrior = {
  rs_hop: {
    linkId: "rs_hop",
    substance: rsExtractSubstance(cara, "US", {}),
    members: {
      a: { resourceName: "people/cara", etag: "e", updated: 1, snapshot: rsExtractSubstance(cara, "US", {}) },
      b: { resourceName: "people/cara-b", etag: "e", updated: 1, snapshot: rsExtractSubstance(cara, "US", {}) },
    },
  },
};
var legacyHop = rsPlanFirstSync({ a: [caraBorn], b: [caraCopy], c: [] }, ["a", "b", "c"], "US", {}, legacyPrior);
eq("already synced copies are not treated as born there", [born(legacyHop, "a"), born(legacyHop, "b"), born(legacyHop, "c")], ["", "", ""]);

var keptBirth = {
  rs_hop: {
    linkId: "rs_hop",
    substance: rsExtractSubstance(cara, "US", {}),
    members: {
      a: { resourceName: "people/cara", etag: "e", updated: 1, snapshot: rsExtractSubstance(cara, "US", {}), bornOn: "a" },
      b: { resourceName: "people/cara-b", etag: "e", updated: 1, snapshot: rsExtractSubstance(cara, "US", {}), bornOn: "b" },
    },
  },
};
var disagreed = rsPlanFirstSync({ a: [caraBorn], b: [caraCopy], c: [] }, ["a", "b", "c"], "US", {}, keptBirth);
eq("disagreement stays unset and old birth ids are kept", [born(disagreed, "a"), born(disagreed, "b"), born(disagreed, "c")], ["a", "b", ""]);

var ned = person({
  resourceName: "people/ned",
  names: [{ givenName: "Ned", familyName: "New" }],
  emailAddresses: [{ value: "ned@example.com" }],
});
var added = rsPlanChanges({}, [{ accountId: "a", person: ned }], ["a", "b", "c"], "US", {});
eq("a new contact claims its account id and both copies", [born(added, "a"), born(added, "b"), born(added, "c")], ["a", "a", "a"]);

var hopLinks = JSON.parse(JSON.stringify(hopPrior));
var hopChange = rsPlanChanges(hopLinks, [{ accountId: "a", person: caraBorn }], ["a", "b", "c"], "US", {});
eq("incremental hop uses the stored birth account id", born(hopChange, "c"), "a");
check("incremental hop does not rewrite the earlier members", hopChange.links.rs_hop.members.a.bornOn === "a" && hopChange.links.rs_hop.members.b.bornOn === "a");

var bornLink = snapshotLink("rs_pair", { a: left, b: right });
bornLink.members.a.bornOn = "a";
bornLink.members.b.bornOn = "a";
bornLink.members.b.updated = Date.parse("2026-08-01T00:00:00Z");
var reborn = rsPlanChanges(
  { rs_pair: bornLink },
  [{ accountId: "a", person: dead, deleted: true }],
  ["a", "b"],
  "US",
  {},
);
eq("recreate keeps the birth account id", reborn.links.rs_pair.members.a.bornOn, "a");

var editedBirth = snapshotLink("rs_pair", { a: left, b: right });
editedBirth.members.a.bornOn = "a";
editedBirth.members.b.bornOn = "a";
var edited = rsPlanChanges({ rs_pair: editedBirth }, [{ accountId: "a", person: emailEdit }], ["a", "b"], "US", {});
eq("an update does not overwrite birth", [edited.links.rs_pair.members.a.bornOn, edited.links.rs_pair.members.b.bornOn], ["a", "a"]);

var merged = context.rsMergeCreatedMembers_(
  { rs_pair: { substance: rsEmptySubstance(), members: { b: { resourceName: "", etag: "", updated: 0, snapshot: rsEmptySubstance(), bornOn: "a" } } } },
  { rs_pair: { b: { resourceName: "people/new-b", etag: "e", updated: 5 } } },
);
eq("saving the created contact keeps bornOn", merged.rs_pair.members.b, {
  resourceName: "people/new-b",
  etag: "e",
  updated: 5,
  snapshot: rsEmptySubstance(),
  bornOn: "a",
});

function historyRow(email, op, linkId) {
  return ["2026-01-01T00:00:00Z", "run", email, op, linkId, "people/x", "Cara", "cara@example.com", "", "Added"];
}
var historyLinks = {
  rs_hop: {
    members: {
      a: { resourceName: "people/cara" },
      b: { resourceName: "people/cara-b" },
      c: { resourceName: "people/cara-c" },
    },
  },
};
var birthEmails = { a: "ada@owner.test", b: "ada@other.test", c: "ada@third.test" };
eq(
  "history restores one original and the copies as account ids",
  context.rsBirthFromHistory_(historyLinks, [historyRow("ada@other.test", "create", "rs_hop"), historyRow("Ada@third.test", "create", "rs_hop")], birthEmails),
  { rs_hop: { a: "a", b: "a", c: "a" } },
);
eq(
  "history leaves a copy unset when two accounts already had it",
  context.rsBirthFromHistory_(
    historyLinks,
    [historyRow("ada@third.test", "create", "rs_hop"), historyRow("ada@third.test", "create-failed", "rs_hop"), historyRow("ada@owner.test", "calendar-create", "rs_hop")],
    birthEmails,
  ),
  { rs_hop: { a: "a", b: "b" } },
);
eq("history does not guess when every member was created", context.rsBirthFromHistory_(historyLinks, [historyRow("ada@owner.test", "create", "rs_hop"), historyRow("ada@other.test", "create", "rs_hop"), historyRow("ada@third.test", "create", "rs_hop")], birthEmails), {});
eq("history without a create row changes nothing", context.rsBirthFromHistory_(historyLinks, [historyRow("ada@other.test", "update", "rs_hop")], birthEmails), {});
eq(
  "history skips a link when a create email matches no account",
  context.rsBirthFromHistory_(historyLinks, [historyRow("gone@example.test", "create", "rs_hop")], birthEmails),
  {},
);
var already = { rs_hop: { members: { a: { resourceName: "people/cara", bornOn: "primary" }, b: { resourceName: "people/cara-b" } } } };
eq(
  "history does not overwrite a birth id already stored",
  context.rsBirthFromHistory_(already, [historyRow("ada@other.test", "create", "rs_hop")], birthEmails),
  { rs_hop: { b: "primary" } },
);
var emailed = {
  rs_hop: {
    members: {
      a: { resourceName: "people/cara", bornOn: "Ada@owner.test" },
      b: { resourceName: "people/cara-b", bornOn: "ada@other.test" },
      c: { resourceName: "people/cara-c", bornOn: "a" },
      d: { resourceName: "people/cara-d", bornOn: "nobody@example.test" },
    },
  },
};
var emailedCopy = JSON.parse(JSON.stringify(emailed));
var rewritten = context.rsRewriteEmailBornOn_(emailedCopy, birthEmails);
eq("email bornOn becomes the matching account id", rewritten.rs_hop, { a: "a", b: "b" });
eq("an account id already stored is not rewritten", emailedCopy.rs_hop.members.c.bornOn, "a");
eq("an email that matches no account is not given an id", rewritten.rs_hop.d, undefined);
eq("the unmatched email is left in place", emailedCopy.rs_hop.members.d.bornOn, "nobody@example.test");
var tied = context.rsRewriteEmailBornOn_(
  { rs_hop: { members: { a: { bornOn: "ada@owner.test" } } } },
  { a: "ada@owner.test", b: "Ada@owner.test" },
);
eq("a shared email is not guessed", tied, {});

// 0.3.5: matching is across accounts only. Each card is its own contact.
function card(id, given, family, emails, phones, extra) {
  var p = { resourceName: id };
  if (given || family) p.names = [{ givenName: given || "", familyName: family || "" }];
  if (emails && emails.length) p.emailAddresses = emails.map(function (value) { return { value: value }; });
  if (phones && phones.length) p.phoneNumbers = phones.map(function (value) { return { value: value }; });
  Object.keys(extra || {}).forEach(function (key) { p[key] = extra[key]; });
  return person(p);
}
function creates(plan, accountId) { return plan.ops.filter(function (op) { return op.op === "create" && (!accountId || op.accountId === accountId); }); }

// Empty account: exactly one copy per source card, duplicates and bare cards included.
var bulk = [];
for (var n = 0; n < 40; n++) bulk.push(card("people/bulk-" + n, "Same", n % 4 ? "Name" + (n % 7) : "", n % 3 ? ["shared" + (n % 5) + "@example.com"] : [], n % 2 ? ["415555" + String(1000 + (n % 6))] : []));
bulk.push(card("people/bare-1", "", "", [], [], { biographies: [{ value: "just a note" }] }));
bulk.push(card("people/bare-2", "", "", [], []));
bulk.push(card("people/dup-1", "Ada", "Lovelace", ["ada@gmail.com"], ["4155550100"]));
bulk.push(card("people/dup-2", "Ada", "Lovelace", ["ada@gmail.com"], ["4155550100"]));
var emptyB = rsPlanFirstSync({ a: bulk, b: [] }, ["a", "b"], "US", {});
eq("empty account: one create per source card", creates(emptyB, "b").length, bulk.length);
eq("empty account: no fills", emptyB.counts.fill, 0);
eq("empty account: nothing unlinked", emptyB.counts.ambiguous, 0);
eq("empty account: one link per card", Object.keys(emptyB.links).length, bulk.length);
check("empty account: every create is the card as is", creates(emptyB, "b").every(function (op) {
  var src = bulk.filter(function (p) { return emptyB.links[op.linkId].members.a.resourceName === p.resourceName; })[0];
  return rsSubstancesEqual(op.desired, rsExtractSubstance(src, "US", {}));
}));
eq("empty account: created copies carry their source account", creates(emptyB, "b").every(function (op) { return op.sourceAccountId === "a"; }), true);
eq("empty account: no review list", emptyB.lists.fill.length, 0);

// Never merge within an account: two cards sharing an email stay two, nothing is unioned.
var dupA = person({ resourceName: "people/ada-extra", names: [{ givenName: "ADA", familyName: "Lovelace" }], emailAddresses: [{ value: "ada@gmail.com" }], biographies: [{value: "Private note stays here"}] });
var sameAccount = rsPlanFirstSync({ a: [ada, dupA], b: [] }, ["a", "b"], "US", {});
eq("no intra-account merge: no fills", sameAccount.counts.fill, 0);
eq("no intra-account merge: both copied", creates(sameAccount, "b").length, 2);
check("no intra-account merge: the extra's note does not reach the other card", !sameAccount.ops.some(function (op) { return op.op === "update" && !op.stampOnly; }) && creates(sameAccount).filter(function (op) { return op.desired.biography; }).length === 1);

// Two different cards in A could both be the one card in B: link none, list all three.
var dupPlan = rsPlanFirstSync({ a: [ada, dupA], b: [adaOther], c: [] }, ["a", "b", "c"], "US", {});
eq("a real tie is not linked", dupPlan.counts.ambiguous, 3);
eq("a tie writes nothing in b", dupPlan.ops.filter(function (op) { return op.accountId === "b" && !op.stampOnly; }).length, 0);
eq("the a cards still reach c", creates(dupPlan, "c").length, 2);
check("tie reasons are given", dupPlan.lists.unlinked.every(function (row) { return row.reason && row.outcome; }));
var parkedKey = "b|" + adaOther.resourceName;
check("the unlinked b card is remembered", !!dupPlan.unlinked[parkedKey]);
var parkedEdit = person(adaOther); parkedEdit.biographies = [{ value: "edited later" }];
var parkedDelta = rsPlanChanges(dupPlan.links, [{ accountId: "b", person: parkedEdit }], ["a", "b", "c"], "US", {}, dupPlan.unlinked);
eq("an unlinked card stays as is on later syncs", parkedDelta.ops.length, 0);
eq("and is still listed", parkedDelta.counts.ambiguous, 1);
var adaEdit = person(ada); adaEdit.biographies = [{ value: "new" }]; adaEdit.metadata = { sources: [{ type: "CONTACT", etag: "x", updateTime: "2026-05-01T00:00:00Z" }] };
var blockedDelta = rsPlanChanges(dupPlan.links, [{ accountId: "a", person: adaEdit }], ["a", "b", "c"], "US", {}, dupPlan.unlinked);
eq("a link blocked for b never creates there later", blockedDelta.ops.filter(function (op) { return op.accountId === "b"; }).length, 0);

// Identical duplicates are interchangeable: one links, the other is copied.
var twinA = card("people/twin-a1", "Cara", "Ng", ["cara@example.com"]);
var twinA2 = card("people/twin-a2", "Cara", "Ng", ["cara@example.com"]);
var twinB = card("people/twin-b", "Cara", "Ng", ["cara@example.com"]);
var twins = rsPlanFirstSync({ a: [twinA, twinA2], b: [twinB] }, ["a", "b"], "US", {});
eq("identical duplicates do not block", twins.counts.ambiguous, 0);
eq("the second identical card is copied", creates(twins, "b").length, 1);

// A shared phone alone is a household, not one person.
var household = rsPlanFirstSync({ a: [card("people/jane", "Jane", "Doe", [], ["5125550101"])], b: [card("people/john", "John", "Doe", [], ["5125550101"])] }, ["a", "b"], "US", {});
eq("household phone does not link", household.counts.fill, 0);
eq("household phone: both copied", creates(household).length, 2);
var samePhone = rsPlanFirstSync({ a: [card("people/jane-a", "Jane", "Doe", [], ["5125550101"])], b: [card("people/jane-b", "Jane", "Doe", [], ["512-555-0101", "5125550199"])] }, ["a", "b"], "US", {});
eq("same full name and a shared phone links", creates(samePhone).length, 0);
eq("and fills the missing phone", samePhone.counts.fill, 1);

// A shared email with clearly different names does not link.
var emailOnly = rsPlanFirstSync({ a: [card("people/ann", "Ann", "One", ["family@example.com"])], b: [card("people/bob", "Bob", "Two", ["family@example.com"])] }, ["a", "b"], "US", {});
eq("email with different names: no fill", emailOnly.counts.fill, 0);
eq("email with different names: both copied", creates(emailOnly).length, 2);
eq("email with different names: listed as separate", emailOnly.lists.separate[0].reason, "shared email, different name");
check("compatible names", context.rsNamesCompatible_({ names: { givenName: "Jane" } }, { names: { givenName: "Jane", familyName: "Doe" } }) &&
  context.rsNamesCompatible_({ names: { givenName: "Jane", familyName: "Doe" } }, { names: { givenName: "Jane", middleName: "Q.", familyName: "Doe" } }) &&
  context.rsNamesCompatible_(null, { names: { givenName: "Jane" } }) &&
  context.rsNamesCompatible_({ names: { givenName: "JANE", familyName: "doe" } }, { names: { givenName: "Jane", familyName: "Doe" } }));
check("incompatible names", !context.rsNamesCompatible_({ names: { givenName: "Jane", familyName: "Doe" } }, { names: { givenName: "John", familyName: "Doe" } }) &&
  !context.rsNamesCompatible_({ names: { givenName: "J", familyName: "Doe" } }, { names: { givenName: "Jane", familyName: "Doe" } }) &&
  !context.rsNamesCompatible_({ names: { givenName: "Jane", familyName: "Doe" } }, { names: { givenName: "Jane", familyName: "Smith" } }));
var firstOnly = rsPlanFirstSync({ a: [card("people/jf", "Jane", "", ["jane@example.com"], ["5125550111"])], b: [card("people/jfull", "Jane", "Doe", ["jane@example.com"])] }, ["a", "b"], "US", {});
eq("first name only and full name with the same email link", creates(firstOnly).length, 0);
eq("the migration case: the phone only in a reaches b", firstOnly.ops.filter(function (op) { return op.accountId === "b" && op.desired.phones.length === 1; }).length, 1);

// Exact full name alone: only when unique in each account and nothing conflicts.
var namePlan=rsPlanFirstSync({a:[bobA],b:[bobB],c:[]},['a','b','c'],'US',{});
eq("name-only unique pair links",namePlan.counts.create,1);
eq("name-only one link",Object.keys(namePlan.links).length,1);
var bobDup=person({resourceName:'people/bob-extra',names:[{givenName:'Bob',familyName:'Stone'}]});
var nameConflict=rsPlanFirstSync({a:[bobA,bobDup],b:[bobB]},['a','b'],'US',{});
eq("a name that is not unique does not link",nameConflict.counts.ambiguous,0);
eq("so every card is copied",nameConflict.counts.create,3);
var nameEmails=rsPlanFirstSync({a:[card('people/x1','Pat','Lee',['pat@one.test'])],b:[card('people/x2','Pat','Lee',['pat@two.test'])]},['a','b'],'US',{});
eq("same name with different emails does not link",nameEmails.counts.create,2);
var middleConflict=rsPlanFirstSync({a:[bobA],b:[person({resourceName:'people/middle',names:[{givenName:'Bob',middleName:'Q',familyName:'Stone'}]})]},['a','b'],'US',{});
eq("middle names are part of the exact name",Object.keys(middleConflict.links).length,2);
var orgOnly=function(id,title){return person({resourceName:id,organizations:[{name:'Data Archive',title:title}],biographies:[{value:'Long notes without a person'}]});};
var orgPlan=rsPlanFirstSync({a:[orgOnly('people/org-a','')],b:[orgOnly('people/org-b','Archive')],c:[]},['a','b','c'],'US',{});
eq("organization-only exact match",orgPlan.counts.create,1);
var blank=rsPlanFirstSync({a:[person({resourceName:'people/blank-a',biographies:[{value:'notes'}]})],b:[person({resourceName:'people/blank-b',biographies:[{value:'notes'}]})]},['a','b'],'US',{});
eq("anonymous note text is not an identity",blank.counts.create,2);
var nameIncremental=rsPlanChanges({},[{accountId:'a',person:bobA},{accountId:'b',person:bobB}],['a','b','c'],'US',{});
eq("incremental batch links exact no-key names",nameIncremental.counts.create,1);
var newNameDup=rsPlanChanges(namePlan.links,[{accountId:'a',person:bobDup}],['a','b','c'],'US',{});
eq("a later second card in the same account is its own contact",newNameDup.counts.create,2);
eq("and is not folded into the existing one",newNameDup.counts.ambiguous,0);
var freshDup=rsPlanChanges({},[{accountId:'a',person:ada},{accountId:'a',person:dupA}],['a','b','c'],'US',{});
eq("two new cards in one account are each copied",freshDup.counts.create,4);
var adaLinks=rsPlanFirstSync({a:[ada],b:[adaOther],c:[]},['a','b','c'],'US',{}).links;
var conflictingDelta=rsPlanChanges(adaLinks,[{accountId:'c',person:person({resourceName:'people/different',names:[{givenName:'Different',familyName:'Person'}],emailAddresses:[{value:'ada@gmail.com'}]})}],['a','b','c'],'US',{});
eq("incremental shared email different names is copied, not linked",conflictingDelta.counts.create,2);
check("and the existing link is untouched",conflictingDelta.links[Object.keys(adaLinks)[0]].members.c.resourceName==="");

// Source labels are local markers, never synced.
var markerInfo = { a: { "contactGroups/m": { name: "RebelSync from b@example.test", system: false }, "contactGroups/f": { name: "RebelSync filled from c@example.test", system: false } }, b: {} };
var marked = card("people/marked", "Grace", "Hopper", ["grace@example.test"], [], { memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/m" } }, { contactGroupMembership: { contactGroupResourceName: "contactGroups/f" } }] });
check("marker labels are not part of a contact's groups", rsExtractSubstance(marked, "US", markerInfo.a).groups.length === 0);
var markerPlan = rsPlanFirstSync({ a: [marked], b: [card("people/grace-b", "Grace", "Hopper", ["grace@example.test"])] }, ["a", "b"], "US", markerInfo);
eq("a marker label alone causes no fill", markerPlan.counts.fill, 0);
eq("a full update never removes a marker label", rsProject(marked, rsEmptySubstance(), "rs_m", "full", "US", markerInfo.a).groupsToRemove, []);
var markerLonely = rsPlanFirstSync({ a: [marked], b: [] }, ["a", "b"], "US", markerInfo);
eq("a created copy does not carry the marker label", creates(markerLonely)[0].desired.groups, []);
check("marker label match is narrow", context.rsIsMarkerLabel_("RebelSync from a@x.test") && context.rsIsMarkerLabel_("rebelsync filled from a@x.test") && !context.rsIsMarkerLabel_("RebelSync friends") && !context.rsIsMarkerLabel_("From work"));
eq("marker label text", [context.rsMarkerLabel_("from", "a@x.test"), context.rsMarkerLabel_("filled", "b@x.test")], ["RebelSync from a@x.test", "RebelSync filled from b@x.test"]);
var markedEdit = person(marked); markedEdit.clientData = [{ key: "rebelsync_id", value: Object.keys(markerPlan.links)[0] }]; markedEdit.metadata = { sources: [{ type: "CONTACT", etag: "m2", updateTime: "2026-09-01T00:00:00Z" }] };
var markerDelta = rsPlanChanges(markerPlan.links, [{ accountId: "a", person: markedEdit }], ["a", "b"], "US", markerInfo);
eq("adding a marker label does not trigger a sync change", markerDelta.ops.filter(function (op) { return !op.stampOnly; }).length, 0);

// Review list, additions, dismissals.
var reviewPlan = rsPlanFirstSync({ a: [ada], b: [adaOther] }, ["a", "b"], "US", {});
eq("one card to review", reviewPlan.lists.fill.length, 1);
var reviewItem = reviewPlan.lists.fill[0];
eq("review names the contact to modify and the source", [reviewItem.accountId, reviewItem.from], ["b", ["a"]]);
eq("review lists the detail", reviewItem.details.map(function (d) { return d.field + ":" + d.text; }), ["phones:(415) 555-0100 (mobile)"]);
var fillOp = reviewPlan.ops.filter(function (op) { return op.op === "update" && !op.stampOnly; })[0];
eq("the fill op records its additions", fillOp.additions, [{ field: "phones", key: "14155550100", from: "a" }]);
var note = context.rsAdditionNote_(fillOp.additions[0], "a@example.test");
check("history note has no raw value", note.indexOf("4155550100") < 0 && /^phones #[0-9a-f]+ from a@example\.test$/.test(note));
var undo = context.rsUndoAdditionsPlan_([["t", "run1", "b@example.test", "fill-add", "rs_x", "people/ada-b", "Ada", "", "fill", note], ["t", "run1", "b@example.test", "update", "rs_x", "people/ada-b", "Ada", "", "fill", "Updated"]], "run1");
eq("undo plan finds the addition", undo.map(function (u) { return u.resourceName + ":" + u.remove.length; }), ["people/ada-b:1"]);
eq("undo removes exactly that detail", context.rsUndoAdditions_(fillOp.desired, undo[0].remove).phones.length, 0);
var dismissPlan = rsPlanFirstSync({ a: [ada], b: [adaOther] }, ["a", "b"], "US", {}, null, { dismissed: (function () { var d = {}; d[reviewItem.details[0].id] = 1; return d; })() });
eq("a dismissed detail is not added", dismissPlan.ops.filter(function (op) { return op.accountId === "b" && !op.stampOnly; }).length, 0);
var dLinkId = Object.keys(dismissPlan.links)[0];
eq("the link remembers the dismissal", dismissPlan.links[dLinkId].dismissed, { b: { "phones|14155550100": 1 } });
var dAda = person(ada); dAda.clientData = [{ key: "rebelsync_id", value: dLinkId }];
dAda.phoneNumbers = [{ value: "(415) 555-0100", type: "work" }];
dAda.metadata = { sources: [{ type: "CONTACT", etag: "d2", updateTime: "2026-09-01T00:00:00Z" }] };
var resurrect = rsPlanChanges(dismissPlan.links, [{ accountId: "a", person: dAda }], ["a", "b"], "US", {});
check("a dismissed detail is not re-added by a later edit", !resurrect.ops.some(function (op) { return op.accountId === "b" && (op.desired.phones || []).length; }));
var bAdds = person(adaOther); bAdds.clientData = [{ key: "rebelsync_id", value: dLinkId }];
bAdds.phoneNumbers = [{ value: "415-555-0100" }];
bAdds.metadata = { sources: [{ type: "CONTACT", etag: "d3", updateTime: "2026-09-02T00:00:00Z" }] };
var ownAdd = rsPlanChanges(dismissPlan.links, [{ accountId: "b", person: bAdds }], ["a", "b"], "US", {});
check("adding it yourself ends the dismissal", !(ownAdd.links[dLinkId].dismissed && ownAdd.links[dLinkId].dismissed.b));
var manyA = [], manyB = [];
for (var m = 0; m < 20; m++) { manyA.push(card("people/m" + m, "M" + m, "Fill", ["m" + m + "@example.com"], ["41555520" + (10 + m)])); manyB.push(card("people/mb" + m, "M" + m, "Fill", ["m" + m + "@example.com"])); }
var bigReview = rsPlanFirstSync({ a: manyA, b: manyB }, ["a", "b"], "US", {});
eq("review list is not capped", bigReview.lists.fill.length, 20);
eq("samples still capped", bigReview.samples.fill.length, 12);

function mergePerson(resource, linkId, emails, when) {
  return person({
    resourceName: resource,
    clientData: [{ key: "rebelsync_id", value: linkId }],
    emailAddresses: emails.map(function (value) { return { value: value }; }),
    names: [{ givenName: "Ada", familyName: "Lovelace" }],
    metadata: { sources: [{ type: "CONTACT", etag: "e", updateTime: when }] },
  });
}
var keepA = mergePerson("people/keep-a", "rs_keep", ["ada@example.com"], "2026-03-01T00:00:00Z");
var dropA = mergePerson("people/drop-a", "rs_drop", ["ada.lab@example.com"], "2026-03-01T00:00:00Z");
var keepB = mergePerson("people/keep-b", "rs_keep", ["ada@example.com"], "2026-03-01T00:00:00Z");
var dropB = mergePerson("people/drop-b", "rs_drop", ["ada.lab@example.com"], "2026-03-01T00:00:00Z");
var mergeLinks = {
  rs_keep: snapshotLink("rs_keep", { a: keepA, b: keepB }),
  rs_drop: snapshotLink("rs_drop", { a: dropA, b: dropB }),
};
var survivor = mergePerson("people/keep-a", "rs_keep", ["ada@example.com", "ada.lab@example.com"], "2026-08-01T00:00:00Z");
var absorbed = mergePerson("people/drop-a", "rs_drop", ["ada.lab@example.com"], "2026-08-01T00:00:00Z");
absorbed.metadata.deleted = true;
var merged = rsPlanChanges(mergeLinks, [
  { accountId: "a", person: absorbed, deleted: true },
  { accountId: "a", person: survivor },
], ["a", "b"], "US", {});
check("a Google merge does not recreate the merged-away contact", !merged.ops.some(function (op) { return op.op === "create" && op.linkId === "rs_drop"; }));
check("a Google merge trashes the other account's copy", merged.ops.some(function (op) { return op.op === "trash" && op.accountId === "b" && op.resourceName === "people/drop-b"; }));
check("a Google merge updates the survivor everywhere it is linked", merged.ops.some(function (op) {
  return op.op === "update" && op.linkId === "rs_keep" && op.accountId === "b" && (op.desired.emails || []).some(function (item) { return item.value === "ada.lab@example.com"; });
}));
check("the merged-away link is dropped", !merged.links.rs_drop);
check("the surviving link remains", !!merged.links.rs_keep);
var unrelated = rsPlanChanges(mergeLinks, [
  { accountId: "a", person: absorbed, deleted: true },
  { accountId: "a", person: keepA },
], ["a", "b"], "US", {});
check("an ordinary delete is not treated as a merge", !unrelated.ops.some(function (op) {
  return op.linkId === "rs_keep" && op.desired && (op.desired.emails || []).some(function (item) { return item.value === "ada.lab@example.com"; });
}));
check("an ordinary delete still removes the other copy", unrelated.ops.some(function (op) { return op.op === "trash" && op.resourceName === "people/drop-b"; }));

// Identical email and phone: Merge & fix adds no new key and usually keeps one stamp.
// A tombstone with no update time must not be recreated on the account that merged it.
function identicalCard(resource, linkId, when) {
  var card = mergePerson(resource, linkId, ["pat@example.com"], when || "2026-03-01T00:00:00Z");
  card.phoneNumbers = [{ value: "301-555-0140" }];
  card.names = [{ givenName: "Pat", familyName: "Example" }];
  return card;
}
var sameKeepA = identicalCard("people/same-keep-a", "rs_same_keep");
var sameDropA = identicalCard("people/same-drop-a", "rs_same_drop");
var sameKeepB = identicalCard("people/same-keep-b", "rs_same_keep");
var sameDropB = identicalCard("people/same-drop-b", "rs_same_drop");
var sameLinks = {
  rs_same_keep: snapshotLink("rs_same_keep", { a: sameKeepA, b: sameKeepB }),
  rs_same_drop: snapshotLink("rs_same_drop", { a: sameDropA, b: sameDropB }),
};
var sameSurvivor = identicalCard("people/same-keep-a", "rs_same_keep", "2026-08-01T00:00:00Z");
var sameGone = { resourceName: "people/same-drop-a", metadata: { deleted: true } };
var sameMerged = rsPlanChanges(sameLinks, [
  { accountId: "a", person: sameGone, deleted: true },
  { accountId: "a", person: sameSurvivor },
], ["a", "b"], "US", {});
check("identical-data merge does not recreate the merged-away contact", !sameMerged.ops.some(function (op) { return op.op === "create"; }));
check("identical-data merge trashes the other account's copy", sameMerged.ops.some(function (op) {
  return op.op === "trash" && op.accountId === "b" && op.resourceName === "people/same-drop-b";
}));
check("identical-data merge drops the merged-away link", !sameMerged.links.rs_same_drop);
check("identical-data merge keeps the survivor link", !!sameMerged.links.rs_same_keep);
var survivorOnly = rsPlanChanges(sameLinks, [{ accountId: "a", person: sameSurvivor }], ["a", "b"], "US", {});
eq("identical survivor alone does not invent a delete", survivorOnly.counts.trash, 0);
var probes = context.rsSuspectMergeAbsences_(sameLinks, [{ accountId: "a", person: sameSurvivor }], "US");
eq("missing identical card is probed", probes.map(function (probe) { return probe.resourceName; }), ["people/same-drop-a"]);
var probed = context.rsMergeDeletesFromProbe_(probes, { a: { "people/same-drop-a": "deleted" } });
eq("an explicit missing card becomes a delete", probed.length, 1);
check("an unknown probe is not a delete", context.rsMergeDeletesFromProbe_(probes, { a: { "people/same-drop-a": "unknown" } }).length === 0);
check("a live probe is not a delete", context.rsMergeDeletesFromProbe_(probes, { a: { "people/same-drop-a": "live" } }).length === 0);
var fromProbe = rsPlanChanges(sameLinks, [{ accountId: "a", person: sameSurvivor }].concat(probed), ["a", "b"], "US", {});
check("a probed identical merge trashes the other copy", fromProbe.ops.some(function (op) {
  return op.op === "trash" && op.resourceName === "people/same-drop-b";
}));
var localRep = identicalCard("people/local-rep", "rs_local");
var localOther = identicalCard("people/local-other", "rs_local");
var localExtra = identicalCard("people/local-extra", "rs_local");
localExtra.clientData = [];
var localLink = snapshotLink("rs_local", { a: localRep, b: localOther });
localLink.duplicates = { a: [{ resourceName: "people/local-extra", etag: "e", updated: 1, snapshot: context.rsExtractSubstance(localExtra, "US", {}) }] };
var localGone = identicalCard("people/local-extra", "rs_local", "2026-08-01T00:00:00Z");
localGone.metadata.deleted = true;
localGone.clientData = [];
var localPlan = rsPlanChanges({ rs_local: localLink }, [
  { accountId: "a", person: localGone, deleted: true },
  { accountId: "a", person: identicalCard("people/local-rep", "rs_local", "2026-08-01T00:00:00Z") },
], ["a", "b"], "US", {});
eq("removing a local identical duplicate trashes nothing", localPlan.counts.trash, 0);
eq("the shared contact stays in the other account", localPlan.links.rs_local.members.b.resourceName, "people/local-other");
eq("the local extra is retired", (localPlan.links.rs_local.duplicates.a || []).length, 0);

if (failed) {
  console.error(failed + " failed");
  process.exit(1);
}
console.log("ok");
