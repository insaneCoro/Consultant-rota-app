# Release 3.13.0-rc1

Website: `index.html`, new `features.js`, `sw.js`, `manifest.webmanifest`, `icons/header-logo-small.png`. Backend: `Code.gs`.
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
| Notes starting with = + - @ are stored as text, never run as a formula (also in 3.12.1) | - | Yes |
| Public payload no longer carries consultant notes | - | Yes |

## Final polish
- First load is about 2 MB lighter (small header logo); offline and weak-signal opening work reliably.
- The first screen opens with "This week": who is on inpatient, and the chosen consultant's duty.
- Dark mode: follows the phone setting; the moon button in the header changes it on that device.
- Shared week text says when an inpatient post is uncovered, and includes Reserve.
- A failed screen offers "Try again" instead of loading forever.
- Form fields have names for screen readers; dialogs work with the keyboard; pop-ups no longer cover the menu.
- Setup shows backup problems and an overdue weekly backup. Copies from the newest 8 backup days are kept.
- A damaged or outdated holiday list can no longer overwrite the saved one.
- No draft can be published if it changes a week that has already finished.

## Swap rules
- A swap follows the Manual Edit Off-duty rules: eligible, at least three weeks apart (before and after),
  and not in the first week back from leave. Inactive consultants cannot be swapped.
- A second request for the same pair and week is refused while one is waiting.
- A request is refused at approval if either person's duty changed after it was sent.
- A swap draft cannot be published once its week has started.
- A later leave approval, Manual Edit or published draft can still recalculate a swapped week. The admin then
  sees which swaps were changed, and they show as `Overwritten`. The scheduling engine does not protect swaps.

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
46 offline tests (`TZ=Asia/Riyadh node apps-script/tests/run.js`) and a browser run at phone
and desktop sizes with made-up data. Not tested on real Google Apps Script or live data:
Drive copies, the weekly trigger and the permission prompt in particular.
