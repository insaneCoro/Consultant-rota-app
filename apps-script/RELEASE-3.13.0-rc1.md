# Release 3.13.0-rc1

Website: `index.html`, new `features.js`, `sw.js`. Backend: `Code.gs`.
The scheduling engine is not changed.

## What is new
| Feature | Where | Needs new backend |
|---|---|---|
| Fairness table (main admin) | Fairness tab | No |
| Year leave map | Fairness > Leave map | No |
| Pending-draft banner; errors stay on screen | Everywhere (admin) | No |
| Draft comparison | Banner / versions table "See changes" | Yes |
| Holiday cover | Fairness > Holidays | Yes |
| Swap requests | Request Leave tab; Fairness > Swaps | Yes |
| My schedule, calendar file, share week | Latest Rota tab | No |
| Backups | Setup tab | Yes |
| New PINs: 6-8 digits, no easy patterns (old PINs still work) | Admin | Yes |
| Public payload no longer carries consultant notes | - | Yes |

## Data changes
- One new sheet, `SwapRequests`, created automatically. No existing sheet or column changes.
- Holidays are stored as one row in `Settings`.

## Deploy
1. Make a manual copy of the database spreadsheet.
2. Website first: merge to `main`. New screens that need the backend say so until step 5.
3. Apps Script: keep the current Code.gs text somewhere, then paste the new one and save.
4. In the editor, run `installWeeklyBackup` once and approve the permission prompt
   (scheduling a weekly trigger is a new permission). Check the "CTU ROTA Backups"
   folder in Drive has a copy. If `appsscript.json` lists `oauthScopes`, first add
   `https://www.googleapis.com/auth/script.scriptapp`.
5. Deploy > Manage deployments > edit > New version.
6. Check the footer shows `Backend 3.13.0-rc1`.

## Check after deploying
- Fairness tab and Leave map open and the numbers look right for one consultant.
- Send one test swap, Preview effect, then Reject.
- Setup > Back up now.

## Roll back
- Backend: Manage deployments > choose the previous version. The `SwapRequests` sheet can stay.
- Website: revert the merge commit.
- Publish or delete any swap draft before rolling back.

## Testing
28 offline tests (`TZ=Asia/Riyadh node apps-script/tests/run.js`) and a browser run at phone
and desktop sizes with made-up data. Not tested on real Google Apps Script or live data:
Drive copies, the weekly trigger and the permission prompt in particular.
