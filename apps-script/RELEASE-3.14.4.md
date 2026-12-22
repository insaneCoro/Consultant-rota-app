# CTU ROTA 3.14.4

Automatic backup once a month instead of every week.

- The installed Friday trigger stays. It makes a copy on the first Friday of the month and skips the others. A failed or incomplete backup is tried again the next Friday. Nothing has to be run in the Apps Script editor.
- A manual backup counts for its month. "Back up now" always makes a copy.
- "Overdue" now means more than 38 days without a backup. The newest 8 backup days are still kept.
- No sheet, engine or fairness change.
