// RebelSync © 2026 Andrew Rebele. Licensed under FSL-1.1-ALv2 (see LICENSE); converts to Apache-2.0 two years after each release.

var preview = {
  phase: "idle",
  approved: false,
  configured: true,
  needsPreview: true,
  needsDeleteConfirm: 0,
  triggerInstalled: true,
  lastSync: "",
  shouldSync: false,
  settings: { region: "US", intervalMinutes: 60 },
  deleted: [],
  preview: null,
  progress: { status: "idle", phase: "idle", done: 0, total: 0, message: "" },
};

function boot() {
  return {
    build: "0.2.2",
    configured: preview.configured,
    relayRedirect: "https://rebelsync.com/oauth-relay.html",
    email: "ada@example.com",
    ownerEmail: "ada@example.com",
    election: preview.election || { syncContacts: true, syncCalendar: false },
    pollNeeded: !!preview.approved,
    intervalChoices: [
      { value: 60, label: "1 hour (recommended)" },
      { value: 1440, label: "1 day" },
      { value: 10020, label: "1 week" },
      { value: 0, label: "Only when I click Sync now" },
    ],
    accounts: [
      { accountId: "primary", email: "ada@example.com", role: "primary", status: "ok", baselined: preview.approved },
      { accountId: "a_work", email: "ada@work.example", role: "secondary", status: "ok", baselined: preview.approved },
    ],
    progress: preview.progress,
    phase: preview.phase,
    approved: preview.approved,
    needsPreview: preview.needsPreview,
    needsDeleteConfirm: preview.needsDeleteConfirm,
    preview: preview.phase === "preview_ready" ? preview.previewPlan : null,
    shouldSync: false,
    lastSync: preview.lastSync,
    everSynced: !!preview.approved,
    triggerInstalled: preview.triggerInstalled,
    settings: preview.settings,
    regions: ["US", "CA", "GB", "AU"],
    calendar: {
      enabled: !!preview.calOn,
      previewed: !!preview.calendarCounts,
      approved: !!preview.calOn,
      phase: "idle",
      counts: preview.calendarCounts || null,
      done: 0,
      total: 0,
      message: "",
      note: "Events are copied as private Busy blocks, without titles, guests, location, or notes.",
    },
    folderUrl: preview.approved ? "https://drive.google.com/drive/folders/preview" : "",
    sheetUrl: preview.approved ? "https://docs.google.com/spreadsheets/d/preview" : "",
  };
}

function later(fn) {
  setTimeout(fn, 400);
}

var api = {
  apiBootstrap: function () { return boot(); },
  apiStartConnect: function () { return { error: "This preview cannot reach Google. Use the deployed web app to connect an account." }; },
  apiPollConnect: function () { return { pending: false }; },
  apiFinishConnect: function () { return { error: "Preview only." }; },
  apiDisconnect: function () { return boot(); },
  apiPreview: function () {
    preview.phase = "preview_fetch";
    preview.progress = { status: "running", phase: "preview_fetch", done: 2, total: 4, message: "Reading contacts." };
    later(function () {
      preview.phase = "preview_ready";
      preview.needsPreview = true;
      preview.progress = { status: "idle", phase: "preview_ready", done: 4, total: 4, message: "Preview is ready." };
      preview.previewPlan = {
        at: "2026-11-08T12:00:00Z",
        note: "First sync adds contacts that are missing from an account and adds missing phones, emails, and other details to matching contacts. Nothing is deleted or overwritten. You review it before anything is written.",
        counts: { create: 2, fill: 1, ambiguous: 1, held: 0 },
        accountIds: ["primary", "a_work"],
        byAccount: { primary: { create: 1, fill: 0, unlinked: 0 }, a_work: { create: 1, fill: 1, unlinked: 1 } },
        samples: {
          create: [{ name: "Cara Ng", email: "cara@example.com" }],
          fill: [{ name: "Ada Lovelace", email: "ada@example.com" }],
          held: [{ name: "Bob Stone", email: "" }],
          ambiguous: [{ name: "Ann One", email: "same@example.com" }],
        },
      };
    });
    return boot();
  },
  apiPreviewDetails: function () {
    return {
      create: [{ name: "Cara Ng", email: "cara@example.com", accountId: "a_work", from: "primary" }, { name: "Bob Stone", email: "", accountId: "primary", from: "a_work" }],
      fill: [{ accountId: "a_work", resourceName: "people/ada", name: "Ada Lovelace", email: "ada@example.com", from: ["primary"], details: [{ id: "a_work|people/ada|phones|14155550100", title: "Phone", text: "(415) 555-0100 (mobile)", from: "primary" }] }],
      unlinked: [{ name: "Ann One", email: "same@example.com", accountId: "a_work", reason: "could match more than one contact", outcome: "Left as is in this account. Not linked and not copied." }],
      separate: [],
    };
  },
  apiCancelPreview: function () {
    preview.phase = preview.approved ? "ready" : "idle";
    preview.previewPlan = null;
    preview.progress = { status: "idle", phase: preview.phase, done: 0, total: 0, message: "" };
    return boot();
  },
  apiApprove: function () {
    preview.phase = "backup_fetch";
    preview.progress = { status: "running", phase: "backup_fetch", done: 1, total: 4, message: "Saving a backup in Drive before changing contacts." };
    later(function () {
      preview.phase = "ready";
      preview.approved = true;
      preview.needsPreview = false;
      preview.lastSync = new Date().toISOString();
      preview.progress = { status: "idle", phase: "ready", done: 0, total: 0, message: "" };
      preview.deleted = [{
        entryId: "del_preview",
        deletedAt: "2026-11-01T15:04:00.000Z",
        accountEmail: "ada@work.example",
        name: "Grace Hopper",
        email: "grace@example.com",
        expired: false,
        restoredAt: "",
      }];
    });
    return boot();
  },
  apiSyncNow: function () {
    preview.progress = { status: "running", phase: "delta_fetch", done: 0, total: 0, message: "Checking for changes." };
    preview.phase = "delta_fetch";
    later(function () {
      preview.phase = "ready";
      preview.lastSync = new Date().toISOString();
      preview.progress = { status: "idle", phase: "ready", done: 0, total: 0, message: "" };
    });
    return boot();
  },
  apiProgress: function () { return Object.assign({ previewReady: preview.phase === "preview_ready", needsDeleteConfirm: 0 }, preview.progress, { phase: preview.phase, preview: preview.phase === "preview_ready" ? preview.previewPlan : null }); },
  apiDeleted: function () { return { entries: preview.deleted }; },
  apiRestore: function () {
    preview.deleted = preview.deleted.map(function (entry) { entry.restoredAt = new Date().toISOString(); return entry; });
    return { restored: 2, entries: preview.deleted };
  },
  apiConfirmDeletes: function () { return boot(); },
  apiDismissDeletes: function () { return boot(); },
  apiSaveSettings: function (settings) {
    if (settings.syncContacts !== undefined || settings.syncCalendar !== undefined) {
      if (!settings.syncContacts && !settings.syncCalendar) throw new Error("Choose at least one. RebelSync needs contacts, calendar, or both.");
      preview.election = { syncContacts: !!settings.syncContacts, syncCalendar: !!settings.syncCalendar };
      if (settings.syncCalendar && preview.calendarCounts) preview.calOn = true;
      if (!settings.syncCalendar) preview.calOn = false;
    }
    if (settings.intervalMinutes !== undefined && settings.intervalMinutes !== null) {
      preview.settings.intervalMinutes = Number(settings.intervalMinutes);
    }
    if (settings.region) preview.settings.region = settings.region;
    return boot();
  },
  apiRepairTrigger: function () { preview.triggerInstalled = true; return boot(); },
  apiDiagnostics: function () {
    return { build: "0.2.1", configured: true, relayHost: "rebelsync.com", accounts: [{ role: "primary", status: "ok", email: "a***@example.com" }], phase: preview.phase, approved: preview.approved, links: preview.approved ? 3 : 0, triggerInstalled: true, lastSync: preview.lastSync, calendar: "not-enabled" };
  },
  apiCalendarPreview: function () {
    preview.calendarCounts = { create: 4, update: 0, delete: 0, skipAllDay: 1, skipFree: 1, skipDeclined: 0, skipAttendee: 1, skipCopy: 0, skipOutside: 0 };
    return boot();
  },
  apiCalendarEnabled: function (on) {
    preview.calOn = !!on;
    return boot();
  },
  apiDeleteAll: function (confirmText) {
    if (confirmText !== "DELETE") throw new Error("Type DELETE to remove RebelSync data.");
    return { ok: true, primaryRevokeUrl: "https://myaccount.google.com/permissions", note: "Connected accounts were revoked and the RebelSync Drive folder was removed. Contacts already in Google Contacts were left as they are." };
  },
};

window.google = {
  script: {
    run: {
      withSuccessHandler: function (ok) {
        var runner = { ok: ok, fail: function () {} };
        runner.withFailureHandler = function (fail) {
          runner.fail = fail;
          return runner;
        };
        Object.keys(api).forEach(function (name) {
          runner[name] = function () {
            var args = arguments;
            setTimeout(function () {
              try { runner.ok(api[name].apply(null, args)); }
              catch (err) { runner.fail({ message: err.message || String(err) }); }
            }, 30);
          };
        });
        return runner;
      },
    },
  },
};
