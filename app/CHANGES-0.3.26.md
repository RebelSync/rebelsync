# RebelSync 0.3.26

When Google denies access during sign-in (`access_denied`), the error now includes a short line linking to the work or school account FAQ. Approved by Andrew Rebele on 2026-12-01. Base: live 0.3.25 (Apps Script version 65). OAuth receiver @4 is not touched.

## Copy

- Main-account sign-in on rebelsync.com/app (`host.js`): `access_denied` still says "Google sign-in was cancelled." and adds "Work or school account? See what to do." linking to https://rebelsync.com/faq#work-account. Generic "did not finish" errors are unchanged and have no FAQ line.
- Secondary-account relay (`oauth-relay.html`) and the matching Apps Script receiver path (`Web.js`): `access_denied` still says "Google did not grant access. You can close this tab." and adds the same FAQ line. Other relay errors still say the sign-in did not finish, without the FAQ line.
- The contacts-scope refusal in `Auth.js` is unchanged. That path is for an unticked permission, not an administrator block.

## Saved data

- No format change. No new property. Opening the page still does not start a sync.

## Tests

- `test/host-web-2026-11-11.test.js`: `access_denied` shows the FAQ link; a generic sign-in error does not.
- `test/returning-0.3.19.test.js`: a cancel on Welcome back includes the FAQ link; `login_required` does not.
- `test/work-account-0.3.26.test.js`: source copy and oauth-relay CSP hashes (page meta and Firebase header) stay consistent.
