# 0.3.11 UI pass (built and tested, not deployed). Approved by Andrew Rebele on Nov 9, 2026 at 2:12 PM CST

Files: app/src/Ui.html (style, markup, script), app/web/app/index.html + host.js (copied into site/public/app by dev/stamp-web.js),
site/public/{index,faq,privacy,terms,license}.html, site/public/style.css, site/firebase.json, favicon assets in site/public,
app/src/Web.js (one line: .setFaviconUrl). UI test updates: test/auth-ui.test.js, test/render-sync.test.js.

App
- Header: the 25-word tagline is gone. The owner line now reads "<email> · main account". On /exec only, it adds "Not you? Sign out of Google and reopen RebelSync."
- Tabs: Sync · Deleted · Settings. Tabs are hidden until sign-in, Deleted is hidden until a sync has run, and About became Help inside Settings.
- Sync tab is one column:
  - Before approval: a numbered setup card (1 Add accounts, 2 Choose what to sync, 3 Preview). With one account, Preview explains "Add another Google account first."
  - Decision card: summary table, Approve and sync / Don't sync, Preview again as a text link, and one note line. Disconnect moved to the account rows.
  - After approval: a status card with the headline ("Synced …", progress, or error), one schedule line plus a "Change" link to Settings, then Sync now, then History.
  - The Accounts card follows.
- Removed repeats: "Last check" appeared twice, the progress message appeared twice, and the delete warning appeared 3 times. Sync errors no longer show in the red banner on the Sync tab. "Your decision/next step is at the top" lines removed.
- Settings tab:
  - What to sync and How often (both after the first approval).
  - Phone region, isolated in appendRegionSetting(). To drop it, delete the function and its one call.
  - Main account (move flow).
  - Help: approved line, behavior, FAQ and support links, license, version, diagnostic.
  - Collapsed "Start over or delete RebelSync data".
- "Expire sync tokens" button removed from the UI. apiExpireSyncTokens stays in the backend.
- Deleted tab: local time with zone, plus "deleted in <account>". Empty state reads "Nothing deleted yet."
- Tip: the inline line shows only in the idle success state, not while syncing or after an error. The footer link reads "Leave a tip" and is hidden until a sync has run.
- Accessibility: outline-button border #8a8a8a (3.5:1); 8 px radius on every button; one focus-visible outline for all controls; status has role=status and aria-live; progress bars have labels; Disconnect, Reconnect, and Restore have aria-labels; [hidden] is always enforced.
- The error button label stays "Continue" because Engine.js messages say "use Continue" (see HANDOFF).
- Hosted gate copy is 15 words instead of 40.

Site
- Home: 450 words down to about 300. One lede and CTA, then 4 steps with the unverified-app note folded in, safety, access, and contact. Both buttons still point at the script.google.com /exec URL, per Andrew.
- FAQ: reordered. "Is it free?", the tip question, and "What does it cost?" merged into one section; the old anchors #free and #support still resolve.
  The Settings-tab paths for Change main account and Delete RebelSync data are updated.
- "RebelSync copies it directly between them" removed everywhere: home, FAQ, privacy, and the app.
- Removed from hosting: /spikes/oauth-relay.html and /how-it-works.svg (nothing links to them), plus the /spikes/** header rule in firebase.json.
  Copies are in /workspace/snapshots/removed-public/.
- Favicon set added to site/public, with head links on every page and app/index.html. Ui.html via Web.js .setFaviconUrl("https://rebelsync.com/favicon-32.png").
