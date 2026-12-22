# CTU ROTA 3.14.0-rc1

The scheduling engine and the fairness logic are unchanged. No sheet or column changes.

## Front page
- Two blocks instead of five: this week, then the coming weeks. "My weeks" is a switch in the same list.
- On a phone each week is a short row. With several teams, a week opens on a tap.
- The team list now offers "All teams" or one team. The chosen consultant's name is highlighted.

## New
- "Your rota changed" card after an amendment, for the consultant chosen on that device.
- Swap status under the swap form.
- Admin: to-do card, history in plain words with the weeks each version changed.
- Warning before a leave decision that would undo an approved swap.
- Warning before a setting leaves a sub-team to one consultant or nobody.
- Setup: health check and a test of the newest backup. Neither changes the rota.

## Fixed
- Cancel in a reason box no longer approves, rejects, voids or restores.

## Faster
- Archiving a version needs one row update less and no column resizing.
- "My weeks" opens from the copy on the device while the rota is unchanged.
- Performance Diagnostics separates the total wait from the time Google needed.

## Removed
Unused backend code: getRotaWeekView, getRotaVersions, getLatestRotaWindow_, getLatestRotaViewForWeekRange_ and the old startNewRota endpoint.

"Clear Generated Rota" (the Danger Zone) is gone completely: the app can no longer wipe rota history.

## Order of release
1. Press "Back up now".
2. Publish the website. It also works with the 3.13 backend; new parts say they need 3.14.
3. Replace Code.gs in Apps Script and deploy a new version of the existing deployment.
4. Check that the header shows Backend 3.14.0-rc1, then run the health check.

To go back: deploy the 3.13 version again in Apps Script and revert the website commit. The data needs no change.
