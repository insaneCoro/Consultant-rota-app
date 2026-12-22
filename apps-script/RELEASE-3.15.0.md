# 3.15.0: requests that check themselves, and simpler screens

The main Rota tab, the scheduling engine and fairness are unchanged.

## Backend
- A request that overlaps the same person's waiting or approved leave is refused, and so is one longer than a year.
- At most 50 leave requests can wait at once (flood protection, not a leave limit).
- Leave notes and approval notes are no longer sent to the public screens. A consultant sees only the reply to a rejected request.
- New: `withdrawLeaveRequest` and `withdrawSwapRequest`, only while the request waits. The row stays, with status `Withdrawn`, and the action is in the history.
- `LeaveRequests` gets one new column at the end, `ChangedFrom`: the dates first asked for. It is added by itself on the first use. Existing rows are not touched.
- Approval is refused if the consultant changed the dates after the list was opened, or if the request is no longer waiting.

## Website
- Five buttons: Rota, Leave & swaps, Requests (with a count), Edit, Admin.
- Leave & swaps: one name, automatic check of the team's leave, one list of your requests, withdraw.
- Requests: how many consultants would be left, soon-starting leave, changed dates.
- Edit: opens on the current week, one tap per duty.
- Admin: a short menu with one page each. Setup, Fairness, Leave map, Holidays and History are inside it.
- The phone's back button goes to the previous screen. The rota refreshes when the app is reopened after five minutes.

The website also works with backend 3.14 until this version is deployed; withdrawing is hidden until then.

## Going back
Point the web app at the previous deployment version. The extra column is ignored by older code. Withdrawn requests stay withdrawn.
