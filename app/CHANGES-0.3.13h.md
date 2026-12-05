# RebelSync 0.3.13h (built 2026-11-11)

Two fixes. No new OAuth scope (`appsscript.json` unchanged). No saved-format change: nothing new is stored, no key is added, renamed or removed. Other contacts are never read.

Guiding rule for syncing: if in doubt, change nothing.

## 1. A repeat rule with any end is copied exactly
- `rsCalendarClipRecurrence_` (CalendarPlan.js) used to add `;UNTIL=<12 months ahead>` to every repeat rule, including "weekly, 10 times" (`COUNT=10`). A rule with both COUNT and UNTIL is invalid (RFC 5545), so Google could refuse that Busy block. It also shortened an UNTIL later than 12 months ahead.
- Now any rule with `COUNT=` or `UNTIL=` is copied unchanged. Only a rule with no end at all gets the 12-month UNTIL.
- Checked, unchanged: the window check (`rsCalendarIntersectsWindow`) and link/seen-ID trimming (`rsCalendarEventEndMs_`) use the source's rule, never the copy's, and keep a link until the source series ends. Copies are removed through their links (source deleted, declined, free, all-day, moved out of the window, calendar turned off), never by searching a date window, so a copy that runs past 12 months is still removed with its source (tested).
- Existing copies made by an earlier build (with a clipped or added UNTIL) get one update to the exact rule at the next calendar run. As a side effect, a long UNTIL series no longer gets rewritten as the window moves forward.

## 2. Google's 25,000-contact limit skips that account's new contacts for the run
- Google answers a create on a full account (25,000 contacts, Google Contacts trash included) with HTTP 429 `RESOURCE_EXHAUSTED`, QuotaFailure "FBS quota limit exceeded." RebelSync retried every 429, so one full account stopped the whole sync.
- New `rsContactLimit_` (Http.js) recognizes that reply. It is not retried. A real rate limit (ErrorInfo `RATE_LIMIT_EXCEEDED`, "Quota exceeded for quota metric …"), a bare 429, or anything that does not clearly match is retried as before.
- Per account, per run (Engine.js `rsApplyCreates_`): after the first limit reply, every remaining create to that account is skipped for the rest of the run with no further request. The flag is in memory only (`RS_CONTACT_FULL`, reset with the other per-execution memory), never saved. A run that continues in a new execution, and the next run, make one create request to that account first and stop again if it is still full. Updates to that account's existing contacts, and all other accounts, continue.
- Trade-off: the limit reply to a batch (up to 200) counts as full, so an account a few contacts short of 25,000 can skip a batch that would partly fit. The note says the account has reached the limit; it is, within one batch.
- What the user sees: one History row for the account ("This account has reached Google's 25,000-contact limit (contacts in Google Contacts trash count too). RebelSync is not adding contacts to it for the rest of this sync; the Sync page shows how many were skipped. …"), not one row per contact. The Sync page's existing line "Skipped in the last run: N contacts" now stays after the run ends: `contactSkipped`/`groupSkipped` (existing keys in the existing `job.counts`) are carried into the finished job. Before, they were cleared when the run finished, so the line only showed mid-run. The next run resets them, as before.
- Too-large contacts (`DATA_TOO_LARGE`, per-contact skip since 0.3.13e) still get one History row each, naming the contact: "Google wouldn't save this contact: it is too large. …"
- Not lost: a skipped contact stays as it is in its own account and is not marked as synced to the full account (the link drops that member, as for any failed create). When it is next edited, or after Start contacts sync over, a sync with room adds it. The limit's reply shape is from public reports; not yet seen on our test accounts.

## Tests
`test/fixes-0.3.13h.test.js` (in `npm test`):
1. Rule handling: COUNT and UNTIL in any position or case kept, including UNTIL in 2030; open-ended rule ends at the window; EXDATE untouched; never COUNT and UNTIL together.
2. End to end against a fake Google that refuses COUNT+UNTIL: "weekly, 5 times", an UNTIL-2030 monthly series, "weekly forever" and a one-off are all copied, the first two exactly; the next run rewrites nothing; deleting the 2030 source removes its copy. (Fails on 0.3.13g.)
3. Classifier: limit and too-large not retried; real rate limit, bare 429, mixed reply and 403 userRateLimitExceeded retried.
4. Full account with 1,000 pending creates: exactly 1 create request in the run, 1 History row, Sync page count 1,000 after the run; the other account gets all 1,000; the full account's own contact still syncs out; the next run makes at most 1 create attempt; an update to the full account goes through; once there is room, an edited skipped contact is added once.
5. A too-large contact: only it is skipped, named in History.
6. A real rate-limit 429 is retried and then succeeds.

Changed tests: `calendar.test.js` asserted the old COUNT+UNTIL output; it now asserts the exact rule. `compare-0.3.13.test.js` ignores the UNTIL the 0.3.12 snapshot added to COUNT rules. The fake Google gained `g.maxContacts = { account: n }` and `g.strictRrule` (both opt-in).

## Rollback
`npx clasp deploy -i <web id> -V 51` and `npx clasp deploy -i <API id> -V 51` (0.3.13g). No data change to undo.
