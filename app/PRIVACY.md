# RebelSync privacy

RebelSync has no server and no database of its own. It runs on Google Apps Script. Contact data stays in the Google accounts you connect and in files RebelSync creates in the signed-in account's Drive.

## What is stored

- The signed-in account holds refresh tokens for the other Google accounts you connect, in Apps Script user properties. Those tokens are not shown in the page and are not written to the history spreadsheet.
- A Drive folder named RebelSync holds backup JSON taken before the first write, sync state, and a spreadsheet named RebelSync History.
- The spreadsheet lists changes (including names and email addresses, because it is your journal) and a Deleted tab that can recreate a contact for about a year.

## What is not collected

RebelSync does not send contacts or tokens to Andrew Rebele or to rebelsync.com. The page at rebelsync.com/oauth-relay.html only forwards an OAuth code back to your script so Google's multi-account cookies cannot break the connection. It does not keep the code.

Logs written by the script contain counts and statuses, not contact names, email addresses, or tokens. A check that finds nothing to change usually logs nothing; about 1 in 20 logs one timing line (with the random install ID while usage statistics are on).

## Usage statistics

RebelSync records anonymous usage statistics: which steps people complete (such as connecting an account or finishing a first sync), error codes, timings, and rough counts (for example "100-999 contacts"). Each installation gets a random ID (user property `rs_install_id`, with its creation time in `rs_install_at`) that is not linked to your name, email address or Google account; deleting RebelSync data deletes it. The statistics never include names, contact details, email addresses, Google account IDs or tokens. They are written to the project's Google Cloud logs, used only to make RebelSync faster and more reliable, and kept up to 13 months. Anonymous totals, such as daily counts, may be kept longer.

On by default. Settings > Share anonymous usage statistics turns it off, which stops them and deletes the ID; error and run logs are still written. Full wording: https://rebelsync.com/privacy#usage-statistics.

## Access you grant

The signed-in account is asked for contacts, files created by RebelSync, your email address, the ability to install a trigger, and permission to call Google APIs.

Each additional account is asked for contacts and its email address. RebelSync does not request full Drive access.

## How to stop it

Disconnect an added account in RebelSync, or remove RebelSync at https://myaccount.google.com/permissions.

Delete RebelSync data, on the Sync page, removes the Drive folder, the history spreadsheet, and the stored tokens. Removing RebelSync at Google permissions stops access, but it does not by itself delete that Drive data or those tokens. Contacts already written stay in Google Contacts. Google Contacts trash is separate and is kept by Google for about 30 days.

Questions: support@rebelsync.com
