# contact-diff.js (read-only, offline)

Checks whether RebelSync 0.3.7's full-field rewrite (the stamp writes) changed contacts.
It never contacts Google. It prints counts and opaque ids (`c_<hash of resourceName>`) only, never names, emails, phones, or other values.

- `node contact-diff.js risk backup-*.json`: which contacts had data a full rewrite could drop or reorder. If 0, nothing could have been lost.
- `node contact-diff.js csv --before backup-*.json --after contacts.csv`: compares the backup with a Google Contacts "Google CSV" export. It covers phonetic names, nicknames, text birthdays, email/phone order, and primary. It can't see email display names, HTML notes, address country codes, or other hidden sub-fields.
- `node contact-diff.js diff --before backup-*.json --after now-*.json [--ids]`: exact, per contact, on every rewritten field. It needs current People API JSON (option b: a read-only diagnostic run by the account owner).
- `node contact-diff.js csvrisk contacts.csv`: a first pass from an export alone.

Test: `node test/contact-diff.test.js` (synthetic; simulates the deployed 0.3.7 rewrite with the real app code).
Delete any real backup or export from the box after the check.
