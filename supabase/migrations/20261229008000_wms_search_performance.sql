BEGIN;
SET LOCAL lock_timeout='3s';
-- Search-only optimization. No product, inventory, promotion, sales, or history mutations.
-- Fully qualified pure built-ins allow PostgreSQL to inline the helper functions.
DO $guard$ BEGIN
 IF position('public.wms_sku_code_eq_v1(v.sku,t.q)' in pg_get_functiondef('public.wms_product_search_v1(text)'::regprocedure))=0 THEN RAISE EXCEPTION 'Baseline standard search berbeda'; END IF;
 IF position('regexp_replace(translate' in pg_get_functiondef('public.wms_sku_search_key_v1(text)'::regprocedure))=0 THEN RAISE EXCEPTION 'Baseline lookup key berbeda'; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.wms_sku_search_key_v1(v text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
 SELECT pg_catalog.lower(pg_catalog.translate(coalesce(v,''),U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF',''))
$f$;
CREATE OR REPLACE FUNCTION public.wms_sku_code_eq_v1(v text,q text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
 SELECT public.wms_sku_search_key_v1(q) OPERATOR(pg_catalog.<>) '' AND public.wms_sku_search_key_v1(v) OPERATOR(pg_catalog.=) public.wms_sku_search_key_v1(q)
$f$;
CREATE OR REPLACE FUNCTION public.wms_sku_code_contains_v1(v text,q text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$
 SELECT public.wms_sku_search_key_v1(q) OPERATOR(pg_catalog.<>) '' AND pg_catalog.strpos(public.wms_sku_search_key_v1(v),public.wms_sku_search_key_v1(q)) OPERATOR(pg_catalog.>) 0
$f$;
-- Materialize each lookup key once, not repeatedly inside every branch of CASE.
CREATE OR REPLACE FUNCTION public.wms_product_search_v1(p_search text)
RETURNS TABLE(product_id uuid,variant_id uuid,relevance integer,sku text,barcode text,color text,size text,is_active boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $fn$
 WITH term AS MATERIALIZED (
  SELECT regexp_replace(lower(btrim(coalesce(p_search,''))),'[[:space:]]+',' ','g') q,
         public.wms_sku_search_key_v1(p_search) k
 ), keys AS MATERIALIZED (
  SELECT p.id product_id,v.id variant_id,p.product_code,v.sku,v.barcode,v.color,v.size,p.brand,
         (p.is_active AND coalesce(v.is_active,false)) is_active,
         public.wms_sku_search_key_v1(v.sku) sk,
         public.wms_sku_search_key_v1(v.barcode) bk,
         public.wms_sku_search_key_v1(p.product_code) pk,
         regexp_replace(lower(btrim(coalesce(p.name,''))),'[[:space:]]+',' ','g') namekey,
         regexp_replace(lower(coalesce(p.name,'')),'[[:space:]]+',' ','g') namecontains
  FROM public.products p LEFT JOIN public.product_variants v ON v.product_id=p.id
  CROSS JOIN term t WHERE length(t.q) BETWEEN 1 AND 100
 ), candidates AS MATERIALIZED (
  SELECT r.*, CASE
   WHEN t.k<>'' AND (r.sk=t.k OR r.bk=t.k) THEN 0
   WHEN t.k<>'' AND r.pk=t.k THEN 1
   WHEN r.namekey=t.q THEN 2
   WHEN t.k<>'' AND (strpos(r.sk,t.k)=1 OR strpos(r.bk,t.k)=1 OR strpos(r.pk,t.k)=1) THEN 3
   WHEN strpos(r.namecontains,t.q)=1 THEN 4
   WHEN t.k<>'' AND (strpos(r.sk,t.k)>0 OR strpos(r.bk,t.k)>0 OR strpos(r.pk,t.k)>0) THEN 5
   WHEN strpos(r.namecontains,t.q)>0 THEN 6
   WHEN strpos(lower(coalesce(r.color,'')),t.q)>0 OR strpos(lower(coalesce(r.size,'')),t.q)>0 OR strpos(lower(coalesce(r.brand,'')),t.q)>0 THEN 7
   ELSE 99 END relevance
  FROM keys r CROSS JOIN term t
 ), ranked AS (
  SELECT c.*,min(c.relevance) OVER() best FROM candidates c WHERE c.relevance<99
 )
 SELECT r.product_id,r.variant_id,r.relevance,r.sku::text,r.barcode::text,r.color::text,r.size::text,r.is_active FROM ranked r
 WHERE r.best>2 OR r.relevance=r.best
 ORDER BY r.relevance,r.product_code,r.sku,r.product_id,r.variant_id;
$fn$;
COMMIT;
