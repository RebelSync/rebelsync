# RebelSync 0.3.11 backend: data format and step removal (deployed 2026-11-09 as version 42)

Approved for build by Andrew Rebele on Nov 9, 2026 at 2:12 PM CST. This file covers the backend
(app/src, except Ui.html). For the UI pass, see CHANGES-0.3.11-ui.md. Both ship as ONE release.

## Data format
- **Permanent Google account ID.** Each account record in `rs_accounts` gets `gid`, the userinfo v2
  `id`. It comes in the same reply and under the same scope already used, so no new scope is needed.
  - When an account is connected again, a matching `gid` keeps the old `accountId`, and with it
    every link, even when the address changed at Google. The email in the record is updated.
  - When no `gid` is on record yet, the email decides, as before. A different Google account
    that reuses an old address gets a new accountId.
  - Older accounts are backfilled silently: secondaries on their next token refresh (one userinfo
    read, once), and the primary on its next userinfo read (cached 1 h). An ID on record never
    changes. The backfill applies only when the email matches the record.
  - `gid` is not sent to the page.
- **Calendar store.** `state.calendar.links` and `seenIcal` moved from the core to
  `rebelsync-calendar.json` ({kind, enc 1, compat 1, at, links, seenIcal}).
  - The file is loaded on first use and written only when changed, before the core.
  - Users without calendar sync get no file.
  - An account move's copy writes its own file and never deletes the old owner's.
  - Trimmed to the sync window: each link has `endMs` and each seen iCal ID holds its event's
    end time (-1 means a series with no end). Entries that ended before the window start (7 days
    back) are dropped at plan time. 0.3.10 entries (value 1) get one year.
  - A dropped past link leaves its past Busy copy in place, which is the same as before. If such
    an old event is later moved into the future, it gets a new copy.
- **Version markers.**
  - The core is `schemaVersion 3, compat 3`. Links base/log and the calendar file carry
    `enc 1, compat 1`.
  - Rule: a build refuses (reads nothing, writes nothing) any file whose `compat` is newer than
    its own version, or one with no `compat` and an unknown version. Unknown fields are kept on
    write (core, links log, calendar file).
  - Version 1 and 2 cores are read and migrated on the first save.
  - **Rollback:** 0.3.10 refuses version 3. Run `rsDowngradeState_()` (target 2: the calendar
    goes back inline) before pointing the deployments back. `rsDowngradeState_(1)` gives the
    0.3.8 format.

## Housekeeping (daily, with the audit; never fails a run)
- Checks that the folder and the History sheet still exist, so the rest of the day trusts the
  stored IDs.
- Deletes working files (delta-, ops-, links-, deletes-, trash-ops-, cal-*, preview-) older than
  2 days that the state doesn't point at.
- Deletes first-sync `backup-*` files after 30 days, with one History row: Op "housekeeping",
  "Deleted N first-sync backup files older than 30 days (from YYYY-MM-DD).".
- `deleted-*` restore copies are never touched.
- Plan files (ops/links) that do get written are deleted when the run finishes. 0.3.10 left them
  behind.

## Steps removed (Andrew's rule: only steps that are needed or useful)
- **Drive and Sheets:**
  - No folder check before each Drive create, and no spreadsheet GET before each append. The
    stored ID is trusted; on a 404 it is checked and the request retried once. The first sync
    and the daily audit verify.
- **Fetch:**
  - Delta pages stay in memory. A save turns them into inline pages in the core (48 KB total
    max) or a file (spill). First-sync backup pages are always files.
  - No core save after each fetched page, and none per mint page.
  - Pages are never read back within a call.
- **Planning:**
  - The ops list and the links patch are inline in the core when small (≤ 48 KB), otherwise one
    file. Both are kept in memory for the call.
  - No core save after planning.
  - The contactGroups list is read once per account per call, shared by planning and writing.
- **Writing:**
  - Exactly one save before each create batch (createPending), which also records the plan and
    earlier results. A plan with no creates is saved once, before its first write.
  - No save after create, update, label or recovery steps; they ride on the next save or the
    final one.
  - Kept: the save after a trash batch (without it, a crash would add its Deleted rows twice),
    the bounded group-retry saves, the batchGet before updates, the links log save, the final
    core save (tokens last), and the heartbeat.
- **Sheets:**
  - Runs: no row for runs that changed nothing. Otherwise one append at the end, with no lookup
    GET (rsFindRunRow_ removed), no existence check and no mid-run updates. A failed run gets one
    row (status error). The first sync still writes its "backup started" row and fills it in at
    the end.
  - History: no existence check. Rows are buffered and appended once per call (also on the error
    path).
- **Progress:**
  - `rs_progress` is never rewritten unchanged. In-loop updates are written on a phase change,
    otherwise at most once a second.
  - The record now also carries `jobPhase` and the calendar fields, so `apiProgress` answers
    without loading the state. It loads the state only for preview_ready or
    needs_delete_confirm, or for an old-format record.
  - Response fields are unchanged.
- **Triggers:**
  - getProjectTriggers at most once per call (cached, updated on create and delete).
  - Resume trigger: armed once, about 2 minutes ahead (`fireAt` recorded), and kept while at
    least 30 s ahead. Idle runs with no armed resume trigger list nothing.
  - Poll trigger: the full check (listing) runs when the wanted schedule differs from the stored
    signature, once a day (`rs_poll_checked_at`), or when a recurring schedule has not run for
    twice its interval. Otherwise the stored signature is trusted.
- **Reply payload:** calls that just ran pass their state to rsBootstrapPayload_ (no reload).

## Wording
- The error button reads "Try again" (Ui.html), and the two Engine.js messages say "use Try again" to match.

## Not changed: phone region (see the report)
Numbers without + or 00 still use the region setting. Switching to Google's `canonicalForm` was
measured and is not safe as a drop-in (counts in HANDOFF).

## Tests
- New test/data-0.3.11.test.js covers:
  - markers, refusal, and unknown fields;
  - calendar store migration, laziness, trim, move, and rollback;
  - gid connect, rename, reuse, and backfill;
  - housekeeping;
  - Runs and History rules;
  - empty and one-contact step counts;
  - the apiProgress shape and no file reads;
  - resume arm once.
- test/speed-0.3.9.test.js: 18 crash boundaries, up from 8. They include:
  - the pre-create save, before and after;
  - the 2nd and 3rd create batches (batch size 1, including a crash after the 3rd create before
    any save);
  - an update-only plan's save, before and after;
  - spilled ops/links files and a spilled page across a pause;
  - an inline page across a pause;
  - links log, compaction, token commit, and History append.
- The harness resets per-call memory before each simulated call, as Apps Script does.
- Full `npm test` (16 suites, with stamp-web) passes with the UI pass included.
