# RebelSync 0.3.13c (built 2026-11-09)

A fix on top of 0.3.13b. No file format, scope, or site change. Rollback is a plain redeploy to @46 (0.3.13b).

## Bug
Google's incremental People feed returns a deleted contact with only its resourceName, etag, `metadata.deleted = true` and a source `updateTime` of **1970-01-01** (docs/clientdata-test-2026-11-09.md). `rsPersonUpdatedMs` turned that into 0. In `rsPlanDeletion_` that made `deleteAt = 0`, so every copy's stored `updated` time counted as "newer than the delete". The rule that a newer edit beats an older delete then **created the contact back in the account that deleted it** instead of trashing the copies. Live: the 19:33 CST poll on 2026-11-09 logged `create:3 trash:0` after 3 hard deletes in a test account.

## Fix
`rsDeleteObservedAt_` in Plan.js: a delete time that is missing or before 2000-01-01 is taken as observed at the run's start (`state.job.startedAt`, set by `rsPlanSlice_` into `RS_PLAN_OBSERVED_AT`, falling back to now). Only a copy edited after that wins over the delete. A real delete time is used exactly as before.

## Other places that compare delete times
- Full re-read (`rsChangesFromFetch_`): missing contacts are already dated "now". OK.
- Merge & fix probes (`rsMergeDeletesFromProbe_`): confirmed deletes are already dated "now". The merge pairing (`rsGoogleMerges_`) does not compare times. OK.
- Edits (`rsPlanEdits_`): deleted contacts never get there. OK.
- Create recovery (`rsRecoverCreates_`): skips deleted contacts. OK.
- Calendar: cancelled events are handled by status. No time comparison. OK.

## Mass delete
`rsMassDelete_` is unchanged. Before this fix, epoch-dated deletes never became trash ops, so the confirmation could not trip; they were silently created back instead. Now they count like any delete: 3 deletes go through, and 30 of 40 wait for confirmation with nothing trashed and nothing created back (tested).

## Tests
`test/delete-time-0.3.13c.test.js` (in `npm test`). The fake Google can now return epoch-dated deletes (`g.epochDeletes`).
- An epoch-dated delete of 3 contacts trashes 6 copies and creates nothing. This fails on 0.3.13b: "nothing created back (0.3.13a created 3)".
- A copy edited after the delete was observed still wins (the contact is created back).
- Real delete times: an edit after the delete wins, and a delete after the edit wins.
- Mass delete still asks first.

## Requests
Same as 0.3.13b per run. A delete now costs one trash batch per account with copies, instead of one create batch in the deleting account.
