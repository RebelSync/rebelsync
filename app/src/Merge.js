// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Contact substance <-> People API person: field extraction, the merge
// rules (first sync and ongoing), the hidden rebelsync_id stamp, labels.

var RS_STAMP_KEY = "rebelsync_id";
var RS_MULTI_FIELDS = [
  "emails",
  "phones",
  "addresses",
  "organizations",
  "urls",
  "relations",
  "ims",
  "events",
  "userDefined",
  "groups",
];

function rsEmptySubstance() {
  return {
    names: null,
    nickname: "",
    biography: "",
    birthday: null,
    emails: [],
    phones: [],
    addresses: [],
    organizations: [],
    urls: [],
    relations: [],
    ims: [],
    events: [],
    userDefined: [],
    groups: [],
  };
}

function rsIsContactField_(field) {
  var source = field && field.metadata && field.metadata.source;
  if (!source || !source.type) return true;
  return source.type === "CONTACT";
}

function rsIndexItems_(items) {
  var map = {};
  (items || []).forEach(function (item) {
    if (item && item.key && !map[item.key]) map[item.key] = item;
  });
  return map;
}

function rsSortedItems_(map) {
  return Object.keys(map)
    .sort()
    .map(function (key) {
      return map[key];
    });
}

function rsItemCanon_(item) {
  return item.key + "~" + (item.sig || "");
}

function rsDedupeItems_(items) {
  return rsSortedItems_(rsIndexItems_(items));
}

function rsAllContactStamps_(person) {
  var out = [];
  var data = (person && person.clientData) || [];
  for (var i = 0; i < data.length; i++) {
    if (data[i] && data[i].key === RS_STAMP_KEY && data[i].value) out.push(String(data[i].value));
  }
  return out;
}

function rsContactStamp(person) {
  var data = (person && person.clientData) || [];
  for (var i = 0; i < data.length; i++) {
    if (data[i] && data[i].key === RS_STAMP_KEY && data[i].value) return String(data[i].value);
  }
  var defined = (person && person.userDefined) || [];
  for (var j = 0; j < defined.length; j++) {
    if (defined[j] && defined[j].key === "RebelSync ID" && defined[j].value) return String(defined[j].value);
  }
  return "";
}

function rsContactSourceEtag(person) {
  var sources = (person && person.metadata && person.metadata.sources) || [];
  for (var i = 0; i < sources.length; i++) {
    if (sources[i].type === "CONTACT" && sources[i].etag) return sources[i].etag;
  }
  return (person && person.etag) || "";
}

function rsPersonUpdatedMs(person) {
  var sources = (person && person.metadata && person.metadata.sources) || [];
  var best = 0;
  for (var i = 0; i < sources.length; i++) {
    if (sources[i].type && sources[i].type !== "CONTACT") continue;
    var parsed = Date.parse(sources[i].updateTime || "");
    if (parsed && parsed > best) best = parsed;
  }
  return best || 0;
}

function rsLabeled_(key, value, type, formattedType, extra) {
  var item = {
    key: key,
    value: value,
    type: type || "",
    formattedType: formattedType || "",
    sig: rsLabelSig_(type, formattedType),
  };
  if (extra) {
    Object.keys(extra).forEach(function (name) {
      item[name] = extra[name];
    });
  }
  return item;
}

function rsExtractSubstance(person, region, groupInfo) {
  var substance = rsEmptySubstance();
  if (!person) return substance;
  substance.names = rsExtractName_(person);
  // 0.3.9: Google's deprecated INITIALS nicknames are never copied (G).
  substance.nickname = rsExtractSingleValue_(rsCopyableNicknames_(person.nicknames));
  substance.biography = rsExtractSingleValue_(person.biographies);
  substance.birthday = rsExtractBirthday_(person);
  // A birthday RebelSync can't read (text-only, year-only) still counts as
  // filled, so a first sync never offers to replace it.
  if (!substance.birthday && (person.birthdays || []).some(rsIsContactField_)) substance.birthdayHeld = true;
  substance.emails = rsExtractEmails_(person);
  substance.phones = rsExtractPhones_(person, region);
  substance.addresses = rsExtractAddresses_(person);
  substance.organizations = rsExtractOrganizations_(person);
  substance.urls = rsExtractUrls_(person);
  substance.relations = rsExtractRelations_(person);
  substance.ims = rsExtractIms_(person);
  substance.events = rsExtractEvents_(person);
  substance.userDefined = rsExtractUserDefined_(person);
  substance.groups = rsExtractGroups_(person, groupInfo);
  return substance;
}

function rsExtractName_(person) {
  var rows = person.names || [];
  for (var i = 0; i < rows.length; i++) {
    if (!rsIsContactField_(rows[i])) continue;
    var row = rows[i];
    if (!row.givenName && !row.familyName && !row.displayName && !row.middleName) continue;
    return {
      givenName: row.givenName || "",
      familyName: row.familyName || "",
      middleName: row.middleName || "",
      honorificPrefix: row.honorificPrefix || "",
      honorificSuffix: row.honorificSuffix || "",
      displayName: row.displayName || "",
    };
  }
  return null;
}

function rsIsInitialsNickname_(row) {
  return !!row && /^initials$/i.test(String(row.type || ""));
}

function rsCopyableNicknames_(rows) {
  return (rows || []).filter(function (row) { return !rsIsInitialsNickname_(row); });
}

function rsExtractSingleValue_(rows) {
  var list = rows || [];
  for (var i = 0; i < list.length; i++) {
    if (!rsIsContactField_(list[i])) continue;
    if (list[i].value) return String(list[i].value);
  }
  return "";
}

function rsExtractBirthday_(person) {
  var rows = person.birthdays || [];
  for (var i = 0; i < rows.length; i++) {
    if (!rsIsContactField_(rows[i]) || !rows[i].date) continue;
    var date = rows[i].date;
    if (!date.month || !date.day) continue;
    return { year: date.year || 0, month: date.month, day: date.day };
  }
  return null;
}

function rsExtractEmails_(person) {
  var out = [];
  (person.emailAddresses || []).forEach(function (row) {
    if (!rsIsContactField_(row)) return;
    var norm = rsNormalizeEmail(row.value);
    if (!norm) return;
    out.push(rsLabeled_(norm.key, row.value, row.type, row.formattedType));
  });
  return rsDedupeItems_(out);
}

function rsExtractPhones_(person, region) {
  var out = [];
  (person.phoneNumbers || []).forEach(function (row) {
    if (!rsIsContactField_(row)) return;
    var norm = rsNormalizePhone(row.value, region);
    if (!norm) return;
    var item = rsLabeled_(norm.key, row.value, row.type, row.formattedType);
    if (norm.weak) item.weak = true;
    out.push(item);
  });
  return rsDedupeItems_(out);
}

function rsExtractAddresses_(person) {
  var out = [];
  (person.addresses || []).forEach(function (row) {
    if (!rsIsContactField_(row)) return;
    var value = {
      streetAddress: row.streetAddress || "",
      extendedAddress: row.extendedAddress || "",
      poBox: row.poBox || "",
      city: row.city || "",
      region: row.region || "",
      postalCode: row.postalCode || "",
      country: row.country || "",
      formattedValue: row.formattedValue || "",
    };
    var key = rsAddressKey(value);
    if (!key) return;
    out.push(rsLabeled_(key, value, row.type, row.formattedType));
  });
  return rsDedupeItems_(out);
}

function rsExtractOrganizations_(person) {
  var out = [];
  (person.organizations || []).forEach(function (row) {
    if (!rsIsContactField_(row)) return;
    var value = {
      name: row.name || "",
      title: row.title || "",
      department: row.department || "",
      jobDescription: row.jobDescription || "",
      symbol: row.symbol || "",
      location: row.location || "",
    };
    if (!value.name && !value.title && !value.department) return;
    var key = [value.name, value.title, value.department].map(function (part) {
      return rsFold_(part).toLowerCase();
    }).join("|");
    out.push(rsLabeled_(key, value, row.type, row.formattedType));
  });
  return rsDedupeItems_(out);
}

function rsExtractUrls_(person) {
  var out = [];
  (person.urls || []).forEach(function (row) {
    if (!rsIsContactField_(row)) return;
    var key = rsUrlKey(row.value);
    if (!key) return;
    out.push(rsLabeled_(key, row.value, row.type, row.formattedType));
  });
  return rsDedupeItems_(out);
}

function rsExtractRelations_(person) {
  var out = [];
  (person.relations || []).forEach(function (row) {
    if (!rsIsContactField_(row)) return;
    var key = rsFold_(row.person).toLowerCase();
    if (!key) return;
    out.push(rsLabeled_(key, row.person, row.type, row.formattedType));
  });
  return rsDedupeItems_(out);
}

function rsExtractIms_(person) {
  var out = [];
  (person.imClients || []).forEach(function (row) {
    if (!rsIsContactField_(row)) return;
    var username = rsFold_(row.username);
    if (!username) return;
    var key = username.toLowerCase() + "|" + rsFold_(row.protocol).toLowerCase();
    var item = rsLabeled_(key, row.username, row.type, row.formattedType, { protocol: row.protocol || "" });
    out.push(item);
  });
  return rsDedupeItems_(out);
}

function rsExtractEvents_(person) {
  var out = [];
  (person.events || []).forEach(function (row) {
    if (!rsIsContactField_(row) || !row.date || !row.date.month || !row.date.day) return;
    var value = { year: row.date.year || 0, month: row.date.month, day: row.date.day };
    var label = rsFold_(row.formattedType || row.type).toLowerCase();
    var key = label + "|" + value.year + "|" + value.month + "|" + value.day;
    out.push(rsLabeled_(key, value, row.type, row.formattedType));
  });
  return rsDedupeItems_(out);
}

function rsExtractUserDefined_(person) {
  var out = [];
  (person.userDefined || []).forEach(function (row) {
    if (!rsIsContactField_(row) || !row.key || row.key === "RebelSync ID") return;
    var item = rsLabeled_(rsFold_(row.key).toLowerCase(), row.value || "", row.key, "");
    item.sig = rsFold_(row.value).toLowerCase();
    out.push(item);
  });
  return rsDedupeItems_(out);
}

// Google Contacts puts every CSV/vCard import into a label such as
// "Imported on 11/6". It records how a card arrived in one account, not who the
// person is, so RebelSync never copies, fills, or removes those labels.
function rsIsImportLabel_(name) {
  return /^imported on\s+\S/i.test(rsFold_(name).trim());
}

// RebelSync's own source labels, "RebelSync from <email>" on a copied contact
// and "RebelSync filled from <email>" on a contact that gained details on the
// first sync. They say where a card came from in this account only, so like
// import labels they are never copied, filled, or removed, and never count as
// a change.
var RS_MARKER_FROM = "RebelSync from ";
var RS_MARKER_FILLED = "RebelSync filled from ";

function rsIsMarkerLabel_(name) {
  return /^rebelsync (filled )?from\s+\S/i.test(rsFold_(name).trim());
}

function rsMarkerLabel_(kind, email) {
  var who = String(email || "").trim() || "another account";
  return (kind === "filled" ? RS_MARKER_FILLED : RS_MARKER_FROM) + who;
}

function rsExtractGroups_(person, groupInfo) {
  var out = [];
  (person.memberships || []).forEach(function (row) {
    var membership = row && row.contactGroupMembership;
    if (!membership) return;
    var info = groupInfo && groupInfo[membership.contactGroupResourceName || ""];
    if (!info || info.system || !info.name) return;
    if (rsIsImportLabel_(info.name) || rsIsMarkerLabel_(info.name)) return;
    out.push({
      key: rsFold_(info.name).toLowerCase(),
      value: info.name,
      type: "",
      formattedType: "",
      sig: "",
    });
  });
  return rsDedupeItems_(out);
}

function rsCanonicalSubstance(substance) {
  var source = substance || rsEmptySubstance();
  var canon = {
    name: rsNameSig(source.names),
    nickname: rsFold_(source.nickname),
    biography: rsFold_(source.biography),
    birthday: source.birthday ? [source.birthday.year || 0, source.birthday.month, source.birthday.day].join("-") : "",
  };
  RS_MULTI_FIELDS.forEach(function (field) {
    canon[field] = (source[field] || []).map(rsItemCanon_).sort();
  });
  return canon;
}

// 0.3.8: People API fields to send for an update: only the ones whose
// content changes. Everything else on the contact is left exactly as it is.
var RS_FIELD_API = { name: "names", nickname: "nicknames", biography: "biographies", birthday: "birthdays", emails: "emailAddresses", phones: "phoneNumbers", addresses: "addresses", organizations: "organizations", urls: "urls", relations: "relations", ims: "imClients", events: "events", userDefined: "userDefined" };
function rsChangedApiFields_(current, resulting) {
  var a = rsCanonicalSubstance(current);
  var b = rsCanonicalSubstance(resulting);
  return Object.keys(RS_FIELD_API).filter(function (key) {
    return JSON.stringify(a[key]) !== JSON.stringify(b[key]);
  }).map(function (key) { return RS_FIELD_API[key]; });
}

function rsSubstancesEqual(left, right) {
  return JSON.stringify(rsCanonicalSubstance(left)) === JSON.stringify(rsCanonicalSubstance(right));
}

function rsMergeFirst(target, incoming) {
  var base = target || rsEmptySubstance();
  var extra = incoming || rsEmptySubstance();
  var out = rsEmptySubstance();
  out.names = base.names ? rsClone_(base.names) : extra.names ? rsClone_(extra.names) : null;
  out.nickname = base.nickname || extra.nickname || "";
  out.biography = base.biography || extra.biography || "";
  out.birthday = base.birthday ? rsClone_(base.birthday) : extra.birthday && !base.birthdayHeld ? rsClone_(extra.birthday) : null;
  if (base.birthdayHeld) out.birthdayHeld = true;
  RS_MULTI_FIELDS.forEach(function (field) {
    var map = rsIndexItems_(base[field]);
    (extra[field] || []).forEach(function (item) {
      if (!map[item.key]) map[item.key] = rsClone_(item);
    });
    out[field] = rsSortedItems_(map);
  });
  return out;
}

function rsSigOf_(value, sigFn) {
  if (value == null || value === "") return "";
  return sigFn(value);
}

function rsPickSingle_(base, left, right, leftChanged, rightChanged, leftAt, rightAt, sigFn) {
  var baseSig = rsSigOf_(base, sigFn);
  var leftSig = rsSigOf_(left, sigFn);
  var rightSig = rsSigOf_(right, sigFn);
  var leftDelta = !!leftChanged && leftSig !== baseSig;
  var rightDelta = !!rightChanged && rightSig !== baseSig;
  var winner = base;
  if (leftDelta && rightDelta) winner = leftAt >= rightAt ? left : right;
  else if (leftDelta) winner = left;
  else if (rightDelta) winner = right;
  return rsClone_(winner);
}

function rsMergeMulti_(base, left, right, leftChanged, rightChanged, leftAt, rightAt) {
  var baseMap = rsIndexItems_(base);
  var leftMap = rsIndexItems_(left);
  var rightMap = rsIndexItems_(right);
  var keys = {};
  [baseMap, leftMap, rightMap].forEach(function (map) {
    Object.keys(map).forEach(function (key) {
      keys[key] = 1;
    });
  });
  var out = {};
  Object.keys(keys).forEach(function (key) {
    var baseItem = baseMap[key] || null;
    var leftItem = leftMap[key] || null;
    var rightItem = rightMap[key] || null;
    var baseSig = baseItem ? rsItemCanon_(baseItem) : "";
    var leftSig = leftItem ? rsItemCanon_(leftItem) : "";
    var rightSig = rightItem ? rsItemCanon_(rightItem) : "";
    var leftDelta = !!leftChanged && leftSig !== baseSig;
    var rightDelta = !!rightChanged && rightSig !== baseSig;
    var winner = baseItem || leftItem || rightItem;
    if (leftDelta && rightDelta) winner = leftAt >= rightAt ? leftItem : rightItem;
    else if (leftDelta) winner = leftItem;
    else if (rightDelta) winner = rightItem;
    if (winner) out[key] = rsClone_(winner);
  });
  return rsSortedItems_(out);
}

function rsMergeOngoing(baseline, left, right, leftChanged, rightChanged, leftAt, rightAt) {
  var base = baseline || rsEmptySubstance();
  var out = rsEmptySubstance();
  out.names = rsPickSingle_(base.names, left && left.names, right && right.names, leftChanged, rightChanged, leftAt, rightAt, rsNameSig);
  out.nickname = rsPickSingle_(base.nickname, left && left.nickname, right && right.nickname, leftChanged, rightChanged, leftAt, rightAt, rsFold_) || "";
  out.biography = rsPickSingle_(base.biography, left && left.biography, right && right.biography, leftChanged, rightChanged, leftAt, rightAt, rsFold_) || "";
  out.birthday = rsPickSingle_(
    base.birthday,
    left && left.birthday,
    right && right.birthday,
    leftChanged,
    rightChanged,
    leftAt,
    rightAt,
    function (value) {
      return value ? [value.year || 0, value.month, value.day].join("-") : "";
    },
  );
  RS_MULTI_FIELDS.forEach(function (field) {
    out[field] = rsMergeMulti_(base[field], left && left[field], right && right[field], leftChanged, rightChanged, leftAt, rightAt);
  });
  return out;
}

function rsCanonItem_(item) {
  if (!item) return "";
  return rsItemCanon_(item);
}

function rsPropagateSingle_(before, after, target, afterAt, targetAt, sigFn) {
  var sourceChanged = sigFn(before) !== sigFn(after);
  var diverged = sigFn(target) !== sigFn(before);
  if (sourceChanged && diverged && sigFn(after) !== sigFn(target)) {
    return rsClone_(afterAt >= targetAt ? after : target);
  }
  if (sourceChanged) return rsClone_(after);
  return rsClone_(target);
}

function rsPropagateMulti_(before, after, target, afterAt, targetAt) {
  var beforeMap = rsIndexItems_(before);
  var afterMap = rsIndexItems_(after);
  var targetMap = rsIndexItems_(target);
  var keys = {};
  [beforeMap, afterMap, targetMap].forEach(function (map) {
    Object.keys(map).forEach(function (key) {
      keys[key] = 1;
    });
  });
  var out = {};
  Object.keys(keys).forEach(function (key) {
    var beforeItem = beforeMap[key] || null;
    var afterItem = afterMap[key] || null;
    var targetItem = targetMap[key] || null;
    var sourceChanged = rsCanonItem_(beforeItem) !== rsCanonItem_(afterItem);
    var diverged = rsCanonItem_(targetItem) !== rsCanonItem_(beforeItem);
    var winner = targetItem;
    if (sourceChanged && diverged && rsCanonItem_(afterItem) !== rsCanonItem_(targetItem)) {
      winner = afterAt >= targetAt ? afterItem : targetItem;
    } else if (sourceChanged) winner = afterItem;
    if (winner) out[key] = rsClone_(winner);
  });
  return rsSortedItems_(out);
}

function rsPropagateChange(before, after, target, afterAt, targetAt) {
  var source = before || rsEmptySubstance();
  var edited = after || rsEmptySubstance();
  var current = target || rsEmptySubstance();
  var out = rsEmptySubstance();
  out.names = rsPropagateSingle_(source.names, edited.names, current.names, afterAt, targetAt, rsNameSig);
  out.nickname = rsPropagateSingle_(source.nickname, edited.nickname, current.nickname, afterAt, targetAt, rsFold_) || "";
  out.biography = rsPropagateSingle_(source.biography, edited.biography, current.biography, afterAt, targetAt, rsFold_) || "";
  out.birthday = rsPropagateSingle_(source.birthday, edited.birthday, current.birthday, afterAt, targetAt, function (value) {
    return value ? [value.year || 0, value.month, value.day].join("-") : "";
  });
  RS_MULTI_FIELDS.forEach(function (field) {
    out[field] = rsPropagateMulti_(source[field], edited[field], current[field], afterAt, targetAt);
  });
  return out;
}

function rsUnionAll_(members) {
  var ordered = (members || []).slice().sort(function (a, b) {
    return (a.updated || 0) - (b.updated || 0);
  });
  var acc = rsEmptySubstance();
  ordered.forEach(function (member) {
    var substance = member.substance || rsEmptySubstance();
    if (substance.nickname) acc.nickname = substance.nickname;
    if (substance.biography) acc.biography = substance.biography;
    if (substance.names && rsNameSig(substance.names)) acc.names = rsClone_(substance.names);
    if (substance.birthday) acc.birthday = rsClone_(substance.birthday);
    RS_MULTI_FIELDS.forEach(function (field) {
      var map = rsIndexItems_(acc[field]);
      (substance[field] || []).forEach(function (item) {
        map[item.key] = rsClone_(item);
      });
      acc[field] = rsSortedItems_(map);
    });
  });
  return acc;
}

function rsDisplayFromSubstance(substance) {
  var source = substance || rsEmptySubstance();
  var name = "";
  if (source.names) name = [source.names.givenName, source.names.familyName].filter(Boolean).join(" ");
  if (!name && source.names && source.names.displayName) name = source.names.displayName;
  var email = source.emails && source.emails[0] ? source.emails[0].value || "" : "";
  return { name: name, email: email };
}

function rsProject(existingPerson, desired, linkId, mode, region, groupInfo) {
  var current = existingPerson ? rsExtractSubstance(existingPerson, region, groupInfo) : rsEmptySubstance();
  var safe = mode === "fill" ? rsMergeFirst(current, desired || rsEmptySubstance()) : desired || rsEmptySubstance();
  // 0.3.8: a fill never replaces a birthday RebelSync can't read (text-only or
  // year-only); it counts as already filled.
  if (existingPerson && mode === "fill" && !current.birthday && rsRawRows_(existingPerson, "birthdays").length) {
    safe = rsClone_(safe);
    safe.birthday = null;
  }
  var body = existingPerson ? rsPreservingBody_(existingPerson, current, safe, mode, region) : rsFreshBody_(safe);
  body.clientData = rsClientData_(existingPerson && existingPerson.clientData, linkId);
  var groups = rsGroupDiff_(current.groups, safe.groups, mode);
  var stamp = rsContactStamp(existingPerson);
  var changed = !rsSubstancesEqual(current, safe) || stamp !== linkId || groups.groupsToAdd.length || groups.groupsToRemove.length;
  return {
    body: body,
    groupsToAdd: groups.groupsToAdd,
    groupsToRemove: groups.groupsToRemove,
    changed: changed,
    resulting: safe,
  };
}

// A new contact (or a deleted one's saved copy) is built from the substance.
function rsFreshBody_(safe) {
  var body = {};
  body.names = rsNameBody_(null, safe.names);
  body.nicknames = safe.nickname ? [{ value: safe.nickname }] : [];
  body.biographies = safe.biography ? [{ value: safe.biography }] : [];
  body.birthdays = rsBirthdayBody_(safe.birthday);
  body.emailAddresses = rsApiValues_(safe.emails);
  body.phoneNumbers = rsApiValues_(safe.phones);
  body.addresses = rsApiAddresses_(safe.addresses);
  body.organizations = rsApiOrganizations_(safe.organizations);
  body.urls = rsApiValues_(safe.urls);
  body.relations = rsApiRelations_(safe.relations);
  body.imClients = rsApiIms_(safe.ims);
  body.events = rsApiEvents_(safe.events);
  body.userDefined = rsApiUserDefined_(safe.userDefined);
  return body;
}

// 0.3.8: an existing contact's fields are rebuilt from its own entries, sent
// back exactly as Google returned them (order, labels, types, metadata,
// country codes, display names, phonetic names, note format). RebelSync only
// appends new entries, relabels an entry whose label changed, or removes
// entries whose value another account deleted. Entries it can't read (an
// email with no @, "Skype: ..." in a phone field) are never removed, and
// near-duplicates (Gmail dot or capitalization variants) are never merged.
var RS_RAW_MULTI = {
  emails: "emailAddresses",
  phones: "phoneNumbers",
  addresses: "addresses",
  organizations: "organizations",
  urls: "urls",
  relations: "relations",
  ims: "imClients",
  events: "events",
  userDefined: "userDefined",
};
var RS_RAW_EXTRACT = {
  emails: function (p) { return rsExtractEmails_(p); },
  phones: function (p, region) { return rsExtractPhones_(p, region); },
  addresses: function (p) { return rsExtractAddresses_(p); },
  organizations: function (p) { return rsExtractOrganizations_(p); },
  urls: function (p) { return rsExtractUrls_(p); },
  relations: function (p) { return rsExtractRelations_(p); },
  ims: function (p) { return rsExtractIms_(p); },
  events: function (p) { return rsExtractEvents_(p); },
  userDefined: function (p) { return rsExtractUserDefined_(p); },
};
var RS_RAW_SHAPE = {
  emails: rsApiValues_,
  phones: rsApiValues_,
  addresses: rsApiAddresses_,
  organizations: rsApiOrganizations_,
  urls: rsApiValues_,
  relations: rsApiRelations_,
  ims: rsApiIms_,
  events: rsApiEvents_,
  userDefined: rsApiUserDefined_,
};

function rsRawRows_(person, apiField) {
  return ((person && person[apiField]) || []).filter(function (row) { return row && rsIsContactField_(row); });
}

function rsRawKey_(field, apiField, row, region) {
  var one = {};
  one[apiField] = [row];
  var items = RS_RAW_EXTRACT[field](one, region);
  return items.length ? items[0] : null;
}

function rsPreservingBody_(person, current, safe, mode, region) {
  var body = {};
  body.names = rsPreserveName_(person, current.names, safe.names);
  body.nicknames = rsPreserveSingle_(rsRawRows_(person, "nicknames"), current.nickname, safe.nickname, ["type"], rsIsInitialsNickname_);
  body.biographies = rsPreserveSingle_(rsRawRows_(person, "biographies"), current.biography, safe.biography, ["contentType"]);
  body.birthdays = rsPreserveBirthday_(rsRawRows_(person, "birthdays"), current.birthday, safe.birthday);
  Object.keys(RS_RAW_MULTI).forEach(function (field) {
    body[RS_RAW_MULTI[field]] = rsPreserveMulti_(person, field, safe[field], mode, region);
  });
  return body;
}

function rsPreserveMulti_(person, field, desired, mode, region) {
  var apiField = RS_RAW_MULTI[field];
  var wanted = rsIndexItems_(desired);
  var seen = {};
  var out = [];
  rsRawRows_(person, apiField).forEach(function (row) {
    var item = rsRawKey_(field, apiField, row, region);
    var copy = rsClone_(row);
    if (!item) { out.push(copy); return; }
    var first = !seen[item.key];
    seen[item.key] = true;
    var want = wanted[item.key];
    if (!want) {
      if (mode === "fill") out.push(copy);
      return;
    }
    // Variants under one key (dot or capitalization forms, exact repeats) each
    // keep their own label; only the entry that carries the label RebelSync
    // tracks can be relabeled, and only when another account changed it.
    if (mode !== "fill" && first) rsRelabelRaw_(field, copy, item, want);
    out.push(copy);
  });
  var added = (desired || []).filter(function (item) { return !seen[item.key]; });
  return out.concat(RS_RAW_SHAPE[field](added));
}

// Only a label (or a custom field's value) can differ under the same key.
function rsRelabelRaw_(field, copy, have, want) {
  if (field === "userDefined") {
    if ((want.value || "") !== (have.value || "")) copy.value = want.value || "";
    return;
  }
  if (field === "events") return;
  if ((have.sig || "") === (want.sig || "")) return;
  if (want.type) copy.type = want.type;
  else delete copy.type;
  delete copy.formattedType;
}

function rsPreserveName_(person, currentName, desiredName) {
  var rows = rsRawRows_(person, "names");
  if (rsNameSig(currentName) === rsNameSig(desiredName || currentName)) return rsClone_(rows);
  if (!desiredName || !rsNameSig(desiredName)) return [];
  var row = rows.length ? rsClone_(rows[0]) : {};
  ["givenName", "familyName", "middleName", "honorificPrefix", "honorificSuffix"].forEach(function (part) {
    if (desiredName[part]) row[part] = desiredName[part];
    else delete row[part];
  });
  ["displayName", "displayNameLastFirst", "unstructuredName"].forEach(function (part) { delete row[part]; });
  return [row].concat(rsClone_(rows.slice(1)));
}

function rsPreserveSingle_(rows, currentValue, desiredValue, dropOnChange, skipRow) {
  if (rsFold_(currentValue) === rsFold_(desiredValue)) return rsClone_(rows);
  var out = rsClone_(rows);
  var at = -1;
  // Rows skipRow() matches (INITIALS nicknames) are kept as they are.
  for (var i = 0; i < out.length; i++) if (out[i].value && !(skipRow && skipRow(out[i]))) { at = i; break; }
  if (!desiredValue) {
    if (at >= 0) out.splice(at, 1);
    return out;
  }
  if (at < 0) return out.concat([{ value: desiredValue }]);
  out[at].value = desiredValue;
  (dropOnChange || []).forEach(function (key) { delete out[at][key]; });
  return out;
}

function rsPreserveBirthday_(rows, currentDate, desiredDate) {
  var sig = function (d) { return d ? [d.year || 0, d.month, d.day].join("-") : ""; };
  if (sig(currentDate) === sig(desiredDate)) return rsClone_(rows);
  return rsBirthdayBody_(desiredDate);
}

function rsNameBody_(current, desired) {
  var chosen = desired || current;
  if (!chosen || !rsNameSig(chosen)) return [];
  if (current && rsNameSig(current) === rsNameSig(desired || current)) chosen = current;
  var row = {};
  ["givenName", "familyName", "middleName", "honorificPrefix", "honorificSuffix"].forEach(function (part) {
    if (chosen[part]) row[part] = chosen[part];
  });
  return Object.keys(row).length ? [row] : [];
}

function rsBirthdayBody_(birthday) {
  if (!birthday || !birthday.month || !birthday.day) return [];
  var date = { month: birthday.month, day: birthday.day };
  if (birthday.year) date.year = birthday.year;
  return [{ date: date }];
}

function rsApiValues_(items) {
  return (items || []).map(function (item) {
    var row = { value: item.value };
    if (item.type) row.type = item.type;
    if (item.formattedType) row.formattedType = item.formattedType;
    return row;
  });
}

function rsApiAddresses_(items) {
  return (items || []).map(function (item) {
    var row = rsClone_(item.value) || {};
    if (item.type) row.type = item.type;
    if (item.formattedType) row.formattedType = item.formattedType;
    return row;
  });
}

function rsApiOrganizations_(items) {
  return rsApiAddresses_(items);
}

function rsApiRelations_(items) {
  return (items || []).map(function (item) {
    var row = { person: item.value };
    if (item.type) row.type = item.type;
    if (item.formattedType) row.formattedType = item.formattedType;
    return row;
  });
}

function rsApiIms_(items) {
  return (items || []).map(function (item) {
    var row = { username: item.value };
    if (item.protocol) row.protocol = item.protocol;
    if (item.type) row.type = item.type;
    if (item.formattedType) row.formattedType = item.formattedType;
    return row;
  });
}

function rsApiEvents_(items) {
  return (items || []).map(function (item) {
    var date = { month: item.value.month, day: item.value.day };
    if (item.value.year) date.year = item.value.year;
    var row = { date: date };
    if (item.type) row.type = item.type;
    if (item.formattedType) row.formattedType = item.formattedType;
    return row;
  });
}

function rsApiUserDefined_(items) {
  return (items || []).map(function (item) {
    return { key: item.type || item.key, value: item.value || "" };
  });
}

function rsClientData_(existing, linkId) {
  var rows = [];
  var found = false;
  (existing || []).forEach(function (row) {
    if (!row || !row.key || !rsIsContactField_(row)) return;
    if (row.key === RS_STAMP_KEY) {
      rows.push({ key: RS_STAMP_KEY, value: linkId });
      found = true;
    } else {
      rows.push({ key: row.key, value: row.value || "" });
    }
  });
  if (!found) rows.push({ key: RS_STAMP_KEY, value: linkId });
  return rows;
}

function rsGroupDiff_(current, desired, mode) {
  var currentMap = rsIndexItems_(current);
  var desiredMap = rsIndexItems_(desired);
  var groupsToAdd = [];
  var groupsToRemove = [];
  Object.keys(desiredMap).forEach(function (key) {
    if (!currentMap[key]) groupsToAdd.push(desiredMap[key].value || key);
  });
  if (mode !== "fill") {
    Object.keys(currentMap).forEach(function (key) {
      if (!desiredMap[key]) groupsToRemove.push(currentMap[key].value || key);
    });
  }
  return { groupsToAdd: groupsToAdd, groupsToRemove: groupsToRemove };
}

function rsSubstanceToPerson(substance, linkId) {
  var projected = rsProject(null, substance || rsEmptySubstance(), linkId, "full", "US", {});
  return projected.body;
}

function rsPhoneKeys_(substance) {
  return (substance.phones || []).filter(function (item) { return !item.weak; }).map(function (item) { return item.key; });
}

function rsEmailKeys_(substance) {
  return (substance.emails || []).map(function (item) { return item.key; });
}
