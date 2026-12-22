# CTU ROTA backend 3.14.2

Backend only. No sheet, engine or fairness change.

- The whole rota is prepared together with the start page from the same sheet reads, and kept until something changes. "Show the whole rota" and the first "My weeks" no longer rebuild it.
- A copy that was built while somebody saved a change is never used.
- The Google address no longer serves the old Index page. It shows a note with the website address. That page could call functions that are not in the API list, two of them without a sign-in.
- Removed the duplicate whole-rota builder and the code that served the old page.
