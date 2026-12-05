# RebelSync 0.3.13e (built 2026-11-10)

Fixes for the edge cases in `docs/edge-cases-2026-11-10.md`, items 1–7. No new OAuth scope. Other contacts are never read. Nothing is deployed yet. The live build stays 0.3.13d (@48) until Andrew reviews this.

> **Saved-format changes: review needed.** No shared store of any kind: RebelSync stores nothing in Script properties beyond the OAuth client settings it already used, and nothing passes between a user's accounts except through the contacts themselves. Nothing existing is renamed or removed, and 0.3.13d data loads unchanged. The complete list of what this build saves differently is below.

## Saved-format changes (for review)

| Where | Key / field | What it holds |
| --- | --- | --- |
| State core | `claim` (new, short-lived) | `{ accountId or "*": "take" or "relink" }`. **take**: the user chose this main for that account (or, with `"*"`, for every account after "I changed or lost my main account"), so this sync writes its own `rebelsync_id` stamps there instead of stopping. **relink**: the stamps already on the contacts are this sync's own (set by Start contacts sync over, and when a new sync's first apply starts). Deleted when the next sync finishes. |
| State core `job` | `foreign` (new) | While stopped for another main's stamps: `{ accountId: address }` of the accounts waiting for the choice. |
| State core `job`, `calendar.job` | `stalls` (new) | Slices in a row without progress (item 2). |
| User properties | `rs_move_paused`, `rs_move_finished`, `rs_move_target` (existing keys) | Now written together, by Change main and by "Stop syncing here": this account no longer syncs, and the new main's address when known. There is no "pending" state any more. `rs_move_deadline` and `rs_move_key` are no longer written (still cleared). |
| Contacts (clientData) | `rebelsync_id` (existing key, same format) | No format change. After a **take** choice, this main overwrites the stamp value on that account's cards once. That is the only time a stamp another main made is rewritten, and only on the user's choice. |
| Calendar page files (temporary) | `rsSrcAcct`, `rsSrcId` on copies | Needed for adoption. These files exist only during a run. |

Not added (all removed from the earlier 0.3.13e draft): any Script property, `rs_took_over_from`, `rs_taken_by`, `rs_released`, `rs_move_target_id`, the `"shared"` account status and the `sharedWith`, `registered`, `formerId`, `regranted` account fields, `foreignOk`.

## 1. Disconnect and Change main never wait or refuse
- `rsDisconnect_(id, unlocked)` (Auth.js) removes the account, its token and its grant first. That step needs no lock. Then, with the run lock held, `rsPruneAccountState_` retires its links and tokens, and `rsDropAccountFromJobs_` (Engine.js) drops it from the contacts and calendar jobs: account lists, read pages, bookmarks, pending creates, label retries, pending tokens and a preview that included it. A large delete waiting for approval is dismissed, so contacts are kept. The run then continues with the other accounts.
- `apiDisconnect` no longer answers "Sync is already running." When a run holds the lock, it disconnects anyway. The page shows "Disconnected X. The sync in progress finishes without it." The running slice skips the account (`rsAccountGone_`: apply, label retries, mint, commit, calendar read, apply and mint, and link commits), and the next locked run prunes its state (`rsPruneGoneAccounts_`, run start).
- No stuck loop: `rsAccessTokenFor_` for an account that is gone throws a plain error, not an auth stop, so `rs_auth_hold` and `rsClearAuthStopIfHealed_` are never reached for it. A disconnect also clears an auth stop that only that account caused.
- A list without its main (unreadable or mid-write) never counts as "gone", so a bad read cannot prune anything.
- Change main: see item 4. It stops the old sync at once, even while a run holds the lock (the run ends after its current slice and arms no trigger), with no deadline and no waiting.

## 2. Progress-based run limit
- `rsNoteStall_` (Engine.js) compares each slice's job signature before and after, leaving out timing fields. A slice that changes nothing counts as a stall. A slice that changes anything resets the count. Only slices with a budget of 60 s or more count; short page calls can legitimately do nothing.
- After **3 stalls in a row**, contacts stop with: "RebelSync stopped because this sync made no progress 3 times in a row. Use Try again; if it stops again, use Settings → Start contacts sync over." The stop keeps `resumePhase` and sets no automatic retry. Calendar stops with: "Calendar sync stopped because it made no progress 3 times in a row. It starts over with the next sync; use Sync now to start it now."
- There is no time-based limit anywhere. A run that keeps progressing runs as many slices as it needs (tested with 500).

## 3. Merge too large
- `rsTooLarge_` / `rsPersonBytes_` (Plan.js): the UTF-8 size of the person RebelSync would send, with a limit of 120,000 bytes. Google rejects records of about 132 KB (docs/clientdata-test-2026-11-09.md). A cheap length check skips almost every contact. **0 requests.**
- First sync: a match whose merged contact would be too large is not merged. Each account keeps its own version, and each version is copied across as its own contact. The preview lists both under "copied separately" with the reason, and counts them as `tooLarge`.
- Ongoing sync: a change that would make another account's copy too large is not written there; that account keeps its version (`counts.tooLarge`).
- Google's reply: `rsDataTooLarge_` (Http.js) recognizes 429 RESOURCE_EXHAUSTED with DATA_TOO_LARGE or "too large to write". It is **not retryable**, so there is no backoff and no run error. A create batch falls back to one at a time, and only that contact is skipped. An update gets the note "Too large for Google Contacts with the other account's details. This account keeps its own version." Other 429s still retry.
- Not handled: the 25,000-contacts-per-account limit (the response format is unverified). Listed for live testing.

## 4. Change main: nothing is handed over
- RebelSync keeps no store that two accounts share, so the old main cannot pass the account list, settings or tokens to the new main. **The state packing, the ScriptCache use, the 20×80 KB cap and the 30-minute deadline are all removed** (`rsApplyMove_`, `rsMoveKey_`, `rsCachePutJson_`/`rsCacheGetJson_`/`rsCacheDrop_`), and nothing replaced them.
- `rsPrepareMoveMain_` (Move.js) calls `rsStandDown_` (Mains.js): triggers off, every other account's refresh token **deleted here, never revoked** (another main may hold a grant for the same account and client), those accounts marked Reconnect, and `rs_move_paused`/`rs_move_finished`/`rs_move_target` set. It never waits for a run and is never refused (`apiPrepareMove` works without the lock).
- The old main then shows: "This account no longer syncs. Open RebelSync in [new main], add your other accounts there, then choose I changed or lost my main account in Help. Nothing was deleted." **Sync from this account again** undoes it (the accounts then need Reconnect).
- The new main adds each other account (one Google click each). Its first preview finds its own contacts carry the old main's stamps and stops (item 6). The user then uses the Help item (item 7). The preview matches every contact by its `rebelsync_id` (0 copies), and the approved first sync writes the new main's own stamps once. Busy blocks are adopted (item 5). Settings start at their defaults.

## 5. Calendar first sync adopts existing Busy blocks
- `rsCalendarNormalize` keeps `rsSrcAcct`/`rsSrcId` on copies. `rsCalendarPlan` indexes each destination's copies by source. When a link is missing and a copy of that source event exists, the copy is adopted: same time, no write; different time, one update in place with its etag. It is never inserted again. **0 extra calls** (same read).
- Aliases with no saved field (`rsCalendarAliases_`, Mains.js): account ids are derived from addresses, so a new main also adopts the blocks it copied while it was a secondary (its old id is `rsAccountIdForEmail_(its address)`), and the blocks the old main copied from its own calendar (`"primary"`) once the old main is connected as a secondary. The key always includes the source event id, so an alias only matches a copy of that same event.

## 6. A second main on a shared secondary
Detection uses only data a sync already reads: the `rebelsync_id` stamps (Plan.js, Engine.js). **Nothing else, and no extra request.**
- Ongoing sync: a tracked card whose stamps are all unknown to this sync is never rewritten (no ping-pong). With 3 or more in one account in one run, the run stops before any write.
- Preview, adding an account to an existing sync: an account where at least 5 stamped cards, and at least half of them, carry stamps that neither this sync nor any other account in the read knows.
- Preview, new sync (no links yet): the same test, but a stamp is known only if this sync made it. So a secondary that starts its own sync stops, because its own contacts carry its main's stamps: "This account is already synced by another RebelSync main account. Open RebelSync there, or see Help if you changed or lost that main account." That card has only **Stop syncing here**. The make-main step is on the Help page only.
- Otherwise: "X is also synced by another RebelSync main account. Open Accounts and choose which main account to keep." No automatic retry. **The calendar waits too** while this choice is open (the other main may copy the same Busy blocks).
- The thresholds keep a stray stamp (an account that left and came back, a Google merge) from stopping a sync. Start contacts sync over, and a new sync whose first apply stopped partway, relink their own stamps without asking (`claim "*": "relink"`).
- **The choice** (`apiResolveMains`, top of the Sync page):
  - **Keep syncing it from [this]** (`claim[id] = "take"`): the run resumes and writes this main's stamps on that account once. The other main sees its stamps replaced at its next sync and stops the same way, without rewriting anything. The user then picks Stop syncing it here or Stop syncing here there.
  - **Stop syncing it here**: the account is disconnected here **without** a revoke; the rest of the sync continues.
  - **Stop syncing here**: `rsStandDown_` (as in item 4); the other main keeps everything.
- A secondary opening the app: there is no way to know, before reading its contacts, that it is someone's secondary, or which main. So it sees the normal setup, and the stop above comes at its first preview, before any write. It cannot name the main (see "What needs shared state").

## 7. Changed or lost main account
- Help page only, folded in `<details>`. It is shown before a first sync, at a stop for another main, and on a stopped account. "I changed or lost my main account" → "Only do this if you can no longer sign in to your main account, or you changed the main account to this one. It will stop syncing everywhere else." (Andrew's text, with "[main]" made generic: this account cannot know the old main's address, and the Change main case added.) The user types the old main's address and clicks **Make this account the main account**. It switches immediately: no waiting period, no cooldown.
- `rsTakeOverMain_` (Mains.js) sets `claim = {"*": "take"}` and clears any stop. The address must look like an address and not be this account's. Nothing can verify it; it is a confirmation step only. It cannot affect anyone else: it changes only the accounts the user connects here with their own Google sign-in.
- The user adds each other account (one Google click each). The first sync matches by stamp (0 copies) and writes this main's stamps everywhere once.
- **The old main**, if it still runs on Google's schedule, sees its stamps replaced at its next sync and stops before writing. It never rewrites them and stays stopped. This cut-off is in code, so it does not depend on Google's revoke behavior. Its tokens stay valid at Google but unused. `RS_TAKEOVER_REGRANT` is removed: without a shared store, this main cannot revoke the old main's tokens.

## What needs shared state (not built; options)
1. **Naming the main on a secondary's page** ("This account is synced from [main]"). The contacts carry only random link ids. Options: (a) keep as built (a stop at the first preview, no name); (b) also write the main's address in a second clientData key on every card (a contacts-format change, and a write on every card); (c) a shared store (declined).
2. **Carrying the account list, settings and tokens in Change main.** Tokens must never travel outside Google. Options: (a) keep as built (one click per account; settings at their defaults); (b) pass the settings (not tokens) to the new main in the link the old main shows (a URL fragment through the user's own browser, no store).
3. **Naming the new main on a lost old main.** It sees only that its stamps changed, so the message names the account, not the new main. No option without (1b) or a store.
4. **A calendar-only sync (contacts off) has no stamps**, so an old main with contacts off never learns it was replaced. Both mains then keep the same Busy blocks (the new main adopted them, so there are no duplicates), but both write. The same applies to an account with fewer than 3 synced contacts. Option: a private `rsMain` property on Busy blocks, a calendar-format change. Not built.
5. **Cutting off the old main's grants at Google** needs its tokens or Google's per-account removal. The user can remove RebelSync under Google Account → Security → Third-party access on a secondary; the old main then stops with "Reconnect X" (existing behavior).

## Requests per sync
| Path | People | Calendar | Drive (project-charged) |
| --- | --- | --- | --- |
| No-change scheduled run | 1 change check per account (unchanged) | 1 list per account if on (unchanged) | **0** warm, 1 cold (unchanged) |
| Foreign-stamp detection | 0 (same read) | 0 | 0 |
| Disconnect | 0 | 0 | 0 (plus the normal state save) |
| Change main (old main) / Stop syncing here | 0 | 0 | 0 |
| New main after Change main / takeover | a normal first sync, plus one stamp write per card per account (batches of 200; People is not project-charged) | normal first sync; adopted blocks need no insert | normal first sync |
| Keep syncing it from [this] | one stamp write per restamped card (batched) | 0 | 0 |
| Too-large detection | 0 | 0 | 0 |
| Calendar adoption | 0 | 0 extra (updates only for moved blocks) | 0 |

No Script property is read or written beyond the existing `RS_CLIENT_ID`/`RS_CLIENT_SECRET`/`RS_RELAY_REDIRECT`. Each run reads the `rs_move_paused` user property twice (start and end).

## Tests
`test/edge-0.3.13e.test.js` (in `npm test`). The fake Google gained `g.maxContactBytes` (429 DATA_TOO_LARGE). Two-main tests point two independent envs (separate user properties, nothing shared) at the same fake Google accounts.
1. Disconnect mid-apply (a crash, then disconnect), from the page during a run, while a run holds the lock, and during a pending large delete. A token request for a gone account is not an auth stop.
2. Stalls: 2 do not stop, progress resets the count, web calls never count, 3 stop with the message and no auto-retry, and 500 progressing slices never stop.
3. Too large: the first sync keeps both versions and copies both across; Google's 429 is not retried, and only that contact is skipped; ongoing sync keeps it apart.
4. Change main: the old main stops at once, deletes and does not revoke tokens, makes no further requests, and writes no shared key. Mid-run (lock held): answered at once, and the run stops after its slice with no further request. The new main's first preview stops; after the Help choice the preview has 0 creates, the first sync gives exactly one card per person, the new main's stamps are everywhere, and the claim is gone.
5. Calendar: plan-level adopt, update in place, and both aliases; end to end, a calendar start-over creates no duplicates. This test fails with adoption turned off.
6. Two mains: delta restamps are not rewritten; the preview stops with the exact message and Keep resumes. End to end over the same Google data: the second main stops, Keep, it restamps; the first main stops by itself at its next run with 0 writes and stays stopped; there Stop syncing it here disconnects without a revoke. Delta Keep writes the own stamps back once. Stop syncing here ends the sync with no revoke. The secondary's stop card has no make-main button.
7. Takeover: an invalid address or this account's own is refused; the warning text; Help only; it switches at once; the lost main (still running) stops at its next run with 0 writes; no duplicates. Start over and a partly applied first sync do not stop.
8. Budget: a no-change scheduled run: 0 Drive calls, 1 People check per account, nothing else.

Existing tests changed:
- `move.test.js`: the state packer is gone; it now checks the target plan and that no cache or claim helper exists.
- `calendar.test.js`: its loop-copy fixture pointed at the event being copied, which is now adopted, so it points at a gone event.
- `first-sync.test.js`: one source-text check allows the new `take` argument.
- `compare-0.3.13.test.js`: calendar snapshots ignore the series end time. That end is clipped at now + 12 months to the second, so the test used to fail now and then, including on 0.3.13d.

## Needs live testing
1. **Refresh-token revocation scope.** Does revoking one refresh token (`oauth2.googleapis.com/revoke`) for user U and this client kill other refresh tokens for U+client held by another main? This build never revokes in Change main, Stop syncing here, or Stop syncing it here, so it is safe either way. Plain Disconnect still revokes, as in 0.3.13d. If the answer is yes, a Disconnect at one main would also cut off another main's grant for that account (that main then shows "Reconnect X").
2. **DATA_TOO_LARGE** on create and on update through `batchCreateContacts`/`batchUpdateContacts`: the exact body (does it carry `DATA_TOO_LARGE` in `details[].reason`, `violations[].subject` or only in the description?). Also the 25,000-contact account limit's response.
3. Change main end to end with two real accounts: the old main stops at once (also mid-run); the new main's preview stops, then after the Help choice has 0 creates; the first sync restamps; all Busy blocks are adopted, including the old main's own once it is connected as a secondary.
4. Two mains on one real secondary: the stop, Keep, and the other main stopping itself at its next hourly run.
5. Lost main: a main whose user stops opening it keeps running on its trigger; check it stops at the run after the takeover sync and writes nothing.
6. Restamping at scale: time and People write quota for a takeover first sync on an account with thousands of contacts.
7. Calendar adoption on a real calendar with recurring series and exceptions (`recurringEventId` of an adopted exception).

## Rollback
A redeploy to @48 (0.3.13d) works. It loads all data and ignores `claim`, `job.foreign` and `stalls`. A sync stopped for another main shows its error, and Try again under 0.3.13d would sync without the foreign-stamp check, so two mains could rewrite each other's stamps again. An account stopped by Change main stays stopped (0.3.13d reads the same `rs_move_*` keys as "moved").
