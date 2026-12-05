# RebelSync 0.3.18 (2026-11-23, not deployed)

Accounts are identified by their Google account ID (`sub`, saved as `gid`), not their email. The email is a display label. Approved by Andrew Rebele on 2026-11-23.

- No scope change. appsscript.json is unchanged and the consent screen is untouched. The ID comes from userinfo for the main account and from tokeninfo for connected accounts. Both work under userinfo.email.
- Saved data (UserProperties) changes:
  - `rs_accounts`: `gid` is now required on every record.
  - New `rs_schema = "2"`.
  - New `rs_accounts_v1`: a one-time backup of the account list as it was before 0.3.18.
  - `accountId` stays the internal key; existing values never change. New connections get `a_` + a hash of the Google ID, so a reused address never inherits an old account's links.
- One-time migration (`rsMigrateIdentity_`, Auth.js):
  - Runs at bootstrap and at the start of every trigger run, under the user lock.
  - Backs up the account list first, then fills in every missing `gid`: the main from userinfo, each connected account from tokeninfo on a fresh refresh.
  - If Google refuses an account's token, that account is marked Reconnect. Its ID is recorded when it reconnects; it is the only record matched by address, once.
  - If Google is down, `rs_schema` stays unset and the next entry tries again.
  - Writes a row on the Runs tab.
- Hard stops when the Google ID doesn't match. Nothing is written in either case.
  - Connected accounts: every token refresh calls tokeninfo, which returns the scope and `sub` in one reply.
    - Different `sub`: the access and refresh tokens are dropped, the account is marked Reconnect, and the run stops with "<email> is a different Google account now. Reconnect it."
    - Same `sub` with a new email: the label is updated.
    - tokeninfo unreadable: treated as an outage. The run stops and retries; nothing is marked.
  - Main account: the ID is cached with the email.
    - Different `sub`: rsEnsurePrimary_ throws "RebelSync's saved data here belongs to a different Google account. Nothing was changed."
    - Same `sub` with a new email: the label is updated. It is no longer rewritten silently.
- Connect: accounts are matched by Google ID only.
  - Same ID already connected and OK: "That account is already connected."
  - The main's ID: "That is already the account you are signed in with."
  - Same address with a new ID: added as a new account. The old record is left untouched.
  - A reply without an ID is not saved.
- Restore of deleted contacts:
  - New restore copies record the accountId.
  - Rows from before 0.3.18 still match by address, but never an account connected after the delete.
- Calendar adoption: the new main's aliases now include the Google-ID form of its old accountId.
- Tests: new test/identity-0.3.18.test.js covers a renamed account, a reused address, the migration (backup, IDs filled, schema set, idempotent, refused token, outage), connect duplicates, a main-account mismatch, and restore. Existing tests were updated for "tokeninfo on every refresh".
- Rollback:
  1. Move both live IDs back to @57: `npx clasp deploy -i <web id> -V 57` and the same for the API id.
  2. Re-push 0.3.17 to HEAD, because triggers run HEAD: restore src from /workspace/rebelsync-src-pre-0.3.18.tgz, then `npx clasp push -f`.
  - The new data is additive. 0.3.17 already reads `gid` and ignores `rs_schema`, `rs_accounts_v1`, and the accountId in restore copies.
  - To restore the exact old list, copy `rs_accounts_v1` back to `rs_accounts`.
