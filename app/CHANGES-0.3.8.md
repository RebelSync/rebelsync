# RebelSync 0.3.8 (deployed 2026-11-09 as version 39)

## Never rewrite what isn't changing
- Updates send only the fields that change. Linking a contact (first sync) sends only the hidden RebelSync id (`updateMask=clientData`).
- When a field is written on an existing contact, its entries are sent back exactly as Google returned them: same order, labels, types, metadata (primary), country codes, email display names, phonetic names and note format. RebelSync only:
  - appends new entries (fill),
  - relabels the one entry whose label another account changed,
  - removes entries whose value another account deleted (ongoing sync).
- Never removed or merged: emails with no @, Gmail dot variants, capitalization variants, exact repeats, text in phone fields ("Skype: ..."), nickname types, addresses with a country code but no country.
- A first sync never replaces a text-only or year-only birthday, and the preview doesn't offer to.
- A nickname whose text another account changed drops its old type (e.g. INITIALS).
- New contacts are still built from the source's details (unchanged).

## Progress and stage names (from the 0.3.8 draft)
- Counts move as soon as Google accepts each batch.
- Stages: "Adding contacts to X", "Linking contacts in X (n of m). This adds a hidden RebelSync id. Names, numbers, and other details are not changed.", "Adding missing details in X", "Updating contacts in X", "Moving deleted contacts to trash in X".

## One-time fix: initials nicknames (src/Cleanup.js)
- About → "One-time fix: initials nicknames" → Check (dry run) → Remove them. Shown only to the account it was made for, until done.
- 22 contacts, identified by resourceName plus a SHA-256 hash of the expected value (no names or values in the code). It updates only `nicknames`, only when the current value still matches, with the current etag. Other nicknames are kept. A stale etag is retried per contact. Each removal gets a History row (`fix-nickname`).
- No new scopes.

## Tests
- test/preserve-0.3.8.test.js: anonymized real-world shapes through stamp, fill and ongoing updates.
- test/fix-initials.test.js.
- Checked locally against the 3,106-contact backup: 3,106 stamps sent `clientData` only; 0 writes for unchanged contacts; 8,647 fill writes kept every original entry exactly.
