// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.

// 0.3.5 matching rules. RebelSync only matches cards across accounts. Two cards
// in the same account are always two contacts (Google's Merge & fix is the tool
// for those). A card in one account links to at most one card in each other
// account:
//   tier 0  the same rebelsync_id stamp (already linked by an earlier sync)
//   tier 1  a shared email and compatible names
//   tier 2  the same full name (or, with no name, the same organization) and a
//           shared phone
//   tier 3  the same full name (or, with no name, the same organization) and no
//           conflicting email or phone, when that name is unique in both accounts
// A shared phone alone never links (a household shares a home phone). A shared
// email with clearly different names never links. A card with no match is its
// own contact and is copied as is.

// Exact text only: case and whitespace are ignored, not words or punctuation.
function rsExactText_(value) {
  return String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function rsFullName_(substance) {
  var n = (substance && substance.names) || {};
  return rsExactText_([n.honorificPrefix, n.givenName, n.middleName, n.familyName, n.honorificSuffix].filter(Boolean).join(" ") || n.displayName);
}

// Name words for the compatibility check: periods and commas are dropped, so
// "Jane Q. Doe" and "Jane Q Doe" have the same words.
function rsNameTokens_(substance) {
  return rsFullName_(substance).replace(/[.,]/g, " ").split(/\s+/).filter(Boolean);
}

// Conservative: equal names, one card with no name, or every word of the
// shorter name appears in the longer one ("Jane" and "Jane Doe", "Jane Doe" and
// "Jane Q Doe"). "Jane Doe" and "John Doe" are not compatible, and neither are
// "J Doe" and "Jane Doe".
function rsNamesCompatible_(left, right) {
  var a = rsNameTokens_(left);
  var b = rsNameTokens_(right);
  if (!a.length || !b.length) return true;
  if (a.join(" ") === b.join(" ")) return true;
  var shorter = a.length <= b.length ? a : b;
  var longer = a.length <= b.length ? b : a;
  var pool = {};
  longer.forEach(function (word) { pool[word] = (pool[word] || 0) + 1; });
  for (var i = 0; i < shorter.length; i++) {
    if (!pool[shorter[i]]) return false;
    pool[shorter[i]]--;
  }
  return true;
}

function rsOrgKey_(substance) {
  var orgs = ((substance && substance.organizations) || []).map(function (item) { return rsExactText_(item.value && item.value.name); }).filter(Boolean);
  var unique = Object.keys(orgs.reduce(function (out, key) { out[key] = true; return out; }, {}));
  return unique.length === 1 ? unique[0] : "";
}

// The identity used by tier 3: the full name, or for a card with no name its
// one organization. Empty when the card has neither.
function rsIdentityName_(substance) {
  var name = rsFullName_(substance);
  if (name) return "n:" + name;
  var org = rsOrgKey_(substance);
  return org ? "o:" + org : "";
}

// Kept for older callers: the name/org key of a card with no email or phone.
function rsFallbackKey_(substance) {
  if (!substance || rsEmailKeys_(substance).length || rsPhoneKeys_(substance).length) return "";
  return rsIdentityName_(substance);
}

function rsShares_(left, right) {
  var seen = {};
  (right || []).forEach(function (key) { seen[key] = 1; });
  for (var i = 0; i < (left || []).length; i++) if (seen[left[i]]) return true;
  return false;
}

// How well two cards from different accounts match. Returns null when they do
// not link. blocked explains a near miss that must stay two contacts.
function rsPairTier_(left, right) {
  if (left.stamp && left.stamp === right.stamp) return { tier: 0, score: 100 };
  var leftEmails = left.emailKeys || [], rightEmails = right.emailKeys || [];
  var leftPhones = left.phoneKeys || [], rightPhones = right.phoneKeys || [];
  var sharedEmail = rsShares_(leftEmails, rightEmails);
  var sharedPhone = rsShares_(leftPhones, rightPhones);
  var leftName = rsFullName_(left.substance), rightName = rsFullName_(right.substance);
  var sameName = !!leftName && leftName === rightName;
  var score = (sameName ? 10 : 0) + (sharedEmail ? 2 : 0) + (sharedPhone ? 1 : 0);
  if (sharedEmail) {
    if (rsNamesCompatible_(left.substance, right.substance)) return { tier: 1, score: score };
    return { tier: null, blocked: "shared email, different name" };
  }
  var leftId = rsIdentityName_(left.substance), rightId = rsIdentityName_(right.substance);
  var sameIdentity = !!leftId && leftId === rightId;
  // Tier 2 also covers a card with no name and the same one organization.
  if ((sameName || sameIdentity) && sharedPhone) return { tier: 2, score: score };
  if (sameIdentity) {
    var emailConflict = leftEmails.length && rightEmails.length;
    var phoneConflict = leftPhones.length && rightPhones.length && !sharedPhone;
    if (emailConflict || phoneConflict) return { tier: null, blocked: "same name, different email or phone" };
    return { tier: 3, score: score, unique: leftId };
  }
  return null;
}

function rsMatchKeys_(record) {
  var keys = [];
  if (record.stamp) keys.push("s:" + record.stamp);
  (record.emailKeys || []).forEach(function (key) { keys.push("e:" + key); });
  (record.phoneKeys || []).forEach(function (key) { keys.push("p:" + key); });
  var id = rsIdentityName_(record.substance);
  if (id) keys.push("i:" + id);
  return keys;
}

// Builds contacts across accounts, one account at a time, in accountIds order.
// Returns entities ({ members: { accountId: recordIndex }, blocked: { accountId: reason } }),
// ambiguous [{ index, reason }], and notes [{ index, reason }] for cards that
// were copied separately after a near miss.
function rsMatchAcrossAccounts(records, accountIds) {
  var order = (accountIds || []).slice();
  records.forEach(function (record) { if (order.indexOf(record.accountId) < 0) order.push(record.accountId); });
  var byAccount = {};
  records.forEach(function (record, i) {
    if (!byAccount[record.accountId]) byAccount[record.accountId] = [];
    byAccount[record.accountId].push(i);
  });
  var identityCount = {};
  records.forEach(function (record) {
    var id = rsIdentityName_(record.substance);
    if (!id) return;
    var key = record.accountId + "|" + id;
    identityCount[key] = (identityCount[key] || 0) + 1;
  });
  var entities = [];
  var index = Object.create(null);
  var ambiguous = [];
  var notes = [];
  function indexEntity(entityId, recordIndex) {
    rsMatchKeys_(records[recordIndex]).forEach(function (key) {
      if (!index[key]) index[key] = [];
      if (index[key].indexOf(entityId) < 0) index[key].push(entityId);
    });
  }
  function entitySubstance(entity) {
    return rsUnionAll_(Object.keys(entity.members).map(function (accountId) { return records[entity.members[accountId]]; }));
  }
  function sameSubstances(list) {
    for (var i = 1; i < list.length; i++) if (!rsSubstancesEqual(list[0], list[i])) return false;
    return true;
  }
  order.forEach(function (accountId) {
    var cards = (byAccount[accountId] || []).slice();
    var pairs = {}; // card index -> [{ entity, tier, score }]
    var nearMiss = {};
    cards.forEach(function (cardIndex) {
      var card = records[cardIndex];
      var seen = {};
      var list = [];
      rsMatchKeys_(card).forEach(function (key) {
        (index[key] || []).forEach(function (entityId) {
          if (seen[entityId]) return;
          seen[entityId] = true;
          var entity = entities[entityId];
          if (entity.members[accountId] != null || entity.blocked[accountId]) return;
          var best = null;
          Object.keys(entity.members).forEach(function (other) {
            var match = rsPairTier_(card, records[entity.members[other]]);
            if (!match) return;
            if (match.tier == null) { nearMiss[cardIndex] = nearMiss[cardIndex] || match.blocked; return; }
            if (match.tier === 3 && ((identityCount[accountId + "|" + match.unique] || 0) !== 1 || (identityCount[other + "|" + match.unique] || 0) !== 1)) {
              nearMiss[cardIndex] = nearMiss[cardIndex] || "same name as more than one contact";
              return;
            }
            if (!best || match.tier < best.tier || (match.tier === best.tier && match.score > best.score)) best = match;
          });
          if (best) list.push({ entity: entityId, tier: best.tier, score: best.score });
        });
      });
      pairs[cardIndex] = list;
    });
    var taken = {}; // entity -> card
    var placed = {}; // card -> entity
    var stuck = {}; // card -> reason
    for (var tier = 0; tier <= 3; tier++) {
      var progress = true;
      while (progress) {
        progress = false;
        var tops = {}; // card -> [entity]
        var claims = {}; // entity -> { score, cards }
        cards.forEach(function (cardIndex) {
          if (placed[cardIndex] != null || stuck[cardIndex]) return;
          var live = pairs[cardIndex].filter(function (pair) { return pair.tier === tier && taken[pair.entity] == null && !entities[pair.entity].blocked[accountId]; });
          if (!live.length) return;
          var bestScore = Math.max.apply(null, live.map(function (pair) { return pair.score; }));
          tops[cardIndex] = live.filter(function (pair) { return pair.score === bestScore; }).map(function (pair) { return pair.entity; });
          live.forEach(function (pair) {
            var claim = claims[pair.entity] || (claims[pair.entity] = { score: -1, cards: [] });
            if (pair.score > claim.score) { claim.score = pair.score; claim.cards = [cardIndex]; }
            else if (pair.score === claim.score) claim.cards.push(cardIndex);
          });
        });
        Object.keys(tops).forEach(function (key) {
          var cardIndex = Number(key);
          var top = tops[cardIndex];
          // Several identical candidates are interchangeable: pick one, the rest stay separate.
          if (top.length > 1 && !sameSubstances(top.map(function (id) { return entitySubstance(entities[id]); }))) return;
          var entityId = top.slice().sort(function (a, b) { return a - b; })[0];
          if (taken[entityId] != null) return;
          var claim = claims[entityId];
          if (claim.cards.indexOf(cardIndex) < 0) return;
          if (claim.cards.length > 1) {
            var rivals = claim.cards.filter(function (other) { return placed[other] == null; });
            if (!sameSubstances(rivals.map(function (other) { return records[other].substance; }))) return;
            if (rivals.slice().sort(function (a, b) { return records[a].localId.localeCompare(records[b].localId); })[0] !== cardIndex) return;
          }
          taken[entityId] = cardIndex;
          placed[cardIndex] = entityId;
          progress = true;
        });
      }
      // What is left at this tier is a real tie between different contacts.
      cards.forEach(function (cardIndex) {
        if (placed[cardIndex] != null || stuck[cardIndex]) return;
        var live = pairs[cardIndex].filter(function (pair) { return pair.tier === tier && taken[pair.entity] == null && !entities[pair.entity].blocked[accountId]; });
        if (!live.length) return;
        // 0.3.27: a tie on name alone (tier 3) is not a link. The card is
        // copied as its own contact, and the contacts it tied with are still
        // copied to this account. If two are the same person, Merge & fix in
        // any one account updates the others on the next sync.
        if (tier === 3) {
          nearMiss[cardIndex] = "same name as more than one contact in another account";
          return;
        }
        stuck[cardIndex] = "could match more than one contact";
        live.forEach(function (pair) { entities[pair.entity].blocked[accountId] = "could match more than one contact in this account"; });
      });
    }
    cards.forEach(function (cardIndex) {
      if (stuck[cardIndex]) {
        ambiguous.push({ index: cardIndex, reason: stuck[cardIndex] });
        return;
      }
      var entityId = placed[cardIndex];
      if (entityId == null) {
        entityId = entities.length;
        entities.push({ members: {}, blocked: {} });
        if (nearMiss[cardIndex]) notes.push({ index: cardIndex, reason: nearMiss[cardIndex] });
      }
      entities[entityId].members[accountId] = cardIndex;
      indexEntity(entityId, cardIndex);
    });
  });
  return { entities: entities, ambiguous: ambiguous, notes: notes };
}

// Ongoing sync: which existing link a new or unlinked card joins. Only links
// with no card in that account are candidates, so a second card in the same
// account is never folded into an existing contact.
function rsFindLinkId_(links, stamp, emailKeys, phoneKeys, substance, accountId) {
  if (stamp && links[stamp]) return { id: stamp, ambiguous: false };
  var card = { stamp: "", emailKeys: emailKeys || [], phoneKeys: phoneKeys || [], substance: substance || rsEmptySubstance() };
  var best = null, found = [];
  Object.keys(links).forEach(function (id) {
    var link = links[id];
    var members = link.members || {};
    if (accountId && members[accountId] && members[accountId].resourceName) return;
    var top = null;
    Object.keys(members).forEach(function (other) {
      var member = members[other];
      var snapshot = (member && member.snapshot) || link.substance || rsEmptySubstance();
      var match = rsPairTier_(card, { stamp: "", emailKeys: rsEmailKeys_(snapshot), phoneKeys: rsPhoneKeys_(snapshot), substance: snapshot });
      if (!match || match.tier == null) return;
      if (!top || match.tier < top.tier || (match.tier === top.tier && match.score > top.score)) top = match;
    });
    if (!top) return;
    if (!best || top.tier < best.tier || (top.tier === best.tier && top.score > best.score)) { best = top; found = [id]; }
    else if (top.tier === best.tier && top.score === best.score) found.push(id);
  });
  // 0.3.27: a tie on name alone joins no link, so the card is copied as its own contact.
  if (found.length > 1) return best.tier === 3 ? { id: "", ambiguous: false } : { id: "", ambiguous: true };
  if (found.length === 1) return { id: found[0], ambiguous: false };
  return { id: "", ambiguous: false };
}
