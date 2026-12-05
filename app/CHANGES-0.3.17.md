# RebelSync 0.3.17 (2026-11-18)

Sign-in relay hardening (security review: /workspace/security-0.3.16/SECURITY-REVIEW-0.3.16.md).

- oauth-relay.html (site and template):
  - Removes the code and state from the address bar and history at once (history.replaceState).
  - Sends postMessage to https://rebelsync.com only.
  - Checks the state and code format before forwarding.
  - Shows fixed error messages.
  - Inline style moved to a <style> block; hash-based CSP meta tag.
- site/firebase.json:
  - Relay: strict CSP (default-src 'none', sha256 script/style, connect/img only script.google.com and script.googleusercontent.com, base-uri/form-action 'none', frame-ancestors 'none') and Referrer-Policy: no-referrer.
  - Site-wide: nosniff, X-Frame-Options DENY, frame-ancestors 'none', Referrer-Policy strict-origin-when-cross-origin, Permissions-Policy, HSTS 1 year.
- Auth.js:
  - The pending sign-in record (rs_oauth_<state>) is deleted right after the token call, whatever the result (single-use).
  - Expired records are swept when a new connection starts.
- Receiver deployment @4 and the RELAY id are unchanged. No new scopes. No saved-format change (only removes stale pending sign-in keys).
- Any edit to the relay's inline script or style needs new sha256 hashes in both the meta tag and firebase.json.
- Rollback: both deployments to the 0.3.16 version; restore site from /workspace/rebelsync-src-pre-0.3.17.tgz and firebase deploy --only hosting.
