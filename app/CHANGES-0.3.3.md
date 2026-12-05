# RebelSync 0.3.3

Staging only. No deploy. Scopes are unchanged. The `/exec` URL, deployment ids, and the OAuth receiver deployment were not changed. `oauth-relay.html` stayed at the same path.

## Status

The 60-second refresh was showing "Reading contacts." from a stored busy phase, then calling the progress poll. That poll can heal a stuck run, which starts a read. The refresh now only reads stored state. It shows that line only when progress was updated in the last three minutes. It does not start a sync. "Last check" is its own line and updates on each refresh. Times include a short local zone label, such as CST.

The main account row still says "Signed in here". Other accounts still say "Connected". A main account that needs reconnect says "Reconnect this account · main account".

## Changing the main account

On the Sync page, Change main account explains that the sync moves, nothing is deleted, and the contacts are already on each account. The person picks one of the other connected accounts. This account's hourly trigger is removed and the sync is paused. Signing in as the chosen account finishes the move: the same contact links, sync tokens, schedule, and settings are saved there, so the next check does not create those contacts again. The previous account drops its copy of the refresh tokens the next time it opens RebelSync, without revoking them.

If Google says a connected account's grant is gone, the hourly check stops instead of reading contacts again. The page asks for reconnect, or for a move to an account that still works.

No new OAuth scope. The move uses the script cache, user properties, and the existing trigger scope.

## Security

See `SECURITY-REVIEW-0.3.3.md`. The sign-in relay no longer uses `postMessage` to `*`. The client secret is not returned to a direct `scripts.run` call. The unused failure-email path was removed. Log lines redact emails and raw tokens inside the text, not only in field names.

## Files

- `src/Config.js` — build 0.3.3, redaction
- `src/Auth.js` — secret stays inside an entry point; a moved main account uses the script token
- `src/Engine.js` — status hold, move pause, no failure email
- `src/Move.js` — plan, apply, prepare, claim
- `src/Web.js` — status freshness, move API, input checks
- `src/Ui.html`, `web/app/ui.js`, `site/public/app/ui.js`
- `web/oauth-relay.html`, `site/public/oauth-relay.html`, `site/public/spikes/oauth-relay.html`
- `site/public/faq.html`
- `test/move.test.js` and updates to the other tests
- `SECURITY-REVIEW-0.3.3.md`, `CHANGES-0.3.3.md`

## Placeholders

- App tree `web/oauth-relay.html` still has `PUT_ANONYMOUS_DEPLOYMENT_ID`. The live site file already has the receiver deployment id. That id was not changed.
- `web/app/config.js` still has the live client id and API executable deployment id.
- FAQ tip link remains `<!-- TIP_LINK_TBD -->`.
