-- Kamakshi Handlooms — remove ALL demo/illustrative seed data (clean accounts)
-- Run ONCE in the Neon SQL Editor of the kamakshi-handlooms project.
-- Targets ONLY rows seeded by schema.sql section 4 (2 illustrative products:
-- KH-KS-001 'Classic Cream Kasavu (illustrative)', KH-TN-001 'Negamam Cotton
-- Saree (illustrative)') plus any illustrative/sample rows that may have been
-- pushed from older demo builds. Real products/orders (illustrative = false,
-- real customer/partner names) are NOT touched. Safe to re-run: second run
-- deletes 0 rows. Wrapped in a transaction — all or nothing.

begin;

-- 1) Sample orders first (order_items/order_events cascade from orders).
--    Collect their order numbers for the text-keyed tables below.
create temp table _sample_orders on commit drop as
  select order_no from public.orders
  where illustrative is true
     or customer ilike 'Sample Customer%'
     or awb ilike 'SAMPLE-%';

delete from public.payments    where order_no in (select order_no from _sample_orders);
delete from public.settlements where order_no in (select order_no from _sample_orders)
                                   or source ilike '%(sample)%'
                                   or utr ilike 'SAMPLE-%';
delete from public.invoices    where order_no in (select order_no from _sample_orders);
delete from public.returns_qc  where order_no in (select order_no from _sample_orders)
                                   or order_no ilike '%(sample)%';
delete from public.orders      where order_no in (select order_no from _sample_orders);

-- 2) Illustrative products and rows that reference them (FK-safe order).
delete from public.order_items
 where product_id in (select id from public.products where illustrative is true);
delete from public.stock_adjustments
 where product_id in (select id from public.products where illustrative is true);
delete from public.batches
 where sku in (select sku from public.products where illustrative is true);
delete from public.products
 where illustrative is true
    or (sku in ('KH-KS-001', 'KH-TN-001') and name ilike '%(illustrative)%');

-- 3) Other demo-only rows (expenses / partners / POs / audit) if ever pushed.
delete from public.expenses        where head ilike '%(sample)%';
delete from public.purchase_orders where supplier ilike 'Illustrative%'
                                      or status ilike 'Sample%';
delete from public.weavers         where name ilike 'Illustrative%';
-- audit_log is append-only for browser roles; this runs as DB owner in the
-- SQL editor, which is the intended one-time clean-up path.
delete from public.audit_log       where action ilike '%demo seed%'
                                      or action ilike '%illustrative%';

commit;

-- Verify clean accounts (all should be 0):
select
  (select count(*) from public.products where illustrative) as illustrative_products,
  (select count(*) from public.orders   where illustrative) as illustrative_orders,
  (select count(*) from public.products) as total_products,
  (select count(*) from public.orders)   as total_orders;
