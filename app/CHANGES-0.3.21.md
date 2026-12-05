# RebelSync 0.3.21 (2026-11-23, deployed as version 61)

Busy-block marker (approved by Andrew Rebele 2026-11-23). Anyone looking at a Busy block RebelSync writes can tell it made it. No new OAuth scope, no saved-data-format change, no change to how existing blocks are matched or identified. Never touches the OAuth receiver @4.

- Marker text (event description): `Created by RebelSync · rebelsync.com`
- Identification is unchanged: private extended properties already mark copies (`rsCopy`, `rsSrcAcct`, `rsSrcId`, `rsIcal`, `rsDetail`). No new private property.
- src/CalendarPlan.js: `RS_CAL_MARKER` is set on `description` in `rsCalendarCopyBody`, so every create and every normal update (PATCH) includes it. The plan fingerprint is still status, start, end, recurrence, and originalStartTime, so a missing description does not queue a write by itself.
- Existing blocks: the marker is added on the next update that would already happen (the source event changes). No backfill and no extra API calls per sync. Unchanged blocks stay as they are until then.
- src/Calendar.js: comment only (copies now have that short description; still no location, attendees, or conference).
- Config.js: RS_BUILD 0.3.21. package.json 0.3.21.
- Tests: test/calendar.test.js now expects the marker on create and update bodies (still no location, attendees, or conference). New test/marker-0.3.21.test.js: marker text, private props unchanged, title mode still uses the marker rather than source notes, an existing copy without a description is not updated when the source is unchanged, a source change patches the same event and writes the marker, fingerprint ignores description, oauthScopes unchanged.
- Site files are not changed, so hosting is not deployed.
- Snapshots: before /workspace/rebelsync-src-pre-0.3.21.tgz, after /workspace/rebelsync-src-0.3.21-built.tgz, deployed /workspace/rebelsync-src-0.3.21-deployed-v61.tgz.
- Deploy: `cd app && npx clasp push -f && npx clasp version "0.3.21: busy-block marker"`, web and API to the new version (never @4).
- Rollback: web and API back to @60; re-push 0.3.20 to HEAD from /workspace/rebelsync-src-0.3.20-deployed-v60.tgz.

