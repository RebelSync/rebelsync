# RebelSync 0.3.13d (built 2026-11-09)

A fix on top of 0.3.13c. No file format, scope, or site change. No new saved field. Rollback is a plain redeploy to @47 (0.3.13c).

## Bug
An incremental run saved each account's People sync token from its read, which is taken before the run's own writes. Google leaves a contact that was created and deleted after a token out of that token's feed: no record and no tombstone (docs/delete-missed-2026-11-09.md). So a copy RebelSync had just created, deleted by the user before the next run, was never seen as deleted. Only the daily audit caught it, up to 24 h later. Live: the 3 copies trashed on the Contacts website at 7:56 PM CST on 2026-11-09. A website Trash of an older contact does show up within about 30 s (docs/trash-probe-2026-11-09.log).

## Fix (Engine.js)
- `rsCommitSlice_(state, started, budget)`: for each account the run created or updated contacts in, one more change check from the pre-write token. It is the same `people.connections.list` request as the read (`rsListConnectionPage_`, same fields and sources), and it follows `nextPageToken`.
  - **Only this run's own writes come back** (each a live copy it created or updated, or a tombstone of a copy it trashed): it saves the new `nextSyncToken`, and the echoes' etags are recorded (`rsRefreshEtags_`, as `rsMintSlice_` already does), so the daily audit does not see them as drift.
  - **Anything else comes back**, or the check fails or throws: it keeps the pre-write token, so the next run sees those changes as before. Foreign changes are never swallowed. A contact this run wrote that comes back deleted counts as foreign.
  - It pauses (nothing committed) if less than 8 s of the call is left. The commit then simply happens on the next call.
- `rsOwnWrites_(state)`: the run's own writes per account, taken from `job.created` and the ops list. The ops list comes from memory or the core only, never Drive. Without it, only creates count as the run's own writes, so an update echo looks foreign and the old token is kept, which is safe.
- `rsPastOwnWrites_(...)`: the check above.
- An echo that lags (5–50 s live) is fine. It shows up in the next run, as today.

## Requests per sync
- **No-change sync:** one People change check per account, 0 Drive calls warm, 1 cold (the core download). Unchanged.
- **Run that writes:** +1 People list per account written (per 1,000 echoes), 0 Drive calls. An account counts as written when the plan had a create or update for it, even if the update turned out to be a no-op. One edit in a 2-account setup writes in both accounts, because the source gets its stamp/label: 7 → 9 People calls.
- **The next run (the echo run):** it is now a no-change run. Before: 4 People + 4 Drive calls (500 units). Now: 2 People + 0 Drive.
- Calendar: unchanged. People calls do not count against the project. Drive calls do, and those go down.

## Tests
`test/post-write-0.3.13d.test.js` (in `npm test`). The fake Google can now leave out a contact created and deleted after a token (`g.dropCreateDelete`, or `RS_DROP_CREATE_DELETE=1` for the whole suite). The whole suite also passes with it on.
1. A copy created by a run and deleted before the next run is deleted in every account. This fails on 0.3.13c: "Given500 deleted in primary".
2. A foreign edit made between the read and the check keeps the old token, and the edit reaches the other accounts. A contact the run updated and the user deleted in that window: the token is kept and the delete propagates.
3. Paging: 5 echoes over 3 pages advance the token. A foreign add on the last page keeps it.
4. Budgets: a no-change run makes 0 Drive calls and one check per account. A write run adds one list per written account. The echo run is a no-change run, warm and after a cache wipe.
5. Cache wipe: test 1 still passes when the whole cache is cleared between the runs.

## Risks
- If the user edits or deletes a copy that RebelSync is writing in the seconds between the read and the check, the change can be lost. A create followed by a delete leaves nothing in the feed, and an edit merges into the run's own echo. The daily audit still catches a lost delete. A lost edit is copied over on that contact's next edit.
- The ops list is in Drive (over 48 KB) and the commit lands in a later call than the last write: update echoes look foreign, so the old token is kept. That is the same behavior as before, not a regression.
