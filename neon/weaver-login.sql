-- Kamakshi Handlooms — Weaver / Society login (run AFTER neon/schema.sql)
-- Run ONCE in the Neon SQL Editor of the kamakshi-handlooms project, then
-- click Data API -> Refresh schema cache. Safe to re-run (idempotent).
--
-- Model:
--   admin_allowlist            -> full portal (existing)
--   partner_users.email        -> invited weaver/society login
--   partner_users.partner_id   -> public.weavers.id (the partner)
--   products.partner_id        -> pieces that partner may see / stock-update
--   partner_payouts.partner_id -> that partner's payout statements only
--   Payment breakup on partner_payouts: gross_amount (partner's piece
--   value, NOT customer sale price) minus weaver-relevant deductions only
--   (return/RTO, damage/QC, advance adjusted, TDS) = net_payable;
--   balance_due = net_payable - paid_amount. net_payable/balance_due are
--   GENERATED columns so the maths can never drift. final_payment_* is the
--   closing payment (amount/date/method/safe reference); last_payment_*
--   tracks a part payment. No platform margin/fees anywhere in this table.
-- A weaver NEVER gets direct UPDATE on products (that would let them change
-- price/status/partner). Stock + availability + photo go through the
-- partner_update_stock() RPC, which checks ownership and writes an audit
-- trail. Settlements: weavers may read only safe columns (order, date,
-- status) of their own rows; gross/fees/TCS/net/UTR stay admin-only
-- (admin reads them via admin_get_settlements()).
-- Reorders/ops (section 8): low-stock reorder requests reflected in
-- weaver login, QC/dispatch photo + dates, readiness, notice board,
-- dispatch tasks, returns-to-weaver. Partner-scoped RLS + RPC writes.
-- Invite flow: admin adds the partner + login email in the portal Partners
-- module (or inserts into partner_users below). The weaver then creates an
-- account at admin.kamakshihandlooms.com with EXACTLY that email, verifies
-- the emailed code, signs in (password + emailed code), and is routed to
-- the restricted weaver view. An account with no partner_users row (or a
-- disabled row) gets no access at all.

create extension if not exists pgcrypto;

-- 1) Partner linkage columns -------------------------------------------------
alter table public.weavers add column if not exists code text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname='weavers_code_key') then
    alter table public.weavers add constraint weavers_code_key unique (code);
  end if;
end $$;
alter table public.products add column if not exists partner_id uuid references public.weavers(id);
alter table public.products add column if not exists weaver_available boolean not null default true;
alter table public.stock_adjustments add column if not exists partner_id uuid references public.weavers(id);
alter table public.stock_adjustments add column if not exists actor_email text;
alter table public.settlements add column if not exists partner_id uuid references public.weavers(id);
alter table public.invoices add column if not exists partner_id uuid references public.weavers(id);
alter table public.supplier_payments add column if not exists partner_id uuid references public.weavers(id);
create index if not exists products_partner_idx on public.products(partner_id);
create index if not exists settlements_partner_idx on public.settlements(partner_id);

-- 2) Partner login mapping + payout statements -------------------------------
create table if not exists public.partner_users (
  email text primary key check (email = lower(email)),
  user_id text unique,                       -- filled on first login (claim)
  partner_id uuid not null references public.weavers(id) on delete cascade,
  display_name text,
  status text not null default 'invited' check (status in ('invited','active','disabled')),
  invited_at timestamptz not null default now(),
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists partner_users_partner_idx on public.partner_users(partner_id);

create table if not exists public.partner_payouts (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references public.weavers(id) on delete cascade,
  statement_no text,                          -- e.g. PAY-2027-0001 (auto in portal)
  order_no text, sku text, piece_name text, qty int not null default 1,
  amount numeric not null check (amount >= 0), -- net payable TO the partner (= net_payable)
  gross_amount numeric check (gross_amount >= 0), -- partner piece value before deductions
  deduction_return_rto numeric not null default 0 check (deduction_return_rto >= 0),
  deduction_damage_qc  numeric not null default 0 check (deduction_damage_qc >= 0),
  deduction_advance    numeric not null default 0 check (deduction_advance >= 0),
  deduction_tds        numeric not null default 0 check (deduction_tds >= 0),
  paid_amount numeric not null default 0 check (paid_amount >= 0), -- paid so far
  final_payment_amount numeric check (final_payment_amount >= 0),
  final_payment_on date, final_payment_method text,
  final_payment_reference text,              -- safe reference only, weaver-visible
  last_payment_amount numeric check (last_payment_amount >= 0),
  last_payment_on date, last_payment_method text, last_payment_reference text,
  due_on date,                               -- delivery + return window + T+7
  paid_on date, reference text,               -- legacy mirror of final payment date/ref
  status text not null default 'Due' check (status in ('Upcoming','Due','Partially paid','Paid','On hold')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Breakup columns for tables created by an earlier version of this script.
alter table public.partner_payouts add column if not exists gross_amount numeric check (gross_amount >= 0);
alter table public.partner_payouts add column if not exists deduction_return_rto numeric not null default 0 check (deduction_return_rto >= 0);
alter table public.partner_payouts add column if not exists deduction_damage_qc numeric not null default 0 check (deduction_damage_qc >= 0);
alter table public.partner_payouts add column if not exists deduction_advance numeric not null default 0 check (deduction_advance >= 0);
alter table public.partner_payouts add column if not exists deduction_tds numeric not null default 0 check (deduction_tds >= 0);
alter table public.partner_payouts add column if not exists paid_amount numeric not null default 0 check (paid_amount >= 0);
alter table public.partner_payouts add column if not exists final_payment_amount numeric check (final_payment_amount >= 0);
alter table public.partner_payouts add column if not exists final_payment_on date;
alter table public.partner_payouts add column if not exists final_payment_method text;
alter table public.partner_payouts add column if not exists final_payment_reference text;
alter table public.partner_payouts add column if not exists last_payment_amount numeric check (last_payment_amount >= 0);
alter table public.partner_payouts add column if not exists last_payment_on date;
alter table public.partner_payouts add column if not exists last_payment_method text;
alter table public.partner_payouts add column if not exists last_payment_reference text;
-- Allow 'Partially paid' on tables created before it existed.
alter table public.partner_payouts drop constraint if exists partner_payouts_status_check;
alter table public.partner_payouts add constraint partner_payouts_status_check
  check (status in ('Upcoming','Due','Partially paid','Paid','On hold'));
-- Net payable + balance due are generated: gross - deductions, net - paid.
-- (Legacy rows with no gross fall back to amount.) Never insert/update these.
alter table public.partner_payouts add column if not exists net_payable numeric
  generated always as (case when gross_amount is null then amount
    else greatest(gross_amount - deduction_return_rto - deduction_damage_qc
                  - deduction_advance - deduction_tds, 0) end) stored;
alter table public.partner_payouts add column if not exists balance_due numeric
  generated always as (greatest(
    (case when gross_amount is null then amount
      else greatest(gross_amount - deduction_return_rto - deduction_damage_qc
                    - deduction_advance - deduction_tds, 0) end)
    - paid_amount, 0)) stored;
-- Backfill legacy rows: gross = amount, Paid rows count as fully paid with
-- the final payment mirrored from paid_on/reference.
update public.partner_payouts set gross_amount = amount where gross_amount is null;
update public.partner_payouts set paid_amount = amount
 where status = 'Paid' and paid_amount = 0;
update public.partner_payouts
   set final_payment_amount = coalesce(final_payment_amount, paid_amount),
       final_payment_on = coalesce(final_payment_on, paid_on),
       final_payment_reference = coalesce(final_payment_reference, reference)
 where status = 'Paid';
create index if not exists partner_payouts_partner_idx on public.partner_payouts(partner_id, due_on);
create unique index if not exists partner_payouts_order_uidx
  on public.partner_payouts(partner_id, order_no) where order_no is not null;

-- 3) Identity helpers (JWT claims only; security definer, no recursion) ------
create or replace function public.jwt_email()
returns text language sql stable as $$
  select lower(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', ''));
$$;

create or replace function public.current_partner_id()
returns uuid language sql stable security definer set search_path = public as $$
  select pu.partner_id from public.partner_users pu
  where pu.status in ('invited','active')
    and ((pu.user_id is not null and pu.user_id = (select auth.user_id()))
         or pu.email = public.jwt_email())
  limit 1;
$$;

create or replace function public.is_partner()
returns boolean language sql stable as $$
  select public.current_partner_id() is not null;
$$;
revoke all on function public.jwt_email(), public.current_partner_id(), public.is_partner() from public;
grant execute on function public.jwt_email(), public.current_partner_id(), public.is_partner()
  to authenticated, anonymous;

-- 4) RLS + grants -------------------------------------------------------------
alter table public.partner_users enable row level security;
alter table public.partner_users force row level security;
alter table public.partner_payouts enable row level security;
alter table public.partner_payouts force row level security;

revoke all on public.partner_users, public.partner_payouts from anonymous, authenticated;
grant select, insert, update, delete on public.partner_users, public.partner_payouts to authenticated;

-- partner_users: admin manages invites; a weaver reads only their own row.
drop policy if exists "admin all partner_users" on public.partner_users;
create policy "admin all partner_users" on public.partner_users
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "partner read own login" on public.partner_users;
create policy "partner read own login" on public.partner_users
  for select to authenticated
  using ((user_id is not null and user_id = (select auth.user_id())) or email = public.jwt_email());

-- partner_payouts: admin full; weaver reads ONLY their own statements.
drop policy if exists "admin all partner_payouts" on public.partner_payouts;
create policy "admin all partner_payouts" on public.partner_payouts
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "partner read own payouts" on public.partner_payouts;
create policy "partner read own payouts" on public.partner_payouts
  for select to authenticated using (partner_id = public.current_partner_id());

-- weavers: partner reads only their own profile row (admin policy exists).
drop policy if exists "partner read own profile" on public.weavers;
create policy "partner read own profile" on public.weavers
  for select to authenticated using (id = public.current_partner_id());

-- Published-products read becomes anonymous-only: authenticated weavers must
-- not read every published piece through the storefront policy. (If customer
-- accounts are added later, give them their own published-read policy.)
drop policy if exists "anon read published products" on public.products;
create policy "anon read published products" on public.products
  for select to anonymous using (status = 'published');

-- products: partner reads ONLY their own pieces (incl. drafts). No direct
-- partner UPDATE policy on purpose — see partner_update_stock() RPC.
drop policy if exists "partner read own products" on public.products;
create policy "partner read own products" on public.products
  for select to authenticated using (partner_id = public.current_partner_id());

-- stock_adjustments: partner reads own history; inserts happen via RPC only
-- (admin policy from schema.sql still covers admin inserts/reads).
drop policy if exists "partner read own stock adjustments" on public.stock_adjustments;
create policy "partner read own stock adjustments" on public.stock_adjustments
  for select to authenticated using (partner_id = public.current_partner_id());

-- invoices (payout statements): partner reads own only.
drop policy if exists "partner read own invoices" on public.invoices;
create policy "partner read own invoices" on public.invoices
  for select to authenticated using (partner_id = public.current_partner_id());

-- settlements: partner reads own rows, SAFE COLUMNS ONLY. Column grants are
-- role-wide, so direct SELECT is narrowed for everyone and the admin reads
-- full settlement rows through admin_get_settlements() below.
revoke select on public.settlements from authenticated;
grant select (id, partner_id, order_no, settled_on, status) on public.settlements to authenticated;
drop policy if exists "partner read own settlements" on public.settlements;
create policy "partner read own settlements" on public.settlements
  for select to authenticated using (partner_id = public.current_partner_id());

-- audit_log: a partner may read entries they themselves created.
drop policy if exists "partner read own audit" on public.audit_log;
create policy "partner read own audit" on public.audit_log
  for select to authenticated using (lower(coalesce(actor,'')) = public.jwt_email());

-- 5) RPCs ---------------------------------------------------------------------
-- First-login claim: link the Better Auth user to the invited email row.
create or replace function public.partner_claim_login()
returns public.partner_users language plpgsql security definer set search_path = public as $$
declare row_out public.partner_users;
begin
  update public.partner_users pu
     set user_id = coalesce(pu.user_id, (select auth.user_id())),
         status = case when pu.status = 'invited' then 'active' else pu.status end,
         last_login_at = now(), updated_at = now()
   where pu.email = public.jwt_email()
     and pu.status in ('invited','active')
     and (pu.user_id is null or pu.user_id = (select auth.user_id()))
  returning pu.* into row_out;
  return row_out;  -- null when not invited / disabled / claimed by another user
end $$;

-- Weaver stock / availability / photo update — the ONLY write a weaver has.
create or replace function public.partner_update_stock(
  p_product_id uuid, p_stock int, p_available boolean default null,
  p_photo_url text default null, p_reason text default 'Weaver stock update')
returns public.products language plpgsql security definer set search_path = public as $$
declare prod public.products; delta int;
begin
  if public.current_partner_id() is null then raise exception 'Not a partner login'; end if;
  if p_stock is null or p_stock < 0 then raise exception 'Stock cannot be negative'; end if;
  select * into prod from public.products
   where id = p_product_id and partner_id = public.current_partner_id()
   for update;
  if not found then raise exception 'Piece not found for this partner'; end if;
  delta := p_stock - prod.stock;
  update public.products
     set stock = p_stock,
         weaver_available = coalesce(p_available, weaver_available),
         photo_url = coalesce(p_photo_url, photo_url),
         updated_at = now()
   where id = prod.id returning * into prod;
  insert into public.stock_adjustments(product_id, partner_id, actor_email, delta, reason)
  values (prod.id, prod.partner_id, public.jwt_email(), delta,
          prod.sku || ' · ' || coalesce(nullif(p_reason,''), 'Weaver stock update'));
  insert into public.audit_log(actor, action)
  values (public.jwt_email(),
          'Weaver stock update ' || prod.sku || ' -> ' || p_stock ||
          case when p_available is null then '' else ' · available=' || p_available end);
  return prod;
end $$;

-- Weaver profile: display name only (partner record itself stays admin-owned).
create or replace function public.partner_update_profile(p_display_name text)
returns public.partner_users language plpgsql security definer set search_path = public as $$
declare row_out public.partner_users;
begin
  update public.partner_users
     set display_name = nullif(trim(p_display_name), ''), updated_at = now()
   where partner_id = public.current_partner_id() and email = public.jwt_email()
  returning * into row_out;
  if row_out is null then raise exception 'Not a partner login'; end if;
  return row_out;
end $$;

-- Admin full settlement read (direct SELECT is column-narrowed above).
create or replace function public.admin_get_settlements()
returns setof public.settlements language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admin only'; end if;
  return query select * from public.settlements order by settled_on desc nulls last;
end $$;

revoke all on function public.partner_claim_login(),
  public.partner_update_stock(uuid,int,boolean,text,text),
  public.partner_update_profile(text), public.admin_get_settlements() from public;
grant execute on function public.partner_claim_login(),
  public.partner_update_stock(uuid,int,boolean,text,text),
  public.partner_update_profile(text), public.admin_get_settlements() to authenticated;

-- 6) Backfill partner links from existing names (best effort, re-runnable) ----
update public.products p set partner_id = w.id
  from public.weavers w
 where p.partner_id is null and lower(trim(coalesce(p.weaver,''))) = lower(trim(w.name));

update public.settlements s set partner_id = p.partner_id
  from public.orders o
  join public.order_items oi on oi.order_id = o.id
  join public.products p on p.id = oi.product_id
 where s.partner_id is null and s.order_no = o.order_no and p.partner_id is not null;

-- 7) Invite a weaver by hand (optional — portal Partners module does this) ----
-- insert into public.weavers(code,name,type,place,terms)
-- values ('WVR-2027-0001','Example Society','Society','Kuthampully','Consignment · payout T+7')
-- on conflict do nothing;
-- insert into public.partner_users(email,partner_id,display_name)
-- select 'weaver@example.com', id, 'Example Society' from public.weavers where code='WVR-2027-0001'
-- on conflict (email) do update set partner_id=excluded.partner_id, status='invited';

-- 8) Reorder requests + practical ops ---------------------------------------
-- Admin places a reorder for a low-stock piece; it reflects in that
-- weaver's login. Weaver accepts/declines, gives expected ready/dispatch
-- dates, uploads QC photo, progresses status via RPC only. Admin marks
-- Received via RPC, which adds stock + adjustment atomically (once).
-- Also: piece readiness (in-weaving qty + ready date), announcement /
-- notice board, dispatch/QC tasks per order, returns-to-weaver tracking.
-- No prices/margins in any of these tables.
alter table public.products add column if not exists in_weaving_qty int not null default 0 check (in_weaving_qty >= 0);
alter table public.products add column if not exists ready_on date;

create table if not exists public.reorder_requests (
  id uuid primary key default gen_random_uuid(),
  code text unique,                           -- REQ-YYYY-#### (auto, see trigger)
  partner_id uuid not null references public.weavers(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  sku text, piece_name text,
  qty int not null check (qty > 0),
  needed_by date, priority text not null default 'Normal'
    check (priority in ('Normal','High','Urgent')),
  note text,
  status text not null default 'Requested'
    check (status in ('Requested','Accepted','Weaving','Ready','Dispatched','Received','Cancelled')),
  expected_ready_on date, expected_dispatch_on date,
  qc_photo_url text, response_note text,
  requested_by text, requested_on date not null default current_date,
  accepted_on date, dispatched_on date, received_on date, cancelled_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists reorder_partner_idx on public.reorder_requests(partner_id, status);
create index if not exists reorder_product_idx on public.reorder_requests(product_id, status);

-- Auto code REQ-YYYY-#### when portal does not supply one.
create or replace function public.set_reorder_code()
returns trigger language plpgsql as $$
declare yr text := to_char(coalesce(new.requested_on, current_date), 'YYYY'); n int;
begin
  if new.code is null or trim(new.code) = '' then
    select coalesce(max((regexp_match(code, '^REQ-' || yr || '-(\d+)$'))[1]::int), 0) + 1
      into n from public.reorder_requests where code like 'REQ-' || yr || '-%';
    new.code := 'REQ-' || yr || '-' || lpad(n::text, 4, '0');
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists reorder_code_trigger on public.reorder_requests;
create trigger reorder_code_trigger before insert or update on public.reorder_requests
  for each row execute function public.set_reorder_code();

create table if not exists public.partner_announcements (
  id uuid primary key default gen_random_uuid(),
  code text unique,                           -- NOTICE-YYYY-#### (portal)
  partner_id uuid references public.weavers(id) on delete cascade, -- null = all weavers
  title text not null, body text not null,
  priority text not null default 'Normal' check (priority in ('Normal','High','Urgent')),
  expires_on date, active boolean not null default true,
  created_by text, created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.dispatch_tasks (
  id uuid primary key default gen_random_uuid(),
  code text unique,                           -- DSP-YYYY-#### (portal)
  partner_id uuid not null references public.weavers(id) on delete cascade,
  order_no text, piece_name text not null, sku text,
  qty int not null default 1 check (qty > 0),
  expected_dispatch_on date, note text,
  status text not null default 'QC pending'
    check (status in ('QC pending','QC photo uploaded','Ready to dispatch','Dispatched','Cancelled')),
  qc_photo_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists dispatch_partner_idx on public.dispatch_tasks(partner_id, status);
create table if not exists public.partner_returns (
  id uuid primary key default gen_random_uuid(),
  code text unique,                           -- RTW-YYYY-#### (portal)
  partner_id uuid not null references public.weavers(id) on delete cascade,
  piece_name text not null, sku text,
  qty int not null default 1 check (qty > 0),
  reason text, tracking_ref text, sent_on date, note text,
  status text not null default 'Sent back'
    check (status in ('Sent back','In transit','Received by weaver','QC checked','Closed','Cancelled')),
  received_on date, qc_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists partner_returns_partner_idx on public.partner_returns(partner_id, status);

alter table public.reorder_requests enable row level security;
alter table public.reorder_requests force row level security;
alter table public.partner_announcements enable row level security;
alter table public.partner_announcements force row level security;
alter table public.dispatch_tasks enable row level security;
alter table public.dispatch_tasks force row level security;
alter table public.partner_returns enable row level security;
alter table public.partner_returns force row level security;

revoke all on public.reorder_requests, public.partner_announcements,
  public.dispatch_tasks, public.partner_returns from anonymous, authenticated;
grant select, insert, update, delete on public.reorder_requests,
  public.partner_announcements, public.dispatch_tasks, public.partner_returns to authenticated;

-- Admin full; weaver SELECT own only. Weaver writes via RPCs below, so no
-- direct partner UPDATE policy (cannot change qty/needed/partner/code).
drop policy if exists "admin all reorder_requests" on public.reorder_requests;
create policy "admin all reorder_requests" on public.reorder_requests
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "partner read own reorders" on public.reorder_requests;
create policy "partner read own reorders" on public.reorder_requests
  for select to authenticated using (partner_id = public.current_partner_id());

drop policy if exists "admin all partner_announcements" on public.partner_announcements;
create policy "admin all partner_announcements" on public.partner_announcements
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "partner read notices" on public.partner_announcements;
create policy "partner read notices" on public.partner_announcements
  for select to authenticated
  using (active and (partner_id is null or partner_id = public.current_partner_id()));

drop policy if exists "admin all dispatch_tasks" on public.dispatch_tasks;
create policy "admin all dispatch_tasks" on public.dispatch_tasks
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "partner read own dispatch" on public.dispatch_tasks;
create policy "partner read own dispatch" on public.dispatch_tasks
  for select to authenticated using (partner_id = public.current_partner_id());

drop policy if exists "admin all partner_returns" on public.partner_returns;
create policy "admin all partner_returns" on public.partner_returns
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "partner read own returns" on public.partner_returns;
create policy "partner read own returns" on public.partner_returns
  for select to authenticated using (partner_id = public.current_partner_id());

-- Weaver reorder update: status/dates/QC photo/note on OWN request only.
-- 'Received' is admin-only; closed requests cannot be reopened by weaver.
create or replace function public.partner_update_reorder(
  p_id uuid, p_status text, p_expected_ready_on date default null,
  p_expected_dispatch_on date default null, p_qc_photo_url text default null,
  p_response_note text default null)
returns public.reorder_requests language plpgsql security definer set search_path = public as $$
declare row_out public.reorder_requests;
begin
  if public.current_partner_id() is null then raise exception 'Not a partner login'; end if;
  if p_status not in ('Accepted','Weaving','Ready','Dispatched','Cancelled') then
    raise exception 'Status not allowed for weaver: %', p_status; end if;
  update public.reorder_requests
     set status = p_status,
         expected_ready_on = coalesce(p_expected_ready_on, expected_ready_on),
         expected_dispatch_on = coalesce(p_expected_dispatch_on, expected_dispatch_on),
         qc_photo_url = coalesce(nullif(p_qc_photo_url,''), qc_photo_url),
         response_note = coalesce(nullif(trim(coalesce(p_response_note,'')),''), response_note),
         accepted_on = case when p_status='Accepted' then coalesce(accepted_on, current_date) else accepted_on end,
         dispatched_on = case when p_status='Dispatched' then coalesce(dispatched_on, current_date) else dispatched_on end,
         cancelled_on = case when p_status='Cancelled' then coalesce(cancelled_on, current_date) else cancelled_on end,
         updated_at = now()
   where id = p_id and partner_id = public.current_partner_id()
     and status not in ('Received','Cancelled')
  returning * into row_out;
  if row_out is null then raise exception 'Reorder not found for this partner or already closed'; end if;
  insert into public.audit_log(actor, action)
  values (public.jwt_email(), 'Reorder ' || row_out.code || ' -> ' || p_status);
  return row_out;
end $$;

-- Admin mark received: adds stock once, with adjustment + audit, atomically.
create or replace function public.admin_receive_reorder(p_id uuid)
returns public.reorder_requests language plpgsql security definer set search_path = public as $$
declare req public.reorder_requests; prod public.products;
begin
  if not public.is_admin() then raise exception 'Admin only'; end if;
  select * into req from public.reorder_requests where id = p_id for update;
  if not found then raise exception 'Reorder not found'; end if;
  if req.status = 'Received' then return req; end if; -- never add stock twice
  if req.status = 'Cancelled' then raise exception 'Cancelled reorder cannot be received'; end if;
  if req.product_id is not null then
    update public.products set stock = stock + req.qty, updated_at = now()
     where id = req.product_id returning * into prod;
    insert into public.stock_adjustments(product_id, partner_id, actor_email, delta, reason)
    values (prod.id, req.partner_id, public.jwt_email(), req.qty,
            prod.sku || ' · Reorder received ' || req.code);
  end if;
  update public.reorder_requests
     set status='Received', received_on=current_date, updated_at=now()
   where id = req.id returning * into req;
  insert into public.audit_log(actor, action)
  values (public.jwt_email(), 'Reorder ' || req.code || ' received: +' || req.qty);
  return req;
end $$;

create or replace function public.partner_update_dispatch(
  p_id uuid, p_status text, p_expected_dispatch_on date default null,
  p_qc_photo_url text default null)
returns public.dispatch_tasks language plpgsql security definer set search_path = public as $$
declare row_out public.dispatch_tasks;
begin
  if public.current_partner_id() is null then raise exception 'Not a partner login'; end if;
  if p_status not in ('QC pending','QC photo uploaded','Ready to dispatch','Dispatched','Cancelled') then
    raise exception 'Status not allowed: %', p_status; end if;
  update public.dispatch_tasks
     set status = p_status,
         expected_dispatch_on = coalesce(p_expected_dispatch_on, expected_dispatch_on),
         qc_photo_url = coalesce(nullif(p_qc_photo_url,''), qc_photo_url),
         updated_at = now()
   where id = p_id and partner_id = public.current_partner_id()
     and status not in ('Dispatched','Cancelled')
  returning * into row_out;
  if row_out is null then raise exception 'Dispatch task not found for this partner or already closed'; end if;
  insert into public.audit_log(actor, action)
  values (public.jwt_email(), 'Dispatch/QC ' || row_out.code || ' -> ' || p_status);
  return row_out;
end $$;

create or replace function public.partner_update_return(
  p_id uuid, p_status text, p_qc_note text default null)
returns public.partner_returns language plpgsql security definer set search_path = public as $$
declare row_out public.partner_returns;
begin
  if public.current_partner_id() is null then raise exception 'Not a partner login'; end if;
  if p_status not in ('In transit','Received by weaver','QC checked','Closed') then
    raise exception 'Status not allowed for weaver: %', p_status; end if;
  update public.partner_returns
     set status = p_status,
         qc_note = coalesce(nullif(trim(coalesce(p_qc_note,'')),''), qc_note),
         received_on = case when p_status='Received by weaver'
                            then coalesce(received_on, current_date) else received_on end,
         updated_at = now()
   where id = p_id and partner_id = public.current_partner_id()
     and status not in ('Closed','Cancelled')
  returning * into row_out;
  if row_out is null then raise exception 'Return not found for this partner or already closed'; end if;
  insert into public.audit_log(actor, action)
  values (public.jwt_email(), 'Return to weaver ' || row_out.code || ' -> ' || p_status);
  return row_out;
end $$;

-- Readiness: extend partner_update_stock with in-weaving qty + ready date.
drop function if exists public.partner_update_stock(uuid,int,boolean,text,text);
create or replace function public.partner_update_stock(
  p_product_id uuid, p_stock int, p_available boolean default null,
  p_photo_url text default null, p_reason text default 'Weaver stock update',
  p_in_weaving_qty int default null, p_ready_on date default null)
returns public.products language plpgsql security definer set search_path = public as $$
declare prod public.products; delta int;
begin
  if public.current_partner_id() is null then raise exception 'Not a partner login'; end if;
  if p_stock is null or p_stock < 0 then raise exception 'Stock cannot be negative'; end if;
  if p_in_weaving_qty is not null and p_in_weaving_qty < 0 then raise exception 'In-weaving qty cannot be negative'; end if;
  select * into prod from public.products
   where id = p_product_id and partner_id = public.current_partner_id()
   for update;
  if not found then raise exception 'Piece not found for this partner'; end if;
  delta := p_stock - prod.stock;
  update public.products
     set stock = p_stock,
         weaver_available = coalesce(p_available, weaver_available),
         photo_url = coalesce(p_photo_url, photo_url),
         in_weaving_qty = coalesce(p_in_weaving_qty, in_weaving_qty),
         ready_on = coalesce(p_ready_on, ready_on),
         updated_at = now()
   where id = prod.id returning * into prod;
  insert into public.stock_adjustments(product_id, partner_id, actor_email, delta, reason)
  values (prod.id, prod.partner_id, public.jwt_email(), delta,
          prod.sku || ' · ' || coalesce(nullif(p_reason,''), 'Weaver stock update'));
  insert into public.audit_log(actor, action)
  values (public.jwt_email(),
          'Weaver stock/readiness update ' || prod.sku || ' -> stock ' || p_stock ||
          ' · in weaving ' || prod.in_weaving_qty ||
          case when prod.ready_on is null then '' else ' · ready ' || prod.ready_on end);
  return prod;
end $$;

revoke all on function public.partner_update_reorder(uuid,text,date,date,text,text),
  public.admin_receive_reorder(uuid),
  public.partner_update_dispatch(uuid,text,date,text),
  public.partner_update_return(uuid,text,text),
  public.partner_update_stock(uuid,int,boolean,text,text,int,date) from public;
grant execute on function public.partner_update_reorder(uuid,text,date,date,text,text),
  public.admin_receive_reorder(uuid),
  public.partner_update_dispatch(uuid,text,date,text),
  public.partner_update_return(uuid,text,text),
  public.partner_update_stock(uuid,int,boolean,text,text,int,date) to authenticated;

-- Verify:
-- select email, partner_id, status, user_id from public.partner_users;
-- select sku, name, stock, partner_id from public.products;
-- select tablename, rowsecurity from pg_tables where schemaname='public';
