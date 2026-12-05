# RebelSync 0.3.1

Staging only. No clasp deploy, no Firebase deploy, no OAuth client change, no scope change, and the OAuth receiver deployment @4 is untouched. The `/exec` URL is unchanged.

## Why the automatic check never ran

Live 0.2.14 produced 21 `resume` runs, 5 `incremental` runs, and zero `poll` runs. `getProjectTriggers` for the owner was empty.

`rsResumeTrigger` is a one-shot `.after()` trigger. Those ran, then RebelSync deleted them when the run finished. An empty trigger list after the fact does not mean `.after()` failed.

`rsPollTrigger` is the repeating clock. It was never left installed.

`rsTouchTriggers_` calls `rsEnsurePollTrigger_` and, on any exception, replaces it with one fixed sentence in `job.lastError`: "Share the script as Viewer, then use Repair trigger." It does not log the exception. `apiBootstrap` catches the same call and ignores it. `rsRunLocked_` then keeps that sentence only because it contains "Repair trigger", and the page shows `lastError` as a banner only when the phase is `error`. A finished sync is `ready`, so the notice never appeared and clasp logs never received the real Google error.

`rsEnsurePollTrigger_` also deleted every `rsPollTrigger` before `create()`. A throw from `create()` therefore left zero triggers, which matches the empty list.

The original exception text was discarded, so it cannot be quoted from the 0.2.14 logs. 0.3.0 added a second swallow for the documented Execution API ban and told the user to open `/exec` in a private window. A live probe (`rsProbeCreateFastTrigger`, every 5 minutes, API executable version 31, called with `scripts.run` from https://rebelsync.com/probe/) fired at 03:34:52Z and 03:39:52Z as that user. That ban does not apply here. Probe.js is not in this build.

0.3.1 logs the real exception as `[rebelsync-trigger]` and shows that same text on the Sync page. It creates the new poll trigger before it deletes an older one.

A separate default bug: the first election save wrote `intervalMinutes: 5` even when the user had not chosen an interval. An explicit saved 5 stays 5. A new sync now saves 60.

## Behavior

- After the owner picks the main account and contacts are approved, `apiBootstrap` calls `rsEnsureAutoSync_`. The same call runs on every later open, from `/app/` (`scripts.run`) and from the existing `/exec` page (`doGet` and `apiBootstrap`).
- Exactly one `rsPollTrigger` (hourly unless a saved interval says otherwise) and, while a run still needs to continue, exactly one `rsResumeTrigger`. Extra triggers with the same handler are removed.
- `rs_last_poll_at` in user properties is the last automatic run. The Sync page shows On or Off, that time, and the next expected time.
- A create failure is `console.error("[rebelsync-trigger] …")` and a plain notice that ends with "Open this page again to retry." Try again calls the same ensure function.
- No phone step and no private-window step in the new-user flow.

## Files changed

- `src/Config.js` — build 0.3.1, hourly default, status and failure text
- `src/Auth.js` — hourly default when settings are first saved
- `src/Engine.js` — ensure, dedupe, log, last poll time, resume chain
- `src/Web.js` — `/exec` and bootstrap call the same ensure and return the error
- `src/Ui.html` — status line and the real error; private-window copy removed
- `web/app/ui.js` — same script as `src/Ui.html`
- `test/triggers.test.js` — ensure, dedupe, error surfacing, last-run status
- `test/schedule.test.js` — hourly default and status
- `test/auth-ui.test.js` — status line; no private-window copy
- `package.json` — version and the new test
- `README.md` — hourly default and the hosted flow
- `dev/mock.js` — hourly default in the local preview
- `CHANGES-0.3.1.md` — this note

## Placeholders still to fill

- `web/app/config.js`: `PUT_RS_CLIENT_ID` (the existing OAuth client id) and `PUT_API_DEPLOYMENT_ID` (the API executable deployment id, not the `/exec` web app id and not the OAuth receiver @4).
- `web/oauth-relay.html`: `PUT_ANONYMOUS_DEPLOYMENT_ID`. That file was not edited. The receiver deployment @4 is unchanged.
- Script properties `RS_CLIENT_ID` and `RS_CLIENT_SECRET` are not in this tree.
