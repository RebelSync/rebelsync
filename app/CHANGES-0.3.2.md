# RebelSync 0.3.2

Staging only. No deploy. Scopes, the `/exec` URL, deployment ids, `oauth-relay.html`, and the OAuth receiver are unchanged.

## What changed

- The open page re-reads auto-sync status about every 60 seconds while the tab is visible, and again as soon as the tab becomes visible. The read is `apiSyncStatus`: stored state only. It does not take the sync lock, install a trigger, or start a run.
- Times on that line, and “Last check”, use the browser’s local time zone. The label does not say UTC.
- A progress line such as “Reading contacts.” is cleared when that work finishes or fails, and it is cleared when another action starts (including saving the schedule). A later poll can show the current line if a sync is actually still running.
- The FAQ states that RebelSync is 100% free, and that an optional tip never unlocks features. There is no tip link yet (`TIP_LINK_TBD`).

## Files

- `src/Config.js` — build 0.3.2, trigger-signature check
- `src/Engine.js` — a finished run does not keep a phase message
- `src/Web.js` — `apiSyncStatus`
- `src/Ui.html` — status refresh, local times, progress notices
- `web/app/ui.js` — same script as `src/Ui.html`
- `test/auth-ui.test.js`, `test/triggers.test.js`, `test/schedule.test.js`
- `package.json`
- `CHANGES-0.3.2.md`
- Site: `public/faq.html`, `public/app/ui.js`

## Placeholders

- `web/app/config.js` already has the live client id and API executable deployment id. Do not swap those for new ids.
- `web/oauth-relay.html` still has `PUT_ANONYMOUS_DEPLOYMENT_ID` in this app tree. The live site relay was not edited.
- FAQ: `<!-- TIP_LINK_TBD -->`. No tip URL yet.
