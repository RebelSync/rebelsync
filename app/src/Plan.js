// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Pure planning: first sync (match, fill, copy), ongoing sync (propagate
// edits and deletes), mass-delete guard, size limit, foreign stamps.

var RS_MASS_DELETE_MIN = 25;
var RS_MASS_DELETE_RATIO = 0.05;

function rsRecordsFromPeople_(peopleByAccount, region, groupInfoByAccount) {
  var records = [];
  Object.keys(peopleByAccount || {}).forEach(function (accountId) {
    var people = peopleByAccount[accountId] || [];
    var groupInfo = (groupInfoByAccount && groupInfoByAccount[accountId]) || {};
    for (var i = 0; i < people.length; i++) {
      var person = people[i];
      if (!person || (person.metadata && person.metadata.deleted)) continue;
      var substance = rsExtractSubstance(person, region, groupInfo);
      records.push({
        localId: accountId + "|" + (person.resourceName || String(i)),
        accountId: accountId,
        resourceName: person.resourceName || "",
        etag: rsContactSourceEtag(person),
        stamp: rsContactStamp(person),
        emailKeys: rsEmailKeys_(substance),
        phoneKeys: rsPhoneKeys_(substance),
        nameKey: rsNameKey(substance.names),
        substance: substance,
        updated: rsPersonUpdatedMs(person),
      });
    }
  });
  return records;
}

// take (0.3.13e, Mains.js): accounts whose existing stamps are another
// main's; this main writes its own there. They still match by stamp.
function rsStableLinkId_(members, take) {
  var stamps = [];
  members.forEach(function (member) {
    if (take && (take["*"] || take[member.accountId])) return;
    if (member.stamp) stamps.push(member.stamp);
  });
  var unique = Object.keys(
    stamps.reduce(function (map, stamp) {
      map[stamp] = 1;
      return map;
    }, {}),
  ).sort();
  if (unique.length === 1) return unique[0];
  if (unique.length > 1) return unique[0];
  return "rs_" + rsHash_(members.map(function (member) { return member.localId; }).sort().join("|"));
}

function rsSampleRecord_(record) {
  var display = rsDisplayFromSubstance(record.substance);
  return { name: display.name, email: display.email, accountId: record.accountId };
}

function rsSamplesFromOps_(ops, opName, limit) {
  var list = (ops || []).filter(function (op) {
    return op.op === opName && !op.stampOnly;
  });
  if (limit) list = list.slice(0, limit);
  return list.map(function (op) {
    return { name: op.displayName || "", email: op.primaryEmail || "", accountId: op.accountId, op: op.op, from: op.sourceAccountId || "" };
  });
}

// A short, readable form of one detail, for the review list.
function rsDetailText_(field, item) {
  if (!item) return "";
  var value = item.value;
  if (field === "addresses") return value.formattedValue || [value.streetAddress, value.extendedAddress, value.poBox, value.city, value.region, value.postalCode, value.country].filter(Boolean).join(", ");
  if (field === "organizations") return [value.name, value.title, value.department].filter(Boolean).join(", ");
  if (field === "events") return (item.formattedType || item.type || "Date") + ": " + [value.year || "", value.month, value.day].filter(Boolean).join("-");
  if (field === "userDefined") return (item.type || item.key) + ": " + (value || "");
  if (field === "ims") return value + (item.protocol ? " (" + item.protocol + ")" : "");
  var text = String(value == null ? "" : value);
  var label = item.formattedType || item.type || "";
  return label && field !== "groups" ? text + " (" + label + ")" : text;
}

var RS_FIELD_TITLES = {
  names: "Name",
  nickname: "Nickname",
  biography: "Notes",
  birthday: "Birthday",
  emails: "Email",
  phones: "Phone",
  addresses: "Address",
  organizations: "Organization",
  urls: "Website",
  relations: "Relation",
  ims: "Chat",
  events: "Date",
  userDefined: "Custom field",
  groups: "Label",
};

// Details that offered has and before lacks. Each one names an account it came
// from, so the review list can say "Details to add (from ...)".
function rsAdditions_(before, offered, others) {
  var base = before || rsEmptySubstance();
  var out = [];
  function sourceOf(test) {
    for (var i = 0; i < (others || []).length; i++) if (test(others[i].substance || rsEmptySubstance())) return others[i].accountId;
    return "";
  }
  if (!base.names && offered.names) out.push({ field: "names", key: "", title: RS_FIELD_TITLES.names, text: rsDisplayFromSubstance(offered).name, from: sourceOf(function (sub) { return !!sub.names; }) });
  ["nickname", "biography"].forEach(function (field) {
    if (!base[field] && offered[field]) out.push({ field: field, key: "", title: RS_FIELD_TITLES[field], text: String(offered[field]).slice(0, 120), from: sourceOf(function (sub) { return !!sub[field]; }) });
  });
  if (!base.birthday && !base.birthdayHeld && offered.birthday) out.push({ field: "birthday", key: "", title: RS_FIELD_TITLES.birthday, text: [offered.birthday.year || "", offered.birthday.month, offered.birthday.day].filter(Boolean).join("-"), from: sourceOf(function (sub) { return !!sub.birthday; }) });
  RS_MULTI_FIELDS.forEach(function (field) {
    var have = rsIndexItems_(base[field]);
    (offered[field] || []).forEach(function (item) {
      if (have[item.key]) return;
      out.push({ field: field, key: item.key, title: RS_FIELD_TITLES[field] || field, text: rsDetailText_(field, item), from: sourceOf(function (sub) { return (sub[field] || []).some(function (other) { return other.key === item.key; }); }) });
    });
  });
  return out;
}

function rsDetailId_(accountId, resourceName, addition) {
  return accountId + "|" + resourceName + "|" + addition.field + "|" + (addition.key || "");
}

// Removes the details in dismissed ("field|key" -> 1) from substance, except
// any the account's own card already has.
// History note for one added detail: "phones #1a2b3c4d from a@example.com".
// The hash is of the normalized key, never the value.
function rsAdditionNote_(addition, fromEmail) {
  var tag = addition.key ? " #" + rsHash_(addition.key) : "";
  return addition.field + tag + (fromEmail ? " from " + fromEmail : "");
}

// Sketch for a later "Undo additions": reads History rows ("fill-add") from one
// run and returns, per account email and contact, the details to remove. A
// caller would read each contact, drop items whose rsHash_(key) matches, and
// write it back with mode "full". Not wired to the page in 0.3.5.
function rsUndoAdditionsPlan_(historyRows, runId) {
  var out = {};
  (historyRows || []).forEach(function (row) {
    if (!row || String(row[3] || "") !== "fill-add") return;
    if (runId && String(row[1] || "") !== runId) return;
    var email = String(row[2] || ""), resourceName = String(row[5] || "");
    var match = String(row[9] || "").match(/^([A-Za-z]+)(?: #([0-9a-f]+))?/);
    if (!email || !resourceName || !match) return;
    var key = email + "|" + resourceName;
    if (!out[key]) out[key] = { email: email, resourceName: resourceName, linkId: String(row[4] || ""), remove: [] };
    out[key].remove.push({ field: match[1], hash: match[2] || "" });
  });
  return Object.keys(out).map(function (key) { return out[key]; });
}

// Removes the details an undo plan lists from one contact's substance.
function rsUndoAdditions_(substance, remove) {
  var out = rsClone_(substance || rsEmptySubstance());
  (remove || []).forEach(function (item) {
    if (RS_MULTI_FIELDS.indexOf(item.field) >= 0) {
      out[item.field] = (out[item.field] || []).filter(function (entry) { return rsHash_(entry.key) !== item.hash; });
    } else if (item.field === "names") out.names = null;
    else if (item.field === "birthday") out.birthday = null;
    else if (item.field === "nickname" || item.field === "biography") out[item.field] = "";
  });
  return out;
}

function rsStripDismissed_(substance, dismissed, own) {
  var out = rsClone_(substance || rsEmptySubstance());
  if (!dismissed || !Object.keys(dismissed).length) return out;
  var mine = own || rsEmptySubstance();
  if (dismissed["names|"] && !mine.names) out.names = null;
  if (dismissed["nickname|"] && !mine.nickname) out.nickname = "";
  if (dismissed["biography|"] && !mine.biography) out.biography = "";
  if (dismissed["birthday|"] && !mine.birthday) out.birthday = null;
  RS_MULTI_FIELDS.forEach(function (field) {
    var keep = rsIndexItems_(mine[field]);
    out[field] = (out[field] || []).filter(function (item) {
      return !dismissed[field + "|" + item.key] || !!keep[item.key];
    });
  });
  return out;
}

function rsUpdateOp_(accountId, linkId, resourceName, etag, desired, updated, stampOnly) {
  var display = rsDisplayFromSubstance(desired);
  return {
    op: "update",
    mode: stampOnly ? "fill" : "fill",
    accountId: accountId,
    linkId: linkId,
    resourceName: resourceName,
    etag: etag || "",
    desired: desired,
    updated: updated || 0,
    displayName: display.name,
    primaryEmail: display.email,
    stampOnly: !!stampOnly,
    base: null,
  };
}

function rsCreateOp_(accountId, linkId, substance) {
  var display = rsDisplayFromSubstance(substance);
  return {
    op: "create",
    mode: "fill",
    accountId: accountId,
    linkId: linkId,
    resourceName: "",
    desired: substance,
    updated: 0,
    displayName: display.name,
    primaryEmail: display.email,
  };
}

function rsRebuildIndex_(links) {
  var index = {};
  Object.keys(links || {}).forEach(function (id) {
    var members = links[id].members || {};
    Object.keys(members).forEach(function (accountId) {
      if (members[accountId].resourceName) index[accountId + "|" + members[accountId].resourceName] = id;
    });
    Object.keys(links[id].duplicates || {}).forEach(function (accountId) {
      links[id].duplicates[accountId].forEach(function (member) { index[accountId + "|" + member.resourceName] = id; });
    });
  });
  return index;
}

// First sync, and the first sync of a newly added account. Matching is across
// accounts only (see Match.js). Each card is its own contact: a card with no
// match in another account is copied there as is, including a card with no
// email or phone, and each of two duplicate cards in one account is copied
// separately. A linked card only gains details it lacks (missing emails,
// phones, other details, labels, and empty single fields). Nothing is deleted
// or overwritten. choices.dismissed holds detail ids the person dismissed on
// the review screen; those are not added, and the link remembers them so a
// later sync does not add them either.
function rsPlanFirstSync(peopleByAccount, accountIds, region, groupInfoByAccount, priorLinks, choices, take) {
  var records = rsRecordsFromPeople_(peopleByAccount, region, groupInfoByAccount);
  var matched = rsMatchAcrossAccounts(records, accountIds);
  var dismissed = (choices && choices.dismissed) || {};
  var ops = [];
  var links = {};
  var review = [];
  var unlinked = [];
  var separate = [];
  var unlinkedIndex = {};
  var counts = { create: 0, fill: 0, stamp: 0, ambiguous: 0, held: 0, unchanged: 0, update: 0, trash: 0, separate: 0, dismissed: 0 };
  var usedIds = {};

  matched.ambiguous.forEach(function (item) {
    var record = records[item.index];
    var row = rsSampleRecord_(record);
    row.reason = item.reason;
    row.outcome = "Left as is in this account. Not linked and not copied.";
    unlinked.push(row);
    unlinkedIndex[record.accountId + "|" + record.resourceName] = item.reason;
    counts.ambiguous++;
  });
  matched.notes.forEach(function (item) {
    var row = rsSampleRecord_(records[item.index]);
    row.reason = item.reason;
    row.outcome = "Copied as its own contact.";
    separate.push(row);
    counts.separate++;
  });

  // 0.3.13e: a match whose merged contact would be over Google's size limit
  // is not merged. Each account keeps its own version, and each is copied
  // across as a separate contact (zero requests to find out).
  var entities = [];
  matched.entities.forEach(function (entity) {
    var ids = Object.keys(entity.members);
    if (ids.length < 2 || !rsTooLarge_(rsUnionAll_(ids.map(function (accountId) { return records[entity.members[accountId]]; })))) {
      entities.push(entity);
      return;
    }
    ids.forEach(function (accountId) {
      var single = { members: {}, blocked: {} };
      single.members[accountId] = entity.members[accountId];
      entities.push(single);
      var row = rsSampleRecord_(records[entity.members[accountId]]);
      row.reason = "merged, it would be too large for Google Contacts";
      row.outcome = "Kept as is. Copied as its own contact.";
      separate.push(row);
      counts.separate++;
    });
    counts.tooLarge = (counts.tooLarge || 0) + 1;
  });

  entities.forEach(function (entity) {
    var members = Object.keys(entity.members).map(function (accountId) { return records[entity.members[accountId]]; });
    var linkId = rsStableLinkId_(members, take);
    if (usedIds[linkId]) linkId = "rs_" + rsHash_(members.map(function (member) { return member.localId; }).sort().join("|"));
    usedIds[linkId] = true;
    var union = rsUnionAll_(members);
    var link = { linkId: linkId, substance: union, members: {}, duplicates: {} };
    var linkDismissed = {};
    var present = {};
    members.forEach(function (member) {
      present[member.accountId] = true;
      var others = members.filter(function (other) { return other !== member; });
      var offered = others.length ? rsMergeFirst(member.substance, rsUnionAll_(others)) : rsClone_(member.substance);
      var additions = rsAdditions_(member.substance, offered, others);
      var mine = {};
      var kept = additions.filter(function (addition) {
        if (!dismissed[rsDetailId_(member.accountId, member.resourceName, addition)]) return true;
        mine[addition.field + "|" + (addition.key || "")] = 1;
        linkDismissed[addition.field + "|" + (addition.key || "")] = 1;
        counts.dismissed++;
        return false;
      });
      var desired = rsStripDismissed_(offered, mine, member.substance);
      if (Object.keys(mine).length) {
        link.dismissed = link.dismissed || {};
        link.dismissed[member.accountId] = mine;
      }
      var stampOnly = rsSubstancesEqual(member.substance, desired) && member.stamp !== linkId;
      var same = rsSubstancesEqual(member.substance, desired) && member.stamp === linkId;
      link.members[member.accountId] = {
        resourceName: member.resourceName,
        etag: member.etag || "",
        updated: member.updated || 0,
        snapshot: rsClone_(desired),
      };
      if (kept.length) {
        var display = rsDisplayFromSubstance(member.substance);
        review.push({
          linkId: linkId,
          accountId: member.accountId,
          resourceName: member.resourceName,
          name: display.name || rsDisplayFromSubstance(desired).name,
          email: display.email,
          from: Object.keys(kept.reduce(function (out, addition) { if (addition.from) out[addition.from] = 1; return out; }, {})),
          details: kept.map(function (addition) {
            return { id: rsDetailId_(member.accountId, member.resourceName, addition), field: addition.field, title: addition.title, text: addition.text, from: addition.from };
          }),
        });
      }
      if (same) {
        counts.unchanged++;
        return;
      }
      if (stampOnly) counts.stamp++;
      else counts.fill++;
      var op = rsUpdateOp_(member.accountId, linkId, member.resourceName, member.etag, desired, member.updated, stampOnly);
      op.mode = "fill";
      op.base = rsClone_(member.substance);
      if (!stampOnly) {
        op.fillFrom = review[review.length - 1] ? review[review.length - 1].from : [];
        op.additions = kept.map(function (addition) { return { field: addition.field, key: addition.key || "", from: addition.from }; });
      }
      ops.push(op);
    });
    var createFrom = rsStripDismissed_(union, linkDismissed, null);
    (accountIds || []).forEach(function (accountId) {
      if (present[accountId]) return;
      if (entity.blocked[accountId]) {
        link.blocked = link.blocked || {};
        link.blocked[accountId] = true;
        members.forEach(function (member) {
          var row = rsSampleRecord_(member);
          row.reason = "could match more than one contact in another account";
          row.target = accountId;
          row.outcome = "Kept here. Not copied to that account.";
          unlinked.push(row);
          counts.ambiguous++;
        });
        return;
      }
      counts.create++;
      var create = rsCreateOp_(accountId, linkId, createFrom);
      create.sourceAccountId = members[0].accountId;
      ops.push(create);
      link.members[accountId] = { resourceName: "", etag: "", updated: 0, snapshot: rsClone_(createFrom) };
    });
    rsStampBirth_(link, priorLinks);
    ops.forEach(function (op) {
      if (op.op !== "create" || op.linkId !== linkId) return;
      var born = link.members[op.accountId] && link.members[op.accountId].bornOn;
      if (born && link.members[born] && link.members[born].resourceName) op.sourceAccountId = born;
    });
    links[linkId] = link;
  });

  var result = rsPlanResult_(ops, links, counts, unlinked, [], "First sync adds contacts that are missing from an account and adds missing phones, emails, and other details to matching contacts. Nothing is deleted or overwritten. You review it before anything is written.");
  result.lists.fill = review;
  result.lists.separate = separate;
  result.unlinked = unlinkedIndex;
  return result;
}

var RS_OP_ORDER = { create: 0, update: 1, stamp: 2, trash: 3 };

// 0.3.8: what a write does, for batching and the progress line. A
// stamp-only update ("link") is its own kind so it is batched and named apart.
function rsOpKind_(op) {
  if (!op) return "";
  if (op.op === "update" && op.stampOnly) return "stamp";
  return op.op;
}

function rsGroupRemainingOps(ops, index) {
  var start = index || 0;
  var head = (ops || []).slice(0, start);
  var tail = (ops || []).slice(start);
  tail.sort(function (a, b) {
    var aOrder = RS_OP_ORDER[rsOpKind_(a)] == null ? 9 : RS_OP_ORDER[rsOpKind_(a)];
    var bOrder = RS_OP_ORDER[rsOpKind_(b)] == null ? 9 : RS_OP_ORDER[rsOpKind_(b)];
    if (aOrder !== bOrder) return aOrder - bOrder;
    var aAccount = a.accountId || "";
    var bAccount = b.accountId || "";
    if (aAccount !== bAccount) return aAccount < bAccount ? -1 : 1;
    return 0;
  });
  return head.concat(tail);
}

function rsPlanResult_(ops, links, counts, ambiguous, heldSamples, note) {
  var trashOps = ops.filter(function (op) { return op.op === "trash"; });
  var mass = rsMassDelete_(trashOps, links);
  var publicOps = ops;
  var pendingDeletes = null;
  if (mass) {
    publicOps = ops.filter(function (op) { return op.op !== "trash"; });
    pendingDeletes = { counts: mass, trashes: trashOps, total: trashOps.length };
    counts = rsClone_(counts);
    counts.trash = 0;
    counts.needsDeleteConfirm = trashOps.length;
  }
  publicOps = rsGroupRemainingOps(publicOps, 0);
  return {
    ops: publicOps,
    links: links,
    resourceIndex: rsRebuildIndex_(links),
    counts: counts,
    byAccount: publicOps.reduce(function (out, op) {
      if (!out[op.accountId]) out[op.accountId] = { create: 0, fill: 0 };
      if (op.op === "create") out[op.accountId].create++;
      if (op.op === "update" && !op.stampOnly && op.mode === "fill") out[op.accountId].fill++;
      return out;
    }, {}),
    pendingDeletes: pendingDeletes,
    samples: {
      create: rsSamplesFromOps_(publicOps, "create", 12),
      fill: rsSamplesFromOps_(publicOps, "update", 12).filter(function (sample) { return sample.op === "update"; }),
      trash: rsSamplesFromOps_(publicOps, "trash", 12),
      ambiguous: (ambiguous || []).slice(0, 12),
      held: (heldSamples || []).slice(0, 12),
    },
    // Full lists for the review screen. No cap: the caller stores them in Drive.
    lists: {
      create: rsSamplesFromOps_(publicOps, "create"),
      fill: [],
      unlinked: (ambiguous || []).slice(),
      separate: [],
      trash: rsSamplesFromOps_(publicOps, "trash"),
    },
    unlinked: {},
    note: note,
  };
}

function rsMassDelete_(trashOps, links) {
  if (!trashOps.length) return null;
  var byAccount = {};
  trashOps.forEach(function (op) {
    byAccount[op.accountId] = (byAccount[op.accountId] || 0) + 1;
  });
  var blocked = null;
  Object.keys(byAccount).forEach(function (accountId) {
    var members = 0;
    Object.keys(links || {}).forEach(function (id) {
      var member = links[id].members && links[id].members[accountId];
      if (member && member.resourceName) members++;
    });
    var limit = Math.max(RS_MASS_DELETE_MIN, Math.ceil(members * RS_MASS_DELETE_RATIO));
    if (byAccount[accountId] > limit) {
      blocked = blocked || {};
      blocked[accountId] = { count: byAccount[accountId], limit: limit };
    }
  });
  return blocked;
}

function rsIdentityKeySet_(substance) {
  var keys = {};
  rsEmailKeys_(substance || {}).forEach(function (key) { if (key) keys["e:" + key] = 1; });
  rsPhoneKeys_(substance || {}).forEach(function (key) { if (key) keys["p:" + key] = 1; });
  return keys;
}

function rsSharesIdentity_(left, right) {
  var a = rsIdentityKeySet_(left || {});
  var b = rsIdentityKeySet_(right || {});
  var names = Object.keys(a);
  if (!names.length) return false;
  for (var i = 0; i < names.length; i++) if (b[names[i]]) return true;
  return false;
}

// Google Contacts Merge & fix, seen through People API, is not a sync RebelSync
// starts. In one account the surviving resource is updated and keeps one
// rebelsync_id (clientData keys are unique, so the deleted card's id usually
// disappears). The other resourceName comes back deleted. Sometimes both ids
// remain on clientData. A merge is also two different links in that account
// that already share an email or phone: Merge & fix of identical cards does
// not add a new key, so "gained a field" is not required. RebelSync then
// updates the survivor's copies and trashes the other link. It does not
// recreate the deleted card, and it does not merge two contacts that are both
// still present.
function rsFindGoogleMerges_(links, changes, region, groupInfoByAccount) {
  var index = rsRebuildIndex_(links || {});
  var byAccount = {};
  (changes || []).forEach(function (change) {
    if (!change || !change.accountId) return;
    if (!byAccount[change.accountId]) byAccount[change.accountId] = [];
    byAccount[change.accountId].push(change);
  });
  var merges = [];
  Object.keys(byAccount).forEach(function (accountId) {
    var deleted = [];
    var updated = [];
    byAccount[accountId].forEach(function (change) {
      var person = change.person || {};
      var resourceName = person.resourceName || change.resourceName || "";
      var linkId = index[accountId + "|" + resourceName] || "";
      if (!linkId) return;
      var isDeleted = !!(change.deleted || (person.metadata && person.metadata.deleted));
      if (isDeleted) deleted.push({ linkId: linkId, resourceName: resourceName });
      else updated.push({ linkId: linkId, person: person });
    });
    deleted.forEach(function (gone) {
      var goneLink = links[gone.linkId];
      var goneMember = goneLink && goneLink.members && goneLink.members[accountId];
      var match = null;
      updated.forEach(function (live) {
        if (match || live.linkId === gone.linkId) return;
        var stamps = rsAllContactStamps_(live.person);
        if (stamps.indexOf(gone.linkId) >= 0) {
          match = live;
          return;
        }
        if ((live.person && live.person.resourceName) === gone.resourceName) return;
        var groupInfo = (groupInfoByAccount && groupInfoByAccount[accountId]) || {};
        var after = rsExtractSubstance(live.person, region, groupInfo);
        var goneSubstance = (goneMember && goneMember.snapshot) || (goneLink && goneLink.substance) || {};
        if (rsSharesIdentity_(goneSubstance, after)) match = live;
      });
      if (!match) return;
      merges.push({
        accountId: accountId,
        deletedLinkId: gone.linkId,
        deletedResource: gone.resourceName,
        survivorLinkId: match.linkId,
      });
    });
  });
  return merges;
}

// Incremental sync sometimes omits the card Merge & fix removed and only
// returns the survivor. These are the other same-account cards that share an
// email or phone with a card in this batch and were not in the batch. The
// caller reads them. Only an explicit deleted result is turned into a delete.
function rsSuspectMergeAbsences_(links, changes, region) {
  var seen = {};
  var live = {};
  (changes || []).forEach(function (change) {
    if (!change || !change.accountId) return;
    var person = change.person || {};
    var resourceName = person.resourceName || change.resourceName || "";
    if (resourceName) seen[change.accountId + "|" + resourceName] = 1;
    var deleted = !!(change.deleted || (person.metadata && person.metadata.deleted));
    if (deleted || !person.resourceName) return;
    if (!live[change.accountId]) live[change.accountId] = [];
    live[change.accountId].push(rsExtractSubstance(person, region, {}));
  });
  var probes = [];
  var queued = {};
  Object.keys(live).forEach(function (accountId) {
    if (!live[accountId].some(function (substance) { return Object.keys(rsIdentityKeySet_(substance)).length; })) return;
    Object.keys(links || {}).forEach(function (linkId) {
      var member = links[linkId] && links[linkId].members && links[linkId].members[accountId];
      if (!member || !member.resourceName) return;
      var key = accountId + "|" + member.resourceName;
      if (seen[key] || queued[key]) return;
      var substance = member.snapshot || links[linkId].substance || {};
      var shares = live[accountId].some(function (other) { return rsSharesIdentity_(substance, other); });
      if (!shares) return;
      queued[key] = 1;
      probes.push({ accountId: accountId, resourceName: member.resourceName, linkId: linkId });
    });
  });
  return probes;
}

function rsMergeDeletesFromProbe_(probes, presenceByAccount) {
  var extra = [];
  (probes || []).forEach(function (probe) {
    var presence = presenceByAccount && presenceByAccount[probe.accountId];
    if (!presence || presence[probe.resourceName] !== "deleted") return;
    extra.push({
      accountId: probe.accountId,
      resourceName: probe.resourceName,
      deleted: true,
      person: {
        resourceName: probe.resourceName,
        metadata: { deleted: true, sources: [{ type: "CONTACT", updateTime: new Date().toISOString() }] },
      },
    });
  });
  return extra;
}

function rsApplyGoogleMerge_(links, index, merge, accountIds, ops, counts) {
  var link = links[merge.deletedLinkId];
  if (!link) return;
  var participating = {};
  (accountIds || []).forEach(function (id) { participating[id] = 1; });
  var display = rsDisplayFromSubstance(link.substance || rsEmptySubstance());
  Object.keys(link.members || {}).forEach(function (accountId) {
    var member = link.members[accountId];
    if (!member || !member.resourceName) return;
    delete index[accountId + "|" + member.resourceName];
    if (accountId === merge.accountId || !participating[accountId]) return;
    counts.trash++;
    ops.push({
      op: "trash",
      accountId: accountId,
      linkId: merge.deletedLinkId,
      resourceName: member.resourceName,
      desired: link.substance,
      updated: 0,
      displayName: display.name,
      primaryEmail: display.email,
    });
  });
  delete links[merge.deletedLinkId];
}

// unlinked maps "accountId|resourceName" to the reason a first sync left that
// card unlinked. Those cards stay as they are until a new preview links them.
function rsPlanChanges(links, changes, accountIds, region, groupInfoByAccount, unlinked, take) {
  var nextUnlinked = rsClone_(unlinked || {});
  var nextLinks = rsClone_(links || {});
  var original = rsClone_(links || {});
  var index = rsRebuildIndex_(nextLinks);
  var ops = [];
  var ambiguous = [];
  var heldSamples = [];
  var counts = { create: 0, fill: 0, stamp: 0, ambiguous: 0, held: 0, unchanged: 0, update: 0, trash: 0 };
  var byLink = {};
  var unmatched = [];
  var foreign = {};

  (changes || []).forEach(function (change) {
    var person = change.person || {};
    var resourceName = person.resourceName || change.resourceName || "";
    var deleted = !!(change.deleted || (person.metadata && person.metadata.deleted));
    var linkId = index[change.accountId + "|" + resourceName] || "";
    var groupInfo = (groupInfoByAccount && groupInfoByAccount[change.accountId]) || {};
    var unlinkedKey = change.accountId + "|" + resourceName;
    if (!linkId && nextUnlinked[unlinkedKey]) {
      if (deleted) {
        delete nextUnlinked[unlinkedKey];
        return;
      }
      var parked = rsExtractSubstance(person, region, groupInfo);
      counts.ambiguous++;
      ambiguous.push({ name: rsDisplayFromSubstance(parked).name, email: rsDisplayFromSubstance(parked).email, accountId: change.accountId, reason: nextUnlinked[unlinkedKey] });
      return;
    }
    if (!deleted && !linkId) {
      var substance = rsExtractSubstance(person, region, groupInfo);
      var found = rsFindLinkId_(nextLinks, rsContactStamp(person), rsEmailKeys_(substance), rsPhoneKeys_(substance), substance, change.accountId);
      if (found.ambiguous) {
        counts.ambiguous++;
        ambiguous.push({
          name: rsDisplayFromSubstance(substance).name,
          email: rsDisplayFromSubstance(substance).email,
          accountId: change.accountId,
        });
        return;
      }
      linkId = found.id;
    }
    if (deleted && !linkId) return;
    // 0.3.13e: a tracked card that now carries only rebelsync_id stamps this
    // sync never made was restamped by another RebelSync main. Counted and
    // left alone here; rsPlanSlice_ stops before anything is written. After
    // the user keeps this main for that account (take), the card is synced
    // as usual and gets this main's stamp back.
    var taken = take && (take["*"] || take[change.accountId]);
    if (linkId && !deleted && !taken && rsForeignStamped_(person, linkId, nextLinks)) {
      foreign[change.accountId] = (foreign[change.accountId] || 0) + 1;
      return;
    }
    if (linkId) {
      var link = nextLinks[linkId];
      var member = link.members[change.accountId];
      var extras = (link.duplicates && link.duplicates[change.accountId]) || [];
      var extraIndex = extras.map(function (m) { return m.resourceName; }).indexOf(resourceName);
      if (extraIndex >= 0) {
        if (deleted) extras.splice(extraIndex, 1);
        else extras[extraIndex] = { resourceName: resourceName, etag: rsContactSourceEtag(person), updated: rsPersonUpdatedMs(person), snapshot: rsExtractSubstance(person, region, groupInfo) };
        return; // An extra local duplicate is not a sync edit or deletion.
      }
      if (member && member.resourceName && member.resourceName !== resourceName && !deleted) {
        if (rsFallbackKey_(substance)) { counts.ambiguous++; ambiguous.push(rsSampleRecord_({ substance: substance, accountId: change.accountId })); return; }
        if (!link.duplicates) link.duplicates = {};
        if (!link.duplicates[change.accountId]) link.duplicates[change.accountId] = [];
        link.duplicates[change.accountId].push({ resourceName: resourceName, etag: rsContactSourceEtag(person), updated: rsPersonUpdatedMs(person), snapshot: substance });
        return;
      }
    }
    if (!linkId) {
      unmatched.push(change);
      return;
    }
    if (!byLink[linkId]) byLink[linkId] = [];
    byLink[linkId].push(change);
  });

  var mergedAway = {};
  rsFindGoogleMerges_(original, changes, region, groupInfoByAccount).forEach(function (merge) {
    mergedAway[merge.deletedLinkId] = merge;
  });

  var reverted = {};
  Object.keys(byLink).forEach(function (linkId) {
    if (mergedAway[linkId]) {
      rsApplyGoogleMerge_(nextLinks, index, mergedAway[linkId], accountIds, ops, counts);
      reverted[linkId] = true;
      return;
    }
    var link = nextLinks[linkId];
    if (!link) return;
    var batch = byLink[linkId].filter(function (change) {
      var deleted = change.deleted || (change.person && change.person.metadata && change.person.metadata.deleted);
      var extras = (link.duplicates && link.duplicates[change.accountId]) || [];
      if (deleted && extras.length) {
        link.members[change.accountId] = extras.shift();
        return false; // Another local card remains: do not propagate this deletion.
      }
      return true;
    });
    if (!batch.length) return;
    var deletion = null;
    batch.forEach(function (change) {
      var person = change.person || {};
      if (change.deleted || (person.metadata && person.metadata.deleted)) deletion = change;
    });
    if (deletion) {
      var handled = rsPlanDeletion_(nextLinks, index, linkId, deletion, batch, accountIds, region, groupInfoByAccount, ops, counts);
      if (handled === "trashed") reverted[linkId] = true;
      return;
    }
    rsPlanEdits_(link, batch, accountIds, region, groupInfoByAccount, ops, counts);
  });

  // Cluster the entire new batch, not one card at a time. This prevents two
  // newly added duplicates from each creating a set of remote copies.
  if (unmatched.length) {
    var people = {};
    unmatched.forEach(function (change) { if (!people[change.accountId]) people[change.accountId] = []; people[change.accountId].push(change.person); });
    var fresh = rsPlanFirstSync(people, accountIds, region, groupInfoByAccount);
    Object.keys(fresh.links).forEach(function (id) { nextLinks[id] = fresh.links[id]; });
    ops = ops.concat(fresh.ops);
    Object.keys(counts).forEach(function (key) { counts[key] += fresh.counts[key] || 0; });
    ambiguous = ambiguous.concat(fresh.lists.unlinked);
    Object.keys(fresh.unlinked || {}).forEach(function (key) { nextUnlinked[key] = fresh.unlinked[key]; });
  }

  var trashOps = ops.filter(function (op) { return op.op === "trash"; });
  var mass = rsMassDelete_(trashOps, original);
  if (mass) {
    Object.keys(reverted).forEach(function (linkId) {
      if (original[linkId]) nextLinks[linkId] = original[linkId];
      else delete nextLinks[linkId];
    });
  }

  var result = rsPlanResult_(
    ops,
    nextLinks,
    counts,
    ambiguous,
    heldSamples,
    "Ongoing sync copies changes both ways. On the same field, the newer edit wins. Different fields both stay.",
  );
  result.unlinked = nextUnlinked;
  result.foreign = foreign;
  return result;
}

// ---- 0.3.13e: another RebelSync main on the same account ---------------------
// Thresholds keep a stray old stamp (an account that left and came back, a
// Google merge) from ever stopping a sync; another main restamps in bulk.
var RS_FOREIGN_MIN_DELTA = 3;
var RS_FOREIGN_MIN_READ = 5;

function rsForeignStamped_(person, linkId, links) {
  var stamps = rsAllContactStamps_(person);
  if (!stamps.length) return false;
  return stamps.every(function (stamp) { return stamp !== linkId && !links[stamp]; });
}

// Delta: account ids with enough foreign restamps to stop on. skip: the
// user's choice already made for an account ("*": all).
function rsForeignAccounts_(foreign, skip) {
  var ok = skip || {};
  if (ok["*"]) return [];
  return Object.keys(foreign || {}).filter(function (accountId) {
    return !ok[accountId] && foreign[accountId] >= RS_FOREIGN_MIN_DELTA;
  });
}

// First sync / preview: an account where most stamped cards carry stamps
// this sync does not know. With links (an established sync adding an
// account), a stamp another account in the same read carries is known too.
// Without links (a new sync), only a stamp this sync made is known: a new
// main whose own contacts carry stamps is another main's secondary, unless
// the user chose otherwise (Help, or Start over).
function rsForeignInRead_(peopleByAccount, links, skip) {
  var ok = skip || {};
  if (ok["*"]) return [];
  var fresh = !links || !Object.keys(links).length;
  var byAccount = {};
  Object.keys(peopleByAccount || {}).forEach(function (accountId) {
    var set = {};
    (peopleByAccount[accountId] || []).forEach(function (person) {
      rsAllContactStamps_(person).forEach(function (stamp) { set[stamp] = 1; });
    });
    byAccount[accountId] = set;
  });
  var out = [];
  Object.keys(peopleByAccount || {}).forEach(function (accountId) {
    if (ok[accountId]) return;
    var stamped = 0;
    var unknown = 0;
    (peopleByAccount[accountId] || []).forEach(function (person) {
      var stamps = rsAllContactStamps_(person);
      if (!stamps.length) return;
      stamped++;
      var known = stamps.some(function (stamp) {
        if (links && links[stamp]) return true;
        if (fresh) return false;
        return Object.keys(byAccount).some(function (other) { return other !== accountId && byAccount[other][stamp]; });
      });
      if (!known) unknown++;
    });
    if (unknown >= RS_FOREIGN_MIN_READ && unknown * 2 >= stamped) out.push(accountId);
  });
  return out;
}

// 0.3.13c: Google's incremental feed gives a deleted contact a source
// updateTime of 1970-01-01. A missing or pre-2000 delete time is taken as
// "observed now" (the run's start), so only a copy edited after that wins
// over the delete. A real delete time is used as before.
var RS_REAL_TIME_MIN_MS = Date.UTC(2000, 0, 1);
var RS_PLAN_OBSERVED_AT = 0; // set by rsPlanSlice_ to the run's start
function rsDeleteObservedAt_(ms) {
  if (ms && ms >= RS_REAL_TIME_MIN_MS) return ms;
  return RS_PLAN_OBSERVED_AT || Date.now();
}

function rsPlanDeletion_(links, index, linkId, deletion, batch, accountIds, region, groupInfoByAccount, ops, counts) {
  var link = links[linkId];
  var deleteAt = rsDeleteObservedAt_(rsPersonUpdatedMs(deletion.person));
  var newer = null;
  batch.forEach(function (change) {
    if (change === deletion) return;
    var at = rsPersonUpdatedMs(change.person) || 0;
    if (at > deleteAt && (!newer || at >= rsPersonUpdatedMs(newer.person))) newer = change;
  });
  Object.keys(link.members || {}).forEach(function (accountId) {
    if (accountId === deletion.accountId) return;
    var at = (link.members[accountId] && link.members[accountId].updated) || 0;
    if (at > deleteAt) newer = newer || { accountId: accountId, person: null, at: at };
  });
  var deletedName = (deletion.person && deletion.person.resourceName) || deletion.resourceName || "";
  if (newer && newer.person) {
    var groupInfo = (groupInfoByAccount && groupInfoByAccount[newer.accountId]) || {};
    var source = rsExtractSubstance(newer.person, region, groupInfo);
    var keptBorn = link.members[deletion.accountId] && link.members[deletion.accountId].bornOn;
    delete link.members[deletion.accountId];
    if (deletedName) delete index[deletion.accountId + "|" + deletedName];
    counts.create++;
    var restored = rsCreateOp_(deletion.accountId, linkId, source);
    restored.sourceAccountId = newer.accountId;
    ops.push(restored);
    link.members[deletion.accountId] = { resourceName: "", etag: "", updated: deleteAt, snapshot: rsClone_(source) };
    if (keptBorn) link.members[deletion.accountId].bornOn = keptBorn;
    else rsSetBornOn_(link.members[deletion.accountId], rsBornOnForCreate_(link, deletion.accountId));
    link.substance = rsMergeFirst(link.substance || rsEmptySubstance(), source);
    return "edited";
  }
  if (newer && !newer.person) {
    var kept = link.members[newer.accountId].snapshot || link.substance;
    var keptBornSnapshot = link.members[deletion.accountId] && link.members[deletion.accountId].bornOn;
    delete link.members[deletion.accountId];
    if (deletedName) delete index[deletion.accountId + "|" + deletedName];
    counts.create++;
    var keptCopy = rsCreateOp_(deletion.accountId, linkId, kept);
    keptCopy.sourceAccountId = newer.accountId;
    ops.push(keptCopy);
    link.members[deletion.accountId] = { resourceName: "", etag: "", updated: deleteAt, snapshot: rsClone_(kept) };
    if (keptBornSnapshot) link.members[deletion.accountId].bornOn = keptBornSnapshot;
    else rsSetBornOn_(link.members[deletion.accountId], rsBornOnForCreate_(link, deletion.accountId));
    return "edited";
  }
  var participating = {};
  (accountIds || []).forEach(function (id) { participating[id] = 1; });
  Object.keys(link.members || {}).forEach(function (accountId) {
    var member = link.members[accountId];
    if (!member || !member.resourceName || accountId === deletion.accountId) return;
    if (!participating[accountId]) return;
    counts.trash++;
    var display = rsDisplayFromSubstance(link.substance);
    ops.push({
      op: "trash",
      accountId: accountId,
      linkId: linkId,
      resourceName: member.resourceName,
      desired: link.substance,
      updated: deleteAt,
      displayName: display.name,
      primaryEmail: display.email,
    });
  });
  Object.keys(link.members || {}).forEach(function (accountId) {
    var member = link.members[accountId];
    if (member && member.resourceName) delete index[accountId + "|" + member.resourceName];
  });
  delete links[linkId];
  return "trashed";
}

function rsPlanEdits_(link, batch, accountIds, region, groupInfoByAccount, ops, counts) {
  var edits = batch.map(function (change) {
    var groupInfo = (groupInfoByAccount && groupInfoByAccount[change.accountId]) || {};
    var after = rsExtractSubstance(change.person, region, groupInfo);
    var member = (link.members && link.members[change.accountId]) || {};
    return {
      accountId: change.accountId,
      person: change.person,
      before: member.snapshot || link.substance || rsEmptySubstance(),
      after: after,
      at: rsPersonUpdatedMs(change.person) || 0,
    };
  }).sort(function (a, b) { return a.at - b.at; });

  var touched = {};
  edits.forEach(function (edit) { touched[edit.accountId] = edit; });

  (accountIds || []).forEach(function (accountId) {
    var member = link.members && link.members[accountId];
    var own = touched[accountId];
    var working = own
      ? rsClone_(own.after)
      : rsClone_((member && member.snapshot) || link.substance || rsEmptySubstance());
    var workingAt = own ? own.at : (member && member.updated) || 0;
    edits.forEach(function (edit) {
      if (edit.accountId === accountId) return;
      working = rsPropagateChange(edit.before, edit.after, working, edit.at, workingAt);
      workingAt = Math.max(workingAt, edit.at);
    });
    // A detail dismissed on the first-sync review stays out of this account.
    // If the person adds it here themselves, it is no longer dismissed.
    var gone = link.dismissed && link.dismissed[accountId];
    if (gone) {
      var mine = own ? own.after : (member && member.snapshot) || rsEmptySubstance();
      working = rsStripDismissed_(working, gone, mine);
      rsForgetDismissed_(link, accountId, mine);
    }
    if ((!member || !member.resourceName) && link.blocked && link.blocked[accountId]) return;
    // 0.3.13e: a change that would make this account's copy too large for
    // Google is not written there; that account keeps its own version.
    if (rsTooLarge_(working) && !(own && rsSubstancesEqual(own.after, working))) {
      counts.tooLarge = (counts.tooLarge || 0) + 1;
      return;
    }
    if (!member || !member.resourceName) {
      var keptBorn = member && member.bornOn;
      counts.create++;
      var made = rsCreateOp_(accountId, link.linkId, working);
      made.sourceAccountId = edits.length ? edits[edits.length - 1].accountId : "";
      ops.push(made);
      link.members[accountId] = { resourceName: "", etag: "", updated: workingAt, snapshot: rsClone_(working) };
      if (keptBorn) link.members[accountId].bornOn = keptBorn;
      else rsSetBornOn_(link.members[accountId], rsBornOnForCreate_(link, accountId));
      return;
    }
    var stampOk = !own || rsContactStamp(own.person) === link.linkId;
    var previous = rsClone_((member && member.snapshot) || link.substance || rsEmptySubstance());
    if (rsSubstancesEqual(previous, working) && stampOk) {
      if (own) {
        member.etag = rsContactSourceEtag(own.person);
        member.updated = own.at || member.updated;
        member.resourceName = own.person.resourceName || member.resourceName;
      }
      counts.unchanged++;
      return;
    }
    counts.update++;
    var op = rsUpdateOp_(accountId, link.linkId, member.resourceName, member.etag, working, workingAt, false);
    op.mode = "full";
    op.base = previous;
    ops.push(op);
    member.snapshot = rsClone_(working);
    member.updated = workingAt;
    if (own) member.etag = rsContactSourceEtag(own.person) || member.etag;
  });
  var snapshots = Object.keys(link.members || {}).map(function (accountId) {
    return { substance: link.members[accountId].snapshot || rsEmptySubstance(), updated: link.members[accountId].updated || 0 };
  });
  link.substance = rsUnionAll_(snapshots);
}

function rsForgetDismissed_(link, accountId, substance) {
  var gone = link.dismissed && link.dismissed[accountId];
  if (!gone) return;
  var have = substance || rsEmptySubstance();
  Object.keys(gone).forEach(function (id) {
    var cut = id.indexOf("|");
    var field = id.slice(0, cut), key = id.slice(cut + 1);
    var present = RS_MULTI_FIELDS.indexOf(field) >= 0 ? (have[field] || []).some(function (item) { return item.key === key; }) : !!have[field];
    if (present) delete gone[id];
  });
  if (!Object.keys(gone).length) delete link.dismissed[accountId];
}

function rsSetBornOn_(member, accountId) {
  if (!member || member.bornOn || !accountId) return;
  member.bornOn = accountId;
}

function rsPriorBirthIndex_(priorLinks) {
  var index = {};
  Object.keys(priorLinks || {}).forEach(function (id) {
    var members = (priorLinks[id] && priorLinks[id].members) || {};
    Object.keys(members).forEach(function (accountId) {
      var member = members[accountId];
      if (!member || !member.resourceName) return;
      index[accountId + "|" + member.resourceName] = member.bornOn || "";
    });
  });
  return index;
}

function rsCarryBornOn_(link, priorIndex) {
  Object.keys(link.members || {}).forEach(function (accountId) {
    var member = link.members[accountId];
    if (!member || member.bornOn || !member.resourceName) return;
    var carried = priorIndex[accountId + "|" + member.resourceName] || "";
    if (carried) member.bornOn = carried;
  });
}

function rsBornOnIsEmail_(value) {
  return String(value || "").indexOf("@") >= 0;
}

function rsAccountIdByEmail_(emailsByAccount) {
  var map = {};
  var ambiguous = {};
  Object.keys(emailsByAccount || {}).forEach(function (accountId) {
    var email = String(emailsByAccount[accountId] || "").trim().toLowerCase();
    if (!email) return;
    if (map[email] && map[email] !== accountId) ambiguous[email] = 1;
    else map[email] = accountId;
  });
  Object.keys(ambiguous).forEach(function (email) {
    delete map[email];
  });
  return map;
}

function rsBornOnForCreate_(link, accountId) {
  var claims = {};
  var unresolved = false;
  Object.keys(link.members || {}).forEach(function (id) {
    if (id === accountId) return;
    var member = link.members[id];
    if (!member || !member.resourceName) return;
    if (rsBornOnIsEmail_(member.bornOn)) {
      unresolved = true;
      return;
    }
    var claim = member.bornOn || id;
    if (claim) claims[claim] = 1;
  });
  if (unresolved) return "";
  var list = Object.keys(claims);
  return list.length === 1 ? list[0] : "";
}

// bornOn is the internal accountId of the account a card was born on. It lives
// only on the link member in Drive state. A card that already existed claims
// its own account id. A created copy records the one birth id already known.
// If those ids disagree, or an older email value cannot be resolved, the copy
// stays unset. A value already stored is never replaced here.
function rsStampBirth_(link, priorLinks) {
  var priorIndex = rsPriorBirthIndex_(priorLinks);
  rsCarryBornOn_(link, priorIndex);
  var members = link.members || {};
  Object.keys(members).forEach(function (accountId) {
    var member = members[accountId];
    if (!member || !member.resourceName || member.bornOn) return;
    if (Object.prototype.hasOwnProperty.call(priorIndex, accountId + "|" + member.resourceName)) return;
    rsSetBornOn_(member, accountId);
  });
  Object.keys(members).forEach(function (accountId) {
    var member = members[accountId];
    if (!member || member.resourceName || member.bornOn) return;
    rsSetBornOn_(member, rsBornOnForCreate_(link, accountId));
  });
}

function rsRewriteEmailBornOn_(links, emailsByAccount) {
  var emailToId = rsAccountIdByEmail_(emailsByAccount);
  var changed = {};
  Object.keys(links || {}).forEach(function (linkId) {
    var members = links[linkId] && links[linkId].members;
    if (!members) return;
    Object.keys(members).forEach(function (accountId) {
      var member = members[accountId];
      if (!member || !rsBornOnIsEmail_(member.bornOn)) return;
      var resolved = emailToId[String(member.bornOn).trim().toLowerCase()] || "";
      if (!resolved || resolved === member.bornOn) return;
      member.bornOn = resolved;
      if (!changed[linkId]) changed[linkId] = {};
      changed[linkId][accountId] = resolved;
    });
  });
  return changed;
}

function rsBirthFromHistory_(links, historyRows, emailsByAccount) {
  var emailToId = rsAccountIdByEmail_(emailsByAccount);
  var createdByLink = {};
  var unresolved = {};
  (historyRows || []).forEach(function (row) {
    if (!row || String(row[3] || "") !== "create") return;
    var linkId = String(row[4] || "");
    var email = String(row[2] || "").trim().toLowerCase();
    if (!linkId || !email) return;
    var createdId = emailToId[email] || "";
    if (!createdId) {
      unresolved[linkId] = 1;
      return;
    }
    if (!createdByLink[linkId]) createdByLink[linkId] = {};
    createdByLink[linkId][createdId] = 1;
  });
  var patches = {};
  Object.keys(createdByLink).forEach(function (linkId) {
    if (unresolved[linkId]) return;
    var link = links[linkId];
    if (!link || !link.members) return;
    var created = createdByLink[linkId];
    var originals = [];
    var copies = [];
    Object.keys(link.members).forEach(function (accountId) {
      if (created[accountId]) copies.push(accountId);
      else originals.push(accountId);
    });
    if (!originals.length) return;
    function add(accountId, birth) {
      var member = link.members[accountId];
      if (!member || member.bornOn || !birth || rsBornOnIsEmail_(birth)) return;
      if (!patches[linkId]) patches[linkId] = {};
      patches[linkId][accountId] = birth;
    }
    originals.forEach(function (accountId) {
      add(accountId, accountId);
    });
    if (originals.length === 1) {
      var original = link.members[originals[0]];
      var stored = original && original.bornOn && !rsBornOnIsEmail_(original.bornOn) ? original.bornOn : "";
      var birth = stored || originals[0];
      copies.forEach(function (accountId) {
        add(accountId, birth);
      });
    }
  });
  return patches;
}

function rsRetireContactAccount_(links, accountId) {
  var next = rsClone_(links || {});
  Object.keys(next).forEach(function (id) {
    if (next[id] && next[id].members) delete next[id].members[accountId];
    if (next[id] && next[id].duplicates) delete next[id].duplicates[accountId];
  });
  return next;
}

// A preview is only valid for the build that computed it. A preview saved by an
// older build (different matching, no per-account counts) must be redone.
function rsPreviewFresh_(preview, nowMs, build) {
  if (!preview || !preview.at) return false;
  if (build && preview.build !== build) return false;
  return (nowMs || Date.now()) - Date.parse(preview.at) <= 24 * 60 * 60 * 1000;
}

function rsContactWriteOk_(item) {
  if (!item) return false;
  if (item.httpStatusCode && item.httpStatusCode >= 400) return false;
  if (item.status && item.status.code && item.status.code >= 400) return false;
  if (item.person && item.person.resourceName) return true;
  return item.httpStatusCode === 200;
}

function rsMergeCreatedMembers_(links, created) {
  var next = links || {};
  Object.keys(created || {}).forEach(function (linkId) {
    if (!next[linkId]) return;
    next[linkId].members = next[linkId].members || {};
    Object.keys(created[linkId] || {}).forEach(function (accountId) {
      var prior = next[linkId].members[accountId] || {};
      var made = created[linkId][accountId] || {};
      var member = {
        resourceName: made.resourceName || prior.resourceName || "",
        etag: made.etag || prior.etag || "",
        updated: made.updated || prior.updated || 0,
        snapshot: prior.snapshot || next[linkId].substance || rsEmptySubstance(),
      };
      if (prior.bornOn) member.bornOn = prior.bornOn;
      next[linkId].members[accountId] = member;
    });
  });
  return next;
}

// A create that Google rejected leaves no card in that account. Forget that
// member so the link does not point at a contact that was never made.
function rsDropFailedCreates_(links, failed) {
  Object.keys(failed || {}).forEach(function (linkId) {
    var link = links[linkId];
    if (!link || !link.members) return;
    Object.keys(failed[linkId] || {}).forEach(function (accountId) {
      var member = link.members[accountId];
      if (member && !member.resourceName) delete link.members[accountId];
    });
  });
  return links;
}

// ---- 0.3.13e: Google's per-contact size limit --------------------------------
// Google rejects a contact record over about 132 KB (measured 2026-11-09:
// DATA_TOO_LARGE, returned as HTTP 429). The check uses the UTF-8 size of the
// person RebelSync would send, with headroom for fields Google adds.
var RS_CONTACT_MAX_BYTES = 120000;

function rsUtf8Bytes_(text) {
  var bytes = 0;
  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

function rsPersonBytes_(substance) {
  return rsUtf8Bytes_(JSON.stringify(rsSubstanceToPerson(substance || rsEmptySubstance(), "rs_size_check_000000000000")));
}

function rsTooLarge_(substance) {
  // Cheap first: most contacts are far below the limit.
  var rough = JSON.stringify(substance || {}).length;
  if (rough * 4 < RS_CONTACT_MAX_BYTES) return false;
  return rsPersonBytes_(substance) > RS_CONTACT_MAX_BYTES;
}
