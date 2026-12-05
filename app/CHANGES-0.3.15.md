# RebelSync 0.3.15 (2026-11-16)

- Config.js rsAutoSyncStatus_: the Sync page's "Next" automatic sync time
  steps forward by whole intervals past now. Before, when a scheduled run was
  skipped (for example during an authorization hold) the page showed a "Next"
  time that had already passed.
- No new scopes, no saved-format change. RS_BUILD and package.json 0.3.15.
- Test: test/schedule.test.js "a missed automatic run still names the next
  future slot" (fails on 0.3.14: shows 04:34:52Z at 05:16Z).
- Rollback: npx clasp deploy -V 54 -i <web id>, and the same for the API id.
