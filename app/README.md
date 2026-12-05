# RebelSync

RebelSync keeps contacts in sync across the Google accounts that belong to one person. A phone added to a contact in your work account shows up in your personal account.

It is free. Licensor: Andrew Rebele. License: [FSL-1.1-ALv2](LICENSE), which becomes Apache-2.0 two years after each release. Also see [PRIVACY.md](PRIVACY.md) and [TRADEMARKS.md](TRADEMARKS.md). The software is provided as is, without warranty. Back up first.

## How it works

- **No central server.** RebelSync is a Google Apps Script web app. Each user runs it as themselves, signed in to their own Google account, so no RebelSync-operated service receives their contacts. The only thing hosted elsewhere is a static page on rebelsync.com. It forwards the Google sign-in reply for a newly connected account to the script (`web/oauth-relay.html`).
- **Your contact info never leaves your Google accounts.** Contacts are copied from one of your accounts to another through Google's own APIs. RebelSync keeps its bookkeeping in the main account: a `RebelSync` folder in its Drive (sync state and backups) and a `RebelSync History` spreadsheet listing every change. It uses `drive.file`, so it sees only files it created.
- **One main account.** The account that opens RebelSync is the *main* account. It runs the sync on a clock (hourly by default) with Apps Script triggers. Each other account is connected once with Google sign-in (PKCE). Its refresh token is kept in the main account's user properties.
- **First sync, then both ways.** The first sync is a preview you approve. It adds missing contacts and missing details, and never deletes or overwrites anything. After that, edits and deletes sync both ways. On the same field, the newer edit wins. Each linked contact carries a hidden `rebelsync_id` so it is recognized later.
- Never touched: Other contacts and photos.

More detail (matching rules, deletes, limits, scopes, manual tests): [GUIDE.md](GUIDE.md).

## Requests per sync

Measured in the fake-Google harness (`test/lib/fake-google.js`, see `test/perf-0.3.22.test.js`), hourly poll, real token code. The figures are for 2 accounts unless noted.

| Run | People API | Drive API | Sheets API | Sign-in (token / tokeninfo) | Log lines |
| --- | --- | --- | --- | --- | --- |
| Nothing changed | 1 change check per account (sent together) | **0** (1 if the cache was cleared) | 0 | 1 refresh per connected account, tokeninfo once a day | **0** |
| One contact edited | about 9 | 5 | 1 (History + Runs together; plus 1 tab-ID read every 6 hours) | same | full detail + 1 summary |
| The run after a write (its own echo) | 1 per account | 0 | 0 | same | 0 |

With 4 accounts, a no-change run is 2 HTTP round trips (token refreshes together, then the change checks together) where 0.3.21 made 10.

**Charged to the Cloud project:** Drive calls count against the Google Cloud project's quota. People calls do not. Sheets calls count toward the project's per-minute Sheets limit. The design rule is that a no-change sync costs 0 Drive calls and one change check per account. There is no shared store between accounts: a second RebelSync main on the same account is noticed from the `rebelsync_id` stamps a sync already reads, at no extra request.

## Architecture

```
            ┌──────────────────────── main Google account ────────────────────────┐
 browser ──▶│ Web.js (doGet, api*) ──▶ Engine.js (runs in slices, one user lock)   │
            │        ▲                    │  Plan.js / Match.js / Merge.js (pure)  │
 triggers ─▶│ rsPollTrigger, rsResume     │  PeopleApi.js ──────────────▶ Google   │
            │                             └─ Store.js ──▶ Drive folder + History   │
            │ Auth.js: secondary tokens   Mains.js / Move.js: two mains, change    │
            └──────────────────────────── main (from stamps only, no shared store) ┘
 rebelsync.com/oauth-relay.html  ──(sign-in reply only)──▶  OAuth receiver deployment
```

A run reads every account (incremental sync tokens after the first time), plans the writes as pure functions, saves the plan, then writes in batches. A trigger run stops at about 4.5 minutes and resumes from where it saved. A run keeps going as long as each slice makes progress. After three slices in a row with no progress, it stops and the page says how to fix it.

### File map

| Path | Role |
| --- | --- |
| `src/appsscript.json` | Manifest: scopes, web app settings, URL allowlist |
| `src/Web.js` | `doGet` and every `api*` call the page makes |
| `src/Ui.html` | The page (also copied to `web/app/ui.js` for the hosted page) |
| `src/Engine.js` | Runs: preview, backup, plan, apply, sync tokens, triggers, progress, stall stop |
| `src/Plan.js` | Pure planning: first sync, ongoing changes, deletes, size limit, foreign stamps |
| `src/Match.js`, `src/Merge.js`, `src/Normalize.js` | Pure matching, merging, normalizing |
| `src/PeopleApi.js` | People API calls and contact groups (labels) |
| `src/Store.js` | Drive folder, state files, History spreadsheet, cache |
| `src/Audit.js` | Daily safety checks on incremental reads |
| `src/Auth.js` | Main account, secondary sign-in (PKCE + relay), tokens, disconnect |
| `src/Http.js` | Fetch with retries; error classifiers |
| `src/Config.js` | Build id, constants, logging (quiet when nothing changed, 1 in 20 quiet runs sampled) and redaction |
| `src/Usage.js` | Anonymous usage statistics (Settings switch, on by default): fixed events, buckets, fixed codes, random install ID |
| `src/Mains.js` | Two mains on one account (choice after a foreign-stamp stop), stopping a sync, changed or lost main |
| `src/Move.js` | Change main account (this main stops; the new main starts its own sync) |
| `web/oauth-relay.html` | Static relay page hosted at rebelsync.com |
| `web/app/` | The hosted owner page (`rebelsync.com/app/`), calling the script through the Execution API |
| `test/` | Node tests; `test/lib/fake-google.js` is an in-memory Google (People, Drive, Sheets) |
| `dev/` | `stamp-web.js` (cache-busting and the `web/app` copy), a local UI preview server |
| `CHANGES-*.md` | What changed in each build, and why |

## Run the tests

You need Node 18 or later. No Google account or network is needed.

```bash
npm test
```

This runs every file in `test/` against the fake Google, including request-count budgets (for example, a no-change sync must make 0 Drive calls). `node dev/preview-server.js` serves the page with mock data at http://127.0.0.1:47653.

Note: `npm test` first runs `dev/stamp-web.js`, which rewrites `web/app/ui.js` from `src/Ui.html`. If a `../site/public/app` folder exists next to this repo, it copies the hosted page there too.

## Deploy with clasp

You need your own Google Cloud project with an OAuth client (Web application) and its redirect URI set to the relay page. The full checklist is in [GUIDE.md](GUIDE.md) (sections 1–6).

```bash
npm install -g @google/clasp
clasp login
cp .clasp.json.example .clasp.json   # put your scriptId in it (this file is not committed)
npm test
clasp push                           # uploads src/ (rootDir), does not deploy
```

Then, in the Apps Script editor:

1. Add Script properties `RS_CLIENT_ID` and `RS_CLIENT_SECRET` (your OAuth client).
2. **Deploy → Manage deployments → edit → New version** on the existing *user app* deployment (execute as the user accessing it). Updating that deployment keeps its `/exec` URL the same for existing users. Do not change the separate *OAuth receiver* deployment.
3. For the hosted page, copy `web/app/config.example.js` to `web/app/config.js` and fill in the client id and the API executable deployment id.

Never commit a client secret, a script id, or tokens. `.gitignore` covers `.clasp.json`, `.clasprc.json` and `web/app/config.js`.
