// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// Writes are sequential per account. People API batch calls accept at most 200 contacts.

function rsListConnectionPage_(token, pageToken, syncToken) {
  return rsFetch_(rsConnectionsUrl_(pageToken, syncToken), { token: token });
}

// "deleted" only for an explicit 404 or metadata.deleted. Anything else stays
// "unknown" so a short response cannot be mistaken for a merged-away contact.
function rsBatchGetPresence_(token, resourceNames) {
  var presence = {};
  (resourceNames || []).forEach(function (name) { if (name) presence[name] = "unknown"; });
  var names = Object.keys(presence);
  for (var i = 0; i < names.length; i += 40) {
    var slice = names.slice(i, i + 40);
    var query = slice.map(function (name) { return "resourceNames=" + encodeURIComponent(name); }).join("&");
    var response = rsFetch_(
      "https://people.googleapis.com/v1/people:batchGet?personFields=" + encodeURIComponent(RS_PERSON_FIELDS) + "&sources=READ_SOURCE_TYPE_CONTACT&" + query,
      { token: token },
    );
    if (response.status !== 200 || !response.body) throw new Error("RebelSync could not read contacts to update.");
    var items = response.body.responses || [];
    if (items.length !== slice.length) continue;
    items.forEach(function (item, index) {
      var code = item && (item.httpStatusCode || (item.status && item.status.code) || 0);
      var person = item && item.person;
      var name = (person && person.resourceName) || slice[index];
      if (code && code >= 400 && code !== 404) throw new Error("RebelSync could not read a contact to update.");
      if (code === 404 || (person && person.metadata && person.metadata.deleted)) presence[name] = "deleted";
      else if (person && person.resourceName) presence[person.resourceName] = "live";
    });
  }
  return presence;
}

function rsBatchGetPeople_(token, resourceNames) {
  var found = {};
  for (var i = 0; i < resourceNames.length; i += 40) {
    var slice = resourceNames.slice(i, i + 40);
    var query = slice
      .map(function (name) {
        return "resourceNames=" + encodeURIComponent(name);
      })
      .join("&");
    var response = rsFetch_(
      "https://people.googleapis.com/v1/people:batchGet?personFields=" + encodeURIComponent(RS_PERSON_FIELDS) + "&sources=READ_SOURCE_TYPE_CONTACT&" + query,
      { token: token },
    );
    if (response.status !== 200 || !response.body) throw new Error("RebelSync could not read contacts to update.");
    (response.body.responses || []).forEach(function (item) {
      var code = item && (item.httpStatusCode || (item.status && item.status.code) || 0);
      if (code && code >= 400 && code !== 404) throw new Error("RebelSync could not read a contact to update.");
      if (item && item.person && item.person.resourceName) found[item.person.resourceName] = item.person;
    });
  }
  return found;
}

function rsBatchCreatePeople_(token, people) {
  return rsFetch_("https://people.googleapis.com/v1/people:batchCreateContacts", {
    method: "post",
    onlyRateRetry: true,
    token: token,
    contentType: "application/json",
    payload: JSON.stringify({
      contacts: people.map(function (person) {
        return { contactPerson: person };
      }),
      readMask: RS_PERSON_FIELDS,
      sources: ["READ_SOURCE_TYPE_CONTACT"],
    }),
  });
}

function rsBatchUpdatePeople_(token, contacts, mask) {
  // 0.3.9: no full-field default. 0.3.7's 14-field mask rewrote whole
  // contacts; every update now names exactly the fields it changes.
  if (!mask) throw new Error("RebelSync refused a contact update without a field list.");
  return rsFetch_("https://people.googleapis.com/v1/people:batchUpdateContacts", {
    method: "post",
    token: token,
    contentType: "application/json",
    payload: JSON.stringify({
      contacts: contacts,
      updateMask: mask,
      readMask: RS_PERSON_FIELDS,
      sources: ["READ_SOURCE_TYPE_CONTACT"],
    }),
  });
}

function rsBatchTrashPeople_(token, resourceNames) {
  return rsFetch_("https://people.googleapis.com/v1/people:batchDeleteContacts", {
    method: "post",
    token: token,
    contentType: "application/json",
    payload: JSON.stringify({ resourceNames: resourceNames }),
  });
}

function rsListGroups_(token) {
  var groups = [];
  var pageToken = "";
  var guard = 0;
  while (guard < 20) {
    guard++;
    var url = "https://people.googleapis.com/v1/contactGroups?pageSize=200&groupFields=name,groupType";
    if (pageToken) url += "&pageToken=" + encodeURIComponent(pageToken);
    var response = rsFetch_(url, { token: token });
    // A partial label list would look like labels were removed, or make
    // RebelSync create duplicate labels. Fail the slice and retry instead.
    if (response.status !== 200 || !response.body) {
      if (rsAuthFailure_(response)) throw rsAuthError_("A connected account needs to be reconnected to read its labels.");
      throw new Error("RebelSync could not read contact labels. It will try again.");
    }
    groups = groups.concat(response.body.contactGroups || []);
    pageToken = response.body.nextPageToken || "";
    if (!pageToken) break;
  }
  return groups;
}

function rsCreateGroup_(token, name) {
  return rsFetch_("https://people.googleapis.com/v1/contactGroups", {
    method: "post",
    token: token,
    contentType: "application/json",
    payload: JSON.stringify({ contactGroup: { name: name } }),
  });
}

function rsModifyGroupMembers_(token, resourceName, add, remove) {
  return rsFetch_("https://people.googleapis.com/v1/" + resourceName + "/members:modify", {
    method: "post",
    token: token,
    contentType: "application/json",
    payload: JSON.stringify({
      resourceNamesToAdd: add || [],
      resourceNamesToRemove: remove || [],
    }),
  });
}

function rsGroupInfoMap_(groups) {
  var info = {};
  (groups || []).forEach(function (group) {
    if (!group || !group.resourceName) return;
    info[group.resourceName] = {
      name: group.name || group.formattedName || "",
      system: group.groupType === "SYSTEM",
    };
  });
  return info;
}

function rsGroupDirectory_(token) {
  var groups = rsListGroups_(token);
  var info = rsGroupInfoMap_(groups);
  var byName = {};
  Object.keys(info).forEach(function (resourceName) {
    if (info[resourceName].system || !info[resourceName].name) return;
    byName[rsFold_(info[resourceName].name).toLowerCase()] = {
      resourceName: resourceName,
      name: info[resourceName].name,
    };
  });
  return {
    info: info,
    ensure: function (displayName) {
      var key = rsFold_(displayName).toLowerCase();
      if (byName[key]) return byName[key];
      var created = rsCreateGroup_(token, displayName);
      var resource = created.body && (created.body.resourceName || (created.body.contactGroup && created.body.contactGroup.resourceName));
      var name = displayName;
      if (created.body && created.body.name) name = created.body.name;
      if (created.body && created.body.contactGroup && created.body.contactGroup.name) name = created.body.contactGroup.name;
      if (!resource) return null;
      var entry = { resourceName: resource, name: name };
      byName[key] = entry;
      info[resource] = { name: name, system: false };
      return entry;
    },
  };
}

