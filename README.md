# Ledger – goals, pantry and finance planner

`npm install && npm start` → http://localhost:8003. `npm test` runs the test suite.
Layout: `src/services/*` domain classes, `src/app.js` REST API, `public/` vanilla frontend (one file per view in `public/js/views`).

Editing: every goal, progress entry, event, item, unit, purchase and consumption entry has Edit/Delete. Purchases and consumption are the source of truth; stock, batches and price history are rebuilt from them after each change.

Planning: work is planned in whole numbers (`src/services/taskplanner.js`). Weekly amounts are split over Mon-Sun weeks, then apportioned to each day's available hours (Finance > Settings > Plan availability); whole-number amounts use largest-remainder rounding. Set a day to 0 to exclude it. Higher priorities start early in the week when rounding ties.

Logging never changes today's plan: today is planned from the progress at the start of the day. Later days, weeks, months and years are replanned from actual progress.

Calendar subscription: `GET /calendar.ics?token=...` is a read-only iCalendar feed (planned work per day, deadlines, starts, events, suggested shopping trip). Get the private link from Calendar > Subscribe. The token is stored in the `settings` table and is part of JSON exports.

Relative priorities: when adding a goal, `src/services/priority.js` compares it with existing goals (nearest priority first, one level at a time) and updates other goals' priorities only as needed. Editing a goal still sets its number directly.

Finance: accounts accrue interest monthly (compounding) in current balances, forecast and history. A savings account with an end date pays its balance, interest included, to the default account and is closed (kept for history). Savings goals (amount by date) feed the automatic target surplus unless one is entered under Settings. History rolls each account forward from its recorded snapshots (`balance_history`).

Receipts: groceries are entered as receipts (Finance > Receipts) with a required store, items typed freely (new items are created), a price per line, and discounts per item or for the whole receipt (amount or percent, shared over the lines). Price statistics (Finance > Store prices) use what was really paid per unit: same-item same-store inflation index, price level per store, and a trip recommendation that trades store savings against `trip_cost` per extra visit.

Accounts and security

- First start: the page asks you to create the administrator account. Data from before accounts existed (`data/planner.db`) is handed to that account.
- Accounts and sessions live in `data/auth.db` (scrypt-hashed passwords, hashed session tokens). Every user's data lives in its own database, `data/users/<id>.db`; a request only ever touches the logged-in user's database.
- The administrator can create accounts (also further administrators), reset passwords and delete accounts under "Accounts".
- Sessions: HttpOnly + SameSite=Strict cookie, 30 days at most, 7 days idle. Login is rate limited (5 misses per user and address, 20 per address, 15 minutes). State changes must be same-origin JSON.
- By default the server listens on 127.0.0.1 only. To use it from other devices set `HOST=0.0.0.0` and put HTTPS in front of it (set `TRUST_PROXY=1` behind a proxy, `COOKIE_SECURE=1` to force secure cookies). Other settings: `PORT`, `DATA_DIR`.
- The calendar feed has no login: `/calendar.ics?u=<user id>&token=<secret>`.

Docker (port 8003)

- `docker compose up -d --build`, then open http://localhost:8003. The first visit asks for the administrator account.
- Everything is stored in the `ledger-data` volume (mounted at `/data`: `auth.db` and `users/<id>.db`). The container runs as an unprivileged user with a read-only filesystem; `docker compose down` keeps the data, `docker compose down -v` deletes it.
- Existing data from `npm start`: replace the volume line in `docker-compose.yml` with `- ./data:/data` (and `sudo chown -R 1000:1000 data`); the old `data/planner.db` goes to the first administrator.
- Backup: `docker run --rm -v ledger-data:/data -v "$PWD":/backup alpine tar czf /backup/ledger-backup.tgz -C /data .`
- Logins travel unencrypted over plain HTTP. For access beyond your own machine, put an HTTPS reverse proxy in front and set `TRUST_PROXY=1` and `COOKIE_SECURE=1`.

Accounts, interest and receipts

- Interest accrues every day (annual rate / 365) and is paid ONCE per interval you choose per account: monthly, quarterly, twice a year, yearly, or only at maturity (a fixed deposit, which needs an end date). Until paid it is shown as "accrued"; paid interest earns interest from then on. Closing an account at its end date pays out what has accrued. Current balance, forecast, history and ledger all use this one model.
- Entries you make after setting a balance count on top of it, also when they are dated the same day; entries dated earlier are assumed to be in the balance already.
- Every account has a Transactions view (Finance > Accounts): planned items, transactions, transfers, receipts (one line each), event costs, interest payments and balance corrections, each with the balance after it.
- A receipt is paid from a chosen account (default account if left empty). Items of a receipt can be marked one-time: they only cost money (category "One-time purchases") and create no item, stock, price history or shopping list entry.
