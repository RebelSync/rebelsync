# RebelSync 0.3.13b (built 2026-11-09, not deployed)

One small change on top of 0.3.13a. No Drive file format change, no scope change, no site change. Rollback: a plain redeploy to @45 (0.3.13a).

## What the 19:11 CST Sync now on 2026-11-09 actually was
It was a real change, not a no-change run. `run-complete` at 19:11:47 logged `create: 9`: 3 new contacts in a test account (from the clientData test at about 19:09–19:10) copied to the 3 other test accounts. The manual path already does the same cheap check as the hourly run: `apiSyncNow` → `rsRunLocked_` → `rsBeginDelta_` → one People check per account → `no-changes` with 0 Drive when nothing changed (now enforced by a test).

`"changed": 0` in `state-save` counts **changed links**, not the core. `rsSaveState_` already writes nothing when the core is byte-for-byte the same (0.3.13). Every one of those saves wrote a different core: the plan, the pending creates before each create batch (crash safety: the create recovery needs them), and the results at the end of each web call.

## The waste that was real
`rsApplySlice_` paused whenever less than 15 s of the 18 s web-call budget was left, whatever the batch size. A batch of 3 creates takes about 4 s, so each web call did one batch and ended. The 3-contact run took 5 web calls. Each call boundary cost a core save, and the call that committed the links had to download the links file again.

## Fix
The time a batch needs now scales with its size: `min(15 s, 6 s + 45 ms per contact)`. A full batch of 200 still needs 15 s; a batch of 3 needs about 6.1 s. The crash-safe order did not change: the pending creates are saved before each create batch, the links log is still written before the core, and a trash batch is still saved right after.

## Requests (fake Google with live-like request times, 4 accounts, Sync now plus the page's continue calls)
| Manual sync | 0.3.13a | 0.3.13b |
|---|---|---|
| No change (warm cache) | People 4, Drive 0, Sheets 0, 0 saves, 1 web call | same |
| No change after the cache is wiped | People 4, Drive 1 (200 units), then 0 | same |
| 1 new contact → 3 accounts | 5 web calls, 8 saves, People 23, Drive 13 (1,250 units), Sheets 5 | 2 web calls, 5 saves, People 21, Drive 10 (1,100 units), Sheets 3 |
| 3 new contacts → 3 accounts (the 19:11 case) | 5 web calls, 8 saves, People 20, Drive 13 (1,250 units), Sheets 5 | 2 web calls, 5 saves, People 18, Drive 10 (1,100 units), Sheets 3 |

Calendar: 0 in all of these (it was not due). Drive and Calendar count against the shared Cloud project; People and Sheets count per user.

Left for 0.3.14: when the apply step spans two web calls, the second call downloads the links file again to commit (on the test owner, 4.4 MB, 2 reads). 0.3.14 removes the links file.

## Tests
`test/manual-0.3.13b.test.js` (in `npm test`):
- a manual no-change sync: 0 Drive, 0 Sheets, 4 People (one per account), 0 saves, 1 web call;
- cache wiped (manual, and hourly with `rs_core_rev` also gone): exactly 1 Drive download, then 0;
- an unchanged state saves nothing (also after the links were read), and no save in a real run writes the same core twice;
- a manual 3-contact and 1-contact sync: at most 2 web calls and at most 5 saves (0.3.13a: 5 calls, 8 saves; this fails on 0.3.13a).
