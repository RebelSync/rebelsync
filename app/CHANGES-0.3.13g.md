# RebelSync 0.3.13g (built 2026-11-11)

App footer links to the privacy policy and terms. UI only: no saved-format, scope or engine change.

Google's OAuth verification checks that the app itself links to its privacy policy. The footer on both the Apps Script page (`src/Ui.html`) and the hosted page (`web/app/index.html`, copied to `site/public/app` by `dev/stamp-web.js`) now reads: "Your contact info never leaves your Google accounts. · Privacy · Terms · support@rebelsync.com", with the tip link still shown only after a first successful sync. Privacy and Terms open https://rebelsync.com/privacy and https://rebelsync.com/terms in a new tab (`rel="noopener"`). The footer is static markup outside `#main`, so it shows on every screen, including the signed-out "Choose the account that owns this sync" screen.

Site: the privacy page published 2026-11-11 said "There is no RebelSync server and no RebelSync database", which the 0.3.6 copy rule (guarded in `test/auth-ui.test.js`) forbids, so `npm test` failed. That sentence is removed; the bullet now reads "RebelSync is free. It runs on Google Apps Script as you." The pre-change page is at `/workspace/privacy-live-pre-0.3.13g.html`.

Test: new `test/footer-0.3.13g.test.js` that both pages carry both links with `target="_blank" rel="noopener"`.
