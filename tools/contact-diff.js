#!/usr/bin/env node
// RebelSync contact check (read-only, offline). Prints counts and opaque ids
// only, never names, emails, phones, or other values.
//
//   node contact-diff.js risk  <backup-*.json ...>              which contacts COULD have lost data
//   node contact-diff.js diff  --before <backup*.json ...> --after <current*.json ...>
//                                                                exact per-contact diff (People API JSON)
//   node contact-diff.js csv   --before <backup*.json ...> --after <google-contacts.csv>
//                                                                diff of what a Google CSV export shows
//   node contact-diff.js csvrisk <google-contacts.csv>           first pass from an older export
//
// Backup files: RebelSync's backup-<run>-<account>-<page>.json ({ people: [...] }).
// --after JSON: same shape, or a plain array of People API person objects.
"use strict";
const fs = require("fs");
const crypto = require("crypto");

// Fields the 0.3.7 update rewrites (its updateMask). Anything else is untouched.
const MASK = ["names", "nicknames", "emailAddresses", "phoneNumbers", "addresses", "organizations", "birthdays", "events", "urls", "relations", "imClients", "biographies", "userDefined"];
// Sub-fields 0.3.7 writes back for each field. Others are lost on a rewrite.
const KEPT = {
  names: ["givenName", "familyName", "middleName", "honorificPrefix", "honorificSuffix"],
  nicknames: ["value"],
  biographies: ["value"],
  birthdays: ["date"],
  emailAddresses: ["value", "type", "formattedType"],
  phoneNumbers: ["value", "type", "formattedType"],
  urls: ["value", "type", "formattedType"],
  addresses: ["streetAddress", "extendedAddress", "poBox", "city", "region", "postalCode", "country", "formattedValue", "type", "formattedType"],
  organizations: ["name", "title", "department", "jobDescription", "symbol", "location", "type", "formattedType"],
  relations: ["person", "type", "formattedType"],
  imClients: ["username", "protocol", "type", "formattedType"],
  events: ["date", "type", "formattedType"],
  userDefined: ["key", "value"],
};
// Read-only or derived sub-fields Google fills in itself; not data.
const DERIVED = new Set(["metadata", "formattedType"]);
const DERIVED_KEEP = { names: new Set(["metadata", "displayName", "displayNameLastFirst"]), phoneNumbers: new Set(["metadata", "canonicalForm"]), imClients: new Set(["metadata", "formattedProtocol"]) };

function readPeople(files) {
  const out = [];
  files.forEach((file) => {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(data) ? data : data.people || data.connections || [];
    list.forEach((p) => out.push(p));
  });
  return out;
}
const isContact = (row) => !row || !row.metadata || !row.metadata.source || row.metadata.source.type === "CONTACT";
const rows = (p, f) => (p[f] || []).filter(isContact);
const id = (p) => "c_" + crypto.createHash("sha256").update(String(p.resourceName || "")).digest("hex").slice(0, 10);
function bump(map, key, n) { map[key] = (map[key] || 0) + (n || 1); }

// Why a contact is at risk under a full rewrite. Each reason is a category name.
function risks(p) {
  const why = new Set();
  const names = rows(p, "names");
  if (names.length > 1) why.add("names: more than one name");
  names.slice(0, 1).forEach((n) => {
    ["phoneticGivenName", "phoneticMiddleName", "phoneticFamilyName", "phoneticFullName", "phoneticHonorificPrefix", "phoneticHonorificSuffix"].forEach((k) => { if (n[k]) why.add("names: phonetic name"); });
    if (!n.givenName && !n.familyName && !n.middleName && (n.displayName || n.unstructuredName)) why.add("names: only an unstructured name (would be removed)");
  });
  const nick = rows(p, "nicknames");
  if (nick.length > 1) why.add("nicknames: more than one");
  if (nick.some((n) => n.type && n.type !== "DEFAULT")) why.add("nicknames: typed (maiden name, initials, ...)");
  const bio = rows(p, "biographies");
  if (bio.length > 1) why.add("notes: more than one");
  if (bio.some((b) => b.contentType && b.contentType !== "TEXT_PLAIN")) why.add("notes: HTML format");
  const bd = rows(p, "birthdays");
  if (bd.some((b) => !b.date || !b.date.month || !b.date.day)) why.add("birthday: text or year-only (would be removed)");
  if (bd.some((b) => b.date && b.text)) why.add("birthday: text alongside date");
  if (bd.length > 1) why.add("birthday: more than one");
  ["emailAddresses", "phoneNumbers", "urls", "addresses", "organizations", "relations", "imClients", "events"].forEach((f) => {
    const list = rows(p, f);
    list.forEach((r) => Object.keys(r).forEach((k) => {
      if (KEPT[f].includes(k) || DERIVED.has(k) || (DERIVED_KEEP[f] && DERIVED_KEEP[f].has(k))) return;
      if (r[k] === "" || r[k] == null) return;
      why.add(f + ": extra detail '" + k + "'");
    }));
    if (list.length > 1) {
      if (list.some((r, i) => i > 0 && r.metadata && r.metadata.primary)) why.add(f + ": primary is not first");
      why.add(f + ": more than one (order may change)");
    }
  });
  rows(p, "events").forEach((e) => { if (!e.date || !e.date.month || !e.date.day) why.add("events: date without month/day (would be removed)"); });
  rows(p, "organizations").forEach((o) => { if (!o.name && !o.title && !o.department) why.add("organizations: no name/title/department (would be removed)"); });
  return why;
}

// Content of the masked fields, without Google's own metadata, for an exact diff.
function strip(value) {
  if (Array.isArray(value)) return value.map(strip);
  if (value && typeof value === "object") {
    const out = {};
    Object.keys(value).sort().forEach((k) => { if (k !== "metadata") out[k] = strip(value[k]); });
    return out;
  }
  return value;
}
function primaryIndex(list) { return list.findIndex((r) => r.metadata && r.metadata.primary); }
function sameMultiset(a, b) { return JSON.stringify(a.map((x) => JSON.stringify(x)).sort()) === JSON.stringify(b.map((x) => JSON.stringify(x)).sort()); }

function diffPerson(before, after) {
  const changes = [];
  MASK.forEach((f) => {
    const a = rows(before, f), b = rows(after, f);
    const sa = strip(a), sb = strip(b);
    if (JSON.stringify(sa) === JSON.stringify(sb)) {
      if (a.length > 1 && primaryIndex(a) !== primaryIndex(b)) changes.push(f + ": primary changed");
      return;
    }
    if (sameMultiset(sa, sb)) { changes.push(f + ": order changed"); return; }
    if (b.length < a.length) changes.push(f + ": item removed");
    else if (b.length > a.length) changes.push(f + ": item added");
    else {
      const keysA = new Set(), keysB = new Set();
      sa.forEach((r) => Object.keys(r || {}).forEach((k) => keysA.add(k)));
      sb.forEach((r) => Object.keys(r || {}).forEach((k) => keysB.add(k)));
      const lost = [...keysA].filter((k) => !keysB.has(k));
      changes.push(f + (lost.length ? ": lost '" + lost.join("', '") + "'" : ": value changed"));
    }
  });
  return changes;
}

// ---- Google Contacts CSV ("Google CSV" export) ----
function parseCsv(text) {
  const out = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); out.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  const head = out.shift() || [];
  return out.filter((r) => r.some((c) => c !== "")).map((r) => { const o = {}; head.forEach((h, i) => { o[h] = r[i] || ""; }); return o; });
}
const multi = (v) => String(v || "").split(" ::: ").map((s) => s.trim()).filter(Boolean);
function csvList(row, prefix) {
  const out = [];
  for (let i = 1; i <= 20; i++) {
    const v = row[prefix + " " + i + " - Value"]; if (v === undefined) break;
    const labels = multi(row[prefix + " " + i + " - Label"]);
    multi(v).forEach((value, j) => out.push({ value, label: (labels[j] || labels[0] || ""), primary: /^\* /.test(labels[j] || labels[0] || "") }));
  }
  return out;
}
const normEmail = (v) => String(v || "").trim().toLowerCase();
const normPhone = (v) => String(v || "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
function csvRisks(row) {
  const why = new Set();
  if (row["Phonetic First Name"] || row["Phonetic Middle Name"] || row["Phonetic Last Name"]) why.add("names: phonetic name");
  if (multi(row["Nickname"]).length > 1) why.add("nicknames: more than one");
  const b = String(row["Birthday"] || "").trim();
  if (b && !/^(\d{4}|-)-\d{2}-\d{2}$/.test(b)) why.add("birthday: text or partial (would be removed)");
  const e = csvList(row, "E-mail"), ph = csvList(row, "Phone");
  if (e.length > 1) why.add("emails: more than one (order may change)");
  if (ph.length > 1) why.add("phones: more than one (order may change)");
  if (e.findIndex((x) => x.primary) > 0) why.add("emails: primary is not first");
  if (ph.findIndex((x) => x.primary) > 0) why.add("phones: primary is not first");
  if (new Set(ph.map((x) => normPhone(x.value))).size < ph.length) why.add("phones: same number twice (one would be removed)");
  if (new Set(e.map((x) => normEmail(x.value))).size < e.length) why.add("emails: same email twice (one would be removed)");
  for (let i = 1; i <= 10; i++) { const v = row["Event " + i + " - Value"]; if (v && !/^(\d{4}|-)-\d{2}-\d{2}$/.test(v.trim())) why.add("events: text or partial date (would be removed)"); }
  return why;
}
// A content fingerprint to pair a backup person with a CSV row (no resource ids in CSV).
function fpPerson(p) {
  const n = rows(p, "names")[0] || {};
  return [String(n.givenName || "").toLowerCase(), String(n.familyName || "").toLowerCase(), rows(p, "emailAddresses").map((x) => normEmail(x.value)).sort().join(";"), rows(p, "phoneNumbers").map((x) => normPhone(x.value)).sort().join(";")].join("|");
}
function fpRow(r) {
  return [String(r["First Name"] || "").toLowerCase(), String(r["Last Name"] || "").toLowerCase(), csvList(r, "E-mail").map((x) => normEmail(x.value)).sort().join(";"), csvList(r, "Phone").map((x) => normPhone(x.value)).sort().join(";")].join("|");
}
function csvViewOfPerson(p) {
  const n = rows(p, "names")[0] || {};
  const bd = rows(p, "birthdays")[0];
  return {
    phonetic: !!(n.phoneticGivenName || n.phoneticMiddleName || n.phoneticFamilyName),
    nicknames: rows(p, "nicknames").length,
    birthdayText: !!(bd && (!bd.date || !bd.date.month || !bd.date.day)),
    emails: rows(p, "emailAddresses").map((x) => normEmail(x.value)),
    phones: rows(p, "phoneNumbers").map((x) => normPhone(x.value)),
    emailPrimary: primaryIndex(rows(p, "emailAddresses")),
    phonePrimary: primaryIndex(rows(p, "phoneNumbers")),
  };
}
function csvViewOfRow(r) {
  const e = csvList(r, "E-mail"), ph = csvList(r, "Phone");
  const b = String(r["Birthday"] || "").trim();
  return {
    phonetic: !!(r["Phonetic First Name"] || r["Phonetic Middle Name"] || r["Phonetic Last Name"]),
    nicknames: multi(r["Nickname"]).length,
    birthdayText: !!(b && !/^(\d{4}|-)-\d{2}-\d{2}$/.test(b)),
    emails: e.map((x) => normEmail(x.value)),
    phones: ph.map((x) => normPhone(x.value)),
    emailPrimary: e.findIndex((x) => x.primary),
    phonePrimary: ph.findIndex((x) => x.primary),
  };
}

function args(list, flag) { const i = list.indexOf(flag); if (i < 0) return []; const out = []; for (let j = i + 1; j < list.length && !list[j].startsWith("--"); j++) out.push(list[j]); return out; }
function printCounts(title, counts, total) {
  console.log(title);
  Object.keys(counts).sort().forEach((k) => console.log("  " + String(counts[k]).padStart(6) + "  " + k));
  if (total != null) console.log("  " + String(total).padStart(6) + "  contacts in total");
}

function main(argv) {
  const mode = argv[0];
  if (mode === "risk") {
    const people = readPeople(argv.slice(1));
    const counts = {}; let atRisk = 0;
    people.forEach((p) => { const why = risks(p); if (why.size) atRisk++; why.forEach((w) => bump(counts, w)); });
    printCounts("Contacts that had data a 0.3.7 full rewrite could drop or reorder:", counts, people.length);
    console.log("  " + String(atRisk).padStart(6) + "  contacts with at least one (" + (people.length ? Math.round((100 * atRisk) / people.length) : 0) + "%)");
    return { counts, atRisk, total: people.length };
  }
  if (mode === "csvrisk") {
    const list = parseCsv(fs.readFileSync(argv[1], "utf8"));
    const counts = {}; let atRisk = 0;
    list.forEach((r) => { const why = csvRisks(r); if (why.size) atRisk++; why.forEach((w) => bump(counts, w)); });
    printCounts("From the CSV (what CSV can show):", counts, list.length);
    console.log("  " + String(atRisk).padStart(6) + "  contacts with at least one");
    return { counts, atRisk, total: list.length };
  }
  if (mode === "diff") {
    const before = readPeople(args(argv, "--before")), after = readPeople(args(argv, "--after"));
    const now = new Map(after.map((p) => [p.resourceName, p]));
    const counts = {}; const altered = []; let missing = 0;
    before.forEach((p) => {
      const q = now.get(p.resourceName);
      if (!q) { missing++; return; }
      const ch = diffPerson(p, q);
      if (ch.length) { altered.push({ id: id(p), changes: ch }); ch.forEach((c) => bump(counts, c)); }
    });
    printCounts("Changes in the rewritten fields, backup vs now:", counts, before.length);
    console.log("  " + String(altered.length).padStart(6) + "  contacts changed");
    console.log("  " + String(missing).padStart(6) + "  in the backup but not found now (deleted or merged)");
    if (argv.includes("--ids")) altered.forEach((a) => console.log("  " + a.id + "  " + a.changes.join("; ")));
    return { counts, altered: altered.length, missing };
  }
  if (mode === "csv") {
    const before = readPeople(args(argv, "--before"));
    const list = parseCsv(fs.readFileSync(args(argv, "--after")[0], "utf8"));
    const byFp = new Map(); list.forEach((r) => { const k = fpRow(r); byFp.set(k, (byFp.get(k) || []).concat([r])); });
    const counts = {}; let paired = 0, unpaired = 0, ambiguous = 0, altered = 0;
    before.forEach((p) => {
      const hits = byFp.get(fpPerson(p)) || [];
      if (!hits.length) { unpaired++; return; }
      if (hits.length > 1) { ambiguous++; return; }
      paired++;
      const a = csvViewOfPerson(p), b = csvViewOfRow(hits[0]);
      const ch = [];
      if (a.phonetic && !b.phonetic) ch.push("names: phonetic name gone");
      if (b.nicknames < a.nicknames) ch.push("nicknames: fewer");
      if (a.birthdayText && !b.birthdayText) ch.push("birthday: text birthday gone");
      if (a.emails.join() !== b.emails.join()) ch.push("emails: order changed");
      if (a.phones.join() !== b.phones.join()) ch.push("phones: order changed");
      if (a.emailPrimary !== b.emailPrimary && a.emails.length > 1) ch.push("emails: primary changed");
      if (a.phonePrimary !== b.phonePrimary && a.phones.length > 1) ch.push("phones: primary changed");
      if (ch.length) altered++;
      ch.forEach((c) => bump(counts, c));
    });
    printCounts("What the CSV shows changed, backup vs now:", counts, before.length);
    console.log("  " + String(altered).padStart(6) + "  contacts changed (of " + paired + " paired)");
    console.log("  " + String(unpaired).padStart(6) + "  not paired (name/email/phone differ, or deleted)");
    console.log("  " + String(ambiguous).padStart(6) + "  ambiguous (identical twins in the export)");
    return { counts, altered, paired, unpaired, ambiguous };
  }
  console.log(fs.readFileSync(__filename, "utf8").split("\n").slice(1, 15).join("\n"));
  return null;
}
if (require.main === module) main(process.argv.slice(2));
module.exports = { main, risks, diffPerson, csvRisks, parseCsv };
