# RebelSync 0.3.4

Staging only. No deploy. The six OAuth scopes are unchanged. The `/exec` URL and deployment ids are unchanged.

## Repeated checks while the page was open

From the 8 Nov 2026 logs, while the page stayed open as the main account:

- `run-start` with `kind: poll` at 09:33, 10:33, and 11:33 is the hourly trigger. That part is the schedule.
- A cycle that starts with `read-mode` and no `run-start` is not the hourly poll. It is `rsRunLocked_` from the page (`apiSyncNow`) or from a follow-up that was allowed to begin a new check.
- `resume-armed` and then `run-start` `kind: resume` are one check split in two. A page call has about 18 seconds, so it reads the first account and arms a one-shot. The one-shot finishes the other accounts and then the calendars. The 11:33 poll also hit the 4.5 minute trigger limit and resumed once. That splitting is one check, not an extra one.
- The extra full checks (a new `read-mode` index 0 after `run-complete`, with no `kind: poll`) happened because a resume or a heal could enter `rsRunLocked_` after the job was already idle, and an idle run always starts a new contacts pass and, because calendar sync is on, a new calendar pass. The 60-second status call does not do this. It only reads stored state.

0.3.4 keeps one automatic check when the page is opened, and only if the last check is more than two minutes old. The Sync now button still starts a check. A resume and a heal only continue a check that is already running. The status refresh still calls `apiSyncStatus` and nothing that lists contacts or calendars.

## Trigger permission

At 11:14, still on 0.3.2, `doGet` logged "Authorization is required", then two executions logged `[rebelsync-trigger] You do not have permission to call ScriptApp.getProjectTriggers` and `trigger-ensure-failed`. The same pair happened again at 11:43 on 0.3.3. That error means the account running the call has not granted `script.scriptapp`. The manifest already includes that scope. A secondary account's connect token does not, and neither does an account that approved RebelSync before that scope was on the consent screen. The two close errors are the web app opening (`doGet`) and the page's bootstrap, each trying to install the hourly trigger.

The logs cannot name the person. They can name the entry point. 0.3.4 records `trigger-permission` once, with `caller` of `web`, `bootstrap`, `run`, or `resume`, and `grant` of `scriptapp`. No email address. It does not repeat that as an error. The page says to open RebelSync and approve access again. No new scope.

## Calendar

Calendar reads logged `calendar-read-mode` and then stopped. There was no completion line. A finished calendar pass now logs `calendar-run-complete` with the mode and the create, update, and remove counts.

## Cached site files

`app/index.html` keeps `?v=` as the first 10 hex characters of each script's sha256. `npm test` rewrites those hashes from the file bytes, for both `app/web/app` and `site/public/app`, and fails if a hash does not match. `site/firebase.json` still marks `**/*.js` immutable for a year and `**/` no-cache, so a changed file is the only one a browser must download.
