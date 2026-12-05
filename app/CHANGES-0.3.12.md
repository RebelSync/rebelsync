# 0.3.12 (UI only). Deployed Nov 9, 2026 at 3:27 PM CST; Andrew Rebele approved in chat at 3:25 PM CST

- Disconnect is now an inline muted link on the account's status line ("Connected · Disconnect"), with aria-label "Disconnect <email>".
  It opens an inline confirm: "RebelSync stops syncing it and removes its access. Its contacts stay as they are. Adding it back later needs a new preview."
  apiDisconnect is called only from the confirm's Disconnect button; Cancel closes the confirm.
- The History link is always blue (no visited purple) and is aligned with Sync now.
- The /exec header hint "Not you? Sign out of Google and reopen RebelSync." is on its own small muted line.
- Files: app/src/Ui.html, app/web/app (stamped into site/public/app), test/auth-ui.test.js (new confirm-step test). No backend or data changes.
- Apps Script version 43. Web and API deployments are @43, and the receiver @4 is untouched. Site ui.js?v=bf3ba3e980.
- Rollback: point both ids back to @42 (a plain redeploy, same state format) and restore /workspace/rebelsync-site-pre-0.3.12.tgz.
