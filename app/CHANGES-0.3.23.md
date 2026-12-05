# RebelSync 0.3.23

Built and tested only. Not pushed, deployed or published. Base: live 0.3.22 (Apps Script version 62; this repo at f2b40f9).

## 1. Quiet runs sampled (about 1 in 20)

- A run that finds nothing to do still drops its held routine lines. With probability 1/20 (`RS_QUIET_SAMPLE_EVERY`) it now writes its one `run-summary` line with `outcome: "quiet"` and `w: 20`, so quiet-run speed can be measured and the sum of `w` estimates all runs.
- A run that wrote anything ends as before, with `outcome: "active"` and `w: 1`.
- The random number comes from `rsRandom_()`, which uses `RS_RANDOM_` when set (tests) and `Math.random()` otherwise. The test harness sets it to "never sample" unless a test passes `opts.random`.
- Nothing is counted or saved across runs.

## 2. Calendar mentions removed

- Site: privacy.html (the Calendar paragraph, the old calendar-files note under Where your data is stored, Busy blocks under How to stop), faq.html (the "Does it sync calendars?" section and its contents link, the Busy-blocks sentence under How do I stop syncing). terms.html, index.html and app/ had none.
- Docs: app/README.md, app/GUIDE.md, app/PRIVACY.md. README.md had none. (PRIVACY.md also no longer says the script "runs in your Google account".)
- Removed (Andrew Rebele, 2026-11-26): the 0.3.22 one-time calendar cleanup, `rsDropRetiredStateKeys_` (Store.js, the "calendar" core key) and `rsRetireSettings_` (Web.js, syncContacts/syncCalendar in rs_settings, with its call sites in `rsBootstrapPayload_` and `rsEnter_`), and their tests (`test/migrate-0.3.22.test.js`, the calendar-key part of `data-0.3.11` §2). A core or settings value still carrying those old fields keeps them as unknown fields; settings drop them on the next save. A user who had contacts off in 0.3.21 and never opened or ran 0.3.22 would no longer be moved to "Only when I click Sync now". The CHANGES-*.md history stays.

## 3. Main-account identity cached for 6 hours

- `rsPrimaryIdentity_` keeps the email and Google ID in the user cache for 21600 s (`RS_PRIMARY_IDENTITY_SECONDS`, the CacheService maximum), up from 3600 s.

## 4. Anonymous usage statistics (new `src/Usage.js`), as in Claude's follow-up spec section 5

- Server code only. Every statistic is one log line through `rsLog_` to the project's Cloud logs, with the event name as `event`, plus `build` and `iid` (the random install ID). No apiTrack, no new `api*` function, no request, no new scope. Lines are ordinary non-routine log lines, so a run that writes one also writes its held lines and goes out with its `run-summary`, except `active-day`, which is written alone and never turns a quiet run into an active one.
- Events, each once at the server step that completes it:
  - `install_created`: the install ID was made (page load at setup; or, on an install from 0.3.22 with no ID while statistics are on, the first statistic).
  - `connect_ok` (accounts bucket); `connect_fail` (`reason`: expired, token_exchange, no_refresh_token, no_contacts_scope, no_email, no_gid, same_as_main, already_connected).
  - `reconnect_needed` (`reason`: revoked, no_token, identity_mismatch, no_contacts_scope, auth_failed), once when an account's status changes to Reconnect.
  - `disconnect`; `approve` (accounts bucket); `restore_used`; `change_main`; `delete_data` (written before the ID is deleted).
  - `preview_shown` (accounts, added, filled buckets); `first_sync_done` (added, filled buckets; `mins` = bucket of minutes since the install ID was made).
  - `setting_change` (`setting`: region, schedule, usage_stats; `value` for the schedule only: manual, 5, 60, 1440, 10020, other). Turning the switch off writes nothing.
  - `breaker_tripped` (contacts bucket): the large-delete safeguard (more than 25 contacts or 5% of an account) is waiting for confirmation.
  - `run_error` (`reason`: revoked, quota, timeout, network, lock, people_api, drive_api, sheets_api, other).
  - `active-day` `{iid, build, accounts, contacts, interval}`: contacts is the bucket of linked contacts.
- Buckets are 0, 1-9, 10-99, 100-999, 1k-9k, 10k+. Reason codes are fixed; anything else is written as `other`. Only the listed fields are written, and only values of the listed shapes.
- Active day: when `rsRunLocked_` writes `rs_heartbeat` and the value it replaces is from an earlier UTC day (or missing), one `active-day` line. No property is added or written for it.
- The `run-summary` line also carries `iid` while statistics are on (and an ID exists).
- Settings switch "Share anonymous usage statistics", on by default. Off stops event and active-day lines and deletes the install ID. Error and run logs are written either way.
- Privacy page: new "Usage statistics" section (spec wording plus the switch), a new plain-English bullet, install ID named under Apps Script storage, 13-month retention line, and the Logs section updated.

## Saved data

- New user property `rs_install_id`: a random UUID (`Utilities.getUuid()`), made at setup (first page load) or at the first statistic on an existing install, while the switch is on.
- New user property `rs_install_at`: epoch ms when the ID was made, only to compute `mins` for `first_sync_done`.
- Both are deleted by Delete RebelSync data (every `rs_` property) and by switching off.
- `rs_settings` gains an optional `usageStats` boolean. A missing value means on. It is written only after someone changes the switch, so existing settings stay `{region, intervalMinutes}`. Region and interval saves keep it, and so does `rsRetireSettings_`.
- No state-file (Drive) change. Schema 3 unchanged.
- Rollback to 0.3.22: tested. 0.3.22 ignores `usageStats`, `rs_install_id` and `rs_install_at` and syncs. If 0.3.22 saves settings, `usageStats` is dropped, so someone who had switched off is back to the default (on) when 0.3.23 returns. The two properties stay until Delete RebelSync data. 0.3.22 writes no usage lines.

## Tests

- New `test/usage-0.3.23.test.js` covers sampling, the 6-hour cache, each event once at its step, no email, Google ID, token or contact detail in any logged line, the install ID being random, stable and deleted, active-day once per UTC day with no added write, switch off keeping error and run logs, no new endpoint or scope, no calendar mention, rollback, and the Settings switch on the page.
- `quiet-logs-0.3.22` checks `outcome` and `w`. `perf-0.3.22` §6 now checks only for no apiTrack. Tests that load the source by hand also load `Usage.js`.
