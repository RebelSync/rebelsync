# RebelSync 0.3.6

Fixes from Andrew's live look at 0.3.5. Scopes unchanged.

- **Old previews are never mentioned.** A preview from an older build, or older than a day, is dropped quietly when the page opens (under the user lock; nothing in Contacts changes; its Drive lists file is deleted). The page then says "Ready to preview" with **Preview sync**. The "That preview is out of date" wording is gone.
- **Decision at the top in every state before approval.** Before a preview: a "Set up the first sync" panel (or "Add the new account") with **Preview sync** and **Disconnect <email>** for each account that is not syncing yet. While previewing: the same panel with "Previewing…". With a preview: the 0.3.5 decision panel (Approve and sync, Don't sync, Preview again, Disconnect).
- **How often RebelSync checks and Sync now** are hidden until a first sync is approved (or calendar is approved, or a stopped run needs Continue).
- **Tip line** shows only after a first sync has completed (`everSynced`: approved and at least two accounts baselined). Its dismiss control is a small borderless "Hide" text link (aria-label "Hide tip message").
- **Hosted page styles.** `web/app/index.html` (rebelsync.com/app) now carries the same `<style>` block as `src/Ui.html`. `dev/stamp-web.js` copies it on every `npm test` and copies `index.html` to the site; a test checks they match. In 0.3.5 the hosted page lacked the decision-panel styles.
- **Wording.** Every "no RebelSync server", "no database", and "runs in your account" claim is replaced with: "Your contact info never leaves your Google accounts. RebelSync copies it directly between them." (app header, About, README, site home, FAQ, privacy). A test guards it.
