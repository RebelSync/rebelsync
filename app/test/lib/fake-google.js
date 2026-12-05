// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.
// RebelSync test harness: a small in-memory Google (People, Drive, Sheets) behind
// UrlFetchApp, plus Apps Script service stubs. Loads any src/ tree, so two
// builds can run the same scenario. Deterministic ids.
const fs = require("fs");
const vm = require("vm");
const crypto = require("crypto");

const FILES = (process.env.RS_FILES?JSON.parse(process.env.RS_FILES):null) || ["Config.js", "Usage.js", "Normalize.js", "Match.js", "Merge.js", "Plan.js", "Store.js", "Http.js", "PeopleApi.js", "Auth.js", "Engine.js", "Audit.js", "Mains.js", "Move.js", "Web.js", "Calendar.js", "CalendarPlan.js"]; // 0.3.22: the calendar files load only from an older src (comparison and rollback tests)
const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));

function response(status, body, extra) {
  const text = body == null ? "" : typeof body === "string" ? body : JSON.stringify(body);
  return { getResponseCode: () => status, getContentText: () => text, getHeaders: () => ({}), _len: text.length, _extra: extra };
}

function makeGoogle(opts) {
  const g = { seq: 0, accounts: {}, drive: {}, sheets: {}, sheetTabs: {}, nextId: 0, requests: [], crash: null, dead: false, expired: {}, dropCreateDelete: process.env.RS_DROP_CREATE_DELETE === "1" };
  g.account = function (id) {
    if (!g.accounts[id]) g.accounts[id] = { people: {}, groups: { "contactGroups/myContacts": { resourceName: "contactGroups/myContacts", name: "myContacts", groupType: "SYSTEM" } }, nextRn: 1 };
    return g.accounts[id];
  };
  function tokenAccount(params) {
    const auth = (params.headers && params.headers.Authorization) || "";
    const tok = auth.replace(/^Bearer /, "");
    return tok === "tok-primary" ? "primary" : tok.replace(/^tok-/, "");
  }
  function stamp(acc, p) {
    g.seq++;
    p._seq = g.seq;
    const etag = "%E" + g.seq;
    p.etag = etag;
    const src = p.metadata.sources.find((s) => s.type === "CONTACT");
    src.etag = etag;
    src.updateTime = new Date(Date.UTC(2026, 10, 9, 0, 0, 0) + g.seq * 1000).toISOString();
  }
  g.addPerson = function (acc, person) {
    const a = g.account(acc);
    const p = clone(person);
    if (!p.resourceName) p.resourceName = "people/" + acc + "_" + a.nextRn++;
    const id = p.resourceName.split("/")[1];
    p.metadata = p.metadata || {};
    p.metadata.sources = (p.metadata.sources || []).filter((s) => s.type === "CONTACT");
    if (!p.metadata.sources.length) p.metadata.sources.push({ type: "CONTACT", id: id });
    if (!p.memberships) p.memberships = [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/myContacts", contactGroupId: "myContacts" } }];
    (p.memberships || []).forEach((m) => {
      const rn = m.contactGroupMembership && m.contactGroupMembership.contactGroupResourceName;
      if (rn && !a.groups[rn]) a.groups[rn] = { resourceName: rn, name: "Label " + rn.split("/")[1], groupType: "USER_CONTACT_GROUP" };
    });
    stamp(acc, p);
    p._bornSeq = p._seq;
    a.people[p.resourceName] = p;
    return p;
  };
  g.editPerson = function (acc, rn, fn) {
    const p = g.account(acc).people[rn];
    fn(p);
    stamp(acc, p);
    return p;
  };
  g.deletePerson = function (acc, rn) {
    const p = g.account(acc).people[rn];
    p._deleted = true;
    stamp(acc, p);
  };
  g.live = function (acc) {
    return Object.values(g.account(acc).people).filter((p) => !p._deleted);
  };
  function view(p, fields) {
    if (p._deleted) {
      const sources = clone(p.metadata.sources);
      // Live Google (2026-11-09): a deleted contact's source updateTime is 1970-01-01.
      if (g.epochDeletes) sources.forEach((s) => { s.updateTime = "1970-01-01T00:00:00Z"; });
      return { resourceName: p.resourceName, etag: p.etag, metadata: { deleted: true, sources } };
    }
    const out = {};
    Object.keys(p).forEach((k) => { if (k.charAt(0) !== "_") out[k] = clone(p[k]); });
    if (fields === "metadata") return { resourceName: p.resourceName, etag: p.etag, metadata: out.metadata };
    return out;
  }
  function q(url) {
    const out = {};
    (url.split("?")[1] || "").split("&").forEach((kv) => {
      if (!kv) return;
      const [k, v] = kv.split("=");
      const key = decodeURIComponent(k);
      const val = decodeURIComponent(v || "");
      if (out[key] === undefined) out[key] = val;
      else out[key] = [].concat(out[key], val);
    });
    return out;
  }
  function people(acc, method, url, body) {
    const a = g.account(acc);
    const path = url.split("?")[0].replace("https://people.googleapis.com/v1/", "");
    const query = q(url);
    if (path === "people/me/connections") {
      const size = Number(query.pageSize || 1000);
      const offset = Number(query.pageToken || 0);
      let list;
      if (query.syncToken) {
        const parts = query.syncToken.split("|");
        if (parts[1] !== acc || g.expired[acc]) return response(400, { error: { code: 400, status: "FAILED_PRECONDITION", message: "Sync token is expired. Clear local cache and retry call without the sync token.", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "EXPIRED_SYNC_TOKEN" }] } });
        const since = Number(parts[2]);
        // g.dropCreateDelete: live Google (2026-11-09) leaves out a contact
        // created and deleted after the token (no tombstone).
        list = Object.values(a.people).filter((p) => p._seq > since && !(g.dropCreateDelete && p._deleted && p._bornSeq > since));
      } else {
        list = Object.values(a.people).filter((p) => !p._deleted);
      }
      list.sort((x, y) => (x.resourceName < y.resourceName ? -1 : 1));
      const page = list.slice(offset, offset + size).map((p) => view(p, query.personFields));
      const out = { connections: page, totalItems: list.length };
      if (offset + size < list.length) out.nextPageToken = String(offset + size);
      else if (query.requestSyncToken === "true") out.nextSyncToken = "st|" + acc + "|" + g.seq;
      return response(200, out);
    }
    if (path === "people:batchGet") {
      const names = [].concat(query.resourceNames || []);
      return response(200, { responses: names.map((rn) => (a.people[rn] && !a.people[rn]._deleted ? { requestedResourceName: rn, httpStatusCode: 200, person: view(a.people[rn]) } : { requestedResourceName: rn, httpStatusCode: 404, status: { code: 404 } })) });
    }
    // g.maxContactBytes: Google's per-contact size limit (live: 429 DATA_TOO_LARGE).
    const tooLarge = () => response(429, { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted (e.g. check quota).", details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ subject: "DATA_TOO_LARGE", description: "FBS data size too large to write." }] }] } });
    if (g.maxContactBytes && path === "people:batchCreateContacts" && body.contacts.some((c) => Buffer.byteLength(JSON.stringify(c.contactPerson)) > g.maxContactBytes)) return tooLarge();
    if (g.maxContactBytes && path === "people:batchUpdateContacts" && Object.values(body.contacts).some((c) => Buffer.byteLength(JSON.stringify(c)) > g.maxContactBytes)) return tooLarge();
    // g.maxContacts = { account: n }: Google's per-account contact limit (25,000 live). Reply
    // shape reported for the limit: 429 QuotaFailure "FBS quota limit exceeded."
    if (g.maxContacts && g.maxContacts[acc] && path === "people:batchCreateContacts" && g.live(acc).length + body.contacts.length > g.maxContacts[acc]) {
      return response(429, { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted (e.g. check quota).", details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ subject: "QUOTA_EXCEEDED", description: "FBS quota limit exceeded." }] }] } });
    }
    if (path === "people:batchCreateContacts") {
      const created = body.contacts.map((c) => {
        const p = g.addPerson(acc, Object.assign({}, c.contactPerson, { resourceName: "" }));
        g.log.push({ acc, kind: "create", rn: p.resourceName });
        return { httpStatusCode: 200, person: view(p) };
      });
      return response(200, { createdPeople: created });
    }
    if (path === "people:batchUpdateContacts") {
      const mask = String(body.updateMask || "").split(",").filter(Boolean);
      const names = Object.keys(body.contacts);
      for (const rn of names) {
        const p = a.people[rn];
        const sent = body.contacts[rn];
        const srcEtag = (((sent.metadata || {}).sources || [])[0] || {}).etag;
        if (!p || p._deleted) return response(400, { error: { code: 400, status: "INVALID_ARGUMENT", message: "not found" } });
        if ((sent.etag && sent.etag !== p.etag) || (srcEtag && srcEtag !== p.etag)) return response(400, { error: { code: 400, status: "FAILED_PRECONDITION", message: "etag mismatch" } });
      }
      const result = {};
      names.forEach((rn) => {
        const p = a.people[rn];
        const sent = body.contacts[rn];
        g.log.push({ acc, kind: "update", rn, mask: mask.slice() });
        mask.forEach((f) => {
          const rows = (sent[f] || []).map((row) => {
            const copy = clone(row);
            const m = copy.metadata || {};
            copy.metadata = { source: { type: "CONTACT", id: rn.split("/")[1] } };
            if (m.primary || m.sourcePrimary) { copy.metadata.primary = true; copy.metadata.sourcePrimary = true; }
            return copy;
          });
          if (rows.length) p[f] = rows; else delete p[f];
        });
        stamp(acc, p);
        result[rn] = { httpStatusCode: 200, person: view(p) };
      });
      return response(200, { updateResult: result });
    }
    if (path === "people:batchDeleteContacts") {
      body.resourceNames.forEach((rn) => { if (a.people[rn]) { g.deletePerson(acc, rn); g.log.push({ acc, kind: "trash", rn }); } });
      return response(200, {});
    }
    if (path === "contactGroups" && method === "get") return response(200, { contactGroups: Object.values(a.groups).map(clone) });
    if (path === "contactGroups" && method === "post") {
      const rn = "contactGroups/g" + ++g.nextId;
      a.groups[rn] = { resourceName: rn, name: body.contactGroup.name, groupType: "USER_CONTACT_GROUP" };
      return response(200, clone(a.groups[rn]));
    }
    const mm = path.match(/^(contactGroups\/[^/]+)\/members:modify$/);
    if (mm) {
      const group = mm[1];
      const missing = [];
      (body.resourceNamesToAdd || []).forEach((rn) => {
        const p = a.people[rn];
        if (!p || p._deleted) { missing.push(rn); return; }
        p.memberships = (p.memberships || []).filter((m) => m.contactGroupMembership.contactGroupResourceName !== group);
        p.memberships.push({ contactGroupMembership: { contactGroupResourceName: group, contactGroupId: group.split("/")[1] } });
        stamp(acc, p);
      });
      (body.resourceNamesToRemove || []).forEach((rn) => {
        const p = a.people[rn];
        if (!p || p._deleted) return;
        p.memberships = (p.memberships || []).filter((m) => m.contactGroupMembership.contactGroupResourceName !== group);
        stamp(acc, p);
      });
      return response(200, missing.length ? { notFoundResourceNames: missing } : {});
    }
    return response(404, { error: { code: 404, message: "fake: no route " + method + " " + path } });
  }
  function drive(method, url, params) {
    const path = url.split("?")[0];
    const query = q(url);
    if (path === "https://www.googleapis.com/upload/drive/v3/files" && method === "post") {
      const ct = params.contentType || "";
      const boundary = ct.split("boundary=")[1];
      const parts = String(params.payload).split("--" + boundary);
      const meta = JSON.parse(parts[1].split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, ""));
      const content = parts[2].split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, "");
      const id = "f" + ++g.nextId;
      g.drive[id] = { name: meta.name, content: content, createdTime: new Date().toISOString() };
      return response(200, { id: id });
    }
    let m = path.match(/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\/([^/]+)$/);
    if (m && method === "patch") {
      const id = decodeURIComponent(m[1]);
      if (!g.drive[id]) return response(404, { error: { code: 404 } });
      g.drive[id].content = String(params.payload);
      return response(200, { id: id });
    }
    if (path === "https://www.googleapis.com/drive/v3/files" && method === "post") {
      const meta = JSON.parse(params.payload);
      const id = "f" + ++g.nextId;
      g.drive[id] = { name: meta.name, content: "", mimeType: meta.mimeType, createdTime: new Date().toISOString() };
      if (meta.mimeType === "application/vnd.google-apps.spreadsheet") g.sheets[id] = {};
      return response(200, { id: id });
    }
    if (path === "https://www.googleapis.com/drive/v3/files" && method === "get") {
      g.listed = (g.listed || 0) + 1;
      const files = Object.keys(g.drive).filter((id) => !g.drive[id].mimeType).map((id) => ({ id, name: g.drive[id].name, createdTime: g.drive[id].createdTime }));
      return response(200, { files });
    }
    m = path.match(/^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (method === "delete") {
        const forced = g.driveFail && g.driveFail(id);
        if (forced && forced !== 200 && forced !== 204 && forced !== 404) return response(forced, { error: { code: forced } });
        delete g.drive[id];
        return response(forced || 204, forced ? { error: { code: forced } } : "");
      }
      if (!g.drive[id]) return response(404, { error: { code: 404 } });
      if (query.alt === "media") return response(200, g.drive[id].content);
      return response(200, { id: id, trashed: false });
    }
    return response(404, { error: { code: 404, message: "fake drive: no route " + method + " " + path } });
  }
  function sheets(method, url, params) {
    const path = url.split("?")[0].replace("https://sheets.googleapis.com/v4/spreadsheets/", "");
    const [id, rest] = [decodeURIComponent(path.split("/")[0].split(":")[0]), path.slice(path.indexOf("/") + 1)];
    const book = g.sheets[id] || (g.sheets[id] = {});
    // 0.3.22: tab IDs, metadata read and batchUpdate (rename, addSheet, appendCells).
    const tabs = g.sheetTabs[id] || (g.sheetTabs[id] = { next: 1, ids: { 0: "Sheet1" } });
    if (path.indexOf("/") < 0 && /:batchUpdate$/.test(path)) {
      const reqs = (JSON.parse(params.payload || "{}").requests) || [];
      // All or nothing, as Google does.
      for (const r of reqs) {
        if (r.appendCells && !(r.appendCells.sheetId in tabs.ids)) return response(400, { error: { code: 400, message: "No grid with id: " + r.appendCells.sheetId } });
      }
      if (g.sheetsBatchFail) return response(g.sheetsBatchFail, { error: { code: g.sheetsBatchFail } });
      for (const r of reqs) {
        if (r.updateSheetProperties) tabs.ids[r.updateSheetProperties.properties.sheetId] = r.updateSheetProperties.properties.title;
        if (r.addSheet) tabs.ids[tabs.next++] = r.addSheet.properties.title;
        if (r.appendCells) {
          const title = tabs.ids[r.appendCells.sheetId];
          book[title] = book[title] || [];
          r.appendCells.rows.forEach((row) => book[title].push(row.values.map((v) => v.userEnteredValue.stringValue)));
          g.appendCells = (g.appendCells || 0) + 1;
        }
      }
      return response(200, { spreadsheetId: id, replies: [] });
    }
    if (path.indexOf("/") < 0 && /fields=sheets/.test(decodeURIComponent(url))) {
      return response(200, { sheets: Object.keys(tabs.ids).map((sid) => ({ properties: { sheetId: Number(sid), title: tabs.ids[sid] } })) });
    }
    if (path.indexOf("/") < 0) return response(200, { spreadsheetId: id });
    const range = decodeURIComponent(rest.replace(/^values\//, "").replace(/:append$/, ""));
    const title = range.split("!")[0];
    book[title] = book[title] || [];
    if (/:append$/.test(rest)) {
      const rows = JSON.parse(params.payload).values;
      const start = book[title].length + 1;
      book[title].push(...rows);
      return response(200, { updates: { updatedRange: title + "!A" + start + ":J" + (start + rows.length - 1) } });
    }
    if (method === "put") return response(200, {});
    return response(200, { values: book[title] });
  }
  // ---- Calendar (0.3.13 harness): primary calendar per account ----
  g.cal = {};
  g.calAccount = function (acc) {
    if (!g.cal[acc]) g.cal[acc] = { events: {}, n: 0 };
    return g.cal[acc];
  };
  function calStamp(ev) { g.seq++; ev._seq = g.seq; ev.etag = '"c' + g.seq + '"'; ev.updated = new Date(Date.UTC(2026, 10, 9) + g.seq * 1000).toISOString(); }
  function calView(ev) { const o = {}; Object.keys(ev).forEach((k) => { if (k.charAt(0) !== "_") o[k] = clone(ev[k]); }); return o; }
  g.addEvent = function (acc, ev) {
    const a = g.calAccount(acc);
    const e = clone(ev);
    if (!e.id) e.id = "ev" + acc.replace(/[^a-z0-9]/gi, "").toLowerCase() + ++a.n;
    if (!e.iCalUID) e.iCalUID = e.id + "@ical";
    e.status = e.status || "confirmed";
    calStamp(e);
    a.events[e.id] = e;
    return e;
  };
  g.editEvent = function (acc, id, fn) { const e = g.calAccount(acc).events[id]; fn(e); calStamp(e); return e; };
  g.cancelEvent = function (acc, id) { const e = g.calAccount(acc).events[id]; e.status = "cancelled"; calStamp(e); };
  g.liveEvents = function (acc) { return Object.values(g.calAccount(acc).events).filter((e) => e.status !== "cancelled"); };
  g.calWrites = [];
  function calendar(acc, method, url, body, headers) {
    const a = g.calAccount(acc);
    const path = url.split("?")[0].replace(/^https:\/\/www\.googleapis\.com/, "");
    const query = q(url);
    if (path === "/calendar/v3/calendars/primary/events" && method === "get") {
      const size = Number(query.maxResults || 250);
      const offset = Number(query.pageToken || 0);
      let list;
      if (query.syncToken) {
        const parts = query.syncToken.split("|");
        if (parts[1] !== acc || g.calExpired) return response(410, { error: { code: 410, message: "Sync token is no longer valid" } });
        list = Object.values(a.events).filter((e) => e._seq > Number(parts[2]));
      } else list = Object.values(a.events).filter((e) => e.status !== "cancelled");
      list.sort((x, y) => (x.id < y.id ? -1 : 1));
      const out = { items: list.slice(offset, offset + size).map(calView) };
      if (offset + size < list.length) out.nextPageToken = String(offset + size);
      else out.nextSyncToken = "cst|" + acc + "|" + g.seq;
      if (query.fields && !/items/.test(query.fields)) delete out.items;
      return response(200, out);
    }
    // g.strictRrule: refuse a rule with both COUNT and UNTIL (RFC 5545).
    const badRule = (b) => g.strictRrule && (b && b.recurrence || []).some((r) => /COUNT=/i.test(r) && /UNTIL=/i.test(r));
    if (badRule(body) && (method === "post" || method === "patch")) return response(400, { error: { code: 400, message: "Invalid recurrence rule." } });
    if (path === "/calendar/v3/calendars/primary/events" && method === "post") {
      if (body.id && a.events[body.id]) return response(409, { error: { code: 409, message: "The requested identifier already exists." } });
      const e = g.addEvent(acc, Object.assign({}, body));
      g.calWrites.push({ acc, kind: "insert", id: e.id });
      return response(200, calView(e));
    }
    const m = path.match(/^\/calendar\/v3\/calendars\/primary\/events\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const e = a.events[id];
      if (method === "delete") {
        if (!e) return response(404, { error: { code: 404 } });
        if (e.status === "cancelled") return response(410, { error: { code: 410 } });
        g.cancelEvent(acc, id); g.calWrites.push({ acc, kind: "delete", id });
        return response(204, "");
      }
      if (method === "patch") {
        if (!e || e.status === "cancelled") return response(404, { error: { code: 404 } });
        const ifMatch = headers && (headers["If-Match"] || headers["if-match"]);
        if (ifMatch && ifMatch !== e.etag) return response(412, { error: { code: 412, message: "Precondition Failed" } });
        Object.keys(body).forEach((k) => { e[k] = clone(body[k]); });
        calStamp(e); g.calWrites.push({ acc, kind: "patch", id });
        return response(200, calView(e));
      }
      if (method === "get") return e ? response(200, calView(e)) : response(404, { error: { code: 404 } });
    }
    return response(404, { error: { code: 404, message: "fake calendar: no route " + method + " " + path } });
  }
  g.calFail = null; // optional (req) => status, to inject per-item failures in batches
  function calendarBatch(acc, params) {
    const ct = params.contentType || "";
    const boundary = ct.split("boundary=")[1];
    const parts = String(params.payload).split("--" + boundary).filter((p) => p && !/^--/.test(p) && /HTTP\/1\.1/.test(p));
    if (parts.length > 50) return response(400, { error: { code: 400, message: "too many requests in batch" } });
    const outB = "batch_resp_" + (++g.nextId);
    const chunks = parts.map((part, i) => {
      const cid = (part.match(/Content-ID:\s*<([^>]+)>/i) || [])[1] || "item" + i;
      const httpStart = part.search(/(GET|POST|PATCH|PUT|DELETE) \//);
      const http = part.slice(httpStart);
      const split = http.search(/\r\n\r\n/);
      const head = split >= 0 ? http.slice(0, split) : http;
      const bodyText = split >= 0 ? http.slice(split + 4).replace(/\r\n$/, "") : "";
      const lines = head.split("\r\n");
      const [verb, target] = lines[0].split(" ");
      const headers = {};
      lines.slice(1).forEach((l) => { const c = l.indexOf(":"); if (c > 0) headers[l.slice(0, c).trim()] = l.slice(c + 1).trim(); });
      const body = bodyText.trim() ? JSON.parse(bodyText) : null;
      let res;
      const forced = g.calFail && g.calFail({ verb, target, body, headers });
      if (forced) res = response(forced, { error: { code: forced, message: "forced" } });
      else res = calendar(acc, verb.toLowerCase(), "https://www.googleapis.com" + target, body, headers);
      const status = res.getResponseCode();
      return "--" + outB + "\r\nContent-Type: application/http\r\nContent-ID: <response-" + cid + ">\r\n\r\nHTTP/1.1 " + status + " X\r\nContent-Type: application/json\r\n\r\n" + res.getContentText() + "\r\n";
    });
    const text = chunks.join("") + "--" + outB + "--";
    const r = response(200, text);
    r.getHeaders = () => ({ "Content-Type": "multipart/mixed; boundary=" + outB });
    return r;
  }
  function driveBatch(params) {
    const ct = params.contentType || "";
    const boundary = ct.split("boundary=")[1];
    const parts = String(params.payload).split("--" + boundary).filter((p) => p && !/^--/.test(p) && /HTTP\/1\.1/.test(p));
    if (parts.length > 50) return response(400, { error: { code: 400, message: "too many requests in batch" } });
    const outB = "batch_resp_" + (++g.nextId);
    const chunks = parts.map((part, i) => {
      const cid = (part.match(/Content-ID:\s*<([^>]+)>/i) || [])[1] || "item" + i;
      const httpStart = part.search(/(GET|POST|PATCH|PUT|DELETE) \//);
      const http = part.slice(httpStart);
      const split = http.search(/\r\n\r\n/);
      const head = split >= 0 ? http.slice(0, split) : http;
      const lines = head.split("\r\n");
      const [verb, target] = lines[0].split(" ");
      const res = drive(verb.toLowerCase(), "https://www.googleapis.com" + target, params);
      const status = res.getResponseCode();
      return "--" + outB + "\r\nContent-Type: application/http\r\nContent-ID: <response-" + cid + ">\r\n\r\nHTTP/1.1 " + status + " X\r\nContent-Type: application/json\r\n\r\n" + res.getContentText() + "\r\n";
    });
    const text = chunks.join("") + "--" + outB + "--";
    const r = response(200, text);
    r.getHeaders = () => ({ "Content-Type": "multipart/mixed; boundary=" + outB });
    return r;
  }
  g.log = [];
  g.fetch = function (url, params) {
    const method = (params.method || "get").toLowerCase();
    const bytesIn = params.payload ? String(params.payload).length : 0;
    let kind = "other";
    if (/people\.googleapis/.test(url)) kind = "people";
    else if (/googleapis\.com\/(batch\/)?calendar/.test(url)) kind = "calendar";
    else if (/googleapis\.com\/(upload\/|batch\/)?drive/.test(url)) kind = "drive";
    else if (/sheets\.googleapis/.test(url)) kind = "sheets";
    else if (/oauth2\.googleapis\.com\/(token|tokeninfo|revoke)|oauth2\/v2\/userinfo/.test(url)) kind = "oauth";
    if (g.dead) throw new Error("dead");
    if (g.crash && g.crash.when({ url, method, kind, params })) {
      const c = g.crash;
      g.crash = null;
      let res;
      if (c.after) res = route();
      g.dead = true;
      throw { rsCrash: true, res };
    }
    function route() {
      if (kind === "people") return people(tokenAccount(params), method, url, params.payload && params.contentType === "application/json" ? JSON.parse(params.payload) : null);
      if (kind === "drive") {
        if (/\/batch\/drive/.test(url)) return driveBatch(params);
        return drive(method, url, params);
      }
      if (kind === "calendar") {
        if (/\/batch\/calendar/.test(url)) return calendarBatch(tokenAccount(params), params);
        return calendar(tokenAccount(params), method, url, params.payload ? JSON.parse(params.payload) : null, params.headers || {});
      }
      if (kind === "sheets") return sheets(method, url, params);
      if (/oauth2\/v2\/userinfo/.test(url)) {
        const bearer = ((params.headers && params.headers.Authorization) || "").replace(/^Bearer /, "");
        if (opts.userinfo && opts.userinfo[bearer]) return response(200, opts.userinfo[bearer]);
        return response(200, { email: opts.primaryEmail, id: opts.primaryGid || "sub-primary" });
      }
      // 0.3.22: token endpoint for tests that run the real token code
      // (opts.realAuth). Refresh token "rt-<accountId>" -> "tok-<accountId>".
      if (/oauth2\.googleapis\.com\/token$/.test(url.split("?")[0])) {
        const f = params.payload || {};
        const acc = String(f.refresh_token || "").replace(/^rt\d*-/, "");
        if (g.tokenDown && g.tokenDown[acc]) return response(503, { error: "backendError" });
        if (g.tokenRevoked && g.tokenRevoked[acc]) return response(400, { error: "invalid_grant" });
        return response(200, { access_token: "tok-" + acc, expires_in: 3600, scope: opts.tokeninfoScope || ("https://www.googleapis.com/auth/contacts " + (g.legacyCalendar ? "https://www.googleapis.com/auth/calendar.events.owned " : "") + "https://www.googleapis.com/auth/userinfo.email") });
      }
      if (/oauth2\.googleapis\.com\/revoke/.test(url)) return response(200, {});
      if (/oauth2\.googleapis\.com\/tokeninfo/.test(url)) {
        const tok = String((params.payload && params.payload.access_token) || "");
        const acc = tok === "tok-primary" ? "primary" : tok.replace(/^tok-/, "");
        if (opts.tokeninfoDown) return response(503, { error: "backendError" });
        const sub = (opts.subs && opts.subs[acc]) || "sub-" + acc;
        return response(200, { sub: sub, email: (opts.emails && opts.emails[acc]) || undefined, scope: opts.tokeninfoScope || ("https://www.googleapis.com/auth/contacts " + (g.legacyCalendar ? "https://www.googleapis.com/auth/calendar.events.owned " : "") + "https://www.googleapis.com/auth/userinfo.email") });
      }
      return response(404, { error: { code: 404, message: "fake: unknown " + url } });
    }
    const res = route();
    g.requests.push({ kind, method, url: url.split("?")[0], bytesIn, bytesOut: res._len, name: kind === "drive" ? (url.match(/files\/([^/?]+)/) || [])[1] : "", batch: /\/batch\//.test(url), media: /alt=media/.test(url) });
    return res;
  };
  return g;
}

function makeEnv(srcDir, opts) {
  opts = Object.assign({ primaryEmail: "main@example.test", second: "a_B", secondEmail: "second@example.test" }, opts || {});
  const g = makeGoogle(opts);
  // 0.3.22: the app reads user properties through a short-lived snapshot. A
  // test that edits env.props directly (another execution, in real life)
  // drops that snapshot, as a new execution would start without one.
  let internal = false;
  let ctxRef = null;
  const outside = () => { if (!internal && ctxRef && typeof ctxRef.rsPropsFresh_ === "function") ctxRef.rsPropsFresh_(); };
  const props = new Proxy({}, {
    set(t, k, v) { t[k] = v; outside(); return true; },
    deleteProperty(t, k) { delete t[k]; outside(); return true; },
  });
  g.propReads = 0; g.propWrites = 0;
  const cache = {};
  const cacheTtl = {};
  let uuid = 0;
  const logs = [];
  const store = (map) => ({
    getProperty: (k) => { g.propReads++; return map[k] == null ? null : map[k]; },
    setProperty: (k, v) => { g.propWrites++; internal = true; try { map[k] = String(v); } finally { internal = false; } },
    deleteProperty: (k) => { g.propWrites++; internal = true; try { delete map[k]; } finally { internal = false; } },
    getProperties: () => { g.propReads++; return Object.assign({}, map); },
  });
  const cacheApi = {
    get: (k) => (cache[k] == null ? null : cache[k]),
    put: (k, v, ttl) => { cache[k] = String(v); cacheTtl[k] = ttl; },
    remove: (k) => { delete cache[k]; },
    getAll: (ks) => { const o = {}; ks.forEach((k) => { if (cache[k] != null) o[k] = cache[k]; }); return o; },
    putAll: (o) => Object.assign(cache, o),
    removeAll: (ks) => ks.forEach((k) => delete cache[k]),
  };
  const triggers = [];
  const trigger = (fn) => {
    const t = { getHandlerFunction: () => fn, getUniqueId: () => "t" + triggers.length, getEventType: () => "CLOCK" };
    const b = { timeBased: () => b, after: () => b, everyMinutes: () => b, everyHours: () => b, atHour: () => b, nearMinute: () => b, everyDays: () => b, create: () => { triggers.push(t); return t; } };
    return b;
  };
  const sandbox = {
    console: { log: (s) => logs.push(String(s)), info: (s) => logs.push(String(s)), error: (s) => logs.push(String(s)), warn: () => {} },
    JSON, Object, Math, Date, String, Number, Error, Array, RegExp, Boolean, parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent, setTimeout,
    UrlFetchApp: { fetch: (url, params) => g.fetch(url, params || {}), fetchAll: (reqs) => { g.fetchAllCalls = (g.fetchAllCalls || 0) + 1; return reqs.map((r) => g.fetch(r.url, r)); } },
    PropertiesService: { getUserProperties: () => store(props), getScriptProperties: () => store(props) },
    CacheService: { getUserCache: () => cacheApi, getScriptCache: () => cacheApi },
    LockService: { getUserLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {}, hasLock: () => true }) },
    ScriptApp: { getOAuthToken: () => "tok-primary", newTrigger: trigger, getProjectTriggers: () => triggers.slice(), deleteTrigger: (t) => { const i = triggers.indexOf(t); if (i >= 0) triggers.splice(i, 1); }, getService: () => ({ getUrl: () => "https://script.google.com/macros/s/x/exec" }), EventType: { CLOCK: "CLOCK" } },
    Session: { getActiveUser: () => ({ getEmail: () => opts.primaryEmail }), getEffectiveUser: () => ({ getEmail: () => opts.primaryEmail }) },
    Utilities: {
      getUuid: () => { uuid++; return "00000000-0000-4000-8000-" + String(uuid).padStart(12, "0"); },
      sleep: () => {},
      computeDigest: (a, t) => Array.from(crypto.createHash(a === "MD5" ? "md5" : "sha256").update(String(t), "utf8").digest()).map((b) => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { SHA_256: "SHA_256", MD5: "MD5" },
      Charset: { UTF_8: "UTF_8" },
      base64Encode: (x) => Buffer.from(typeof x === "string" ? x : Buffer.from(x.map((b) => (b + 256) % 256))).toString("base64"),
      base64EncodeWebSafe: (x) => Buffer.from(typeof x === "string" ? x : Buffer.from(x.map((b) => (b + 256) % 256))).toString("base64").replace(/\+/g, "-").replace(/\//g, "_"),
      base64Decode: (s) => Array.from(Buffer.from(s, "base64")),
      newBlob: (s) => ({ getBytes: () => Array.from(Buffer.from(String(s))) }),
      gzip: (b) => b, ungzip: (b) => b,
    },
    Logger: { log: (s) => logs.push(String(s)) },
    MailApp: { sendEmail: () => {} , getRemainingDailyQuota: () => 100 },
    HtmlService: { createHtmlOutput: () => ({ setTitle: () => ({}) }), XFrameOptionsMode: {} },
    DriveApp: { createFolder: () => ({ getId: () => "fold" }) },
  };
  const c = vm.createContext(sandbox);
  ctxRef = c;
  FILES.forEach((f) => {
    const p = srcDir + "/" + f;
    if (fs.existsSync(p)) vm.runInContext(fs.readFileSync(p, "utf8"), c, { filename: f });
  });
  // 0.3.23: quiet-run sampling is off unless a test sets opts.random.
  if ("RS_RANDOM_" in c) c.RS_RANDOM_ = opts.random || (() => 1);
  const others = opts.accounts || [opts.second];
  // 0.3.18: records carry their Google ID and the account list is migrated,
  // unless a test asks for the pre-0.3.18 shape (opts.legacyAccounts).
  const legacy = !!opts.legacyAccounts;
  props.rs_accounts = JSON.stringify([Object.assign({ accountId: "primary", role: "primary", email: opts.primaryEmail, status: "ok" }, legacy ? {} : { gid: opts.primaryGid || "sub-primary" })].concat(
    others.map((id, i) => Object.assign({ accountId: id, role: "secondary", email: i === 0 && !opts.accounts ? opts.secondEmail : id.toLowerCase() + "@example.test", status: "ok" }, legacy ? {} : { gid: "sub-" + id })),
  ));
  if (!legacy) props.rs_schema = "2";
  // An older src (with Calendar.js) gets the 0.3.21 settings shape and stubs.
  g.legacyCalendar = typeof c.rsCalendarBusy_ === "function";
  props.rs_settings = JSON.stringify(opts.legacySettings || (g.legacyCalendar ? { intervalMinutes: 60, region: "US", syncContacts: opts.syncContacts !== false, syncCalendar: !!opts.calendar } : { intervalMinutes: 60, region: "US" }));
  if (g.legacyCalendar && !opts.calendar) {
    c.rsCalendarBusy_ = () => false;
    c.rsCalendarDue_ = () => false;
  }
  cache.rs_primary_email = opts.primaryEmail;
  if (!legacy) cache.rs_primary_gid = opts.primaryGid || "sub-primary";
  if (opts.realAuth) {
    // The real token code: refresh tokens on record, client ID set.
    props.RS_CLIENT_ID = "id"; props.RS_CLIENT_SECRET = "secret";
    others.forEach((id) => { props["rs_refresh_" + id] = "rt-" + id; });
  } else {
    c.rsAccessTokenFor_ = (id) => (!id || id === "primary" ? "tok-primary" : "tok-" + id);
    c.rsRefreshSecondaryGrants_ = () => [];
    c.rsDropAccessToken_ = () => {};
  }
  return { c, g, props, cache, cacheTtl, logs, triggers, opts };
}

// Run steps the way triggers/the page would, until the job settles.
function runUntilSettled(env, budget, limit) {
  const busy = () => { const s = env.c.rsLoadState_(); return !!(s.job && env.c.RS_BUSY_PHASES[s.job.phase]); };
  let n = 0;
  do {
    if (env.c.rsResetCallMemory_) env.c.rsResetCallMemory_(); // each call starts fresh, as in Apps Script
    if (env.c.rsPropsFresh_) env.c.rsPropsFresh_();
    const step = () => env.c.rsRunLocked_(budget || 270000, { continueOnly: n > 0 });
    // The real token code reads the client secret only inside an entry point.
    if (env.opts && env.opts.realAuth && env.c.rsWithEntry_) env.c.rsWithEntry_(step); else step();
    n++;
  } while (busy() && n < (limit || 200));
  return n;
}

module.exports = { makeEnv, runUntilSettled, clone };
