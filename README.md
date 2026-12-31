# Kamakshi Handlooms — Private Admin Portal (Neon)

Online-only private web portal (no installable app, by owner's decision 2026-12-31).
Planned address: **https://admin.kamakshihandlooms.com** — unlinked, noindex, login required.
Kasavu + Tamil Nadu cotton only. No silk.

Backend: **Neon free tier** (chosen 2026-12-31 after Supabase free project limit):
100 projects, 1 GB Postgres/project, Managed Better Auth up to 60k MAU/project,
Data API (PostgREST-compatible), scale-to-zero instead of pausing.
Sources: https://neon.com/docs/introduction/plans ·
https://neon.com/docs/data-api/access-control ·
https://neon.com/docs/auth/roadmap

Modules: Dashboard, Products, Inventory, Order Pipeline (16 stages + exceptions),
Orders, Sales Ledger (CM1/CM2 ex-GST), Sales Report, Collections (T+7 payouts),
Accounting, Invoicing (GST invoice/proforma/credit note/challan/payout statement/receipt),
Settlement Reconciliation, Weaver Ledger (PO/GRN 3-way), GST & Returns QC / batches,
Audit Log, Security. CSV import/export for products, orders, ledger, settlements.

## ⚠️ MFA — read this first (verified 2026-12-31)

**Neon Managed Better Auth does NOT support authenticator-app (TOTP) MFA yet.**
Neon's own roadmap lists "MFA support — Coming soon", and you cannot add your
own Better Auth plugins to the managed service.
(https://neon.com/docs/auth/roadmap · https://neon.com/docs/auth/guides/plugins)

What this portal does instead:
- Password sign-in, then a **one-time code emailed to the admin address**
  (Email OTP plugin is supported) must be entered before any data loads.
- **Honest limit:** that code gates this portal's UI. The session/JWT already
  exists after the password step, so someone with the stolen password could
  call the Data API directly and skip the code. It is a step-up, not true MFA.
- **Recommended enforcement:** put **Cloudflare Access** (free tier) in front
  of `admin.kamakshihandlooms.com` — only the admin email allowed, with its
  own one-time-code / identity-provider MFA — so nobody reaches the portal
  login at all without passing it. Alternatives: wait for Neon MFA, or
  self-host Better Auth with the `twoFactor` plugin (needs a server host).
- Single-admin allowlist + RLS still apply regardless: even a valid login for
  any other email sees no business data.

## Current state

`config.js` is empty, so the portal opens in **Demo mode** with **empty data**
(no demo numbers) stored only in that browser. Nothing is deployed
publicly, no accounts were created, no keys exist yet. Follow the steps below.

## Go-live steps (owner, ~20 minutes)

### 1. Create the Neon project
1. neon.tech → sign up / log in → **New project** → name `kamakshi-handlooms`.
2. Region: **AWS Asia Pacific (Singapore) `aws-ap-southeast-1`** (closest to
   India; Neon has no India region; region cannot be changed later).
   Postgres version: **18 or earlier** (Data API does not support Postgres 19 yet).
3. Note the database name (default `neondb`). The **connection string contains
   a password — never paste it into this folder or the browser code.**

### 2. Enable Auth + Data API
1. Project → **Auth** (Managed Better Auth) → enable on the production branch.
   Enable **Email & password** and **Email OTP**.
2. **Disable public sign-ups** (Auth settings → email/password →
   disable sign-up; CLI equivalent:
   `neon neon-auth config email-password update --disable-sign-up true`).
3. **Trusted domains:** add `https://admin.kamakshihandlooms.com`
   (exact origin, no trailing slash). Add `http://localhost:8791` only while
   testing locally, remove/disable localhost for production if offered.
4. Create the **single admin user** (Auth → Users / user management):
   admin email + strong password. This is the only account that should exist.
5. Project → **Data API** → enable for the same branch/database, provider =
   **Managed Better Auth (Neon Auth)**. If asked about default grants, it is
   OK to accept — `neon/schema.sql` revokes broad grants and re-grants narrowly.
6. Copy two **public URLs** (not secrets):
   - Auth URL, e.g. `https://ep-xxxx.neonauth.ap-southeast-1.aws.neon.tech/neondb/auth`
   - Data API URL, e.g. `https://ep-xxxx.apirest.ap-southeast-1.aws.neon.tech/neondb/rest/v1`

### 3. Run the schema
1. Neon Console → **SQL Editor**.
2. Open `neon/schema.sql`, edit `REPLACE_WITH_ADMIN_EMAIL@example.com` to the
   admin email, paste all → **Run**. This creates 20 tables, RLS everywhere,
   narrow grants: anonymous reads **only published products**; orders/ledger/
   margins/payouts are single-admin only; audit log is append-only.
3. Link the allowlist to the Better Auth user (uncomment/run section 5):
   ```sql
   update public.admin_allowlist a set user_id = u.id::text
     from neon_auth."user" u where lower(u.email) = lower(a.email);
   select email, user_id from public.admin_allowlist;  -- user_id must be filled
   ```

### 4. Connect the portal
Edit `config.js` with the two URLs + admin email:
```js
window.KAMAKSHI_CONFIG = {
  NEON_AUTH_URL: "https://ep-xxxx.neonauth.ap-southeast-1.aws.neon.tech/neondb/auth",
  NEON_DATA_API_URL: "https://ep-xxxx.apirest.ap-southeast-1.aws.neon.tech/neondb/rest/v1",
  ADMIN_EMAIL: "your-admin-email",
  REQUIRE_EMAIL_OTP_STEPUP: true,
  SESSION_IDLE_MINUTES: 30
};
```
These URLs are public configuration. Protection comes from login + allowlist
+ RLS, not from hiding them. **Never** add the connection string/password.

### 5. Host at admin.kamakshihandlooms.com
Recommended: **Cloudflare Pages + Cloudflare Access** (free, private, enforced
second factor at the edge). Alternative: GitHub Pages.
1. Push this folder to a repo (private preferred; code holds no secrets, but
   private + Access is stronger) and connect it to Cloudflare Pages, or
   GitHub repo → Settings → Pages → deploy from `main`.
2. Custom domain `admin.kamakshihandlooms.com`; in GoDaddy DNS add
   `CNAME  admin  →  <pages-target>` (Cloudflare gives its target; for GitHub
   Pages use `Manojjkasilingam.github.io`). Leave apex records and
   `_domainconnect` untouched. Enforce HTTPS once the certificate issues.
3. Cloudflare Access (if using Cloudflare): application for
   `admin.kamakshihandlooms.com`, policy = allow only the admin email,
   one-time PIN / identity provider with MFA.
4. Wait for DNS + certificate. Do not announce the URL.

### 6. First login
1. Open https://admin.kamakshihandlooms.com (pass Cloudflare Access first if set).
2. Sign in with email + password → a 6-digit code is emailed to the admin
   address → enter it → press **Sign in** again. Refreshing afterwards
   restores the session (30-min idle lock still applies); the code is only
   asked again after sign-out or idle lock.
3. Check Security tab shows LIVE, products sync, and Audit Log records sign-in.
4. Test the lock: sign out, confirm data is not visible; try a wrong code.

### 7. Before real orders
- Clean accounts: run `neon/clean-seed.sql` once in the Neon SQL Editor
  (deletes illustrative seed products/orders and related rows, transaction-safe,
  re-runnable). The portal itself ships with no demo numbers and purges legacy
  demo rows from browser storage on load.
- Add seller GSTIN, confirm HSN codes, seller state (CGST/SGST vs IGST) and
  e-invoice applicability with your CA. Invoice printouts are placeholders until then.
- Backups: Neon Free instant restore covers up to 6 hours. Export CSVs
  regularly; consider Neon Launch (pay-as-you-go) once real money flows.
- Storefront wiring: kamakshihandlooms.com reads **published products only**
  via the Data API with an anonymous JWT (Managed Better Auth
  `allowAnonymous` / `GET {NEON_AUTH_URL}/token/anonymous`); RLS guarantees it
  can see nothing else. Add products here, set status = published, they appear.
- Live sync currently covers products, orders (stage), order events and audit.
  Invoices/settlements/expenses/weaver balances persist in the browser until
  wired to their (already-created) Neon tables — do that before real orders.

## Security summary

Password + emailed-code step-up (TOTP MFA roadmap-only on Neon Managed Auth —
use Cloudflare Access for enforced MFA) · single-admin allowlist enforced in
RLS (`is_admin()` on `auth.user_id()` / email claim) · RLS forced on business
tables · narrow GRANTs (anonymous = published products only) · no secrets or
connection string in code · separate Neon project · sign-ups disabled ·
trusted-domain allowlist · noindex/nofollow + robots disallow · 30-min idle
auto-lock · append-only audit log. If a device is lost: change password and
revoke sessions in Neon Console → Auth, and rotate Cloudflare Access sessions.

Session persistence: after the password + emailed-code step-up passes, the
Better Auth session token (and a refresh token, if the server ever issues
one) is stored in `localStorage` (`kamakshi-session-v2`) with a last-activity
timestamp, so refresh/reopen restores the dashboard via `GET /get-session`
(which also refreshes the session server-side) without repeating the code.
The token is deliberately NOT stored before the code passes, so refreshing
mid-OTP cannot bypass the step-up. The 30-minute idle auto-lock still
applies — checked on boot, on activity, and on tab re-focus; idle expiry or
sign-out wipes the stored session and revokes it server-side (`/sign-out`).
JWTs (~15 min) are refreshed in the background before expiry via `/token`.
Security trade-off: `localStorage` is readable by any script running on this
origin, unlike Managed Better Auth's HTTP-only cookie (which third-party
cookie blocking makes unreliable cross-domain from the portal domain to
`*.neon.tech`). This is acceptable here because the portal is one static
origin with no third-party scripts, the idle lock bounds exposure, and
allowlist + RLS still gate all data — but it is one more reason to keep
Cloudflare Access in front and to sign out on shared devices. If a device is
lost, revoke sessions in Neon Console → Auth; the stored token then fails
`/get-session` validation on next load and the portal locks itself.

## Local test

```bash
cd ~/workspace/kamakshi-admin && python3 -m http.server 8791
# open http://localhost:8791 → Demo mode login screen → Enter demo
```

## Weaver / society login

Run `neon/weaver-login.sql` once in the Neon SQL Editor (after
`neon/schema.sql`), then Data API → Refresh schema cache. It adds
`partner_users` (login email → partner), `partner_payouts` (payout
statements), `products.partner_id`, partner-scoped RLS, and the
`partner_claim_login` / `partner_update_stock` RPCs.

Invite flow: Admin → **Partners** → add partner → **Invite weaver login**
with their email → copy the invite text and send it. The weaver creates an
account at the portal with **exactly that email**, verifies the emailed
code, and signs in (password + emailed code). Role routing sends the admin
allowlist to the full portal and an invited partner to My Pieces / My
Payments / My Profile only — own pieces, stock/availability/photo updates,
own payout statements and order-wise settlements (T+7). No margins, fees,
customer details or other partners. Disable the login in Partners to cut
access. Link each product to its partner in the product form, and create
payouts in Partners (manually or "Generate payouts from due orders").

My Payments shows the full payment breakup per statement: gross piece
value (partner's piece value, not customer sale price) minus only
weaver-relevant deductions (return/RTO, damage/QC, advance adjusted, TDS)
= net payable; paid so far; **balance due = net payable − paid so far**;
due date (T+7); and the final payment amount/date/method/safe reference.
Summary cards: Total earned, Paid, Balance due, Next final payment. Admin
captures the breakup in Partners → Add/Edit payout, and records part or
final payments with **Record payment** (paying the full balance records the
final payment). In Neon, `net_payable`/`balance_due` are generated columns
on `partner_payouts`, so the maths cannot drift; re-run
`neon/weaver-login.sql` (idempotent) + Refresh schema cache to add them.

## Reorder requests + weaver ops

Re-run `neon/weaver-login.sql` (idempotent, section 8) + Refresh schema
cache before deploying this portal update. It adds `reorder_requests`,
`partner_announcements`, `dispatch_tasks`, `partner_returns`, product
readiness columns (`in_weaving_qty`, `ready_on`), partner-scoped RLS and
RPCs. No prices/margins in any ops table.

- **Admin → Reorders**: low-stock auto-alert list (stock ≤ threshold, with
  suggested qty, in-weaving/ready date, open-reorder status), Place reorder
  per piece (qty, needed-by, priority, note; auto code `REQ-YYYY-####`),
  bulk reorder for one partner, status/progress tracking, QC photo and
  expected ready/dispatch dates from the weaver, **Mark received** (adds
  qty to stock once, with stock adjustment + audit; live mode uses the
  atomic `admin_receive_reorder` RPC), dispatch/QC tasks, returns-to-weaver
  tracking, announcement board, payout due calendar and ops audit trail.
  Place-reorder buttons also appear on low-stock Inventory rows; bulk
  reorder also from Partners.
- **Weaver → Reorder Requests** (badge = new requests): own requests only;
  Accept/Decline, expected ready + dispatch dates, QC/dispatch photo
  upload, status progress Requested → Accepted → Weaving → Ready →
  Dispatched (Received is admin-only). Dispatch/QC tasks (per order) and
  returns coming back to them are updated in the same tab. Notices from
  admin show on My Pieces and Reorder Requests.
- **Readiness**: weaver sets in-weaving qty + expected ready date per piece
  in My Pieces; admin sees it in Inventory and the low-stock list.
- **Payout due calendar**: Collections and Reorders group balance due by
  due date (T+7) per partner/statement.
- Weaver writes are RPC-only (`partner_update_reorder`,
  `partner_update_dispatch`, `partner_update_return`, extended
  `partner_update_stock`); direct table UPDATE is admin-only by RLS.
