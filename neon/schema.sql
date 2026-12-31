-- Kamakshi Handlooms — Private Admin Portal schema (Neon free tier)
-- Run ONCE in the Neon SQL Editor of the NEW kamakshi-handlooms project,
-- AFTER enabling Managed Better Auth + Data API (see README). Never FitBuddies.
-- Security: RLS on every table. Anonymous may read ONLY published products.
-- Everything else (orders, ledger, margins, payouts, audit) is single-admin only.
-- Neon specifics: Data API roles are `anonymous` / `authenticated`; the JWT
-- `sub` claim (= neon_auth."user".id) is read with auth.user_id(). There is
-- NO Supabase auth schema / auth.jwt() here. Managed Better Auth has no TOTP
-- MFA yet (roadmap) — see README for the email-code step-up + Cloudflare
-- Access recommendation. Do not paste the connection string into the portal.

create extension if not exists pgcrypto;

-- 1) Single-admin allowlist -------------------------------------------------
-- user_id is filled from neon_auth."user" after the admin account is created
-- (step at the end of this file / README). Email match is a fallback only.
create table if not exists public.admin_allowlist (
  email text primary key,
  user_id text unique,
  created_at timestamptz not null default now()
);
-- >>> EDIT THIS LINE with the admin email before running <<<
insert into public.admin_allowlist(email) values ('REPLACE_WITH_ADMIN_EMAIL@example.com')
  on conflict do nothing;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.admin_allowlist a
    where (a.user_id is not null and a.user_id = (select auth.user_id()))
       or lower(a.email) = lower(coalesce(
            nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', ''))
  );
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated, anonymous;

-- 2) Tables -----------------------------------------------------------------
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  sku text unique not null, name text not null,
  price numeric not null check (price >= 0), compare_price numeric,
  court text check (court in ('Temple Morning','Onam','Wedding Guest','Festival Evening','Grihapravesham','Everyday Grace')),
  weave text check (weave in ('Single Mundu','Double Mundu','Kara Border','Tissue Kasavu','TN Cotton — Negamam','TN Cotton — Kovai Kora')), -- no silk
  fabric text, zari text check (zari in ('Real zari (certified)','Tested zari','Imitation zari (labelled)','No zari')),
  border text, colour text, length_blouse text, description text, photo_url text,
  stock int not null default 0, reserved int not null default 0, sold int not null default 0,
  weaver text, origin text, gi_status text, handloom_mark text,
  featured_finest boolean default false, featured_rail boolean default false, featured_court boolean default false,
  status text not null default 'draft' check (status in ('draft','published','sold_out')),
  sort_order int default 0, illustrative boolean default false,
  created_at timestamptz default now(), updated_at timestamptz default now()
);
create table if not exists public.stock_adjustments (
  id uuid primary key default gen_random_uuid(), product_id uuid references public.products(id),
  delta int not null, reason text, created_at timestamptz default now());
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(), order_no text unique not null,
  order_date date not null default current_date, customer text, customer_phone text, customer_email text,
  channel text check (channel in ('Website','WhatsApp','Offline','Instagram')),
  state text, gross numeric not null, discount numeric default 0, shipping numeric default 0,
  gst_rate numeric default 5, weaver_cost numeric default 0, fees numeric default 0,
  payment_method text, payment_status text default 'Pending',
  stage text default 'New' check (stage in ('New','Confirmed','QC Photo Pending','Packed','Dispatched','In Transit','Out for Delivery','Delivered','Return Window','Payout Due','Completed','NDR','RTO','Return','Cancelled','On Hold')),
  courier text, awb text, illustrative boolean default false,
  created_at timestamptz default now(), updated_at timestamptz default now());
create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(), order_id uuid references public.orders(id) on delete cascade,
  product_id uuid references public.products(id), sku text, name text, qty int default 1, price numeric);
create table if not exists public.order_events (
  id uuid primary key default gen_random_uuid(), order_id uuid references public.orders(id) on delete cascade,
  event text not null, detail text, created_at timestamptz default now());
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(), order_no text, amount numeric not null,
  method text, paid_on date default current_date, status text default 'Received', reference text);
create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(), expense_date date default current_date, head text, amount numeric not null);
create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(), invoice_no text unique not null, type text,
  order_no text, total numeric, gstin text, irn text, issued_on date default current_date, status text default 'Issued');
create table if not exists public.settlements (
  id uuid primary key default gen_random_uuid(), settled_on date, source text, order_no text,
  gross numeric, fees numeric default 0, gst_on_fees numeric default 0, tcs numeric default 0, tds numeric default 0,
  net numeric, utr text, status text default 'Unmatched');
create table if not exists public.weavers (
  id uuid primary key default gen_random_uuid(), name text not null, type text, place text,
  phone text, email text, terms text, balance_due numeric default 0);
create table if not exists public.purchase_orders (
  id uuid primary key default gen_random_uuid(), po_no text unique, supplier text, item text, amount numeric, status text);
create table if not exists public.grns (
  id uuid primary key default gen_random_uuid(), po_no text, received_on date, qty int, qc_result text, notes text);
create table if not exists public.supplier_invoices (
  id uuid primary key default gen_random_uuid(), supplier text, invoice_no text, amount numeric,
  gst_amount numeric, due_on date, status text default 'Payable'); -- PO/GRN/invoice 3-way match
create table if not exists public.supplier_payments (
  id uuid primary key default gen_random_uuid(), supplier text, amount numeric, paid_on date, reference text, kind text default 'Payout');
create table if not exists public.returns_qc (
  id uuid primary key default gen_random_uuid(), order_no text, reason text,
  qc_grade text check (qc_grade in ('Restock','Refurbish','Reject')), status text, created_at timestamptz default now());
create table if not exists public.batches (
  id uuid primary key default gen_random_uuid(), batch_no text unique, supplier text, sku text,
  qty int, received_on date, notes text); -- supplier -> SKU -> order traceability
create table if not exists public.gst_entries (
  id uuid primary key default gen_random_uuid(), entry_date date, kind text check (kind in ('Output','Input','TCS','TDS')),
  amount numeric, reference text);
create table if not exists public.settings (
  key text primary key, value jsonb);
insert into public.settings(key,value) values
 ('margin_pct','30'),('gst_rate','5'),('payout_days','7'),('low_stock','3')
 on conflict do nothing;
create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(), at timestamptz default now(),
  actor text, action text not null);

-- 3) Row Level Security ------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['products','stock_adjustments','orders','order_items',
    'order_events','payments','expenses','invoices','settlements','weavers','purchase_orders','grns',
    'supplier_invoices','supplier_payments','returns_qc','batches','gst_entries','settings','audit_log']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;
-- Allowlist: RLS enabled but NOT forced, so is_admin() (security definer,
-- owned by the DB owner) can read it without policy recursion. Browser roles
-- still get only the narrow policy below.
alter table public.admin_allowlist enable row level security;

-- Grants: Data API needs table privileges BEFORE RLS applies. Revoke any
-- broad default grants first, then grant narrowly. Re-run this section if
-- you ever re-enable the Data API with default grants.
revoke all on all tables in schema public from anonymous, authenticated;
grant usage on schema public to anonymous, authenticated;
grant select on public.products to anonymous;
grant select, insert, update, delete on
  public.products, public.stock_adjustments, public.orders, public.order_items,
  public.order_events, public.payments, public.expenses, public.invoices,
  public.settlements, public.weavers, public.purchase_orders, public.grns,
  public.supplier_invoices, public.supplier_payments, public.returns_qc,
  public.batches, public.gst_entries, public.settings
  to authenticated;
grant select, insert on public.audit_log to authenticated;
grant select on public.admin_allowlist to authenticated;

-- Public/anonymous: read ONLY published products (for kamakshihandlooms.com storefront).
drop policy if exists "anon read published products" on public.products;
create policy "anon read published products" on public.products
  for select to anonymous, authenticated using (status = 'published');

-- Admin: full access to business tables.
do $$
declare t text;
begin
  foreach t in array array['products','stock_adjustments','orders','order_items','order_events',
    'payments','expenses','invoices','settlements','weavers','purchase_orders','grns',
    'supplier_invoices','supplier_payments','returns_qc','batches','gst_entries','settings']
  loop
    execute format('drop policy if exists "admin all" on public.%I', t);
    execute format('create policy "admin all" on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t);
  end loop;
end $$;

-- Allowlist: admin can view; nobody can write from the browser (edit in SQL editor only).
drop policy if exists "admin read allowlist" on public.admin_allowlist;
create policy "admin read allowlist" on public.admin_allowlist
  for select to authenticated using (public.is_admin());

-- Audit log: admin may insert + read; NO update/delete policies = append-only.
drop policy if exists "admin insert audit" on public.audit_log;
create policy "admin insert audit" on public.audit_log
  for insert to authenticated with check (public.is_admin());
drop policy if exists "admin read audit" on public.audit_log;
create policy "admin read audit" on public.audit_log
  for select to authenticated using (public.is_admin());

-- 4) Illustrative seed (labelled; delete before launch) ----------------------
insert into public.products(sku,name,price,compare_price,court,weave,fabric,zari,stock,weaver,origin,status,illustrative)
values
 ('KH-KS-001','Classic Cream Kasavu (illustrative)',3499,4499,'Everyday Grace','Single Mundu','Cotton','Tested zari',12,'Illustrative Weaver','Kuthampully','draft',true),
 ('KH-TN-001','Negamam Cotton Saree (illustrative)',2799,3499,'Everyday Grace','TN Cotton — Negamam','Cotton','No zari',15,'Illustrative TN Society','Negamam','draft',true)
on conflict (sku) do nothing;
-- Clean-up before launch:  delete from public.products where illustrative;

-- 5) Link allowlist to the Better Auth user (run AFTER creating admin user) --
-- update public.admin_allowlist a set user_id = u.id::text
--   from neon_auth."user" u where lower(u.email) = lower(a.email);
-- Verify: select email, user_id from public.admin_allowlist;
-- Verify RLS: select tablename, rowsecurity from pg_tables where schemaname='public';
