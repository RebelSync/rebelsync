# RebelSync 0.3.22

Built and tested only. Not deployed. Base: live 0.3.21 (GitHub RebelSync/rebelsync main 00b5c68).

## 1. Calendar sync removed

- Deleted `src/Calendar.js` and `src/CalendarPlan.js`. The one shared helper they held, `rsParseBatchResponse_` (Drive batch delete replies), moved to `Http.js` unchanged.
- `appsscript.json`: `calendar.events.owned` removed. No scope added. `RS_SECONDARY_SCOPES` is contacts + userinfo.email. `web/app/rpc.js` `RS_EXECUTION_SCOPES` matches the manifest.
- Page: the "Choose what to sync" step, the What to sync switches, every calendar status, preview and progress line are gone. Settings shows the schedule only. Setup step 2 is "Preview the first sync".
- Server: `apiCalendarPreview`, `apiCalendarEnabled`, `rsElection_`, `rsCalendarBusy_`, the calendar branches of the run loop, progress, diagnostics, reset, delete-all and account pruning are gone. `rsPollNeeded_` is `!!state.approvedAt`.
- A connected account's grant must include contacts. A grant without it is asked to reconnect ("Reconnect X and allow access to contacts.").
- The OAuth receiver deployment (@4) is untouched.

## 2. Upgrade from 0.3.21 saved data

- Core state (`rebelsync-state.json`): the `calendar` key is dropped when the core is loaded (`rsDropRetiredStateKeys_`), after the no-change check text is taken, so the first save of a 0.3.22 run rewrites the core once without it. Nothing else in the core changes. schemaVersion 3 / compat 3 unchanged.
- `rebelsync-calendar.json`, old `cal-*` working files and Busy blocks on calendars are left alone: never read, written or deleted. Daily housekeeping no longer matches `cal-` names. Delete RebelSync data still deletes the whole folder.
- `rs_settings`: `syncContacts` and `syncCalendar` are dropped on the first bootstrap or run (`rsRetireSettings_`). Someone who had contacts **off** (calendar-only or nothing) is moved to "Only when I click Sync now" (`intervalMinutes: 0`): the poll trigger is removed, `rs_trigger_interval` is "none", the scheduled run that finds this does not sync, and Sync now syncs contacts. Everyone else keeps their interval.
- Calendar triggers and properties: 0.3.21 had no calendar-only trigger or user property (calendar work ran inside the same poll/resume triggers and the core). Nothing to clean.

## 3. Quiet logs

- Inside an entry point, routine lines (`run-start`, `state-load`, `step`, `read-mode`, `no-changes`, `slice`) are held in memory. The first other line (a change, retry, skip, error), a throw, or a run longer than 60 s writes everything held, in order, and the rest of that entry writes through.
- A no-change run writes nothing. An entry that wrote anything ends with one `run-summary` line: `{build, kind, ok, ms, fetches, accounts}` (in-memory counts only).
- No counter, saved field or telemetry. No apiTrack.

## 4. One Sheets request per changed sync

- History and Runs rows for a run go out in one `spreadsheets.batchUpdate` with one `appendCells` per tab (Google applies all or none). Cells are text, formula-safe as before.
- The tabs' numeric IDs come from one metadata read, kept 6 hours in the user cache (`rs_sheet_tabs`, cache only).
- Fallback: tab IDs unreadable, a tab missing, or Google refuses the request (400/404): each tab is appended on its own, as 0.3.21 did. Any other failure throws without resending (no duplicate rows).
- The Deleted tab is still written on its own, right away, before the delete (restore data first).

## 5. Identity check once per 24 hours

- `tokeninfo` is read only when: no Google ID on record, the refresh token rotated, the stored refresh token is not the one last checked, or the last check (`rs_idv_<accountId>`) is over 24 hours old (or in the future, or unreadable). A refresh token belongs to one Google account and cannot move to another, so a check per refresh adds nothing in between.
- Connect writes `rs_idv_` (userinfo already read the Google ID).
- Mismatch: unchanged. The access token and the refresh token are dropped, the account is marked reconnect, nothing is saved or written.
- `rs_idv_<id>` is deleted wherever `rs_refresh_<id>` is: one helper, `rsForgetToken_`, used by disconnect, revoke secondaries (delete all), stand down (change main), and the mismatch path. A test checks there is one delete site.
- Side effect: a renamed account's new email label is picked up at the next daily check instead of the next refresh.

## 6. Speed

- Property snapshot: user properties are read once (getProperties) and served from memory for up to 1.5 s. Dropped at the start of every entry point and right after every tryLock/waitLock (a test checks every lock call). Writes go straight to Google and into the snapshot. Account-list changes (`rsUpdateAccounts_`) re-read the stored list before saving, and skip the write when nothing changes.
- Token refreshes for 2+ connected accounts go out in one `UrlFetchApp.fetchAll`. Only a success or a definite revocation is used; an outage or any other reply is asked again on its own with the usual retries.
- The first contact page of each account (2+ accounts, incremental reads) is fetched in one `fetchAll` at the start of the read. Only 200 replies are used; anything else is read normally.
- Progress: no write when only the time would change, unless the stored time is over 60 s old (so `rsRunIsActive_` still sees a slow run as alive).

## Saved-data format changes (for review)

| Where | 0.3.21 | 0.3.22 | Rollback to 0.3.21 |
| --- | --- | --- | --- |
| Drive core `rebelsync-state.json` | may hold `calendar: {enabled, approvedAt, job, syncTokens, calStore, ...}` | key removed on first save; nothing added | 0.3.21 reads a missing `calendar` as calendar off |
| Drive `rebelsync-calendar.json`, `cal-*` files | written by calendar sync | left as is, never touched | 0.3.21 would only use it if calendar were turned on again |
| User prop `rs_settings` | `{region, intervalMinutes, syncContacts, syncCalendar}` | `{region, intervalMinutes}`; contacts-off users get `intervalMinutes: 0` | 0.3.21 defaults syncContacts on, syncCalendar from `state.calendar` (now off) |
| User prop `rs_progress` | includes `calendarBusy, calendarPhase, calendarMessage, calendarDone, calendarTotal, calendarMode` | those six fields no longer written | 0.3.21 reads them as absent (tested) |
| User prop `rs_idv_<accountId>` | none | new: `"<epoch ms>:<first 16 chars of web-safe base64 SHA-256 of the refresh token>"` | ignored by 0.3.21; 0.3.21's disconnect leaves it behind (harmless: it never matches a new token) |
| User cache `rs_sheet_tabs` | none | new, cache only (6 h): `{id, tabs: {title: sheetId}}` | ignored |
| Google scopes | contacts, calendar.events.owned, drive.file, userinfo.email, script.scriptapp, script.external_request | calendar.events.owned removed | Grants made before 0.3.22 still carry it, so they keep working. A main that first authorized under 0.3.22 must re-consent on opening the app. A connected account added or reconnected under 0.3.22 has no calendar scope, and 0.3.21 marks it "reconnect" (0.3.21 asks every connected account for calendar; tested). |

## Tests

`npm test`: 32 suites, all pass. New: `identity-0.3.22`, `quiet-logs-0.3.22`, `perf-0.3.22`, `migrate-0.3.22` (runs the real 0.3.21 source: upgrade with calendar on, contacts-off retirement, rollback, the cached 0.3.21 page on the 0.3.22 backend). Removed: `calendar`, `calendar-preview-web-2026-11-12`, `calendar-scope-0.3.14`, `marker-0.3.21`, `fixes-0.3.13i` (calendar only). Calendar sections were removed from `edge-0.3.13e`, `fixes-0.3.13h`, `compare-0.3.13`, `data-0.3.11`, `errors`, `restyle-0.3.20`, `render-sync`, `status-refresh`, `auth-ui`, `schedule`.
