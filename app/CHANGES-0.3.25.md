# RebelSync 0.3.25

Opening the page no longer starts a sync. Approved by Andrew Rebele on 2026-11-28: people often open the page because something is wrong, including a sync that did something they did not want, so a visit must only show status. Syncs run on the schedule or from Sync now. Base: live 0.3.24 (Apps Script version 64). Deployed 2026-11-28 ~3:01 PM CST as version 65; web and API @65; OAuth receiver @4 untouched. Site hosting deployed (faq.html + ui.js?v=9bb24caa98).

## 1. No sync on open

- The page no longer calls `startSync("automatic")` when bootstrap returns. `openedSync` is removed. Opening the page loads status, migrates identity, rechecks reconnects, ensures the trigger, and migrates a leftover 5-minute interval to hourly, but it does not start a new run.
- Watching an already-running job's progress is unchanged.
- `shouldSync` is dropped from the bootstrap payload. An old page that still checks the field treats a missing value as false, so it also will not auto-start.

## 2. Copy

- The status line is "Syncs every hour. Next: about …" (and the same shape for daily and weekly), with no "and when you open this page".
- GUIDE.md and the FAQ no longer say the page syncs on open. Opening the page does not start a sync.

## Saved data

- No format change. No new property.

## Tests

- `test/open-page-0.3.25.test.js`: applyBoot does not start a sync even if `shouldSync` is true; `apiBootstrap` does not run a sync when a scheduled check would have been due; Sync now still starts a run; leftover interval 5 still migrates on bootstrap.
- `test/status-refresh.test.js`, `test/sync-now-ui.test.js`, and `test/auth-ui.test.js` updated for the removed auto-start and the new status line.
