# RebelSync 0.3.24

Removes the 5-minute automatic sync option. Approved by Andrew Rebele on 2026-11-28: move anyone on 5 minutes to 1 hour, with no warning or notice. Base: live 0.3.23 (Apps Script version 63). Deployed 2026-11-28 as version 64; web and API @64; OAuth receiver @4 untouched. Site hosting deploy is pending Firebase reauth.

## 1. Schedule choices

- The remaining choices are 1 hour (recommended, default), 1 day, 1 week (`RS_WEEK_MINUTES` = 10020), and only when you click Sync now (0).
- The 5-minute option is gone from the Settings list (`rsIntervalChoices_`), the page fallback list, server validation (`rsNormalizeInterval_` / `rsSaveSettings_` / `apiSaveSettings`), trigger planning (`rsPollSchedule_`), defaults, and help and site copy.
- Saving a value of 5 (or any other interval under 60 other than 0) is accepted as hourly.

## 2. Silent migration

- The next time an install runs or the page loads, a saved `intervalMinutes` of 5 (or any other value under 60 other than 0) is rewritten as 60. Other saved settings fields are kept. There is no warning, banner, notice, email, or usage `setting_change` event.
- `rsMigrateLegacyInterval_` runs from `rsLoadSettings_`, so trigger runs and page bootstrap both persist it. The poll trigger is recreated as hourly when its stored signature is still `minutes:5` (`rsEnsurePollTrigger_`, already called from those paths).
- This is a saved-value change within the existing settings format, not a format change. Rollback to 0.3.23 leaves a migrated install on hourly.

## 3. Usage statistics

- `rsUsageInterval_` still recognizes `5`, so leftover log data is labeled correctly.

## 4. Copy

- app/GUIDE.md, the FAQ on rebelsync.com, and the overdue examples (HANDOFF.md, comments, and tests) no longer describe a 5-minute schedule. The privacy page's "5 minutes" for the OAuth code cache is unchanged.

## Saved data

- `rs_settings.intervalMinutes`: 5 (or any other value under 60 other than 0) becomes 60 on the next load or run. 60, 1440, 10020, and 0 are unchanged. No new property or schema version.

## Tests

- `test/schedule.test.js`: four choices; 5 and other sub-hour values normalize to 60 and install or replace the trigger with hourly; overdue for a leftover 5 uses the hourly rule.
- `test/triggers.test.js`: a saved 5 (with a 5-minute trigger) is rewritten to 60 and the trigger is recreated as hourly; click-only 0 is left alone; saving 5 is accepted as hourly; usage still labels 5.
- `test/restyle-0.3.20.test.js` and `test/auth-ui.test.js` updated for the overdue examples and status line.
