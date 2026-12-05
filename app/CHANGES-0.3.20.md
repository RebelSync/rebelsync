# RebelSync 0.3.20 (2026-11-23, built, not deployed)

Restyle (release 3 of 3, approved by Andrew Rebele 2026-11-23, t382u). Markup and CSS only: no sync behavior, server call, saved-data, scope or consent-screen change. Never touches the OAuth receiver @4.

- src/Ui.html (styles + script; dev/stamp-web.js copies both to web/app and site/public/app):
  - New stylesheet: one centered column (max-width 680px), light and dark mode via CSS variables (prefers-color-scheme), 3px focus rings, prefers-reduced-motion stops animations, no fixed light colors left.
  - Tabs are a tablist: role="tablist"/"tab", aria-selected, roving tabindex, Left/Right/Home/End, #main is the tabpanel (aria-labelledby). Underline style. Same three tabs; Deleted still shows only after a sync.
  - Late / Overdue (amber), one rule (Andrew Rebele, t401u): a scheduled sync is due one interval after the last finished run (rs_heartbeat); it is late once it is more than 60 minutes past due (RS_LATE_GRACE_MINUTES = 60 in Config.js rsHeartbeatStale_, replacing 2x interval + 10 min). The server computes it (heartbeatStale in bootstrap and apiSyncStatus, refreshed on the page every minute); the page only displays it. Examples: 5 min late after 65 min, hourly after 2 h, daily after 25 h, weekly after interval + 1 h. Never for "Only when I click Sync now" or before a first sync (server); a running sync, Reconnect and errors outrank it (page). Headline "Overdue: last synced 5 hours ago", one line: "That is later than the schedule, so the scheduled sync may not be running. Sync now runs one right away." Display only; nothing is scheduled or run differently.
  - What to sync: switches (still checkboxes, role="switch", same ids and handlers), each with one line: Contacts "Names, phone numbers, emails, addresses, groups and notes. Photos aren't synced." / Calendar "No titles, guests, places or notes are copied."
  - Deleted tab empty state: "Nothing deleted yet" / "If a sync ever removes a contact, you can restore it here for about a year." The list with entries is unchanged.
  - Help: the two explanations are bullets. "Start over or delete RebelSync data" is a red disclosure with a chevron (same contents and confirmations).
- web/app/index.html (hosted page): Switch account is a muted text link (same id, label and handler); same tablist markup.
- Not changed (approved skips): no Google popup library, no manual-sync nudge, tip unchanged (once after a sync, then footer). host.js, rpc.js, config.js unchanged, so their ?v= stay; only ui.js?v= changes (7775406236 -> 0f08e562d0).
- Config.js: RS_BUILD 0.3.20; RS_LATE_GRACE_MINUTES and the late rule above. package.json 0.3.20.
- Tests: new test/restyle-0.3.20.test.js (late boundaries 59/60/61 min past due for 5 min, hourly, daily, weekly; manual never; first sync; running; reconnect; page shows only the server flag; tablist; switches; Deleted empty state; Switch account link; layout/dark mode; copy rules). test/schedule.test.js: the missed 5-minute case now checks 66 minutes. test/render-sync.test.js: its fixed 2026-11-08 lastSync is now 20 minutes ago (a fixed old date reads as overdue).
- Screenshots: /workspace/rebelsync-restyle-shots/{before,after}/ (harness /workspace/restyle-preview, fake data, example.com addresses).
- Snapshots: before /workspace/rebelsync-src-pre-restyle.tgz, after /workspace/rebelsync-src-0.3.20-built.tgz.
- Deploy: `cd app && npx clasp push -f && npx clasp version "0.3.20: restyle"`, web and API to the new version (never @4), then `cd ../site && firebase deploy --only hosting`.
- Rollback: web and API back to @59; re-push 0.3.19 to HEAD from /workspace/rebelsync-src-0.3.19-deployed-v59.tgz; restore site/public/app/index.html and ui.js from it and `firebase deploy --only hosting`.
