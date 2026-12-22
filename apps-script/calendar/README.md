# CTU Rota Calendars

A separate Apps Script project that keeps one Google calendar per consultant equal to the live rota. It reads the public rota once an hour and corrects only the entries that differ. It cannot change the rota, and Google allows it to edit only the calendars it made.

## Setting it up
1. Run the GitHub workflow "Backend" on `main` with action `calendar`. The first run makes the project and prints two IDs. Save them as `project.json` in this folder (`{"scriptId":"...","deploymentId":"..."}`) before running it again; without that file another project is made.
2. In script.google.com open "CTU Rota Calendars", choose `setup`, press Run and allow access.
3. Open `https://script.google.com/macros/s/<deploymentId>/exec` on a phone and try the links.
4. Put that address in `CALENDAR_HELPER_URL` in `features.js` and release the website. While it is empty, the website offers the calendar file as before.

## Good to know
- Finished weeks are left alone. Coming weeks follow the latest official rota.
- An unreadable or empty rota changes nothing. A whole day of failures is reported by Google to the owner.
- If a phone does not accept the link, the owner can share that calendar with the person's Google address in Google Calendar.
- To stop: run `stopUpdates`. The calendars stay until they are deleted in Google Calendar.
