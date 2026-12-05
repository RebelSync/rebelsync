# RebelSync 0.3.27

Copy as separate. Approved by Andrew Rebele on 2026-12-01 after a live test: merging two copied contacts with Google Contacts Merge & fix in one account updates the survivor in the other accounts on the next sync and moves the other copy to Google Contacts trash there, including for two contacts that share only a name. Base: live 0.3.26 (Apps Script version 66). OAuth receiver @4 is not touched.

## Matching

- First sync (`rsMatchAcrossAccounts`): a card whose name alone (tier 3) ties with two or more different contacts in other accounts is no longer held as "could match more than one contact". It is copied as its own contact and listed under "Similar, but copied as separate contacts" with the reason "same name as more than one contact in another account". The contacts it tied with are no longer blocked from its account, so they are copied there too.
- Ongoing sync (`rsFindLinkId_`): a new card whose name alone ties with two or more existing contacts joins none and is copied as its own contact, instead of being counted as not linked.
- Unchanged: same name with different emails or phones was already copied as separate contacts; a unique same name with no conflicting email or phone still links. Ties on a shared email, or on a name plus a shared phone, are still not linked and not copied ("Not linked"). Cards already parked as not linked by an earlier first sync stay parked until a new preview.

## Copy

- Preview, "Similar, but copied as separate contacts": "These look like a contact in another account, such as one with the same name, but RebelSync can't be sure they're the same person, so it copies them as separate contacts. If any are the same person, merge them once in Google Contacts (Merge & fix) in any one account, and RebelSync updates your other accounts on the next sync."
- Preview, "Not linked": now says these match more than one contact by email or phone. The remedy (Merge & fix, then start over and preview again) is unchanged for that case.
- Large-delete confirmation adds: "If you just merged duplicates in Google Contacts, this is expected: RebelSync removes the extra copies from your other accounts. Each one goes to Google Contacts trash and can be restored from the Deleted tab of the History sheet."
- FAQ: "What does the first sync do?" and "Will I get duplicate contacts?" describe the matching and the merge-once-in-any-account cleanup. The advice to run Merge & fix in each account before the first sync is removed.

## Saved data

- No format change. No new property. No scope change. Opening the page still does not start a sync.

## Tests

- `test/copy-separate-0.3.27.test.js`.
