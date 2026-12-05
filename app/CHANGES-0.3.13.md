# RebelSync 0.3.13 (built 2026-11-09, not deployed)

Two rules: no state download or save when nothing changed, and batch Calendar and Contacts
requests. No Drive file format changed. The saved files are the same as 0.3.12, and 0.3.12 can
read everything 0.3.13 writes.

## New stored items (the only ones)
- User property `rs_core_rev`: a random ID for the core copy held in the cache.
- Cache `rs_core_1_<rev>`: the core text, stored for up to 6 h and only when it's under 90,000 characters.
- Cache `rs_at_t_<account>`: the time an access token was issued, next to the existing token cache.

## Contacts
- **No-change run: 0 Drive calls.** When every delta read is empty, the run puts the earlier job
  back and pauses. The new sync tokens are dropped, and the old ones (still valid, under 6 days)
  stay. Nothing is written. Token age (6 days, then a full read) works as before.
- **Core from cache.** `rsLoadState_` reads the core from the cache when `rs_core_rev` matches.
  Otherwise it downloads the core once and refills the cache for the current rev.
  - Save order: clear `rs_core_rev`, write Drive, put the cache entry under a new rev, then set the
    property. A crash at any point leaves no rev, or a rev whose cache entry matches Drive.
  - `rsDowngradeState_` clears the rev.
  - The loaded core is remembered, so an unchanged core isn't saved again.
- Already batched, unchanged:
  - create/update/delete: up to 200 per call;
  - connections: 1,000 per page;
  - label members: up to 200 per call.

## Calendar
- **No-change run: 0 Drive calls.** The read keeps pages in memory and doesn't save per page. The
  calendar store isn't loaded when it isn't needed. When all accounts return 0 events, the
  earlier job is put back.
- **No plan when there's nothing to do.** The `cal-ops` / `cal-links` files and the plan save happen
  only when there are operations. The job's temporary files are deleted at commit, so none are left behind.
- **Pages are saved only when a run pauses mid-read.** `rsSpillCalendarPages_` turns in-memory
  pages into Drive files, so the saved core still holds file IDs as in 0.3.12.
- **Batch endpoint.**
  - Writes go to `https://www.googleapis.com/batch/calendar/v3`: up to 50 per request, for one
    account. Each answer is handled separately.
    - 2xx: done.
    - Delete 404/410: done.
    - Insert 409 on RebelSync's own ID: already created.
    - Patch 412/409: retried without If-Match.
    - Patch 404: turned into an insert.
    - 401/403 auth: asks for a reconnect.
    - 429/5xx: retried up to 5 rounds with backoff.
    - Anything else: logged `calendar-op-skipped`, and the rest go through.
  - A series exception isn't sent in the same batch as the series that creates it.
- **New Busy events get a RebelSync-chosen event ID.** The ID is "rs" plus 38 hex characters from
  sha256(run, key, account). If a batch is sent again after a crash, Google answers 409 instead of
  making a duplicate. 0.3.12 could leave up to 25 creates unrecorded after a crash. Series exceptions keep Google's IDs.
- The core is saved between batches only when more batches remain. `job.created` is already in
  the core. The per-job created file (`createdFileId`) is still read if one exists but is no longer written.
- `events.list` uses `maxResults=2500` (was the default 250). The token-only mint read asks for
  `nextPageToken,nextSyncToken` only.

## Tokens
- An access token is cached until 5 minutes before Google says it expires.
- The forced per-run refresh of other accounts (used to notice revoked access) is skipped while
  the token is under 55 minutes old (`RS_GRANT_RECHECK_MS`). With hourly sync this saves nothing
  but bounds the delay; with "Sync now" clicks it saves one oauth2 call per account.

## Requests per sync (People / Calendar / Drive calls (Drive units) / Sheets)
Fake-Google harness, same data for both builds, same final contacts and calendars.
| Scenario | 0.3.12 | 0.3.13 |
|---|---|---|
| contacts no change (cache warm) | 2 / 0 / 2 (250) / 0 | 2 / 0 / 0 (0) / 0 |
| contacts no change (cache cold) | 2 / 0 / 2 (250) / 0 | 2 / 0 / 1 (200) / 0 |
| contacts 1 change | 7 / 0 / 6 (750) / 2 | 7 / 0 / 5 (550) / 2 |
| contacts 1 change, echo run | 4 / 0 / 5 (700) / 0 | 4 / 0 / 4 (500) / 0 |
| contacts 1 add | 8 / 0 / 6 (750) / 2 | 8 / 0 / 5 (550) / 2 |
| contacts first sync ~3,000, 2 accounts | 132 / 0 / 48 (3660) / 7 | 132 / 0 / 43 (2660) / 7 |
| contacts first sync ~3,000, 4 accounts | 183 / 0 / 64 (4460) / 7 | 183 / 0 / 59 (3460) / 7 |
| calendar no change, 2 accounts | 0 / 2 / 17 (1750) / 0 | 0 / 2 / 0 (0) / 0 |
| calendar 10 changes, 2 accounts | 0 / 12 / 25 (2750) / 1 | 0 / 4 (2 batch) / 10 (650) / 1 |
| calendar 10 changes, echo run, 2 accounts | 0 / 2 / 17 (1750) / 0 | 0 / 2 / 2 (250) / 0 |
| calendar first sync, 2 accounts | 0 / 37 / 53 (5650) / 6 | 0 / 8 (2 batch) / 17 (1000) / 5 |
| calendar no change, 4 accounts | 0 / 4 / 25 (2450) / 0 | 0 / 4 / 0 (0) / 0 |
| calendar 10 changes, 4 accounts | 0 / 34 / 37 (3950) / 2 | 0 / 11 (7 batch) / 15 (900) / 1 |
| calendar first sync, 4 accounts | 0 / 165 / 101 (10900) / 11 | 0 / 16 (4 batch) / 19 (1100) / 5 |

## Still one at a time, and why
- `people:batchGet`: 40 names per call (Google allows 200). It's GET-only, and Apps Script URLs are
  capped at 2 KB. On a first sync of about 3,000 contacts, that's 75 of the 132 People calls.
- `contactGroups.create`: one per new label (no batch method).
- `members:modify`: one per label per batch of up to 200.
- Create fallback: one at a time only after Google rejects a whole batch, to isolate the bad contact.
- `events.list`: one per account per run. The batch endpoint needs one account's token.
- Sheets: a run with changes appends History and Runs separately (two tabs; the Runs reply
  gives the row number the first sync needs).
- A contacts run with changes still downloads the links base and log (400 units), which are too large for the cache.

## Tests
- `npm test` (all files) passes, plus the new `test/compare-0.3.13.test.js`. It runs 0.3.12 from
  `/workspace/rebelsync-src-pre-0.3.13/src` and 0.3.13 on the same scenarios, and compares the final contacts and calendars.
  It checks:
  - no-change warm/cold Drive counts;
  - per-item batch errors;
  - 60 inserts in 2 batches;
  - 6 calendar crash points;
  - core-cache crash points and the downgrade;
  - token freshness;
  - the page spill format.

  `--full` adds the ~3,000-contact first syncs.
- The 17 contact crash boundaries (speed-0.3.9) still pass.

## Rollback
- Back to 0.3.12 (@43): redeploy. Files are unchanged.
  - The old build ignores `rs_core_rev` and the cache.
  - It may ignore the RebelSync IDs on Busy events (they're plain event IDs).
- Forward to 0.3.13 again after a rollback: 0.3.12 writes the core without clearing
  `rs_core_rev`, so a cached core from before the rollback could be read for up to 6 h. Before
  redeploying, either bump `RS_CORE_CACHE_EPOCH` in Store.js, wait 6 h, or run `rsDowngradeState_` (it clears the rev).
