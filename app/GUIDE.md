# RebelSync guide: behavior, setup and manual tests

The short version is in [README.md](README.md). This file has the detail.

## What a sync does

- **Connect.** The account that opens the web app is primary. Its token is the script token. Each other account is connected with PKCE and a cookieless redirect through `https://rebelsync.com/oauth-relay.html`, the same pattern as the Milestone 0 spike. The relay avoids Google's multi-login error. Refresh tokens live in the primary account's user properties.
- **First sync.** Preview, then decide. The decision panel at the top of the Sync page shows, per account, how many contacts will be added, how many existing contacts gain details, and how many cards are not linked, then **Approve and sync**, **Don't sync**, **Preview again**, and **Disconnect** for an account that is not syncing yet. Below it are full lists (no cap): details to add to existing contacts, in the style of Google Contacts' "Add contact details" ("Contact to modify", "Details to add (from ...)", Dismiss per card), contacts to add, not linked (with the reason and what happens), and near misses copied separately. The first sync adds contacts that are missing from an account and adds missing phones, emails, and other details to matching contacts. Nothing is deleted or overwritten. Before the first write it saves a JSON backup in a Drive folder named `RebelSync` and creates a spreadsheet named `RebelSync History`. **Don't sync** discards the preview and writes nothing; accounts that were never approved stay out of automatic sync.
- **Before approval (0.3.6).** Every state before the first approval keeps the decision at the top: Preview sync (and Disconnect for accounts not syncing yet), then the review with Approve and sync / Don't sync. An old preview from an earlier build is dropped quietly; the page never refers to a preview it does not show. How often and Sync now appear after approval. The tip line appears only after the first completed sync.
- **Source labels.** A copied contact gets the label "RebelSync from <source account email>" in the account it was copied into. A contact that gained details on a first sync gets "RebelSync filled from <account email>". Each added detail is a `fill-add` row in the History sheet (field, a short hash of the normalized value, source account; never the value). These labels are local markers: like Google's import labels they are never copied, filled, removed, or treated as a change.
- **Dismissed details.** A detail dismissed on the review is not added on that first sync. The link stores it as dismissed for that account, so a later edit in the source account does not bring it back. If you add that detail to that account yourself, the dismissal ends.
- **What syncs.** Contacts. One clock checks for changes: every hour (the default and recommended; a consumer account can spend about 90 minutes a day on triggers), every day, every week, or only when you click Sync now. The week is 6 days and 23 hours, so Google's 7-day sync token does not expire from disuse. Opening the page does not start a sync. An expired People sync token (HTTP 410 or EXPIRED_SYNC_TOKEN) is dropped and the next check re-reads that account, then stores a fresh token. A saved interval of 5 minutes is moved to hourly the next time RebelSync runs or the page loads; 60, 1440, and 0 stay as they are. Deleting a contact in any synced account deletes it everywhere (you can restore it for about a year).
- **Conflicts.** If an update is rejected because the contact changed, RebelSync re-reads it. The newer edit wins on the same field. Different fields both stay. A rare contact created on two accounts at the same moment can duplicate; merge it in Google Contacts.
- **Deletes.** Deleting a contact in any synced account deletes it everywhere (you can restore it for about a year). `deleteContact` moves the contact to Google Contacts trash (about 30 days in the Contacts app). The Deleted tab keeps the restore copy. A delete of more than 25 contacts, or more than 5% of that account, waits for confirmation. RebelSync does not merge or dedupe contacts on its own. If you use Google Contacts Merge & fix on two contacts RebelSync already linked, including two with the same email and phone, the surviving contact is updated everywhere and the other contact's copies are moved to trash, where they can be restored. The merged-away contact is not created again. A second card in the same account that was never copied elsewhere stays local: removing it does not delete the shared contact from other accounts. If the incremental feed omits the deleted card, RebelSync reads that card once and, if it is gone, treats the change as the merge.
- **Matching (0.3.5).** RebelSync matches only across accounts, never within one: two cards in the same account are always two contacts (Google's Merge & fix handles those), and each is copied separately. A card links to at most one card in each other account: the same hidden `rebelsync_id`; or a shared normalized email and compatible names (equal, one empty, or every word of one name in the other, such as "Jane" and "Jane Doe"); or the same full name (or, with no name, the same organization) and a shared phone; or the same full name with no conflicting email or phone when that name is unique in both accounts. A shared phone alone never links (a household). A shared email with clearly different names never links. Every card without a match is copied as is, including cards with no email or phone. If one card's name alone matches several different cards in another account (0.3.27), it is not linked: it is copied as its own contact, and the cards it matched are still copied to its account. If any are the same person, Merge & fix in any one account updates the other accounts on the next sync. If one card could match several different cards in another account by email or phone, none of them are linked or copied between those two accounts; they are listed as not linked and stay as they are. Identical duplicates are interchangeable, so one links and the other is copied. Labels (home, work, custom) travel with the value. Each account keeps its own formatting. Contact groups match by name. System groups and Google's automatic "Imported on M/D" import labels are skipped: never copied, filled, or removed.
- **Large sets.** People API batches are at most 200. A run stops around 4.5 minutes, saves its place, and a one-time trigger resumes it. The regular check uses the same user lock and waits its turn. The page shows progress.
- **Not in this version.** Photos. Syncing one group only, one-way sync, and choosing fields.

Contacts that could match more than one person are left unchanged and listed, in full, on the preview. Later syncs leave them alone until a new preview (Start over) links them.

## 1. Google Cloud project

Use a standard project with billing turned off. Do not reuse an Apps Script default project if you need a Web client.

1. Create an OAuth consent screen. External is fine while the app is unverified. Add the scopes listed in `src/appsscript.json`. Users will see an unverified-app warning until Google verifies the client. Say that on the consent screen before they click through.
2. Create an OAuth client of type **Web application**.
3. Authorized redirect URI, exactly one line and no trailing slash difference:

   `https://rebelsync.com/oauth-relay.html`

4. Copy the client id and secret into Script properties later. They are not written in this repo.

A connected account whose saved token does not include contacts is asked to reconnect before the next sync reads or writes.

## 2. Push with clasp

```bash
npm install -g @google/clasp
clasp login
clasp create --type webapp --title "RebelSync" --rootDir src
```

`clasp create` writes `.clasp.json` (gitignored). To attach an existing script:

```bash
cp .clasp.json.example .clasp.json
# set scriptId from the Apps Script project URL
clasp push
```

`.clasp.json` must keep `"rootDir": "src"`. Push uploads code. It does not deploy the web app. Update the existing user-accessing deployment to a new version so the `/exec` URL serves this code.

Link the Apps Script project to your standard Google Cloud project (the one that owns the OAuth client). In the Apps Script editor: Project Settings → Google Cloud Platform (GCP) Project → Change project. The dialog wants the project **number** from the Cloud console (IAM & Admin → Settings on that project). If the script stays on the default Apps Script Cloud project, Drive and Sheets calls return 403 and say the API is disabled in that default project.

Check the pure sync tests on any machine with Node:

```bash
npm test
```

`node dev/preview-server.js` serves a fake UI at `http://127.0.0.1:47653` so the layout can be clicked without Google. It does not sync anything.

## 3. Script properties

In the Apps Script editor: Project Settings → Script properties.

| Property | Value |
| --- | --- |
| `RS_CLIENT_ID` | Web client id |
| `RS_CLIENT_SECRET` | Web client secret |
| `RS_RELAY_REDIRECT` | Optional. Defaults to `https://rebelsync.com/oauth-relay.html` |

## 4. Two web app deployments

Same script. Two deployments. Do not use the `/dev` URL.

**User app** (the link you open):

- Execute as: **User accessing the web app**
- Who has access: **Anyone** (signed-in Google accounts)

The manifest already asks for those settings. Deploy → New deployment → Web app, or Manage deployments → edit → New version. Copy the `/exec` URL and delete any query string. That URL stays the same for people already using it. Do not add `authuser` or `/u/N/`. New setup uses `https://rebelsync.com/app/` instead, so this browser never has to open `script.google.com`. Signing a second Google account into this same browser can still make Google refuse the `/exec` address with "Sorry, unable to open the file at this time." The account number in `/u/N/` is that browser's order, not a stable link to hand out.

**OAuth receiver** (only the relay calls this):

- Execute as: **Me**
- Who has access: **Anyone, even anonymous**

Copy that `/exec` URL. It must stay stable. The receiver only deposits an OAuth code into the script cache. It does not show your contacts. If Google will not offer "Anyone, even anonymous" on that deployment, stop and do not invent a second Apps Script project. Both deployments have to share one script cache.

## 5. Relay on rebelsync.com

Edit `web/oauth-relay.html`. Replace `PUT_ANONYMOUS_DEPLOYMENT_ID` with the receiver deployment id so `RELAY` is the receiver `/exec` URL.

Host the file at exactly:

`https://rebelsync.com/oauth-relay.html`

That URL is the OAuth redirect. It must match the Cloud client and `RS_RELAY_REDIRECT`. The page posts the code to the receiver with cookies omitted, and also `postMessage`s the opener. It does not store the code.

## 6. The automatic check

After contacts are approved, RebelSync installs one hourly `rsPollTrigger` for that user. It installs it again each time the app opens, from `https://rebelsync.com/app/` or from the existing `/exec` page, and it removes extras that call the same handler. A saved interval of 5 minutes is moved to hourly the next time the app runs or opens. A saved interval of 1 day, 1 week, or click-only is left as saved. A long run still chains a single `rsResumeTrigger`.

The trigger runs as the user who approved sync. If Google refuses to create it, the Sync page shows that message and the Apps Script log records `[rebelsync-trigger]` plus the same text. Try again on the Sync page, or open the app again. The page also shows whether automatic sync is on, when the last automatic run was, and when the next one is expected.

## Hosted owner page (0.3.4)

`web/app/` is served at `https://rebelsync.com/app/` and is not linked from the public site. The owner picks an account with Google Identity Services. The page calls the script with `scripts.run`. That call installs the hourly trigger after contacts are approved. The `/exec` web app URL is unchanged and installs the same trigger. Setup for the API executable deployment, the Cloud API, the OAuth JavaScript origin, and Firebase is a manual checklist. Copy `web/app/config.example.js` to `web/app/config.js` and fill in the OAuth client id and the API executable deployment id (public identifiers, not secrets; `config.js` is not committed).

## 7. Test with two accounts

Use two Google accounts you control. Account A is the one that opens RebelSync. Account B is the one you add.

1. Open `https://rebelsync.com/app/` as A. Choose A in the account picker. Approve the unverified-app warning and the scopes. The page should show A's email.
2. Click **Add Google account**. Approve access in the Google window. When it finishes, B is listed on this page.
3. On A only, create a contact that B does not have. On B only, create a different contact. On both, create a contact with the same email and put a phone number on only one of them. Also create the same full name on both with no email and no phone (unique in each account, so they link). Create two people on A who share only a home phone (they must stay two contacts).
4. Click **Preview sync**. The decision panel shows adds both ways, one contact gaining the phone under "Details to add to existing contacts", and zero deletes. The household pair is copied as two contacts.
5. Click **Approve and sync** (or Dismiss the phone card first to test dismissals). Drive should gain a `RebelSync` folder, backup JSON, and `RebelSync History`. Contacts should appear on the other account with the label "RebelSync from <A or B>", and the filled contact should carry "RebelSync filled from <account>". Existing names and numbers should keep their formatting. Nothing should be deleted.
6. Change a phone on A. Click **Sync now** (or wait for the hourly trigger). The phone should show up on B without duplicating the contact. The Sync page should say automatic sync is on.
7. Change A's biography and B's email on the same person before the next sync. Both changes should remain.
8. Delete a contact on A. After the next sync it should leave B, sit in Google Contacts trash, and appear on RebelSync's Deleted tab. **Restore** should recreate it.
9. Confirm the consent screen asks only for the scopes listed below.

A third account is previewed again before RebelSync writes to it. Until you approve that preview, absence on the new account does not delete anyone.

If a run is large, the page should show progress and then continue by itself within a minute or two. The hourly trigger does not start a second run while the lock is held.

If a first sync stops on "Updating contacts" and the Triggers page shows a disabled one-shot `rsResumeTrigger`, deploy this version and open the web app as the same owner. Do not preview again. The open page continues that run from the saved op index. Contacts already created are not created again. The Runs row for that run moves from `backup` to `applying`, then `done`.

## Limits worth knowing

- An execution stops near 4.5 minutes and resumes. Six minutes is the platform cap.
- People API writes are sequential, at most 200 contacts per call. `connections.list` asks for the same field mask, page size, sync-token flag, and `READ_SOURCE_TYPE_CONTACT` on every page. Those parameters have to match the call that minted the token.
- Updates send the contact-source etag from `people.get` / `batchGet`. A mismatch is re-read once and merged.
- A consumer account can spend about 90 minutes a day on triggers. The default check is hourly. An empty check should be one list call per account (0.3.22 sends them together) and usually writes no log line; about 1 in 20 writes one `run-summary` line with `outcome: "quiet"` and `w: 20` (0.3.23), so the total of `w` estimates all runs.
- **Usage statistics (0.3.23).** Settings > Share anonymous usage statistics, on by default (`rs_settings.usageStats`, missing means on). When on, `src/Usage.js` writes one log line per event (`install_created`, `connect_ok`, `connect_fail`, `reconnect_needed`, `disconnect`, `preview_shown`, `approve`, `first_sync_done`, `restore_used`, `setting_change`, `change_main`, `delete_data`, `breaker_tripped`, `run_error`) and one `active-day` line per UTC day, each with `iid` (the random install ID, user property `rs_install_id`), buckets (0, 1-9, 10-99, 100-999, 1k-9k, 10k+) and fixed codes only. Off stops these lines and deletes the ID; run and error logs continue.
- Google can change APIs and quotas. A new deployment of a hosted script reaches everyone who uses that deployment. If the primary account is compromised, refresh tokens for the connected accounts are in its user properties.

## Scopes

Primary script (`appsscript.json`):

- `https://www.googleapis.com/auth/contacts`
- `https://www.googleapis.com/auth/drive.file`
- `https://www.googleapis.com/auth/userinfo.email`
- `https://www.googleapis.com/auth/script.scriptapp`
- `https://www.googleapis.com/auth/script.external_request`

Secondary accounts, requested by the OAuth client:

- `https://www.googleapis.com/auth/contacts`
- `https://www.googleapis.com/auth/userinfo.email`

`drive.file` is only the primary account, and only for the RebelSync folder and spreadsheet. There is no full Drive scope and no directory scope.
