# RebelSync 0.3.10 (deployed 2026-11-09 as version 41)

Site / page feedback for Sync now. No contact, Drive, or sync-engine changes.

## Sync now looks and reacts like a real primary action
- **Looks like a button.** Sync now uses the same filled primary style as Approve and sync
  (accent color, hover / focus / active / disabled, slightly stronger weight and shadow). While a
  sync is starting or running it shows a small spinner next to **Syncing…**.
- **Immediate feedback.** Clicking Sync now (or an automatic open-page sync, or Approve and sync)
  disables the control, sets the status to **Starting sync…**, and paints that before the first
  server call. Errors and "already running" show plainly; the button comes back afterward.
- **Status stays live.** Progress polling starts on the first tick instead of waiting 2 seconds.
  The 0.3.9 page continue-chain is unchanged.

## Deploy
- Source of truth: `app/src/Ui.html` (stamp-web regenerates `app/web/app` and `site/public/app`).
- Site Firebase hosting is what rebelsync.com/app serves; that alone fixes the page Andrew uses.
- Apps Script push also updates Ui.html for the /exec HtmlService page and bumps About to 0.3.10
  (`RS_BUILD`). No API or state-format change; rollback of the site alone restores the old button.

Built locally: `ui.js?v=d25ab500cf`. Snapshots: `/workspace/rebelsync-src-0.3.10-built.tgz`, `/workspace/rebelsync-site-0.3.10-built.tgz` (pre-edit site: `/workspace/rebelsync-site-pre-0.3.10.tgz`).
