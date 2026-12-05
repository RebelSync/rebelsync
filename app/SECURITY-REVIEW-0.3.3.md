# Security review, RebelSync 0.3.3

The Apps Script project will be readable by anyone, including its version history. This note is what that source shows, what 0.3.3 changed, and what is still true after the change. No deploy was made.

## Secrets

The OAuth client secret is not in the source. It lives in Apps Script script properties under `RS_CLIENT_SECRET`, read by `rsClientCreds_` in `Auth.js`. View-only access to the project does not include script properties, user properties, or the Drive files of other people.

The client id and the API executable deployment id are in `web/app/config.js` and on the public site. They are not secrets. Google shows the client id on the consent screen. The deployment id is the address of `scripts.run`.

`scripts.run` can call any global function as the signed-in user. Before this build, a direct call to `rsClientCreds_` would have returned the client secret to that user. It no longer does. The secret is returned only while one of RebelSync's own entry points is running (`rsWithEntry_`). A direct call gets an empty secret. The move package in the script cache is gated the same way, so a direct read does not return another person's refresh tokens. Claiming a move still checks that the signed-in email is the account the move was prepared for, and the function returns only yes or no.

Refresh tokens for added accounts stay in the main account's user properties (`rs_refresh_` plus the account id). They are not written into the page, the logs, or this repository.

## What was in the tree

Searched `src/`, `web/`, and `site/public/` for personal notes, TODOs, nicknames for the licensor, and real account addresses.

- No TODOs or FIXMEs.
- No nickname for the licensor. The licensor line is Andrew Rebele.
- No personal Gmail addresses. Tests use `example.com` and historical names such as Ada Lovelace.
- The live relay file contains the OAuth receiver deployment id. That id is already the redirect target. The path of `oauth-relay.html` was not changed. The older file `site/public/spikes/oauth-relay.html` still has a different, older deployment id. It is not the registered redirect. Its `postMessage` target was tightened the same way.
- Failure email was dead. `MailApp.sendEmail` could not succeed because `script.send_mail` is not in the manifest. The calls, the property flag, and the tests for that path were removed. A stopped sync is shown on the page.

## Sign-in relay

`oauth-relay.html` used to send the sign-in code with `postMessage(..., "*")`, which delivers the code to whatever page opened the relay. It now sends only to `https://rebelsync.com` or `https://script.google.com`. If the opener's origin can be read and is one of those two, that origin is the only target. The page that receives the message accepts it only when `event.origin` is `https://rebelsync.com`. The file path is unchanged. The relay still posts the code to the anonymous receiver with cookies omitted. That receiver deployment was not edited.

## Logging and errors

`rsLog_` already dropped fields whose names looked like email, token, secret, name, body, person, or code. It now also redacts email addresses and raw Google tokens inside values. `rsPublicError_` and the `[rebelsync-trigger]` console lines use the same redaction. Google's own exception log (`exceptionLogging: STACKDRIVER`) can still store an uncaught exception before this code runs. Do not put contact bodies or tokens into thrown messages.

## Entry points

`doGet` rejects an over-long code or state and still accepts only a state of 20 to 80 letters, digits, and hyphens before it stores a code. `apiFinishConnect`, `apiPollConnect`, `apiDisconnect`, `apiRestore`, `apiPrepareMove`, and `apiStartConnect` check the shape of their arguments. There is no `doPost`.

The status timer calls `apiSyncStatus`. That function reads stored state. It does not take the sync lock, install a trigger, or start a run. A stored "Reading contacts." phase is shown only when progress was updated in the last three minutes. The timer does not call the heal path, which is what used to start a read from the open page.

## Other contacts

Contact reads still request `READ_SOURCE_TYPE_CONTACT` only. The manifest does not include `contacts.other.readonly`.

## Remaining risks

- Anyone who can run the script runs it as themselves. They can read and change only their own RebelSync data. They cannot read another person's user properties.
- A move package sits in the script cache for up to 30 minutes. It holds the refresh tokens of the accounts that remain. Direct cache reads are refused. The claim function returns no tokens. The cache is still shared by the script, so a bug in a future entry point could expose it. The package is deleted when the new main account claims it, or when the old account cancels or the half hour passes.
- The old main account's copy of those refresh tokens is deleted without revoking them, so the new main account can keep using them. Until the old account opens RebelSync once after the move, the old copy is still in that account's user properties.
- Stackdriver can still contain an uncaught exception string.
- The execution API is open to any Google user who consents to this client (`executionApi.access: ANYONE`). That is what lets each person run the sync as themselves. It is not anonymous access.
