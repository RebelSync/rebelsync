# RebelSync 0.3.9 (deployed 2026-11-09 as version 40)

Speed work (A–G), plus removal of the 0.3.8 one-time fix.

## Speed
- **A. Timing logs.** `step` (phase, next, ms) per engine step, `slice` per run call,
  `state-load` / `state-save` / `links-load` with sizes and ms.
- **B. Page continues immediately.** `apiContinueSync` continues a busy run (never starts one).
  The bootstrap payload has `more`. The page (`continueRun`, up to 40 calls) chains after Sync now,
  automatic sync, Approve and Preview. It stops on busy, error or done. The resume trigger stays
  armed as the backstop, and the script lock prevents double runs.
- **C. No deltas = no plan.** When every account's delta read returns zero records (and no full
  read is in progress), planning, the group listing, the ops/links files and the links load are
  skipped, and the new tokens are committed. Echoes of RebelSync's own writes are records, so they
  are still planned and confirmed as no-ops.
- **D. Split state.**
  - `rebelsync-state.json` is the core (≈1 KB): job, tokens, settings-like fields.
  - Links live in `rebelsync-links.json` (compacted base, slim encoding) plus
    `rebelsync-links-log.json` (links changed since the base). `state.links` loads lazily.
  - Slim encoding: a member snapshot equal to the link substance becomes a flag, and empty fields
    and derivable label sigs are dropped. Every link is decoded and compared, with a raw fallback.
  - Save order: changed links (log, or a new base on compaction) first, then the core (which holds
    the tokens). Old base/log files are deleted only after the core points at the new ones.
  - Unchanged core saves are skipped.
  - The plan's links file is now a patch (only changed links).
  - apiSyncNow no longer saves and reloads before running.
  - `schemaVersion: 2` makes 0.3.8 refuse the folder instead of reading "no links" (which would
    create duplicates). 0.3.9 reads version 1 and migrates on the first save.
    `rsDowngradeState_()` writes a version-1 file back for a rollback.
- **E. Token age.** `syncTokens[acc] = {token, at}`. A token older than 6 days forces a full read
  of that account. Tokens without `at` (from 0.3.8) are not forced. The EXPIRED_SYNC_TOKEN
  fallback and the empty-read stop are unchanged.
- **F. Daily audit.** Once a day, after the delta read, each account is listed with
  `personFields=metadata` and compared against tracked resource names and etags, excluding what
  the delta returned. Any drift forces a full read of that account in the same run. A failed
  listing skips the audit. The token-mint listing after a first sync now records current etags.
- **G. INITIALS nicknames** are never read into a contact's details, never copied, and never
  overwritten (a real nickname is added next to them).

## Fixes found while testing
- **No-op plans now commit their links.** In 0.3.8, a plan with zero ops went straight to the
  token and dropped its link updates: echo etags, update times, unlinked cards, and a remaining
  duplicate taking over a deleted card. As a result, all stored etags were stale.
- **Duplicate creates after an interruption** (this was already in 0.3.8).
  - Before: a crash or a lost reply after Google applied `batchCreateContacts` made the next run
    (or `rsFetch_`'s automatic retry) create the contacts again.
  - Now: the link ids are saved as `job.createPending` before the request. The next run lists the
    account and adopts contacts already carrying those RebelSync ids. Creates are only
    auto-retried on rate limits.
- **No full-field update default.** `rsBatchUpdatePeople_` refuses an update without a mask.
  The unused `RS_UPDATE_FIELDS` / `rsUpdateMask_` (0.3.7's 14-field mask) are removed.

## Removed (Andrew ran the initials fix on 2026-11-09; 22 removed)
- `src/Cleanup.js` (RS_FIX_INITIALS, apiFixInitials, rsFixInitialsOffer_, …) and `test/fix-initials.test.js`.
- `fixInitials` in the bootstrap payload; `renderFixInitials`, its About call, and the `.fix` CSS
  (Ui.html → site ui.js/index.html via stamp-web).
- The stored `rs_fix_initials-2026-11` user property is deleted once on page load (`RS_RETIRED_PROPS`).
- History rows "fix-nickname" stay in the sheet as a record.

## Tests
14 suites pass, including the new `test/speed-0.3.9.test.js`:
- encoding round trip, the split files, v1→v2 migration, the downgrade, and 0.3.8 refusing v2;
- C skip with no links read;
- E aged, expired and empty-read handling;
- F clean audit, drift re-read, and skipped audit;
- G;
- B continuation;
- interrupted runs at 8 boundaries;
- a lost create reply.

3,106-contact simulation (backup data) vs 0.3.8: A and B fields are identical for all 3,107
contacts. Links are identical except refreshed etags, and except a newer `updated` time on the
2 contacts the simulation touched.
