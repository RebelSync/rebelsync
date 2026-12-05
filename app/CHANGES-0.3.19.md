# RebelSync 0.3.19 (2026-11-23, built, not deployed)

Returning users on rebelsync.com/app (release 2 of 3, approved by Andrew Rebele 2026-11-23).

- host.js (web/app, copied to site/public/app by dev/stamp-web.js; ?v= is now host.js?v=aa2e61986b):
  - After a main account with a sync opens, localStorage `rs_main` = {sub, email}. The email is only a label; the account ID is what is compared. No token is ever stored.
  - Next visit: "Welcome back" with "Continue as <email>" (no automatic redirect). Continue goes to Google with prompt=none and login_hint.
  - A failed quiet sign-in (also a token renewal mid-session), a cancel, or an unfinished sign-in lands on Welcome back with a message, never on the new-user card. Continue then omits prompt, so Google asks only what it needs.
  - "Use a different account" and Switch account clear `rs_main`, then open Google's chooser.
  - With no remembered account and no sync here: "Is this the account that should run RebelSync?" Yes (remembered, app opens) / No, choose another.
  - Remembered main, but another account with no sync signed in: "Your sync runs in <email>" with "Switch to <email>" (quiet sign-in) or "Set up RebelSync in <this email>".
  - An API build without ownerGid opens as before and remembers nothing, so the site can go first safely.
  - login_hint sends the email (HINT_BY_SUB = false). Google documents the sub as a valid hint, but there are reports it doesn't select the account. Switching to the sub is one constant after a live check.
- Web.js: bootstrap returns `ownerGid` (the main account's Google account ID). RS_BUILD 0.3.19. No saved-data change. No scope change.
- privacy.html:
  - Browser storage now lists the main account's Google account ID and email (Switch account clears them).
  - The app page sends you to Google's sign-in page; the wrong claim that it loads a Google script is gone.
  - Email and Google account ID tell accounts apart.
  - Effective date November 23, 2026.
- Tests: new test/returning-0.3.19.test.js. host-web-2026-11-11 updated (expiry now lands on Welcome back).
- Deploy order: Apps Script first (`npx clasp push -f`, `npx clasp version "0.3.19"`, web and API to the new version, never @4), then `cd /workspace/rebelsync/site && firebase deploy --only hosting`.
- Rollback: web and API back to @58 and re-push 0.3.18 to HEAD from /workspace/rebelsync-src-0.3.18-deployed-v58.tgz; restore site/public/app and privacy.html from /workspace/rebelsync-src-pre-returning.tgz and `firebase deploy --only hosting`. Users' stored `rs_main` is harmless to the old page (it ignores it).
