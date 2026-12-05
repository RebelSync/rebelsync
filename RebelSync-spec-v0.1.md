# RebelSync - Build Specification (v0.1)

Owner: Andrew Rebele. Domain: rebelsync.com. License: MIT. Status: ready for implementation; Milestone 0 spikes are required first.

## 0. Instructions to the builder

You are building RebelSync from scratch. No prior code exists. This document is the full context.

- Priority order when requirements conflict: (1) never lose user data, (2) no server cost that grows with users, (3) simplicity for the end user, (4) features.
- Items tagged **[VERIFY]** are assumptions about Google platform behavior that have NOT been confirmed. Do not build on them until Milestone 0 confirms them against the official docs and real test accounts. Record each result (confirmed / false / partly) in docs/SPIKES.md. If one is false, use the stated fallback or stop and ask.
- Do not invent API behavior. Check the current official docs for the People API, Calendar API v3, Drive API v3, Apps Script, and the Apps Script OAuth2 library.
- Keep all decision logic in pure, unit-tested functions behind interfaces so it can run against in-memory fakes. Apps Script glue stays thin.
- Work in small increments. Every milestone has exit tests (section 15).

## 1. Product

RebelSync keeps contacts and calendars in sync across several Google accounts that one person controls (consumer Gmail and Workspace). It is free, open source, and runs entirely on Google's infrastructure through Apps Script. Its differentiator is safety: preview before any change, a change journal, and one-click undo.

Non-goals for v1: syncing between different people (see section 17), non-Google providers, a mobile app, contact photos, tasks, push/instant sync, and any server or analytics we operate.

## 2. Hard constraints

- C1. No server we operate. All code is Apps Script, the UI is HtmlService, and all data lives in the user's own Google account.
- C2. Always execute as the visiting user (web app deployed with "Execute as: User accessing the web app"). Never run user work as the owner.
- C3. The Cloud project has billing disabled. No paid services. No network calls except Google endpoints (googleapis.com, oauth2.googleapis.com, accounts.google.com).
- C4. Data preservation: no write without a journaled before-image; no automatic hard deletes; deletion propagation is off by default.
- C5. No telemetry. Logs contain ids and counts, never contact or event content.
- C6. Minimal scopes; request optional scopes only when the feature is enabled.
- C7. Open source with a clear "back up first, no warranty" notice.

## 3. Scenarios

- S1. The same contacts in a personal Gmail, a work Workspace account, and a second Gmail, kept identical (two-way), including groups.
- S2. A work calendar appears as "Busy" in the personal calendar (one-way), and personal events appear as Busy in work (a two-way pair).
- S3. The Workspace directory is copied into a contact group so it is available in consumer accounts.
- S4. The user makes a mistake in the rules, opens Runs, clicks Undo, and everything returns to its prior state.

## 4. Architecture

Components: Web UI (HtmlService, in the browser) -> server functions (Apps Script, running as the visiting user) -> Google REST APIs via UrlFetchApp using per-account bearer tokens.

Modules: auth, api (People, Calendar, Drive clients behind interfaces), store, engine (fetch, link, diff, plan, execute), safety (journal, snapshots, undo, breaker), scheduler, ui.

Account roles: the signed-in Google account is the **primary**; its token comes from ScriptApp.getOAuthToken() (scopes declared in appsscript.json). Additional accounts are **secondary**; each authorizes through the OAuth2 library flow and its refresh token is stored in the primary user's UserProperties. All API calls go through getAccessToken(accountId) so primary and secondary accounts share one code path.

Stages: Stage A (build now) uses one standard Cloud project with the consent screen set to External / In production / unverified (about a 100-user cap and a warning screen). The OAuth client ID and secret are read from Script Properties so anyone can self-host with their own project. Stage B is the same code once Google-verified (section 18).

## 5. Authorization

Scopes: contacts, calendar, drive.file, userinfo.email, script.scriptapp, script.external_request (all under https://www.googleapis.com/auth/). Optional, requested separately: directory.readonly for the directory snapshot. [VERIFY V7: classification of each scope as sensitive, non-sensitive, or restricted. Avoid any restricted scope; never use the full Drive scope.]

Secondary account flow: the UI's "Add account" opens the OAuth2 library authorization URL with access_type=offline and prompt=consent select_account. Use one library service per account named rs_<accountId>, with the property store set to UserProperties. After the callback, fetch the userinfo email and register the account. [VERIFY V1: the callback executes in the primary's session, so the token lands in the primary's UserProperties even though a different Google account granted consent.] Fallback if false: section 19.

Look up the official Apps Script OAuth2 library ID in its README; do not guess it.

Disconnect: call the token revoke endpoint and delete the stored token. A failing refresh (invalid_grant) sets the account to "reconnect" and pauses every rule involving it; never skip silently. If the primary's own consent is revoked, the UI shows "reauthorize".

## 6. Storage and data model

Tiers: (a) UserProperties for tokens, lock, heartbeat, and pointers (limits: 9 KB per value, 500 KB total). (b) A visible Drive folder "RebelSync", created via drive.file, holding config.json, links.json, baselines/<accountId>.json, journal/<runId>.json, snapshots/<yyyy-mm-dd>/..., queue.json, runs.json.

Keep baselines as fingerprints {resourceName, etag, hash, updated}, not full records. Full before-images go only into the journal. Cache reads in memory per execution and write each file once per chunk.

Entities (JSON):

- Account {accountId, email, role(primary|secondary), status(ok|reconnect|error|paused), features{contacts,calendar}, addedAt}
- Rule {ruleId, type(contacts|calendar), a{accountId,scope}, b{accountId,scope}, direction(one_way_ab|two_way), mode(preview|additive|full), deletePolicy(off|quarantine), conflictPolicy(keep_both|newest|a_wins), calendar{detail(busy|title|full), filters, windowPastDays, windowFutureDays}, enabled}
- Link {linkId, type, members[{accountId,resourceName,etag,hash,lastSyncedAt}], frozen, baseline}
- JournalEntry {entryId, runId, ts, accountId, resourceType, resourceName, op(create|update|quarantine|restore|delete_own_copy|revert), before, after, etagBefore, etagAfter, status(planned|applied|failed|reverted)}
- Run {runId, startedAt, endedAt, mode, planCounts, appliedCounts, status(running|done|partial|aborted|needs_approval|reverted)}
- Task {taskId, runId, op, payload, attempts, status}
- ReviewItem {itemId, kind(conflict|ambiguous_match|breaker|edit_after_sync), refs, createdAt, resolved}

Version every stored file format with a schemaVersion field.

## 7. Sync engine

Pipeline per rule per tick: FETCH -> NORMALIZE -> LINK -> DIFF (3-way against the baseline) -> PLAN -> CHECKS -> (APPROVE if preview) -> EXECUTE (write-ahead) -> UPDATE BASELINE.

- Fetch incrementally with API sync tokens; do a full listing on the first run or when a token expires (HTTP 410). Treat an empty or errored fetch where the baseline is non-empty as a failure: abort the run, never interpret it as a mass deletion.
- The plan is deterministic and idempotent: plan, execute, then plan again must yield an empty plan.
- Execute in chunks. Before each chunk is applied, persist its journal entries (status planned) to Drive. After each API success mark the entry applied; on failure mark it failed and continue or abort according to the error class.
- Time budget: stop starting new chunks at 240 s elapsed; persist the queue and cursors; resume on the next tick. Use LockService.getUserLock() so only one tick runs per user.
- Retry 429 and 5xx with exponential backoff and jitter, honoring Retry-After. Use UrlFetchApp.fetchAll for parallel reads only within a safe concurrency [VERIFY V5].
- Fast path: a tick with no changes must finish in seconds, to protect the daily trigger budget on consumer accounts.
- Backfill (first sync) is a normal queue that drains across ticks and days. The UI shows progress ("1,200 of 3,400 contacts").

## 8. Contacts

API: People API. List with people.connections.list (personFields for the synced fields, requestSyncToken=true). Write with createContact and updateContact (requires the current etag and updatePersonFields), and use batch endpoints where available (batchCreateContacts, batchUpdateContacts). [VERIFY V3: batch limits, quotas, and per-minute write rates.]

Synced fields: names, nicknames, emailAddresses, phoneNumbers, addresses, organizations, birthdays, events, urls, relations, imClients, biographies, userDefined, memberships. Excluded in v1: photos, "Other contacts", system-managed fields.

Identity stamp: write a clientData entry with key rebelsync_id = linkId on every synced contact. [VERIFY V3: clientData is writable on contacts.] Fallback: a userDefined field named "RebelSync ID".

Linking (first sync, and any contact without a stamp), in priority order:

1. Existing stamp.
2. Exact match on lowercased email.
3. Exact match on E.164-normalized phone (the user sets a default region in Settings).
4. Name-only match: create a ReviewItem (ambiguous_match). Never auto-merge on name alone.

A contact matching more than one counterpart also becomes a ReviewItem.

Merge (after linking, 3-way against the baseline): multi-valued fields are unioned by normalized value. For single-valued fields, if only one side changed since the baseline, take that side; if both changed to different values, apply conflictPolicy (default keep_both: leave both sides unchanged and create a ReviewItem). A first link has no baseline: union, and never overwrite a non-empty value with another.

Groups: use the contactGroups API. Rules can scope to all contacts or to named groups. Missing groups are created in the target with the same name. Membership changes sync like fields. Exclude system groups.

Deletes: detected from baseline absence or sync-token deletion markers.

- deletePolicy off (default): record the deletion as a ReviewItem only.
- deletePolicy quarantine: add the counterpart to the group "RebelSync Quarantine" and remove it from synced groups. Keep for 30 days (configurable), then list it under "Ready to purge". Purge only by explicit user action.
- Never call a hard delete automatically. When an edit and a delete conflict, the edit wins.

## 9. Calendar

API: Calendar API v3 via REST. A rule maps a source calendarId to a target calendarId. Secondary accounts are accessed directly with their own token; no calendar sharing is required.

Fetch: events.list with syncToken for incremental sync. The API does not allow sync tokens together with timeMin/timeMax and some other filters, so sync everything and filter by window locally. [VERIFY V4.] Use singleEvents=false so series stay series.

Markers: extendedProperties.private keys rebelsync_link and rebelsync_origin on every copy.

Copy by detail level: busy = times, recurrence, timezone, summary "Busy", visibility private, transparency opaque; title = adds the source summary; full = adds description and location. Never copy attendees. Never send invitations (sendUpdates=none). No reminders. Guests cannot modify.

Direction: one_way_ab copies A to B only. two_way links event pairs, and an edit on either side propagates by link. In one-way rules, manual edits to a copy are reverted at the next sync and journaled.

Loop prevention: events carrying a rebelsync marker are copies and are never treated as new originals. Two consecutive runs of a two-way rule must create zero events.

Cross-account de-duplication: if the same meeting was invited to both accounts, the two events should share an iCalUID. [VERIFY V4.] Before creating a copy, look up the target index by iCalUID; if found, link instead of copying.

Conflicts: default newest (by the updated timestamp); optional a_wins.

Recurring events: sync the series with its recurrence rule; sync exceptions (recurringEventId + originalStartTime) as overrides; sync cancelled instances as cancelled exceptions. Provide an "expand to single events within the window" fallback mode for problem series.

Filters per rule: skip declined by me, skip all-day, skip free/transparent, skip private, title include/exclude text.

Window: default 7 days past and 90 days future (max 365). Events outside the window are untouched, and leaving the window is never a deletion.

Deleted source events: delete only the RebelSync-created copy (journaled with its before-image), and only if deletePolicy permits; otherwise create a ReviewItem.

## 10. Safety system (the core feature; build it first)

1. **Modes per rule:** preview (no writes; produce a plan) -> additive (create, and fill empty fields only; no overwrites, no deletes) -> full (per policy). New rules start in preview. The user approves the first plan, then chooses a mode. Promotion is always explicit.
2. **Write-ahead journal:** see section 7. The journal alone must be sufficient to undo any run.
3. **Snapshots:** before the first write to any account, and daily when changes occurred: a full JSON export of contacts in scope, and of events in the window for calendars. Retention default 30 days (minimum 7), size-capped with compaction. Provide "Restore from snapshot" as a separate recovery tool that does not depend on the journal.
4. **Circuit breaker**, checked on the full plan before any of it executes: status needs_approval if planned deletes/quarantines exceed max(25, 5% of in-scope records) or total changes exceed max(100, 20%). Also abort on an empty or errored fetch (section 7). Thresholds are configurable.
5. **Undo**, by run or by single entry, in reverse order. Undo of an update writes the before-image using the current etag. Undo of a create quarantines the contact (or deletes the calendar copy RebelSync made). Undo of a quarantine restores. If a record changed since the journal's after-state (etag differs), do not overwrite it: create a ReviewItem (edit_after_sync) and ask. Undo is itself journaled. After an undo, affected Links are frozen so the next tick does not re-apply the same change; the user unfreezes deliberately.
6. **Kill switches:** global pause and per-account pause. Auto-pause a rule after 3 consecutive failed ticks.
7. **Review queue:** conflicts and ambiguities wait for the user, and nothing is applied to them meanwhile.

## 11. UI spec

Single-page web app, IFRAME sandbox mode, no external assets, vanilla JS (no framework required), all server calls via google.script.run. Sanitize all contact and event text before rendering; never put data into innerHTML.

Screens:

- Home: a status line ("Healthy - last sync 8 min ago", or the problem in plain words), the accounts list, and Add account.
- Wizard (below).
- Rules: a table with dropdowns and a plain-English readout per rule, for example "Events in Work appear as Busy in Personal. Changes in Personal do not flow back."
- Preview/Approve: counts, sample items, and what will not change.
- Runs & Undo.
- Review queue.
- Settings: interval, retention, region, quarantine days.
- Diagnostics: a copy-able redacted report.
- About/Privacy.
- Danger zone: delete all RebelSync data and revoke tokens.

Wizard: (1) sign in, and in Stage A explain the unverified-app screen in advance; (2) add accounts; (3) choose goals ("Keep contacts identical", "Mirror calendars as Busy", "Both"), which generate Rules from recipes; (4) pick calendars and groups from lists fetched from each account; (5) Preview; (6) Approve, which creates a snapshot and starts in additive mode. Targets: the first account in under 10 minutes and each extra account in under 5.

## 12. Scheduling

One time-driven trigger per user, created on first approval, runs tick(). Default every 15 minutes (selectable 5/10/15/30/60).

- tick: take the lock, refresh the heartbeat in UserProperties, process the queue, exit.
- Watchdog: when the UI opens and now minus lastTick exceeds 3x the interval, show a warning and a Repair button that recreates the trigger. A missing trigger cannot be repaired from another account. [VERIFY V2: a web app running as the visiting user can create a time-driven trigger that later runs as that user and can read that user's UserProperties.]
- Optional email alerts via MailApp to the primary address, at most one per type per day, for: reconnect needed, breaker tripped, repeated failures.
- Adaptive back-off: lengthen the interval if daily runtime use passes 70% of quota.

## 13. Quotas to design around

Quotas change; read the current values from the official docs at build time. Known design constraints:

- 6 minutes per execution -> 240 s budget and a resumable queue.
- Trigger runtime of 90 min/day on consumer accounts (6 h on Workspace) -> fast no-op ticks.
- UrlFetch calls of about 20,000/day on consumer accounts -> incremental sync, batching, a call counter, and a stop at 80%.
- Properties limits of 9 KB per value and 500 KB total -> tokens and tiny state only.
- Simultaneous executions of 30 per user and 1,000 per script -> randomized timing and one tick per user via the lock. [VERIFY: how the per-script limit is counted for a shared published project.]
- Apps Script built-in service daily creation caps should not apply to raw REST calls, but People and Calendar API per-minute quotas do -> pace writes and back off. [VERIFY V5.]

## 14. Security and privacy

- Calls only to Google endpoints. No eval and no remote scripts. Escape all rendered data.
- Server functions validate every input and confirm the caller is the signed-in user.
- Tokens live only in UserProperties, are never logged, and are never sent to the UI.
- Logs hold ids and counts only. Diagnostics redacts emails and names.
- PRIVACY.md must say plainly: RebelSync has no server; data stays in the user's Google accounts; how to revoke access and delete everything.
- "Delete all data" removes the Drive folder and revokes every stored token.

## 15. Repo, tooling, and tests

TypeScript with clasp, bundled (esbuild or rollup) to Apps Script. appsscript.json declares the scopes, the web app settings (executeAs USER_ACCESSING, access ANYONE), and the OAuth2 library dependency.

Suggested layout:

- src/core (pure logic): normalize, match, merge3way, plan, breaker, journal, undo, calendar_map
- src/gas: auth, people_api, calendar_api, drive_store, triggers, webapp
- src/ui
- test/: unit tests, in-memory fakes, fixtures
- docs/: SETUP.md (self-hosting), PRIVACY.md, SAFETY.md, SPIKES.md, MANUAL_TESTS.md, CONTRIBUTING.md
- LICENSE (MIT)

Define interfaces ContactsApi, CalendarApi, Store, Clock, and Auth, implemented both by real clients and by in-memory fakes that mimic etags, sync tokens, rate limits, and failures.

Required tests:

- Normalization and matching tables.
- 3-way merge properties: never loses data, and behaves as specified on conflicts.
- Plan idempotence: plan, apply, plan again gives an empty plan.
- Apply then undo returns the exact original state (against the fakes).
- Crash injection between every step of the write-ahead sequence.
- Time-budget cutoff and resume.
- Breaker thresholds and empty-fetch abort.
- Calendar loop test: two runs of a two-way rule create zero new events.
- iCalUID de-duplication.
- Quarantine lifecycle and purge-only-on-request.
- Token failure pauses the affected rules.

Manual checklist on throwaway accounts (docs/MANUAL_TESTS.md), including a seeded 3,000-contact backfill and a script killed mid-run.

## 16. Milestones (in order; each has exit tests)

- **M0 Spikes:** resolve every [VERIFY] item and write docs/SPIKES.md. Gate: V1 and V2 must pass, or the fallback in section 19 is adopted before continuing.
- **M1 Foundations:** store, journal, snapshots, undo, breaker, fakes, and a trivial one-way additive contacts sync between two test accounts. Exit: the undo round-trip and crash-injection tests pass.
- **M2 Contacts complete:** linking, 3-way merge, groups, conflicts, quarantine, and quota-aware backfill.
- **M3 Calendar:** busy/title/full detail, two-way sync, loop prevention, de-duplication, recurrence, and filters.
- **M4 UI:** wizard, status and diagnostics, scheduler, and watchdog.
- **M5 Directory snapshot** (optional scope).
- **M6 Hardening and release:** docs, README, SETUP, SAFETY, open-source release.
- **M7 Verification prep** (section 18).

## 17. Later: sharing between people

Each person runs their own RebelSync and they exchange a shared subset through a Drive file shared with native Drive sharing. Out of scope until M6 is stable, but do not preclude it: keep Link and journal formats versioned.

## 18. Verification stage (Stage B)

Prerequisites:

- A standard Cloud project with a second owner and billing off.
- The verified domain rebelsync.com with a public homepage and a privacy policy hosted on it.
- Complete consent screen metadata.
- Written justification for each sensitive scope, including why a narrower scope is not enough.
- A demo video showing the consent flow and how each scope is used.
- Scopes frozen, because any change means re-verification.

Workspace admins can still restrict sensitive scopes, but a single stable client ID is easy for them to allow-list.

## 19. Open risks and fallbacks

- **V1 fails (callback or token placement):** use a per-account agent model. Each account opens the web app and authorizes itself, and the agents exchange changes through a hub file in Drive shared natively between accounts. The hub carries normalized records and tombstones, and each agent keeps its own journal and undo.
- **V2 fails (web app cannot create user triggers):** use a bound-script template per account with an installable trigger.
- **V3 to V5 (API limits differ):** adjust chunk sizes and pacing. If People batch endpoints are unavailable, write sequentially.
- **V6 (drive.file folder visibility or permission problems):** keep state in the app data folder and use a visible folder only for snapshots.
- **V7 to V9:** record in SPIKES.md and revise the scope plan. V8 covers whether the OAuth2 library works with this web app setup and whether refresh tokens stay long-lived for an In-production, unverified app. V9 covers how triggers behave when authorization is revoked.

Risks to state honestly in the README: Google can change APIs or quotas; an update to the hosted version reaches all its users; if the primary account is compromised, the tokens for connected accounts are exposed.

## 20. Definition of done (v1)

A user can sign in, connect two or more accounts, preview, approve, and see contacts and calendars sync per the rules. Any run can be undone. No automatic hard deletes exist. All tests in section 15 pass. The docs exist. The project runs with billing disabled and no server of ours.
