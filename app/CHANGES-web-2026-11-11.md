# RebelSync web front end fix (2026-11-11), Apps Script stays 0.3.13h (@52)

Site and hosted page only (rebelsync.com and rebelsync.com/app). No Apps Script change, no scope change, no saved-format change.

## 1. "Open RebelSync" opens rebelsync.com/app/
- The buttons on the home page (2) and the FAQ (1) pointed at the Apps Script /exec page. In a browser signed in to several Google accounts, Google shows Drive's "Sorry, unable to open the file at this time." page there (a known Apps Script multi-account limit).
- They now point to `/app/`, the hosted page that calls the same script through the Apps Script Execution API. Same page code (ui.js is built from Ui.html), same features: connect accounts, preview, settings, history, delete data, calendar. The connect relay (`oauth-relay.html`) already allows rebelsync.com as the opener. The privacy policy and FAQ text ("runs on Google Apps Script as you") stay accurate. The /exec page still works for anyone with an old link.

## 2. One pass through Google's consent lands in the app
- `web/app/host.js`. Before: after the Google window closed, any failure of the first call left the "Choose the account that owns this sync" card unchanged. A refused token only set a small banner above the unchanged card, and a closed or blocked Google window gave no message at all (no `error_callback`).
- Now:
  - the card switches to "Signed in / Opening RebelSync…" as soon as Google returns a token;
  - if Google refuses a brand-new token right after first consent (401, 403 or no answer), the first call is tried again after 1.5 s, 3 s and 6 s before giving up;
  - any lasting failure is written on the card itself, next to the button;
  - unchecked permission boxes: "RebelSync needs every permission on Google's screen. Choose the account again and leave every box checked." (Google's `hasGrantedAllScopes`; the call is still tried);
  - closed window, blocked pop-up, cancel: a plain message on the card.
- Reloading the page still shows the account card: the page keeps no token, so each visit starts with one click (no second consent).

## Tests
`test/host-web-2026-11-11.test.js` (in `npm test`): refused-then-accepted first token lands in the app (fails on the old host.js); lasting failure shown on the card; unchecked boxes; closed/blocked/cancelled window; script errors not retried; no site page links to /exec.

## Rollback
Firebase Hosting console → rebelsync.com → Release history → roll back to the previous release, or restore `/workspace/rebelsync-site-pre-0.3.13i` into `site/public` and `firebase deploy --only hosting`.

## Follow-up (same day): Google's early "popup_closed"
- Live: in multi-account Chrome, Google fired `popup_closed` while the user was still on its consent steps, so the page showed "The Google window closed…" and the app never opened.
- `host.js` now: `popup_closed` is soft ("Finish signing in in the Google window…" with Start over); the page waits up to 3 minutes for the token, and a token for the current attempt opens the app even after the closed-window message. Each click is a new attempt with its own token client; tokens, errors, timers and boot results from older attempts are ignored.
- Missing permissions (boxes left unticked): one try, no retry waits, then "Google did not get every permission. Choose the account again and tick every box on Google's screen (Select all), then Continue."
- Retry waits after a refused first token: 0.7, 1.5, 3, 6 s (was 1.5, 3, 6). None when the first call works.
- The browser console logs timings: token after the click, each apiBootstrap call, app open.
- Tests added to `test/host-web-2026-11-11.test.js`: popup_closed then token; grace over then late token; stale attempt ignored; no delay on a working first call; one try when boxes are unticked.
- Rollback: Firebase Hosting release history, or restore `/workspace/rebelsync-site-pre-web2/public` into `site/public` and deploy.

## Follow-up 2 (same day): main sign-in is a full-page redirect
- Live: on a first consent Google created the grant but the pop-up token never reached the page (Chrome: "Cross-Origin-Opener-Policy policy would block the window.closed call"; only `popup_closed` fired).
- `host.js`: "Choose Google account" and "Switch account" now go to `https://accounts.google.com/o/oauth2/v2/auth` (same client, `redirect_uri=https://rebelsync.com/app/`, `response_type=token`, same scopes, `include_granted_scopes=true`, `prompt=select_account`, random `state` in sessionStorage). On return the page checks the state (wrong or reused: rejected), `error` (`access_denied`: "Google sign-in was cancelled."), and the granted `scope` (missing: tick-every-box message with a button that goes to Google again), strips the reply with `history.replaceState`, and opens the app. The token is kept in memory only; the state is removed once used.
- Token expiry: a sign-in error on any call after the app opened goes to Google with `prompt=none` and `login_hint=<owner>`; if Google needs the user (`interaction_required` etc.), it goes to the normal chooser.
- Removed: the Google Identity Services script and all pop-up handling (`popup_closed`, 3-minute wait, per-attempt token clients).
- "Add Google account" is unchanged: its own window and the server-side code flow through oauth-relay.html, finished by `apiPollConnect` polling, not by the pop-up library.
- Rollback: Firebase Hosting release history, or restore `/workspace/rebelsync-site-pre-web3/public` into `site/public` and deploy. Needs `https://rebelsync.com/app/` registered as an authorized redirect URI on the OAuth client.

## Follow-up 3: connect/reconnect updates in place; main-account help text

- src/Ui.html (→ web/app/ui.js): new finishConnect/refreshAfterConnect. A finished
  Add Google account or Reconnect (from the relay message or the poll, whichever
  comes first) closes the Google window, shows the returned account as connected
  in the Accounts list at once, then re-reads apiBootstrap (again after 1.5/3/6 s
  if the read still shows the old status). A failed poll is retried (5 in a row)
  instead of ending the wait; the wait no longer gives up silently after 120 polls
  (now 200). The message path no longer drops its refresh when the poll got there first.
- Help text: "For the main account, reopen RebelSync and sign in again with that account."
- No server code, scope or saved-format change. Ui.html is in the Apps Script
  project but was not pushed; the /exec page keeps the old UI until the next
  Apps Script deploy. host.js unchanged.
- Test: test/connect-web-2026-11-11.test.js.

## Follow-up 4 (2026-11-12): Preview calendar result after calendar sync is on

- src/Ui.html (→ ui.js): once calendar sync was approved, Preview calendar ran
  (full read + plan, counts saved) but the page always showed the fixed line
  "Calendar sync is on. Use Preview calendar…", so a click looked like nothing.
  A preview started on the page now shows "Calendar preview (time): the next sync
  would add N Busy blocks · update · remove" or "no Busy block changes are waiting",
  until the next run (lastSync changes). Test: test/calendar-preview-web-2026-11-12.test.js.
