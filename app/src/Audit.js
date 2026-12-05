// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// 0.3.9: cheap safety nets around incremental (sync token) reads.
//  - A sync token older than RS_TOKEN_MAX_AGE_MS forces a full read for that
//    account (Google expires tokens after about 7 days).
//  - Once a day, after the delta read, every account is listed with only
//    metadata (resource names and etags). Anything RebelSync tracks that does
//    not match, and that the delta read did not explain, forces a full read of
//    that account in the same run. Nothing is written by the audit itself.

var RS_TOKEN_MAX_AGE_MS = 6 * 24 * 60 * 60 * 1000;
var RS_AUDIT_EVERY_MS = 24 * 60 * 60 * 1000;

function rsTokenRecord_(token) {
  return { token: token, at: new Date().toISOString() };
}

function rsTokenTooOld_(record, now) {
  if (!record || !record.token || !record.at) return false;
  var at = Date.parse(record.at);
  if (!at) return false;
  return (now || Date.now()) - at > RS_TOKEN_MAX_AGE_MS;
}

function rsAuditDue_(state, now) {
  var last = Date.parse((state && state.lastAuditAt) || "") || 0;
  return (now || Date.now()) - last > RS_AUDIT_EVERY_MS;
}

function rsMetadataUrl_(pageToken) {
  var url = "https://people.googleapis.com/v1/people/me/connections?personFields=metadata&pageSize=1000&sources=READ_SOURCE_TYPE_CONTACT";
  if (pageToken) url += "&pageToken=" + encodeURIComponent(pageToken);
  return url;
}

// Resource names the delta read already returned for an account: changes the
// plan will handle, so they are not drift.
function rsDeltaNames_(state, accountId) {
  var names = {};
  ((state.job.cursor.pages || {})[accountId] || []).forEach(function (entry) {
    rsPagePeople_(entry).forEach(function (person) { if (person && person.resourceName) names[person.resourceName] = 1; });
  });
  return names;
}

// What RebelSync believes is in the account: resourceName -> etag ("" if not
// tracked by etag).
function rsTrackedNames_(state, accountId) {
  var tracked = {};
  var links = state.links || {};
  Object.keys(links).forEach(function (linkId) {
    var link = links[linkId];
    var member = link.members && link.members[accountId];
    var list = (member ? [member] : []).concat((link.duplicates && link.duplicates[accountId]) || []);
    list.forEach(function (m) { if (m && m.resourceName) tracked[m.resourceName] = m.etag || ""; });
  });
  Object.keys(state.unlinked || {}).forEach(function (key) {
    var cut = key.indexOf("|");
    if (cut > 0 && key.slice(0, cut) === accountId && !(key.slice(cut + 1) in tracked)) tracked[key.slice(cut + 1)] = "";
  });
  return tracked;
}

// One account per call (normally 1-4 metadata pages, about a second each).
// Returns "continue"; sets cursor.audit.done when all accounts are checked.
function rsAuditSlice_(state, started, budget) {
  var cursor = state.job.cursor;
  var audit = cursor.audit;
  var ids = cursor.accountIds || [];
  if (audit.index >= ids.length) {
    audit.done = true;
    return rsAuditFinish_(state);
  }
  if (budget - (Date.now() - started) < 8000) return "pause";
  var t0 = Date.now();
  var accountId = ids[audit.index];
  var skip = rsDeltaNames_(state, accountId);
  var tracked = rsTrackedNames_(state, accountId);
  var live = 0;
  var untracked = 0;
  var etagDiff = 0;
  var pageToken = "";
  do {
    var response = rsWithAccountToken_(accountId, function (token) {
      return rsFetch_(rsMetadataUrl_(pageToken), { token: token });
    });
    if (response.status !== 200 || !response.body) {
      // The audit is optional: a failed listing just skips it this time.
      rsLog_("audit-skipped", { status: response.status, index: audit.index });
      audit.done = true;
      audit.failed = true;
      return rsAuditFinish_(state);
    }
    (response.body.connections || []).forEach(function (person) {
      var rn = person && person.resourceName;
      if (!rn || skip[rn] || (person.metadata && person.metadata.deleted)) return;
      live++;
      if (!(rn in tracked)) { untracked++; return; }
      var known = tracked[rn];
      if (known && known !== rsContactSourceEtag(person)) etagDiff++;
    });
    pageToken = response.body.nextPageToken || "";
  } while (pageToken);
  var expected = Object.keys(tracked).filter(function (rn) { return !skip[rn]; }).length;
  var drift = untracked || etagDiff || live !== expected;
  rsLog_("audit", { index: audit.index, live: live, tracked: expected, untracked: untracked, etagDiff: etagDiff, drift: drift ? 1 : 0, ms: Date.now() - t0 });
  if (drift) audit.drift[accountId] = 1;
  audit.index++;
  return "continue";
}

function rsAuditFinish_(state) {
  var cursor = state.job.cursor;
  var audit = cursor.audit;
  var drifted = Object.keys(audit.drift || {});
  if (!audit.failed) {
    state.lastAuditAt = new Date().toISOString();
    rsHousekeep_(state);
  }
  if (!drifted.length) return "continue";
  // Re-read the drifted accounts in full in this same run. Their delta pages
  // are dropped; their new token comes from the full read.
  drifted.forEach(function (accountId) {
    rsPageFileIds_(cursor.pages[accountId]).forEach(function (id) { try { rsDeleteDriveFile_(id); } catch (err) {} });
    cursor.pages[accountId] = [];
    cursor.counts[accountId] = 0;
    cursor.fullReconcile[accountId] = true;
    delete state.job.pendingTokens[accountId];
  });
  cursor.fetched = {};
  (cursor.accountIds || []).forEach(function (accountId) { if (!audit.drift[accountId]) cursor.fetched[accountId] = 1; });
  cursor.accountIndex = 0;
  cursor.pageToken = "";
  cursor.rereadAfterAudit = drifted.length;
  state.job.mode = "full re-read";
  rsLog_("audit-reread", { accounts: drifted.length });
  return "continue";
}

// ---- Housekeeping (0.3.11), once a day with the audit ------------------------
//  - checks that the RebelSync folder and History spreadsheet still exist
//    (writes trust the stored IDs the rest of the day);
//  - deletes leftover working files (delta-, ops-, links-, deletes-,
//    trash-ops-, preview-) older than 2 days that nothing points at;
//  - deletes first-sync backup files (backup-*) after 30 days, with a History
//    note. Restore copies of deleted contacts (deleted-*) are never touched.
// A run deletes at most RS_HOUSEKEEP_MAX_DELETES files, oldest first, in
// Drive batches of RS_DRIVE_BATCH_SIZE, and stops if housekeeping has
// already taken RS_HOUSEKEEP_BUDGET_MS, so a backlog drains across later
// runs instead of exceeding the slice budget. It never fails a run.
var RS_TEMP_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;
var RS_BACKUP_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
var RS_TEMP_NAME = /^(delta|ops|links|deletes|trash-ops|preview)-/;
var RS_HOUSEKEEP_MAX_DELETES = 200;
var RS_HOUSEKEEP_BUDGET_MS = 20000;

function rsHousekeep_(state) {
  try {
    var started = Date.now();
    RS_VERIFY_STORE = true;
    var folderId = rsEnsureFolder_(true);
    rsEnsureSheet_(true);
    RS_VERIFY_STORE = false;
    var token = rsPrimaryToken_();
    var files = [];
    var pageToken = "";
    do {
      var url = "https://www.googleapis.com/drive/v3/files?q=" + encodeURIComponent("'" + folderId + "' in parents and trashed=false") +
        "&fields=nextPageToken,files(id,name,createdTime)&pageSize=1000" + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
      var listed = rsFetch_(url, { token: token });
      if (listed.status !== 200 || !listed.body) { rsLog_("housekeeping-skipped", { status: listed.status }); return; }
      files = files.concat(listed.body.files || []);
      pageToken = listed.body.nextPageToken || "";
    } while (pageToken);
    var now = Date.now();
    var inUse = rsReferencedText_(state);
    var eligible = [];
    files.forEach(function (file) {
      var name = String(file.name || "");
      var age = now - (Date.parse(file.createdTime || "") || now);
      if (!file.id || inUse.indexOf(file.id) >= 0) return;
      if (RS_TEMP_NAME.test(name) && age > RS_TEMP_MAX_AGE_MS) {
        eligible.push({ file: file, kind: "temp" });
      } else if (/^backup-/.test(name) && age > RS_BACKUP_KEEP_MS) {
        eligible.push({ file: file, kind: "backup" });
      }
    });
    eligible.sort(function (a, b) {
      var at = String(a.file.createdTime || "");
      var bt = String(b.file.createdTime || "");
      return at < bt ? -1 : at > bt ? 1 : 0;
    });
    var temp = 0;
    var backups = 0;
    var oldestBackup = "";
    var cap = Math.min(eligible.length, RS_HOUSEKEEP_MAX_DELETES);
    var offset = 0;
    while (offset < cap) {
      if (Date.now() - started >= RS_HOUSEKEEP_BUDGET_MS) break;
      var chunk = eligible.slice(offset, Math.min(offset + RS_DRIVE_BATCH_SIZE, cap));
      var answers = rsDeleteDriveFileBatch_(chunk.map(function (item) { return item.file.id; }));
      for (var j = 0; j < chunk.length; j++) {
        if (!answers[j] || !answers[j].ok) continue;
        if (chunk[j].kind === "temp") {
          temp++;
        } else {
          backups++;
          if (!oldestBackup || chunk[j].file.createdTime < oldestBackup) oldestBackup = chunk[j].file.createdTime;
        }
      }
      offset += chunk.length;
    }
    var more = eligible.length - temp - backups;
    if (backups) {
      rsQueueHistory_([[new Date().toISOString(), (state.job && state.job.runId) || "", "", "housekeeping", "", "", "", "", "",
        "Deleted " + backups + " first-sync backup file" + (backups === 1 ? "" : "s") + " older than 30 days (from " + String(oldestBackup).slice(0, 10) + ")."]]);
    }
    rsLog_("housekeeping", { files: files.length, temp: temp, backups: backups, more: more });
  } catch (err) {
    RS_VERIFY_STORE = false;
    rsLog_("housekeeping-failed", {});
  }
}

// Every file ID the saved state refers to.
function rsReferencedText_(state) {
  var parts = [];
  Object.keys(state || {}).forEach(function (key) {
    if (key === "links") return;
    try { parts.push(JSON.stringify(state[key])); } catch (err) {}
  });
  return parts.join(" ");
}
