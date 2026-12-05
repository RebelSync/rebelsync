# RebelSync 0.3.16 (2026-11-18)

- Wording only, so the home page and the first-sync review match what sync does.
  - Home page (site/public/index.html): the "first sync only adds" line now
    says that after the first sync, edits and deletions sync across accounts,
    deleted contacts go to Google Contacts trash, and they can be restored in
    RebelSync for a year.
  - Review the first sync (Ui.html, web/app/ui.js): new line under the top
    line, in normal text: "After this first sync, edits and deletions sync
    across your accounts. Deleted contacts can be restored for a year." The
    delete sentence under Approve was removed (it now reads only "Copies are
    labeled ...").
- No behavior change, no new scopes, no saved-format change. RS_BUILD and
  package.json 0.3.16.
- Rollback: npx clasp deploy -V 55 -i <web id>, and the same for the API id;
  restore site/public from /workspace/rebelsync-src-pre-0.3.16w.tgz and
  firebase deploy --only hosting.
