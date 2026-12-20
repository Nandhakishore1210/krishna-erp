# Food Manufacturing & Distribution ERP

Built phase by phase from `Food Manufacturing & Distribution ERP — Analysis and Technical Blueprint.pdf`.

| Phase | Status |
|---|---|
| 0 Foundation (auth, roles, RLS, audit, numbering) | **Done, tested** |
| 1 Masters & stock (items/packs/prices, areas, locations, vehicles, stock ledger, opening stock, adjustments, purchases, vendors, transfers) | **Done, tested** |
| 2 Core sales loop (customers, trips, billing, payments, outstanding, driver app) | **Done, tested** (43 API tests; driver PWA checked in a browser) |
| 3 Production & returns | Not started |
| 4 People & money (payroll, expenses, P&L) | Not started |
| 5 Migration & polish | Not started |

## Layout
`db/migrations` SQL (source of truth) · `api` NestJS · `web` Next.js (Admin/Manager) · `docs` notes

## Run locally
0. Zero-setup trial: `cd api && npm ci && npm run dev:embedded` (embedded PostgreSQL, migrates, seeds, serves API on :4000; passwords printed once).
1. Create an empty UTF8 database (e.g. `createdb -E UTF8 fooderp`; needed for Tamil text) on PostgreSQL 16+.
2. `api/.env` from `api/.env.example`. Use the **owner** URL in `MIGRATION_DATABASE_URL` and the **erp_app** URL in `DATABASE_URL`.
3. `cd api && npm ci && ERP_APP_PASSWORD=<pw> npm run migrate` (creates the least-privilege `erp_app` role)
4. `ADMIN_PHONE=<10 digits> BUSINESS_NAME="…" npm run seed` — prints generated passwords **once**.
5. `npm run dev` (API :4000) and, in `web`, `cp .env.example .env.local && npm ci && npm run dev` (:3000).
6. Tests: `cd api && npm test` (starts a throwaway embedded PostgreSQL; needs no setup or credentials).

Production: see **docs/DEPLOY.md** (server, domain, HTTPS via Caddy, first admin, backups, updates). WhatsApp is switched off by default (`FEATURE_WHATSAPP`).

## Security model (what is enforced, and where)
- **Passwords** argon2id. **Login** uniform error + equal timing for unknown users; 5 failures → 15 min lock (persisted); per-IP rate limit.
- **Sessions** 15-min JWT (HS256, pinned) held in browser memory only; 14-day refresh token is an httpOnly SameSite=Strict cookie, stored hashed, rotated on every use; replaying a used token revokes the whole session family. Deactivating a user or bumping `token_version` takes effect on the next request.
- **Authorisation** role + per-permission guards on every route (default deny; only `/auth/login|refresh|logout` are public) **and** PostgreSQL Row-Level Security by `business_id`. The API connects as non-superuser `erp_app`, so RLS cannot be bypassed by app bugs.
- **Money/stock integrity** append-only ledgers (DB triggers block UPDATE/DELETE, even for the table owner); stock balance maintained by a DB trigger and `CHECK (qty >= 0)`; unique keys + `client_txn_id` for idempotency; one transaction per posting; `GET /stock/reconcile` proves cache = ledger.
- **Input** zod validation on every body; decimals travel as strings (no floats); parameterised SQL only (dynamic column names come from a fixed whitelist).
- **Errors** database errors are mapped to safe messages; no SQL/stack traces to clients.
- **Transport/headers** helmet, strict CORS allow-list, 256 kb body limit, CSP/HSTS/frame-deny on the web app.
- **Audit** every create/update/post/cancel writes who/when/old/new/IP/device.

## Known limits / decisions to confirm
- Weighted-average cost is **not** rolled back when a purchase is cancelled (cancel reverses stock and ledger only).
- Purchases receive into WAREHOUSE/FACTORY/DEPOT only. Opening stock goes through Inventory → "Opening stock".
- Users, roles, manager permissions, password reset, deactivation and sign-out-everywhere are managed in the **Users** screen (admin; a manager with `users.manage` may manage drivers only). One-time passwords are shown once and never stored. Users change their own password under **My account**.
- Docker files are written but were not run here (no Docker daemon available).
- Phase 2: payments are auto-allocated oldest-invoice-first; manual allocation is not available yet.
- Closing a trip before the driver syncs can reject that driver's queued offline sales.
- A rejected price override is only recorded; the invoice is not re-priced.
- Driver offline data is kept in localStorage (privacy trade-off on shared phones; logout clears it).
- Invoice print is browser print, not a server-generated PDF; WhatsApp share is a `wa.me` text message.
- Not yet browser-tested: office screens (billing, outstanding, trips, invoices, approvals) and the offline-queue flow.
- First login after an admin creates or resets a user is not forced to change the password yet (they are asked to, not required).

## Importing the shop master list
`data/shops.json` holds the 210 shops / 45 areas from *All_210_Shops_Master_List.pdf* (English + Tamil). Load it with `cd api && MIGRATION_DATABASE_URL=<owner url> npm run import:shops` (credit limit defaults to 4000; override with `CREDIT_LIMIT`; `BUSINESS_ID` if several businesses). Safe to re-run: shops are keyed by their S.NO (`source_ref`), so nothing is duplicated. Mobile numbers and opening balances are not in the PDF and must be added later.


## Absence cover (sub-manager)
A manager (or an admin) marks the dates a manager is away under **Absence cover** and names a covering manager. Only on those dates (IST, inclusive, max 31 days) the cover inherits the absent manager's permissions — never `users.manage`, never chained, and it stops at once if cover is ended or the absent manager is deactivated. Every action the cover takes is stored under their own name with `acting_for` = the absent manager in the audit log; **What was done** shows that trail. Managers cannot backdate cover; admins can (for records).

## Staff accounts
`data/staff.json` → `cd api && MIGRATION_DATABASE_URL=<owner url> npm run create:staff`. Creates missing users only (by phone), assigns the listed permissions, and writes one-time passwords to the gitignored `api/.staff-passwords.txt` (never to the console).

## Phase 3: production, returns, cash settlement, expiry
- **Production** (`/production`, `production.manage`): recipes, post a batch (raw materials out, finished goods in at weighted-average cost), variance over 2% highlighted, cancel.
- **Returns** (`/returns`, `returns.inspect`; drivers via the driver app): a return is recorded against an invoice, goods go to the inspection location, and a manager sets the condition and credit per line. Credit is posted as a customer payment with mode `CREDIT_NOTE`.
- **Cash settlement** (`/settlements`, `cash.settle`): expected cash is computed server-side from the driver's receipts; the difference is stored with a mandatory note. Admin can void.
- **Expiry** (`/expiry`): report of near-expiry and expired stock; sweep (`stock.adjust`) moves expired stock to the Expired location via ledger entries.
- **Trip close** counts the vehicle stock; shortages are written off as "lost".
- Driver app: Return goods (needs internet to pick the invoice, then queues offline) and Today's collection.

Known limits: cancelling a production batch does not roll back average cost; a credit note defaults to the invoice price and can only be lowered; drivers can only return items from an invoice; returned goods go to inspection immediately; a settlement difference is recorded but not auto-charged to the driver.

## Phase 4: staff, payroll, expenses, profit & loss
- **Staff & advances** (`/staff`, admin only): employees with monthly salary or daily wage (rate can be added later) and salary advances. Pay data is hidden from managers and drivers by role checks and never copied into the audit log.
- **Attendance** (`/attendance`, `attendance.manage`): present / half day / absent / paid leave. Managers can mark the last 3 days and not once payroll exists for that month; admin any date.
- **Payroll** (`/payroll`, admin only): prepare payslips for a month from attendance (monthly = salary x payable days / days in month; daily = rate x days marked present). Adjust advance recovery (never more than owed), pay once, void. Paid payslips are never regenerated.
- **Expenses** (`/expenses`, `expenses.manage`): categories, idempotent entries, void with reason. Managers: up to 7 days back, void only their own entry from today.
- **Profit & loss** (`/reports`, `reports.view`): accrual basis from posted data. Sales before GST, less credit notes, less cost of goods (average cost recorded at sale), less damaged/expired/lost stock, expenses by category, and salaries for whole months inside the range.
- Known limits: salaries are counted at gross for whole months only; no PF/ESI/TDS; no overtime or holiday pay rules; salary payments are not posted to a cash book; purchases are not an expense until the stock is sold; GST is not netted in the P&L.

## Phase 5: import, WhatsApp, thermal printing, backups
**Import** (`/import`, `data.import`). Paste or upload a sheet with `sno, shop, phone, opening_balance, credit_limit, whatsapp`. *Preview* runs the real import and rolls it back, so you see exactly what will change; *Save* commits only when every row is valid. Phones are normalised (`+91`, spaces, leading 0). An opening balance is posted once and cannot be changed by re-import.

**WhatsApp Business** (`/messages`, `messages.send`). Uses the Meta WhatsApp Cloud API. Business-started messages must use an approved template, so:
1. In Meta Business Manager create a WhatsApp Business account, a phone number, and a template named `invoice_receipt` with four body variables: `{{1}}` customer name, `{{2}}` invoice number, `{{3}}` total, `{{4}}` balance due.
2. Put `WHATSAPP_TOKEN` (a permanent system-user token) and `WHATSAPP_PHONE_NUMBER_ID` in the API environment; optionally `WHATSAPP_TEMPLATE_INVOICE`, `WHATSAPP_LANG` (use `ta` for a Tamil template).
3. Tick **WhatsApp OK** on each customer who has agreed to receive messages; nothing is queued for anyone else.
Until credentials are set, messages wait in the queue. A message is attempted up to 5 times, the same invoice is never queued twice, and the token is never logged or returned. Call `POST /messages/flush` from a scheduler if you want automatic retries. The earlier "Share on WhatsApp" button (wa.me link) still works without any of this.

**Thermal printing.** Invoice page: *Print 58 mm / 80 mm* uses the normal browser print dialog with a roll-paper page size (works with any installed printer driver). *Android thermal (RawBT)* and the driver app's *Thermal printer* button send ESC/POS bytes from `GET /print/invoice/:id?paper=58|80` to the free RawBT Android app, which prints to a Bluetooth/USB printer. Thermal text is plain ASCII (printers have no Tamil font): Tamil characters print as `?` and the rupee sign as `Rs`. Print from the browser if you need Tamil.

**Backups.** `npm run backup` writes a `pg_dump` custom-format file to `api/backups` (or `BACKUP_DIR`) with a SHA-256 manifest, keeps the newest 14 plus the first of each of the last 12 months, and encrypts with AES-256-GCM when `BACKUP_PASSPHRASE` is set. `npm run backup:verify` restores the newest backup into a scratch database, checks the stock ledger agrees with stock balances, and drops it. Needs the PostgreSQL client tools (`pg_dump`, `pg_restore`, same major version or newer than the server; set `PG_BIN` if they are not on the PATH) and `BACKUP_DATABASE_URL` (the owner URL). Schedule it daily (cron, or Windows Task Scheduler) and **copy the folder off the machine** (another disk, cloud storage): a backup on the same disk does not survive the disk failing. Keep the passphrase somewhere other than the server; without it an encrypted backup cannot be opened. Run `backup:verify` after the first backup and then monthly.

Not covered: WhatsApp delivery receipts and incoming replies (needs a public webhook), payment reminders, Tamil thermal printing, direct (non-RawBT) Bluetooth printing from the browser.

## Branding, bills and attendance (latest)
- App name, logo and colours (indigo and red from the Krishna logo) are in `web/public/logo.png`, `web/app/globals.css`. Business details printed on bills (name, tagline, address, phone, email, GSTIN, products line) are edited by the admin under **Business details**.
- **Bills:** every invoice can be printed as a PDF/A4 invoice (the shop's printed-form layout) or on 4 inch (104 mm), 3 inch (80 mm) or 2 inch (58 mm) thermal roll (the shop's thermal bill layout). The choice is remembered; Quick Billing shows it right after posting. ESC/POS (RawBT) printing includes the logo. "Discount" on a bill is the list price minus the price actually charged; there is no separate transport/other charge. Type shows Wholesale for shops and Retail for individuals.
- **Quick Billing** can add a new customer without leaving the page (needs customers.manage).
- **Attendance:** every manager and driver is automatically on the staff list (a database trigger), so attendance and payroll cover everyone. Both managers have the attendance permission.
- The hidden WhatsApp Business button was removed from the invoice page redesign; add it back when WhatsApp is switched on.
