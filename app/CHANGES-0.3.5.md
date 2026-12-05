# RebelSync 0.3.5

Staging only. No push, no deploy. The six OAuth scopes are unchanged (a test now compares the manifest with `test/scopes-0.3.4.json`). The `/exec` URL and deployment ids are unchanged.

## Why

The 0.3.4 preview on real accounts (main account about 3,000 contacts, second account emptied) showed Fill 14 on the main account, Not linked 116, and Add 2,970. All three came from matching cards inside one account: duplicates in the main account were clustered, one card's fields were copied into the other, and cards sharing a household phone or family email with a different name were held back.

## Matching

- Across accounts only. Two cards in the same account are always two contacts, each with its own link, each copied separately. Extras never contribute fields.
- A card links to at most one card in each other account (one-to-one per account pair), by tier: same `rebelsync_id`; shared email plus compatible names; same full name (or, with no name, the same organization) plus a shared phone; same full name with no conflicting email or phone when the name is unique in both accounts.
- Compatible names: equal after normalization, one card has no name, or every word of the shorter name is in the longer ("Jane" / "Jane Doe", "Jane Doe" / "Jane Q. Doe"). Not compatible: "Jane Doe" / "John Doe", "J Doe" / "Jane Doe".
- A shared phone alone never links. A shared email with clearly different names never links; those cards are copied and listed as "Similar, but copied as separate contacts".
- A real tie (one card could be two different cards in another account) links none of them between those two accounts and copies none of them there. They are listed as not linked with the reason, and later syncs leave them alone. Identical duplicates are interchangeable: one links, the other is copied.
- Every card without a match is copied as is, including cards with no email or phone. With an empty account, the plan creates exactly one copy per source card.
- Ongoing sync uses the same rules for new cards and only considers links that have no card in that account yet.

## Source labels and history

- Created copy: "RebelSync from <source email>". First-sync fill: "RebelSync filled from <email>". Ongoing creates get the "from" label too.
- These are excluded from substance like import labels: never copied, filled, removed, or counted as a change.
- Every first-sync addition is a `fill-add` History row: account, link id, resource name, field, a short hash of the normalized value, source account. `rsUndoAdditionsPlan_` and `rsUndoAdditions_` (Plan.js) are an undo sketch, tested but not wired to the page.

## Review screen and decision panel

- Preview writes the full lists (contacts to add, details to add, not linked, separate) to `preview-<run>.json` in the RebelSync Drive folder; the saved state keeps counts and a file id. `apiPreviewDetails` reads it.
- Decision panel above the account and sync cards: per-account summary, then a sticky action row with **Approve and sync**, **Don't sync** (`apiCancelPreview`: discards the preview, writes nothing, unapproved accounts stay out of automatic sync), **Preview again**, and **Disconnect <email>** for accounts not syncing yet. Lists are collapsible and complete.
- Details to add follow Google Contacts' "Add contact details": "Contact to modify" (account), "Details to add (from <account>)", Dismiss per card. Approve sends the dismissed detail ids. The approval re-plans from fresh data and leaves those details out; the link stores them as dismissed for that account so a later sync does not resurrect them. Adding the detail there yourself ends the dismissal.
- The approval checkbox is gone; one click approves everything.

## Other fixes

- "Scheduled sync may not be running" no longer shows before the first sync has finished (`rsHeartbeatStale_` takes `everSynced`).
- Accurate first-sync wording everywhere ("adds contacts that are missing from an account and adds missing phones, emails, and other details to matching contacts. Nothing is deleted or overwritten. You review it before anything is written.").
- Account rows say "Connected · not syncing yet"; under Preview sync: "Click Preview sync to see what would change before anything is written."
- Interval order: 5 minutes, 1 hour (recommended), 1 day, 1 week, Only when I click Sync now. The default stays 60.
- Progress: "Reading contacts from <email> (1,200 of 3,100) · account 1 of 2", "Checking <email> for changes", "Saving a backup of <email> in Drive", "Comparing accounts", "Writing to <email> (200 of 2,970)".

## Offline acceptance (real list, counts only)

- Full list (3,105 cards) in A, empty B: 3,105 creates into B, each identical to its source card, 0 fills, 0 not linked.
- Four-way split (1,549 / 968 / 831 / 516 cards): adds 1,554 / 2,134 / 2,271 / 2,584, fills 125 / 103 / 94 / 64, not linked 8 / 4 / 6 / 4 (22 total, all "could match more than one contact", caused by duplicate rows in the source list). 19 near misses copied separately.
