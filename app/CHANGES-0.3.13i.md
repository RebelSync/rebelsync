# RebelSync 0.3.13i (Apps Script version 53, 2026-11-12)

- Engine.js rsRunLocked_: when a sync's contacts part finishes in a call (first
  call, the page's follow-up apiContinueSync, or a resume-trigger slice) and
  calendar sync is due, the calendar update starts right then (log event
  "calendar-after-contacts"). With more than 8 s left it runs in the same call;
  otherwise it is left busy, so bootstrap "more" stays true (page keeps calling
  apiContinueSync) and the resume trigger stays armed. Before, a follow-up call
  (continue only) could not start it, so the calendar part waited for the next
  scheduled sync. Previews never start calendar work.
- Includes the web-client Ui.html changes (connect refresh, preview result) for /exec.
- No new scopes, no saved-format change. RS_BUILD and package.json 0.3.13i.
- Test: test/fixes-0.3.13i.test.js (fails on 0.3.13h: "Busy copy on the main account").
- Rollback: npx clasp deploy -V 52 -i <web id>, and the same for the API id.
