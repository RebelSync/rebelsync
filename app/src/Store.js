// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// The history spreadsheet and backup JSON live in the primary account's Drive.
// drive.file only sees files this script creates.

function rsDefaultState_() {
  return {
    schemaVersion: 2,
    approvedAt: "",
    baselined: {},
    syncTokens: {},
    links: {},
    unlinked: {},
    preview: null,
    job: rsEmptyJob_(),
  };
}

function rsEmptyJob_() {
  return {
    phase: "idle",
    mode: "",
    runId: "",
    startedAt: "",
    cursor: {},
    counts: {},
    lastError: "",
    opsFileId: "",
    linksFileId: "",
    pendingDeletesFileId: "",
    pendingTokens: {},
    created: {},
  };
}

function rsFolderId_() {
  return rsUserProps_().getProperty("rs_folder_id") || "";
}

function rsSheetId_() {
  return rsUserProps_().getProperty("rs_sheet_id") || "";
}

function rsDriveErrorDetail_(response) {
  var status = response && response.status ? String(response.status) : "0";
  var message = "";
  if (response && response.body && response.body.error) {
    message = response.body.error.message || response.body.error.status || "";
  }
  if (!message && response && response.text) message = String(response.text).slice(0, 240);
  return status + (message ? " " + message : "");
}

// The stored folder ID is trusted without a check (0.3.11); a create that
// gets 404 re-checks with verify=true and retries once. The first sync and
// the daily audit verify.
function rsEnsureFolder_(verify) {
  var existing = rsFolderId_();
  if (existing && !verify && !RS_VERIFY_STORE) return existing;
  var token = rsPrimaryToken_();
  if (existing) {
    var found = rsFetch_("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(existing) + "?fields=id,trashed", { token: token });
    if (found.status === 200 && found.body && !found.body.trashed) return existing;
  }
  var created = rsFetch_("https://www.googleapis.com/drive/v3/files", {
    method: "post",
    token: token,
    contentType: "application/json",
    payload: JSON.stringify({ name: RS_FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" }),
  });
  if (created.status === 200 && created.body && created.body.id) {
    rsUserProps_().setProperty("rs_folder_id", created.body.id);
    return created.body.id;
  }
  try {
    var folder = DriveApp.createFolder(RS_FOLDER_NAME);
    var folderId = folder.getId();
    rsUserProps_().setProperty("rs_folder_id", folderId);
    return folderId;
  } catch (err) {
    throw new Error("RebelSync could not create its Drive folder (" + rsDriveErrorDetail_(created) + ").");
  }
}

// Set by the first sync and the audit to make rsEnsureFolder_/rsEnsureSheet_
// check that the stored IDs still exist.
var RS_VERIFY_STORE = false;

function rsDriveCreateJson_(name, obj) {
  var created = rsDriveCreateJsonOnce_(name, obj, rsEnsureFolder_());
  if (created.status === 404) created = rsDriveCreateJsonOnce_(name, obj, rsEnsureFolder_(true));
  if (created.status !== 200 || !created.body || !created.body.id) throw new Error("RebelSync could not save a file in Drive.");
  return created.body.id;
}

function rsDriveCreateJsonOnce_(name, obj, folderId) {
  var boundary = "rebelsync" + Utilities.getUuid().replace(/-/g, "");
  var metadata = { name: name, parents: [folderId], mimeType: "application/json" };
  var content = JSON.stringify(obj);
  var body =
    "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
    JSON.stringify(metadata) + "\r\n--" + boundary + "\r\nContent-Type: application/json\r\n\r\n" +
    content + "\r\n--" + boundary + "--";
  var created = rsFetch_("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
    method: "post",
    token: rsPrimaryToken_(),
    contentType: "multipart/related; boundary=" + boundary,
    payload: body,
  });
  return created;
}

function rsDriveUpdateJson_(fileId, obj) {
  var updated = rsFetch_("https://www.googleapis.com/upload/drive/v3/files/" + encodeURIComponent(fileId) + "?uploadType=media", {
    method: "patch",
    token: rsPrimaryToken_(),
    contentType: "application/json",
    payload: JSON.stringify(obj),
  });
  if (updated.status !== 200) throw new Error("RebelSync could not update a file in Drive.");
  return fileId;
}

function rsReadJsonFile_(fileId) {
  if (!fileId) return null;
  var response = rsFetch_("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "?alt=media", {
    token: rsPrimaryToken_(),
  });
  if (response.status === 404) return null;
  if (response.status !== 200 || !response.body) throw new Error("RebelSync could not read a file from Drive.");
  RS_LAST_READ_BYTES = response.text ? String(response.text).length : 0;
  RS_LAST_READ_TEXT = response.text || "";
  return response.body;
}
var RS_LAST_READ_TEXT = "";

// ---- Core cache (0.3.13 / 0.3.13a) --------------------------------------------
// The core is kept in the user cache under "rs_core_<epoch>_<rev>", and the
// user property rs_core_rev names the revision that matches the Drive file. A
// save clears rs_core_rev BEFORE it writes Drive and sets the new one only
// after Drive and the cache both have the new text, so a crash at any point
// leaves either a matching pair or no rev (which means: download). Revs are
// never reused, so an old cache entry can never match a later rev. The Drive
// file stays the only record; the cache is just a copy.
// 0.3.13a: after a Drive download, always put the loaded text into the cache
// (under the rev on record, or a new rev when none is set). 0.3.13 only refilled
// when rs_core_rev was already set, so a no-change run after upgrade never
// warmed the cache and every later load paid 200 Drive units again.
var RS_CORE_CACHE_SECONDS = 21600; // 6 hours, the CacheService maximum
// Part of every cache key. Changing it makes every cached core unusable at
// once (for a roll-forward after a rollback, see CHANGES-0.3.13.md).
var RS_CORE_CACHE_EPOCH = "1";
var RS_CORE_CACHE_MAX_CHARS = 90000; // CacheService values are capped at 100 KB

function rsCoreCacheGet_() {
  try {
    var rev = rsUserProps_().getProperty("rs_core_rev") || "";
    if (!rev) return null;
    var text = CacheService.getUserCache().get("rs_core_" + RS_CORE_CACHE_EPOCH + "_" + rev);
    return text ? { rev: rev, text: text } : { rev: rev, text: "" };
  } catch (err) {
    return null;
  }
}

// After a download: put the text under the rev on record. Only readable while
// rs_core_rev still names that rev.
function rsCoreCacheRefill_(rev, text) {
  if (!rev || !text || text.length > RS_CORE_CACHE_MAX_CHARS) return;
  try { CacheService.getUserCache().put("rs_core_" + RS_CORE_CACHE_EPOCH + "_" + rev, text, RS_CORE_CACHE_SECONDS); } catch (err) {}
}

function rsCoreRevClear_() {
  rsUserProps_().deleteProperty("rs_core_rev");
}

function rsCoreRevSet_(text) {
  if (!text || text.length > RS_CORE_CACHE_MAX_CHARS) return;
  var rev = Utilities.getUuid().replace(/-/g, "");
  try {
    CacheService.getUserCache().put("rs_core_" + RS_CORE_CACHE_EPOCH + "_" + rev, text, RS_CORE_CACHE_SECONDS);
  } catch (err) {
    return; // no cache copy: leave rs_core_rev unset, the next load downloads
  }
  rsUserProps_().setProperty("rs_core_rev", rev);
}

// The text rsSaveState_ would write for this state (without spilling or
// writing anything). Used at load so an unchanged core is never saved.
function rsCoreText_(state) {
  var core = {};
  Object.keys(state).forEach(function (key) {
    if (key === "links") return;
    core[key] = state[key];
  });
  core.schemaVersion = RS_STATE_SCHEMA;
  core.compat = RS_STATE_COMPAT;
  return JSON.stringify(core);
}

function rsDeleteDriveFile_(fileId) {
  if (!fileId) return;
  rsFetch_("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId), {
    method: "delete",
    token: rsPrimaryToken_(),
  });
}

// One Drive batch (up to 50 DELETEs). 200/204/404 count as gone; anything
// else is left for the caller to retry later. A failed batch never throws.
var RS_DRIVE_BATCH_SIZE = 50;
function rsDeleteDriveFileBatch_(ids) {
  ids = (ids || []).filter(Boolean);
  if (!ids.length) return [];
  var failed = function () { return ids.map(function () { return { ok: false }; }); };
  var boundary = "rsbatch" + Utilities.getUuid().replace(/-/g, "");
  var parts = ids.map(function (id, i) {
    return [
      "--" + boundary,
      "Content-Type: application/http",
      "Content-ID: <item" + i + ">",
      "",
      "DELETE /drive/v3/files/" + encodeURIComponent(id) + " HTTP/1.1",
      "",
    ].join("\r\n");
  });
  var payload = parts.join("\r\n") + "\r\n--" + boundary + "--";
  var response;
  try {
    response = rsFetch_("https://www.googleapis.com/batch/drive/v3", {
      method: "post",
      token: rsPrimaryToken_(),
      contentType: "multipart/mixed; boundary=" + boundary,
      payload: payload,
    });
  } catch (err) {
    return failed();
  }
  if (!response || response.status !== 200) return failed();
  var answers = rsParseBatchResponse_(response, ids.length);
  return ids.map(function (id, i) {
    var status = answers[i] && answers[i].status;
    return { ok: status === 200 || status === 204 || status === 404 || status === 410 };
  });
}

// 0.3.9: the state is split in two.
//  - rebelsync-state.json ("core"): job, tokens, settings-like fields. Small,
//    saved often.
//  - links: a compacted base file plus a change log of links changed since
//    the base. Loaded only when a step needs links; written only when a link
//    changed. The log is written BEFORE the core (which holds the sync tokens),
//    so a crash can leave links ahead of the job, never behind it.
// schemaVersion 2 makes 0.3.8 and older refuse this folder instead of reading
// it as "no links" (which would create duplicates). Version 3 (0.3.11) moves
// calendar links out of the core (calendar sync was removed in 0.3.22) and adds "compat": the oldest
// schema that can safely read and write the file. A build refuses a file
// whose compat is newer than its own schema, and keeps fields it does not
// know. rsDowngradeState_ writes a version-2 (or 1) file back for a rollback.
// 0.3.23: the 0.3.22 one-time drop of a retired "calendar" core key is gone
// (every core has been saved by 0.3.22 since); a leftover key is kept as an
// unknown field, like any other.
var RS_STATE_SCHEMA = 3;
var RS_STATE_COMPAT = 3;
var RS_FILE_ENC = 1;      // encoding version of the links files
var RS_FILE_COMPAT = 1;
var RS_LINK_LOG_MAX_BYTES = 1500000;
var RS_LINK_LOG_MAX_SHARE = 0.25;

function rsNow_() { return Date.now(); }

function rsLoadState_() {
  var t0 = rsNow_();
  var fileId = rsUserProps_().getProperty("rs_state_file_id") || "";
  if (!fileId) return rsAttachLinks_(rsDefaultState_());
  var parsed = null;
  var cached = rsCoreCacheGet_();
  var fromCache = false;
  if (cached && cached.text) {
    try { parsed = JSON.parse(cached.text); fromCache = true; } catch (errCache) { parsed = null; }
  }
  if (!parsed) {
    parsed = rsReadJsonFile_(fileId);
    // Cache miss: warm the cache from what Drive just returned. If a rev is
    // already on record, refill under it (crash-safe: that rev still means
    // "matches Drive"). If none is set (upgrade, or a crash cleared it, or
    // only no-change runs so far), mint a rev for this text the same way a
    // save does — put the cache entry first, then set rs_core_rev.
    if (parsed && RS_LAST_READ_TEXT) {
      if (cached && cached.rev) rsCoreCacheRefill_(cached.rev, RS_LAST_READ_TEXT);
      else rsCoreRevSet_(RS_LAST_READ_TEXT);
    }
  }
  if (!parsed) {
    rsCoreRevClear_();
    rsUserProps_().deleteProperty("rs_state_file_id");
    return rsAttachLinks_(rsDefaultState_());
  }
  rsCheckCompat_(parsed, RS_STATE_SCHEMA, [1, 2, 3]);
  parsed.job = parsed.job || rsEmptyJob_();
  parsed.baselined = parsed.baselined || {};
  parsed.syncTokens = parsed.syncTokens || {};
  var legacy = null;
  if (parsed.schemaVersion === 1) {
    legacy = parsed.links || {};
    delete parsed.links;
    delete parsed.linkStore;
  }
  var kb = fromCache ? 0 : rsLastReadKb_();
  var current = parsed.schemaVersion === RS_STATE_SCHEMA && parsed.compat === RS_STATE_COMPAT;
  rsAttachLinks_(parsed, legacy);
  // 0.3.13: remember what is on record, so a run that changes nothing saves
  // nothing. An older-schema file is still written once (the upgrade).
  if (current && !legacy) parsed.__rsLinks.lastCore = rsCoreText_(parsed);
  rsLog_("state-load", { kb: kb, cached: fromCache ? 1 : 0, ms: rsNow_() - t0, schema: parsed.schemaVersion || 1 });
  return parsed;
}

// A file is usable when its compat (or, for files without one, its version)
// is not newer than this build understands.
function rsCheckCompat_(file, mine, known) {
  var compat = file && file.compat != null ? Number(file.compat) : null;
  var version = file && file.schemaVersion != null ? Number(file.schemaVersion) : (file && file.enc != null ? Number(file.enc) : 1);
  if (compat != null ? compat > mine : known.indexOf(version) < 0) {
    throw new Error("This RebelSync folder was written by a newer version. Reload the page to get it. Nothing was changed.");
  }
}

var RS_LAST_READ_BYTES = 0;
function rsLastReadKb_() { return Math.round(RS_LAST_READ_BYTES / 1024); }

// Defines state.links as a lazy property. Enumerable, so JSON.stringify(state)
// (the account move) still carries the links.
function rsAttachLinks_(state, legacyLinks) {
  var holder = { loaded: false, value: null, orig: null, needsBase: false, log: null, lastCore: "" };
  if (legacyLinks) {
    holder.loaded = true;
    holder.value = legacyLinks;
    holder.orig = {};
    holder.needsBase = true;
  } else if (state.links && typeof state.links === "object") {
    // A plain state object (default state, an account move's copy, or one
    // built in code). A move's linkStore points at the old owner's files:
    // write a new base and never delete those.
    holder.loaded = true;
    holder.foreign = !!(state.linkStore && state.linkStore.baseId);
    holder.value = state.links;
    holder.orig = {};
    holder.needsBase = true;
  } else if (!(state.linkStore && state.linkStore.baseId)) {
    holder.loaded = true;
    holder.value = {};
    holder.orig = {};
    holder.needsBase = true;
  }
  delete state.links;
  Object.defineProperty(state, "__rsLinks", { value: holder, enumerable: false, configurable: true, writable: true });
  Object.defineProperty(state, "links", {
    enumerable: true,
    configurable: true,
    get: function () {
      if (!holder.loaded) rsLoadLinks_(state, holder);
      return holder.value;
    },
    set: function (value) {
      if (!holder.loaded) holder.orig = null; // replaced before load: diff against the stored copy at save
      holder.loaded = true;
      holder.value = value || {};
    },
  });
  return state;
}

function rsLinksLoaded_(state) {
  var holder = state && state.__rsLinks;
  return !holder || holder.loaded;
}

function rsLinkCount_(state) {
  if (!rsLinksLoaded_(state)) return Number((state.linkStore && state.linkStore.count) || 0);
  return Object.keys(state.links || {}).length;
}

function rsLoadLinks_(state, holder) {
  var t0 = rsNow_();
  var store = state.linkStore || {};
  var base = rsReadJsonFile_(store.baseId);
  var baseKb = rsLastReadKb_();
  if (!base || base.kind !== "rebelsync-links-base") throw new Error("RebelSync could not read its saved links. Nothing was changed.");
  var log = store.logId ? rsReadJsonFile_(store.logId) : null;
  var logKb = store.logId ? rsLastReadKb_() : 0;
  if (store.logId && (!log || log.kind !== "rebelsync-links-log")) throw new Error("RebelSync could not read its saved link changes. Nothing was changed.");
  rsCheckCompat_(base, RS_FILE_ENC, [1]);
  if (log) rsCheckCompat_(log, RS_FILE_ENC, [1]);
  if (log && log.baseId !== store.baseId) throw new Error("RebelSync's saved link changes do not match its links. Nothing was changed.");
  var encoded = base.links || {};
  var orig = {};
  var links = {};
  Object.keys(encoded).forEach(function (id) {
    links[id] = rsDecodeLink_(encoded[id]);
  });
  var entries = (log && log.links) || {};
  Object.keys(entries).forEach(function (id) {
    if (entries[id] === 0) delete links[id];
    else links[id] = rsDecodeLink_(entries[id]);
  });
  Object.keys(links).forEach(function (id) { orig[id] = JSON.stringify(links[id]); });
  holder.value = links;
  holder.orig = orig;
  holder.log = log ? log : rsLinkHeader_("rebelsync-links-log", { baseId: store.baseId, links: entries });
  holder.baseCount = Object.keys(encoded).length;
  holder.loaded = true;
  rsLog_("links-load", { baseKb: baseKb, logKb: logKb, links: Object.keys(links).length, logged: Object.keys(entries).length, ms: rsNow_() - t0 });
}

// The stored copy of the links, used when state.links was replaced before it
// was ever read (so there is no "orig" snapshot to diff against).
function rsEnsureOrig_(state, holder) {
  if (holder.orig) return;
  var replacement = holder.value;
  holder.loaded = false;
  rsLoadLinks_(state, holder);
  holder.value = replacement;
}

function rsSaveState_(state) {
  var t0 = rsNow_();
  if (!state.__rsLinks) rsAttachLinks_(state);
  if (typeof rsSpillPages_ === "function") rsSpillPages_(state);
  var holder = state.__rsLinks;
  var linkInfo = rsSaveLinks_(state, holder);
  var core = {};
  Object.keys(state).forEach(function (key) {
    if (key === "links") return;
    core[key] = state[key];
  });
  core.schemaVersion = RS_STATE_SCHEMA;
  core.compat = RS_STATE_COMPAT;
  var text = JSON.stringify(core);
  var fileId = rsUserProps_().getProperty("rs_state_file_id") || "";
  if (fileId && text === holder.lastCore && !linkInfo.wrote) return fileId;
  // 0.3.13: clear the cache marker first; set it again only after Drive has
  // the new text (see rsCoreCacheGet_).
  rsCoreRevClear_();
  if (!fileId) {
    fileId = rsDriveCreateJson_("rebelsync-state.json", core);
    rsUserProps_().setProperty("rs_state_file_id", fileId);
  } else rsDriveUpdateJson_(fileId, core);
  rsCoreRevSet_(text);
  holder.lastCore = text;
  state.schemaVersion = RS_STATE_SCHEMA;
  state.compat = RS_STATE_COMPAT;
  if (linkInfo.oldFiles) linkInfo.oldFiles.forEach(function (id) { try { rsDeleteDriveFile_(id); } catch (err) {} });
  rsLog_("state-save", { kb: Math.round(text.length / 1024), links: linkInfo.mode, changed: linkInfo.changed || 0, logKb: linkInfo.kb || 0, ms: rsNow_() - t0 });
  return fileId;
}

// Writes changed links (log) or a new base (compaction). Never touches the core.
function rsSaveLinks_(state, holder) {
  if (!holder.loaded) return { wrote: false, mode: "lazy" };
  var links = holder.value || {};
  if (holder.needsBase) return rsWriteLinkBase_(state, holder, links, "base");
  rsEnsureOrig_(state, holder);
  var orig = holder.orig || {};
  var changed = {};
  var cur = {};
  var n = 0;
  Object.keys(links).forEach(function (id) {
    var text = JSON.stringify(links[id]);
    cur[id] = text;
    if (orig[id] !== text) { changed[id] = links[id]; n++; }
  });
  Object.keys(orig).forEach(function (id) {
    if (!(id in cur)) { changed[id] = 0; n++; }
  });
  if (!n) return { wrote: false, mode: "same" };
  var log = holder.log || rsLinkHeader_("rebelsync-links-log", { baseId: state.linkStore.baseId, links: {} });
  var entries = {};
  Object.keys(log.links || {}).forEach(function (id) { entries[id] = log.links[id]; });
  Object.keys(changed).forEach(function (id) { entries[id] = changed[id] === 0 ? 0 : rsEncodeLink_(changed[id]); });
  var next = {};
  Object.keys(log).forEach(function (key) { next[key] = log[key]; }); // keeps unknown fields
  next.kind = "rebelsync-links-log";
  next.enc = RS_FILE_ENC;
  next.compat = RS_FILE_COMPAT;
  next.baseId = state.linkStore.baseId;
  next.links = entries;
  var text = JSON.stringify(next);
  var count = Object.keys(links).length;
  var logged = Object.keys(entries).length;
  if (text.length > RS_LINK_LOG_MAX_BYTES || logged > Math.max(200, RS_LINK_LOG_MAX_SHARE * count)) {
    holder.orig = cur;
    return rsWriteLinkBase_(state, holder, links, "compact");
  }
  if (state.linkStore.logId) rsDriveUpdateJson_(state.linkStore.logId, next);
  else state.linkStore.logId = rsDriveCreateJson_("rebelsync-links-log.json", next);
  state.linkStore.count = count;
  holder.log = next;
  holder.orig = cur;
  return { wrote: true, mode: "log", changed: n, kb: Math.round(text.length / 1024) };
}

function rsLinkHeader_(kind, fields) {
  var out = { kind: kind, enc: RS_FILE_ENC, compat: RS_FILE_COMPAT };
  Object.keys(fields).forEach(function (key) { out[key] = fields[key]; });
  return out;
}

function rsWriteLinkBase_(state, holder, links, mode) {
  var encoded = {};
  Object.keys(links).forEach(function (id) { encoded[id] = rsEncodeLink_(links[id]); });
  var baseId = rsDriveCreateJson_("rebelsync-links.json", rsLinkHeader_("rebelsync-links-base", { at: new Date().toISOString(), links: encoded }));
  var log = rsLinkHeader_("rebelsync-links-log", { baseId: baseId, links: {} });
  var logId = rsDriveCreateJson_("rebelsync-links-log.json", log);
  // Old files are deleted only after the core points at the new ones.
  var prior = state.linkStore || {};
  var oldFiles = [];
  if (prior.baseId && !holder.foreign) oldFiles.push(prior.baseId);
  if (prior.logId && !holder.foreign) oldFiles.push(prior.logId);
  state.linkStore = { baseId: baseId, logId: logId, count: Object.keys(links).length, at: new Date().toISOString() };
  var orig = {};
  Object.keys(links).forEach(function (id) { orig[id] = JSON.stringify(links[id]); });
  holder.orig = orig;
  holder.log = log;
  holder.needsBase = false;
  return { wrote: true, mode: mode, changed: Object.keys(links).length, oldFiles: oldFiles };
}

// Rollback helper. target 2 (default): a version-2 core that 0.3.9/0.3.10 can
// read (the links files stay). target 1: also the links inline, for 0.3.8.
// Not needed to go back to 0.3.21: it reads this build's core as is. Run only right before moving the deployment back.
function rsDowngradeState_(target) {
  target = target === 1 ? 1 : 2;
  var state = rsLoadState_();
  var links = state.links;
  var core = {};
  Object.keys(state).forEach(function (key) {
    if (key === "links" || key === "compat") return;
    if (key === "linkStore" && target === 1) return;
    core[key] = state[key];
  });
  if (target === 1) core.links = links;
  core.schemaVersion = target;
  var fileId = rsUserProps_().getProperty("rs_state_file_id") || "";
  rsCoreRevClear_(); // the cached copy no longer matches; older builds ignore the cache
  rsDriveUpdateJson_(fileId, core);
  rsLog_("state-downgraded", { links: Object.keys(links).length, target: target });
  return { ok: true, links: Object.keys(links).length, target: target };
}

// ---- Slim link encoding ---------------------------------------------------
// A member snapshot equal to the link substance is stored as a flag; empty
// substance fields and derivable label sigs are dropped. Every link is decoded
// again and compared; any mismatch stores that link unchanged.
function rsEncodeLink_(link) {
  var slim;
  try { slim = rsSlimLink_(link); } catch (err) { slim = null; }
  if (slim && rsCanonJson_(rsDecodeLink_(slim)) === rsCanonJson_(link)) return slim;
  return { raw: link };
}

function rsDecodeLink_(entry) {
  if (!entry || entry.raw) return entry ? rsClone_(entry.raw) : entry;
  var out = {};
  Object.keys(entry).forEach(function (key) {
    if (key === "s") out.substance = rsFatSubstance_(entry.s);
    else if (key === "m") {
      var members = {};
      Object.keys(entry.m).forEach(function (acc) {
        var m = entry.m[acc];
        var member = {};
        Object.keys(m).forEach(function (k) {
          if (k === "same") return;
          if (k === "snap") member.snapshot = rsFatSubstance_(m.snap);
          else member[k] = rsClone_(m[k]);
        });
        if (m.same) member.snapshot = out.substance ? rsClone_(out.substance) : rsFatSubstance_(entry.s);
        members[acc] = member;
      });
      out.members = members;
    } else out[key] = rsClone_(entry[key]);
  });
  return out;
}

function rsSlimLink_(link) {
  var out = {};
  var substanceJson = link.substance ? rsCanonJson_(link.substance) : "";
  Object.keys(link).forEach(function (key) {
    if (key === "substance") out.s = rsThinSubstance_(link.substance);
    else if (key === "members") {
      var m = {};
      Object.keys(link.members || {}).forEach(function (acc) {
        var member = link.members[acc] || {};
        var slim = {};
        Object.keys(member).forEach(function (k) {
          if (k === "snapshot") {
            if (member.snapshot && substanceJson && rsCanonJson_(member.snapshot) === substanceJson) slim.same = 1;
            else slim.snap = rsThinSubstance_(member.snapshot);
          } else slim[k] = member[k];
        });
        m[acc] = slim;
      });
      out.m = m;
    } else out[key] = link[key];
  });
  return out;
}

function rsThinSubstance_(sub) {
  if (!sub || typeof sub !== "object") return { _null: sub === null ? 1 : 0, _v: sub };
  var empty = rsEmptySubstance();
  var out = {};
  Object.keys(sub).forEach(function (key) {
    var value = sub[key];
    if (key in empty && rsCanonJson_(value) === rsCanonJson_(empty[key])) return;
    if (Array.isArray(value)) {
      out[key] = value.map(function (item) {
        if (!item || typeof item !== "object" || Array.isArray(item)) return item;
        var it = {};
        Object.keys(item).forEach(function (k) { it[k] = item[k]; });
        if ("sig" in it && "type" in it && "formattedType" in it && it.sig === rsLabelSig_(it.type, it.formattedType)) delete it.sig;
        if (it.type === "") delete it.type;
        if (it.formattedType === "") delete it.formattedType;
        if (!("sig" in it) && !("type" in item && "formattedType" in item)) it._nosig = 1;
        return it;
      });
    } else out[key] = value;
  });
  var missing = Object.keys(empty).filter(function (key) { return !(key in sub); });
  if (missing.length) out._missing = missing;
  return out;
}

function rsFatSubstance_(thin) {
  if (!thin) return thin;
  if ("_v" in thin && "_null" in thin) return thin._null ? null : thin._v;
  var out = rsEmptySubstance();
  (thin._missing || []).forEach(function (key) { delete out[key]; });
  Object.keys(thin).forEach(function (key) {
    if (key === "_missing") return;
    var value = thin[key];
    if (Array.isArray(value)) {
      out[key] = value.map(function (item) {
        if (!item || typeof item !== "object" || Array.isArray(item)) return item;
        var it = {};
        Object.keys(item).forEach(function (k) { if (k !== "_nosig") it[k] = item[k]; });
        if (item._nosig) return it;
        if (!("type" in it)) it.type = "";
        if (!("formattedType" in it)) it.formattedType = "";
        if (!("sig" in it)) it.sig = rsLabelSig_(it.type, it.formattedType);
        return it;
      });
    } else out[key] = rsClone_(value);
  });
  return out;
}

function rsCanonJson_(value) {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(rsCanonJson_).join(",") + "]";
  return "{" + Object.keys(value).filter(function (k) { return value[k] !== undefined; }).sort().map(function (k) { return JSON.stringify(k) + ":" + rsCanonJson_(value[k]); }).join(",") + "}";
}

function rsEnsureSheet_(verify) {
  var existing = rsSheetId_();
  if (existing && !verify && !RS_VERIFY_STORE) return existing;
  var token = rsPrimaryToken_();
  if (existing) {
    var found = rsFetch_("https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(existing) + "?fields=spreadsheetId", { token: token });
    if (found.status === 200) return existing;
  }
  var folderId = rsEnsureFolder_(!!verify);
  var created = rsFetch_("https://www.googleapis.com/drive/v3/files", {
    method: "post",
    token: token,
    contentType: "application/json",
    payload: JSON.stringify({
      name: RS_SHEET_NAME,
      mimeType: "application/vnd.google-apps.spreadsheet",
      parents: [folderId],
    }),
  });
  if (created.status !== 200 || !created.body || !created.body.id) throw new Error("RebelSync could not create the history spreadsheet.");
  var sheetId = created.body.id;
  rsUserProps_().setProperty("rs_sheet_id", sheetId);
  rsFetch_("https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(sheetId) + ":batchUpdate", {
    method: "post",
    token: token,
    contentType: "application/json",
    payload: JSON.stringify({
      requests: [
        { updateSheetProperties: { properties: { sheetId: 0, title: "History" }, fields: "title" } },
        { addSheet: { properties: { title: "Deleted" } } },
        { addSheet: { properties: { title: "Runs" } } },
      ],
    }),
  });
  rsPutValues_(sheetId, "History!A1:J1", [[
    "At", "Run", "Account", "Op", "Link", "Resource", "Name", "Email", "Fields", "Note",
  ]]);
  rsPutValues_(sheetId, "Deleted!A1:J1", [[
    "Entry", "DeletedAt", "Account", "Link", "Resource", "Name", "Email", "PersonJson", "RestoreBefore", "RestoredAt",
  ]]);
  rsPutValues_(sheetId, "Runs!A1:J1", [[
    "Run", "Started", "Ended", "Mode", "Status", "Created", "Filled", "Updated", "Trashed", "Note",
  ]]);
  return sheetId;
}

function rsPutValues_(sheetId, range, values) {
  var encoded = encodeURIComponent(range);
  var response = rsFetch_(
    "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(sheetId) + "/values/" + encoded + "?valueInputOption=RAW",
    {
      method: "put",
      token: rsPrimaryToken_(),
      contentType: "application/json",
      payload: JSON.stringify({ values: values }),
    },
  );
  if (response.status !== 200) throw new Error("RebelSync could not write the history spreadsheet.");
}

function rsAppendSheet_(title, rows) {
  if (!rows || !rows.length) return;
  var safe = rows.map(function (row) {
    return row.map(rsSheetCell_);
  });
  var response = rsAppendSheetOnce_(rsEnsureSheet_(), title, safe);
  if (response.status === 404) response = rsAppendSheetOnce_(rsEnsureSheet_(true), title, safe);
  if (response.status !== 200) throw new Error("RebelSync could not append to the history spreadsheet.");
  return response.body || {};
}

// 0.3.22: several tabs in one request. groups is [{ title, rows }] in the
// order they would have been appended one by one. They go out as one
// spreadsheets.batchUpdate with an appendCells request per tab (Google
// applies all of them or none). The tabs' numeric IDs come from one metadata
// read, kept in the user cache (never in saved data). When the IDs cannot be
// read, a tab is missing, or Google refuses the request outright (400, 404),
// each tab is appended on its own as before. Any other failure throws, like
// rsAppendSheet_, without sending the rows a second time.
var RS_SHEET_TABS_KEY = "rs_sheet_tabs";
var RS_SHEET_TABS_SECONDS = 21600;

function rsSheetTabIds_(sheetId) {
  try {
    var hit = JSON.parse(CacheService.getUserCache().get(RS_SHEET_TABS_KEY) || "null");
    if (hit && hit.id === sheetId && hit.tabs) return hit.tabs;
  } catch (errCache) {}
  var response = rsFetch_(
    "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(sheetId) + "?fields=" + encodeURIComponent("sheets.properties(sheetId,title)"),
    { token: rsPrimaryToken_() },
  );
  if (response.status !== 200 || !response.body || !Array.isArray(response.body.sheets)) return null;
  var tabs = {};
  response.body.sheets.forEach(function (sheet) {
    var props = (sheet && sheet.properties) || {};
    if (props.title != null && typeof props.sheetId === "number") tabs[String(props.title)] = props.sheetId;
  });
  try { CacheService.getUserCache().put(RS_SHEET_TABS_KEY, JSON.stringify({ id: sheetId, tabs: tabs }), RS_SHEET_TABS_SECONDS); } catch (errPut) {}
  return tabs;
}

function rsAppendSheets_(groups) {
  var list = (groups || []).filter(function (group) { return group && group.rows && group.rows.length; });
  if (!list.length) return;
  if (list.length > 1) {
    var sheetId = rsEnsureSheet_();
    var tabs = rsSheetTabIds_(sheetId);
    var known = !!tabs && list.every(function (group) { return typeof tabs[group.title] === "number"; });
    if (known) {
      var requests = list.map(function (group) {
        return {
          appendCells: {
            sheetId: tabs[group.title],
            fields: "userEnteredValue",
            rows: group.rows.map(function (row) {
              return { values: row.map(function (value) { return { userEnteredValue: { stringValue: rsSheetCell_(value) } }; }) };
            }),
          },
        };
      });
      var response = rsFetch_("https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(sheetId) + ":batchUpdate", {
        method: "post",
        token: rsPrimaryToken_(),
        contentType: "application/json",
        payload: JSON.stringify({ requests: requests }),
      });
      if (response.status === 200) return;
      try { CacheService.getUserCache().remove(RS_SHEET_TABS_KEY); } catch (errDrop) {}
      if (response.status !== 400 && response.status !== 404) throw new Error("RebelSync could not append to the history spreadsheet.");
    }
  }
  list.forEach(function (group) { rsAppendSheet_(group.title, group.rows); });
}

function rsAppendSheetOnce_(sheetId, title, safe) {
  return rsFetch_(
    "https://sheets.googleapis.com/v4/spreadsheets/" +
      encodeURIComponent(sheetId) +
      "/values/" +
      encodeURIComponent(title + "!A1") +
      ":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",
    {
      method: "post",
      token: rsPrimaryToken_(),
      contentType: "application/json",
      payload: JSON.stringify({ values: safe }),
    },
  );
}

function rsReadSheet_(title) {
  var sheetId = rsSheetId_();
  if (!sheetId) return [];
  var response = rsFetch_(
    "https://sheets.googleapis.com/v4/spreadsheets/" +
      encodeURIComponent(sheetId) +
      "/values/" +
      encodeURIComponent(title + "!A1:J5000"),
    { token: rsPrimaryToken_() },
  );
  if (response.status !== 200 || !response.body) return [];
  return response.body.values || [];
}

function rsProgressGet_() {
  var raw = rsUserProps_().getProperty("rs_progress") || "";
  if (!raw) return { status: "idle", phase: "idle", done: 0, total: 0, message: "" };
  try {
    return JSON.parse(raw);
  } catch (err) {
    return { status: "idle", phase: "idle", done: 0, total: 0, message: "" };
  }
}

function rsProgressSet_(progress) {
  var next = {
    status: progress.status || "idle",
    phase: progress.phase || "",
    done: progress.done || 0,
    total: progress.total || 0,
    message: String(progress.message || "").slice(0, 180),
    updatedAt: new Date().toISOString(),
  };
  // 0.3.11: the job phase, so apiProgress needs no state.
  if (progress.jobPhase !== undefined) next.jobPhase = progress.jobPhase || "idle";
  // 0.3.22: no write when only the time would change, unless the stored time
  // is over RS_PROGRESS_REFRESH_MS old: rsRunIsActive_ reads updatedAt to tell
  // a slow running sync from one that stopped.
  var prevText = rsUserProps_().getProperty("rs_progress") || "";
  if (prevText) {
    try {
      var prev = JSON.parse(prevText);
      var age = Date.now() - (Date.parse(prev.updatedAt || "") || 0);
      var same = JSON.stringify(Object.assign({}, next, { updatedAt: "" })) === JSON.stringify(Object.assign({}, prev, { updatedAt: "" }));
      if (same && age >= 0 && age < RS_PROGRESS_REFRESH_MS) return prev;
    } catch (err) {}
  }
  rsUserProps_().setProperty("rs_progress", JSON.stringify(next));
  return next;
}
var RS_PROGRESS_REFRESH_MS = 60 * 1000;

function rsStorePersonPayload_(payload) {
  var text = JSON.stringify(payload);
  if (text.length <= 45000) return text;
  var fileId = rsDriveCreateJson_("deleted-" + Utilities.getUuid() + ".json", payload);
  return "drive:" + fileId;
}

function rsReadPersonPayload_(stored) {
  var text = String(stored || "");
  if (text.indexOf("drive:") === 0) return rsReadJsonFile_(text.slice(6));
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

function rsDeleteFolderTree_() {
  var folderId = rsFolderId_();
  if (!folderId) return;
  var token = rsPrimaryToken_();
  var pageToken = "";
  var guard = 0;
  while (guard < 20) {
    guard++;
    var url = "https://www.googleapis.com/drive/v3/files?q=" + encodeURIComponent("'" + folderId + "' in parents and trashed=false") + "&fields=nextPageToken,files(id)&pageSize=100";
    if (pageToken) url += "&pageToken=" + encodeURIComponent(pageToken);
    var listed = rsFetch_(url, { token: token });
    if (listed.status !== 200 || !listed.body) break;
    (listed.body.files || []).forEach(function (file) {
      rsDeleteDriveFile_(file.id);
    });
    pageToken = listed.body.nextPageToken || "";
    if (!pageToken) break;
  }
  rsDeleteDriveFile_(folderId);
}
