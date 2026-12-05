# RebelSync 0.3.13a (built 2026-11-09, not deployed)

One-line fix on top of 0.3.13. No Drive file format change. Rollback is still a redeploy to @43 (0.3.12) or @44 (0.3.13).

## Bug
Live no-change runs on 0.3.13 logged `state-load` with `"cached":0` every time (17:33 and 18:33 CST on 2026-11-09, and earlier UI loads). Each paid 200 Drive units to download the core, even though nothing changed.

## Cause
`rsCoreRevSet_` (which puts the core in the cache and writes `rs_core_rev`) ran only at save. `rsLoadState_` refilled the cache after a Drive download only when `rs_core_rev` was already set. After the 0.3.13 upgrade, no-change syncs never save the core, so `rs_core_rev` was never created, every load was a cache miss, and the miss path never warmed the cache.

## Fix
On a cache miss, after a successful Drive download:
- if `rs_core_rev` is already on record, refill under that rev (same as 0.3.13);
- if it is missing, call `rsCoreRevSet_` on the downloaded text (put the cache entry, then set the property — the same crash-safe order a save uses after Drive).

## Budget
A no-change sync with a warm cache: **0 Drive calls**. After a cold miss (or a missing rev), the first load pays one download and the next no-change sync pays 0.

## Tests
- `npm test` includes a regression: clear `rs_core_rev`, run two consecutive no-change syncs; the second must make 0 Drive calls. That assertion fails on 0.3.13 source.
