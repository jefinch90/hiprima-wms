BEGIN;
DO $guard$ BEGIN
 IF to_regprocedure('public.wms_product_search_v1(text)') IS NOT NULL THEN RAISE EXCEPTION 'Search helper already exists'; END IF;
IF to_regprocedure('public.get_products_list(text,integer,integer)') IS NULL OR encode(sha256(convert_to(replace(pg_get_functiondef('public.get_products_list(text,integer,integer)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'a19ffe61c84335038bea195fdb8e116bab57f887fddbe9dfaef9fa3072dc1fc1' THEN RAISE EXCEPTION 'Baseline search berubah: get_products_list'; END IF;
IF to_regprocedure('public.wms_inventory_by_warehouse(uuid,text,integer,integer)') IS NULL OR encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_inventory_by_warehouse(uuid,text,integer,integer)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'eff8d5db2d58b784110b1158365727929da49c48ed5195ef477900e32ef26dc5' THEN RAISE EXCEPTION 'Baseline search berubah: wms_inventory_by_warehouse'; END IF;
IF to_regprocedure('public.search_inbound_skus(text,integer)') IS NULL OR encode(sha256(convert_to(replace(pg_get_functiondef('public.search_inbound_skus(text,integer)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'f53f47a8f65eb8bee47d24811d4a8461c89570f7a6615f15883290fa1e808961' THEN RAISE EXCEPTION 'Baseline search berubah: search_inbound_skus'; END IF;
IF to_regprocedure('public.search_transfer_skus(text,integer)') IS NULL OR encode(sha256(convert_to(replace(pg_get_functiondef('public.search_transfer_skus(text,integer)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '9c5851006dcb9241f86f6f1f0373fa9b82eabedb82ec7e7b14b31e32ccc2422f' THEN RAISE EXCEPTION 'Baseline search berubah: search_transfer_skus'; END IF;
IF to_regprocedure('public.wms_outbound_batch_catalog_v1(text,text,text,text)') IS NULL OR encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_outbound_batch_catalog_v1(text,text,text,text)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'baea5f7d794914169c9324332cc64b7f9f10b22af45ac9554a3eac522b9caa4b' THEN RAISE EXCEPTION 'Baseline search berubah: wms_outbound_batch_catalog_v1'; END IF;
IF to_regprocedure('public.wms_search_transfer_skus_v63(uuid,text,integer,boolean)') IS NULL OR encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_search_transfer_skus_v63(uuid,text,integer,boolean)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '6583bcc4ba55dab61b13c27e54f466a43b8e359bc1d0b31e3b18761b5b90d97e' THEN RAISE EXCEPTION 'Baseline search berubah: wms_search_transfer_skus_v63'; END IF;
IF to_regprocedure('public.wms_search_return_skus_v65(uuid,text,integer,boolean)') IS NULL OR encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_search_return_skus_v65(uuid,text,integer,boolean)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'f3c3cdd509db8aa215a096ef57e136953f69cd023b57c3d05435eefdcdcaa161' THEN RAISE EXCEPTION 'Baseline search berubah: wms_search_return_skus_v65'; END IF;
IF to_regprocedure('public.wms_pos_store_v1(text,jsonb)') IS NULL OR encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '7ece1e1c61b75ea93239769f0e45cb66be9620cde46bc2c6d1a98729de52e56a' THEN RAISE EXCEPTION 'Baseline search berubah: wms_pos_store_v1'; END IF;
IF to_regprocedure('public.wms_pos_promo_pilot(text,jsonb)') IS NULL OR encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'e84d23514163c29846ecd845b13150309b5afd3a2f82432428450f04342d430a' THEN RAISE EXCEPTION 'Baseline search berubah: wms_pos_promo_pilot'; END IF;
END $guard$;
CREATE FUNCTION public.wms_product_search_v1(p_search text)
RETURNS TABLE(product_id uuid,variant_id uuid,relevance integer,sku text,barcode text,color text,size text,is_active boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $fn$
 WITH term AS (
  SELECT regexp_replace(lower(btrim(coalesce(p_search,''))),'[[:space:]]+',' ','g') q
 ), candidates AS (
  SELECT p.id product_id,v.id variant_id,p.product_code,v.sku,v.barcode,v.color,v.size,(p.is_active AND coalesce(v.is_active,false)) is_active,
    CASE
     WHEN lower(btrim(v.sku))=t.q OR lower(btrim(v.barcode))=t.q THEN 0
     WHEN lower(btrim(p.product_code))=t.q THEN 1
     WHEN regexp_replace(lower(btrim(p.name)),'[[:space:]]+',' ','g')=t.q THEN 2
     WHEN strpos(lower(coalesce(v.sku,'')),t.q)=1 OR strpos(lower(coalesce(p.product_code,'')),t.q)=1 THEN 3
     WHEN strpos(regexp_replace(lower(coalesce(p.name,'')),'[[:space:]]+',' ','g'),t.q)=1 THEN 4
     WHEN strpos(lower(coalesce(v.sku,'')),t.q)>0 OR strpos(lower(coalesce(p.product_code,'')),t.q)>0 THEN 5
     WHEN strpos(regexp_replace(lower(coalesce(p.name,'')),'[[:space:]]+',' ','g'),t.q)>0 THEN 6
     WHEN strpos(lower(coalesce(v.color,'')),t.q)>0 OR strpos(lower(coalesce(v.size,'')),t.q)>0 OR strpos(lower(coalesce(p.brand,'')),t.q)>0 THEN 7
     ELSE 99 END relevance
  FROM public.products p
  LEFT JOIN public.product_variants v ON v.product_id=p.id
  CROSS JOIN term t WHERE length(t.q) BETWEEN 1 AND 100
 ), ranked AS (
  SELECT c.*,min(c.relevance) OVER() best FROM candidates c WHERE c.relevance<99
 )
 SELECT r.product_id,r.variant_id,r.relevance,r.sku::text,r.barcode::text,r.color::text,r.size::text,r.is_active FROM ranked r
 WHERE r.best>2 OR r.relevance=r.best
 ORDER BY r.relevance,r.product_code,r.sku,r.product_id,r.variant_id;
$fn$;
REVOKE ALL ON FUNCTION public.wms_product_search_v1(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_product_search_v1(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_products_list(p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(product_id uuid, product_code text, product_name text, brand text, variant_count bigint, total_qty bigint, total_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with matched as (select product_id,min(relevance) relevance from public.wms_product_search_v1(p_search) group by product_id), product_data as (
    select
      p.id as product_id,
      p.product_code,
      p.name as product_name,
      p.brand,
      m.relevance,

      count(distinct pv.id)::bigint as variant_count,

      coalesce(sum(i.qty_on_hand), 0)::bigint as total_qty

    from public.products p
    left join matched m on m.product_id=p.id

    left join public.product_variants pv
      on pv.product_id = p.id

    left join public.inventory i
      on i.variant_id = pv.id

    where coalesce(trim(p_search),'')='' or m.product_id is not null

    group by
      p.id,
      p.product_code,
      p.name,
      p.brand,m.relevance
  )

  select
    d.product_id,d.product_code,d.product_name,d.brand,d.variant_count,d.total_qty,
    count(*) over()::bigint as total_count
  from product_data d
  order by d.relevance nulls last,d.product_name,d.product_code,d.product_id
  limit greatest(p_limit, 1)
  offset greatest(p_offset, 0);
$function$;

CREATE OR REPLACE FUNCTION public.wms_inventory_by_warehouse(p_warehouse_id uuid, p_search text, p_limit integer, p_offset integer)
 RETURNS TABLE(variant_id uuid, sku text, product_code text, product_name text, brand text, color text, size text, barcode text, normal_qty bigint, defect_qty bigint, reject_qty bigint, total_qty bigint, normal_locations text, defect_locations text, reject_locations text, total_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$

    WITH balances AS (
        SELECT
            i.variant_id,
            a.area_type::text AS qc,
            w.name || ' / ' || l.code AS rack,
            sum(i.qty_on_hand)::bigint AS qty
        FROM public.inventory i
        JOIN public.locations l
            ON l.id=i.location_id
        JOIN public.stock_areas a
            ON a.id=l.area_id
        JOIN public.warehouses w
            ON w.id=a.warehouse_id
        WHERE p_warehouse_id IS NULL
           OR w.id=p_warehouse_id
        GROUP BY
            i.variant_id,a.area_type,w.name,l.code
    ),
    result AS (
        SELECT
            pv.id AS variant_id,
            pv.sku,
            p.product_code,
            p.name AS product_name,
            p.brand,
            pv.color,
            pv.size,
            pv.barcode,
            sr.relevance,
            coalesce(sum(b.qty) FILTER(
                WHERE b.qc='normal'),0)::bigint AS normal_qty,
            coalesce(sum(b.qty) FILTER(
                WHERE b.qc='defect'),0)::bigint AS defect_qty,
            coalesce(sum(b.qty) FILTER(
                WHERE b.qc='reject'),0)::bigint AS reject_qty,
            coalesce(sum(b.qty),0)::bigint AS total_qty,
            string_agg(
                b.rack || ' - ' || b.qty || ' pcs',
                ', ' ORDER BY b.rack
            ) FILTER (
                WHERE b.qc='normal' AND b.qty<>0
            ) AS normal_locations,
            string_agg(
                b.rack || ' - ' || b.qty || ' pcs',
                ', ' ORDER BY b.rack
            ) FILTER (
                WHERE b.qc='defect' AND b.qty<>0
            ) AS defect_locations,
            string_agg(
                b.rack || ' - ' || b.qty || ' pcs',
                ', ' ORDER BY b.rack
            ) FILTER (
                WHERE b.qc='reject' AND b.qty<>0
            ) AS reject_locations
        FROM public.product_variants pv
        JOIN public.products p
            ON p.id=pv.product_id
        LEFT JOIN public.wms_product_search_v1(p_search) sr ON sr.variant_id=pv.id
        LEFT JOIN balances b
            ON b.variant_id=pv.id
        WHERE coalesce(trim(p_search),'')='' OR sr.variant_id IS NOT NULL
        GROUP BY
            pv.id,pv.sku,p.product_code,p.name,p.brand,
            pv.color,pv.size,pv.barcode,sr.relevance
    )

    SELECT r.variant_id,r.sku,r.product_code,r.product_name,r.brand,r.color,r.size,r.barcode,r.normal_qty,r.defect_qty,r.reject_qty,r.total_qty,r.normal_locations,r.defect_locations,r.reject_locations,count(*) OVER()::bigint
    FROM result r
    ORDER BY r.relevance NULLS LAST,r.product_name,r.sku,r.variant_id
    LIMIT greatest(p_limit,1)
    OFFSET greatest(p_offset,0);

$function$;

CREATE OR REPLACE FUNCTION public.search_inbound_skus(p_search text, p_limit integer DEFAULT 20)
 RETURNS TABLE(variant_id uuid, sku text, product_code text, product_name text, brand text, color text, size text, total_qty bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select
    pv.id as variant_id,
    pv.sku,
    p.product_code,
    p.name as product_name,
    p.brand,
    pv.color,
    pv.size,
    coalesce(sum(i.qty_on_hand), 0)::bigint as total_qty

  from public.product_variants pv

  join public.products p
    on p.id = pv.product_id
  join public.wms_product_search_v1(p_search) sr on sr.variant_id=pv.id

  left join public.inventory i
    on i.variant_id = pv.id


  group by
    pv.id,
    pv.sku,
    p.product_code,
    p.name,
    p.brand,
    pv.color,
    pv.size,sr.relevance

  order by sr.relevance,pv.sku,pv.id

  limit least(
    greatest(coalesce(p_limit, 20), 1),
    50
  );
$function$;

CREATE OR REPLACE FUNCTION public.search_transfer_skus(p_search text, p_limit integer DEFAULT 20)
 RETURNS TABLE(variant_id uuid, sku text, product_code text, product_name text, brand text, color text, size text, total_qty bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select
    pv.id as variant_id,
    pv.sku,
    p.product_code,
    p.name as product_name,
    p.brand,
    pv.color,
    pv.size,
    sum(i.qty_on_hand)::bigint as total_qty

  from public.product_variants pv

  join public.products p
    on p.id = pv.product_id
  join public.wms_product_search_v1(p_search) sr on sr.variant_id=pv.id

  join public.inventory i
    on i.variant_id = pv.id
    and i.qty_on_hand > 0

  join public.locations l
    on l.id = i.location_id
    and l.is_active = true


  group by
    pv.id,
    pv.sku,
    p.product_code,
    p.name,
    p.brand,
    pv.color,
    pv.size,sr.relevance

  order by sr.relevance,pv.sku,pv.id

  limit least(
    greatest(coalesce(p_limit, 20), 1),
    50
  );
$function$;

CREATE OR REPLACE FUNCTION public.wms_outbound_batch_catalog_v1(p_type text, p_channel text, p_warehouse text, p_search text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE w uuid; result jsonb; n int;
BEGIN
 w:=public.wms_outbound_batch_warehouse_v1(p_type,p_channel,p_warehouse);
 IF length(trim(coalesce(p_search,'')))<2 THEN RAISE EXCEPTION 'Cari minimal dua karakter'; END IF;
 IF (SELECT count(DISTINCT variant_id) FROM public.wms_product_search_v1(p_search) WHERE relevance=0)>1 THEN RAISE EXCEPTION 'Barcode atau SKU ambigu. Cari SKU lengkap.'; END IF;
 WITH v AS (
 SELECT pv.id AS variant_id,pv.sku,p.product_code,p.name AS product_name,pv.color,pv.size,pv.barcode,l.id AS location_id,l.code AS rack,i.qty_on_hand AS available,c.warehouse_key
 FROM public.inventory i JOIN public.product_variants pv ON pv.id=i.variant_id JOIN public.products p ON p.id=pv.product_id JOIN public.wms_product_search_v1(p_search) sr ON sr.variant_id=pv.id
 JOIN public.locations l ON l.id=i.location_id AND l.is_active
 JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND upper(a.area_type::text)='NORMAL'
 JOIN public.wms_warehouse_config c ON c.warehouse_id=a.warehouse_id
 WHERE a.warehouse_id=w AND i.qty_on_hand>0 AND pv.is_active AND p.is_active
 AND (p_type<>'sale' OR NOT coalesce(pv.is_non_sale,false))

 ORDER BY sr.relevance,pv.sku,l.code
 LIMIT 200)
 SELECT count(*)::int,coalesce(jsonb_agg(to_jsonb(v)),'[]'::jsonb) INTO n,result FROM v;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.wms_search_transfer_skus_v63(p_warehouse_id uuid, p_search text, p_limit integer DEFAULT 30, p_positive_only boolean DEFAULT true)
 RETURNS TABLE(variant_id uuid, sku text, product_code text, product_name text, brand text, color text, size text, total_qty bigint, rack_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q text:=lower(btrim(coalesce(p_search,'')));
BEGIN
 PERFORM public.wms_sc_active(p_warehouse_id);
 IF q='' OR length(q)>100 THEN RETURN; END IF;
 RETURN QUERY SELECT pv.id,pv.sku::text,p.product_code::text,p.name::text,p.brand::text,pv.color::text,pv.size::text,coalesce(z.qty,0)::bigint,coalesce(z.racks,0)::bigint
 FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id JOIN public.wms_product_search_v1(q) sr ON sr.variant_id=pv.id
 LEFT JOIN LATERAL (SELECT sum(i.qty_on_hand)::bigint qty,count(*)::bigint racks FROM public.inventory i JOIN public.locations l ON l.id=i.location_id AND l.is_active JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND a.warehouse_id=p_warehouse_id WHERE i.variant_id=pv.id AND i.qty_on_hand>0) z ON true
 WHERE (NOT coalesce(p_positive_only,true) OR coalesce(z.qty,0)>0)
 ORDER BY sr.relevance,pv.sku,pv.id LIMIT least(greatest(coalesce(p_limit,30),1),50);
END;$function$;

CREATE OR REPLACE FUNCTION public.wms_search_return_skus_v65(p_warehouse_id uuid, p_search text, p_limit integer DEFAULT 30, p_positive_only boolean DEFAULT false)
 RETURNS TABLE(variant_id uuid, sku text, product_code text, product_name text, brand text, color text, size text, total_qty bigint, rack_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q text:=lower(btrim(coalesce(p_search,'')));
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_sc_active(p_warehouse_id);
 IF q='' OR length(q)>100 THEN RETURN; END IF;
 RETURN QUERY SELECT pv.id,pv.sku,p.product_code,p.name,p.brand,pv.color,pv.size,coalesce(z.qty,0)::bigint,coalesce(z.racks,0)::bigint
 FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id JOIN public.wms_product_search_v1(q) sr ON sr.variant_id=pv.id
 LEFT JOIN LATERAL (SELECT sum(i.qty_on_hand)::bigint qty,count(*)::bigint racks FROM public.inventory i JOIN public.locations l ON l.id=i.location_id AND l.is_active JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND a.warehouse_id=p_warehouse_id WHERE i.variant_id=pv.id AND i.qty_on_hand>0) z ON true
 WHERE pv.is_active AND p.is_active AND (NOT coalesce(p_positive_only,false) OR coalesce(z.qty,0)>0)
 ORDER BY sr.relevance,pv.sku,pv.id LIMIT least(greatest(coalesce(p_limit,30),1),50);
END;$function$;

CREATE OR REPLACE FUNCTION public.wms_pos_store_v1(op text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
 deal jsonb; detail jsonb; prior_qty int; credit bigint;
 points bigint; spend bigint; earned bigint; gross bigint; member boolean:=false;
 wh uuid; actor_id uuid:=auth.uid(); cfg public.pos_store_control%ROWTYPE;
 tel text; dob text; cust uuid; req uuid; old public.pos_store_sales%ROWTYPE;
 line jsonb; item record; moved record; total bigint:=0; paid bigint; pay text; proof text;
 amount integer; receipt_lines jsonb:='[]'; result jsonb;
 receipt_at timestamptz; receipt_day date; receipt_seq bigint; public_receipt_no text;
 who text; added_pos boolean; added_checkout boolean; sc_correction boolean:=false; cashier_name text; supervisor_ok boolean; manager boolean; sid uuid; till public.pos_till_shifts%ROWTYPE;
 evt public.pos_till_log%ROWTYPE; job public.pos_till_cases%ROWTYPE;
 style jsonb; stamp text; breakdown jsonb; debit_edc jsonb; expected bigint; counted bigint; rec jsonb;
 parts jsonb; repl jsonb; diff bigint; original uuid; ret uuid; dest uuid; doc jsonb; lin jsonb; src record;
 units integer; quality text; target uuid; memo text; hist jsonb; newitem jsonb; orig_line jsonb;
BEGIN
 SELECT role::text, nullif(left(btrim(regexp_replace(coalesce(full_name,''),'[[:cntrl:]]',' ','g')),80),'')
 INTO STRICT who,cashier_name FROM public.profiles WHERE id=actor_id AND is_active FOR SHARE;
 manager:=who IN ('owner','admin');
 supervisor_ok:=manager OR who='operational_manager';
 IF who IS NULL OR who NOT IN ('owner','admin','operational_manager','warehouse_manager','warehouse_staff','sales_coordinator')
   OR (supervisor_ok AND public.wms_v675_financial_read() IS NOT TRUE) THEN RAISE EXCEPTION 'Akses POS ditolak'; END IF;
 SELECT c.warehouse_id INTO STRICT wh FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active FOR SHARE OF c,w;
 added_pos:=public.wms_store_access_allowed(wh,'pos_view');
 added_checkout:=public.wms_store_access_allowed(wh,'pos_checkout');
 IF who='sales_coordinator' THEN
   IF NOT added_pos THEN RAISE EXCEPTION 'Akses Kasir Store belum diberikan'; END IF;
   PERFORM public.wms_store_access_lock(wh,'pos_view');
   IF op IS NULL OR op NOT IN ('access','search','open','summary','status','checkout','prepare_payment','close','history','find','create')
   THEN RAISE EXCEPTION 'Operasi kasir tidak diizinkan'; END IF;
   IF op IN ('open','close','checkout','prepare_payment','find','create') THEN PERFORM public.wms_store_access_lock(wh,'pos_checkout'); END IF;
   sc_correction:=EXISTS(SELECT 1 FROM public.wms_staff_warehouses sw WHERE sw.profile_id=actor_id AND sw.warehouse_id=wh);
 ELSIF who='operational_manager' AND added_pos THEN
   IF NOT EXISTS(SELECT 1 FROM public.wms_staff_warehouses sw WHERE sw.profile_id=actor_id AND sw.warehouse_id=wh FOR SHARE) THEN
    PERFORM public.wms_store_access_lock(wh,'pos_view');
    IF op IS NULL OR op NOT IN ('access','search','open','summary','status','checkout','prepare_payment','close','history','find','create') THEN RAISE EXCEPTION 'Operasi kasir tidak diizinkan'; END IF;
    IF op IN ('open','close','checkout','prepare_payment','find','create') THEN PERFORM public.wms_store_access_lock(wh,'pos_checkout'); END IF;
    supervisor_ok:=false;
   ELSE
    PERFORM public.wms_assert_warehouse_active(wh);
   END IF;
 ELSE
   PERFORM public.wms_assert_warehouse_active(wh);
   IF public.wms_can_operate(wh) IS NOT TRUE THEN RAISE EXCEPTION 'Akses STORE ditolak'; END IF;
   IF NOT manager THEN
     PERFORM 1 FROM public.wms_staff_warehouses sw WHERE sw.profile_id=actor_id AND sw.warehouse_id=wh FOR SHARE;
     IF NOT FOUND THEN RAISE EXCEPTION 'Penugasan STORE wajib'; END IF;
   END IF;
 END IF;
 SELECT * INTO STRICT cfg FROM public.pos_store_control WHERE singleton FOR SHARE;
 SELECT * INTO till FROM public.pos_till_shifts t WHERE t.cashier=actor_id AND t.wh_id=wh AND t.closed IS NULL;
 sid:=till.id;
 SELECT s.style INTO style FROM public.pos_till_settings s WHERE s.wh_id=wh;
 style:=coalesce(style,'{"logo":true,"header":"OFFLINE STORE","footer":"Terima kasih sudah belanja!"}'::jsonb);
 IF op='access' THEN RETURN jsonb_build_object('store',wh,'sales',cfg.sales AND (who<>'sales_coordinator' OR added_checkout)
  AND (who<>'operational_manager' OR supervisor_ok OR added_checkout),'sc_correction',sc_correction,'promo_live',cfg.promo_live AND cfg.sales,'staff_payments',cfg.sales AND cfg.staff_payments,
 'crm',cfg.crm AND (who<>'sales_coordinator' OR added_checkout) AND (supervisor_ok OR (cfg.sales AND NOT cfg.loyalty)),'loyalty',cfg.loyalty AND supervisor_ok,'earn_step',cfg.earn_step,'redeem_value',cfg.redeem_value,
 'manager',manager,'supervisor',supervisor_ok,'shift',sid,'cashier_name',cashier_name,'style',style,'reversals',cfg.sales AND cfg.store_reversals); END IF;
 IF (p->>'store')::uuid IS DISTINCT FROM wh THEN RAISE EXCEPTION 'Gudang berubah'; END IF;
 IF NOT supervisor_ok AND (op='join' OR (op IN ('find','create') AND NOT (cfg.sales AND cfg.crm AND NOT cfg.loyalty))) THEN
   RAISE EXCEPTION 'CRM terkunci';
 END IF;
 IF op='history' THEN
   RETURN (SELECT coalesce(jsonb_agg(h.outcome ORDER BY h.at_time DESC),'[]') FROM
     (SELECT e.outcome||CASE WHEN e.action='checkout' THEN jsonb_build_object(
       'correction',(SELECT jsonb_build_object('id',c.id,'kind',c.kind,'status',c.status) FROM public.pos_till_cases c
         WHERE c.sale_id=e.id ORDER BY (c.status IN ('Menunggu','Disetujui')) DESC,c.requested DESC,c.id DESC LIMIT 1),
       'remaining',(SELECT coalesce(jsonb_object_agg(x->>'movement',greatest(0,(x->>'qty')::int-
          (SELECT coalesce(sum(t.units),0) FROM public.pos_till_returns t JOIN public.stock_movements m ON m.id=t.original_id
            WHERE m.movement_no::text=x->>'movement' AND m.reference_no='POS-'||e.id::text))), '{}'::jsonb)
          FROM jsonb_array_elements(e.outcome->'lines') x WHERE nullif(x->>'movement','') IS NOT NULL))
       WHEN e.action='execute' THEN jsonb_build_object('original_receipt_no',
         (SELECT s.receipt->>'receipt_no' FROM public.pos_store_sales s
          WHERE s.warehouse_id=e.wh_id AND s.request_id=CASE
            WHEN coalesce(e.outcome->>'sale','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN (e.outcome->>'sale')::uuid END))
       ELSE '{}'::jsonb END AS outcome,e.at_time FROM public.pos_till_log e WHERE e.wh_id=wh AND (supervisor_ok OR e.actor_id=auth.uid())
      AND e.action IN ('checkout','execute','close') AND (nullif(btrim(p->>'id'),'') IS NULL OR
        CASE WHEN btrim(p->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN e.id=btrim(p->>'id')::uuid
          WHEN btrim(p->>'id') ~* '^POS-STORE-[0-9]{8}-[0-9]{4,19}$' THEN (
           SELECT sale.request_id::text FROM public.pos_store_sales sale
           WHERE sale.warehouse_id=wh AND sale.receipt ? 'receipt_no' AND sale.receipt->>'receipt_no'=upper(btrim(p->>'id')))
           IN (e.id::text,CASE WHEN e.action='execute' THEN e.outcome->>'sale' END)
          ELSE false END)
      ORDER BY e.at_time DESC LIMIT 50) h);
 END IF;
 IF op='queue' THEN
   RETURN (SELECT coalesce(jsonb_agg(to_jsonb(c)-'requester'-'supervisor'||jsonb_build_object('mine',c.requester=actor_id,'method',s.receipt->>'method',
     'receipt_no',s.receipt->>'receipt_no','sale_time',s.receipt->>'time','edc_bank',s.receipt->>'edc_bank',
     'requester_name',(SELECT nullif(btrim(u.full_name),'') FROM public.profiles u WHERE u.id=c.requester))),'[]')
     FROM public.pos_till_cases c JOIN public.pos_store_sales s ON s.request_id=c.sale_id
     WHERE s.warehouse_id=wh AND (supervisor_ok OR c.requester=actor_id) AND c.status IN ('Menunggu','Disetujui'));
 END IF;
 IF op='racks' THEN
   RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('location',l.id,'rack',l.code,'qc',upper(a.area_type::text)) ORDER BY l.code),'[]')
    FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE a.warehouse_id=wh AND a.is_active AND l.is_active AND upper(a.area_type::text) IN ('NORMAL','DEFECT','REJECT'));
 END IF;
 IF op IN ('status','open','close','request','approve','decline','execute','settings','checkout','prepare_payment','summary') THEN
   IF op<>'summary' THEN
     req:=(p->>'request')::uuid;
     IF req IS NULL THEN RAISE EXCEPTION 'Request wajib'; END IF;
     stamp:=encode(sha256(convert_to(p::text,'UTF8')),'hex');
     IF op='status' THEN
       IF NOT pg_try_advisory_xact_lock(hashtextextended('pos:'||req::text,0)) THEN RETURN '{"status":"unknown"}'; END IF;
     ELSE
       PERFORM pg_advisory_xact_lock(hashtextextended('pos:'||req::text,0));
     END IF;
     IF op='checkout' OR (op='status' AND p->>'action'='checkout') THEN
       IF op='checkout' AND current_setting('transaction_isolation')<>'read committed' THEN
         RAISE EXCEPTION 'Isolasi checkout tidak sah';
       END IF;
       SELECT jsonb_build_object('request',req,'status','cancel_'||c.state) INTO result
       FROM public.pos_checkout_cancel_requests c
       WHERE c.request_id=req AND c.warehouse_id=wh AND c.cashier_id=actor_id AND c.state IN ('pending','cancelled')
        AND c.fingerprint=CASE WHEN op='checkout' THEN stamp
          ELSE encode(sha256(convert_to((p->'payload')::text,'UTF8')),'hex') END;
       IF FOUND THEN RETURN result; END IF;
       IF EXISTS(SELECT FROM public.pos_checkout_cancel_requests c WHERE c.request_id=req AND c.state IN ('pending','cancelled')) THEN
         RAISE EXCEPTION 'Konflik request';
       END IF;
     END IF;
     SELECT * INTO evt FROM public.pos_till_log e WHERE e.id=req;
     IF FOUND THEN
       IF evt.actor_id<>actor_id OR evt.wh_id<>wh OR evt.action IS DISTINCT FROM (CASE WHEN op='status' THEN p->>'action' ELSE op END)
          OR evt.fingerprint IS DISTINCT FROM (CASE WHEN op='status' THEN encode(sha256(convert_to((p->'payload')::text,'UTF8')),'hex') ELSE stamp END)
       THEN RAISE EXCEPTION 'Konflik request'; END IF;
       RETURN evt.outcome;
     END IF;
     IF op='status' THEN RETURN '{"status":"unknown"}'; END IF;
   END IF;
   IF op='settings' THEN
     style:=p->'style';
     IF NOT manager OR jsonb_typeof(style->'logo') IS DISTINCT FROM 'boolean' OR jsonb_typeof(style->'header') IS DISTINCT FROM 'string'
       OR jsonb_typeof(style->'footer') IS DISTINCT FROM 'string' OR length(style->>'header') NOT BETWEEN 1 AND 48 OR length(style->>'footer')>100
       OR (style ? 'bits' AND (jsonb_typeof(style->'bits') IS DISTINCT FROM 'string'
          OR octet_length(style->>'bits')<>6144 OR (style->>'bits') COLLATE "C" ~ '[^0-9a-f]'
          OR style->>'bits' ~ '^(0+|f+)$'))
       OR style-ARRAY['logo','header','footer','bits']::text[]<>'{}' THEN RAISE EXCEPTION 'Pengaturan ditolak'; END IF;
     INSERT INTO public.pos_till_settings VALUES(wh,style,actor_id,clock_timestamp())
       ON CONFLICT(wh_id) DO UPDATE SET style=excluded.style,editor=excluded.editor,changed=excluded.changed;
     result:=jsonb_build_object('style',style);
   ELSE
     IF op<>'summary' THEN
       IF NOT cfg.sales THEN RAISE EXCEPTION 'Pilot terkunci'; END IF;
       PERFORM public.wms_require_live();
     END IF;
     IF op='open' THEN
       sid:=req;
       INSERT INTO public.pos_till_shifts(id,wh_id,cashier,float_cash) VALUES(req,wh,actor_id,(p->>'cash')::bigint);
       result:=jsonb_build_object('shift',sid,'cash',(p->>'cash')::bigint);
     ELSIF op NOT IN ('approve','decline') THEN
       SELECT * INTO STRICT till FROM public.pos_till_shifts t WHERE t.id=(p->>'shift')::uuid AND t.cashier=actor_id AND t.wh_id=wh AND t.closed IS NULL FOR UPDATE;
       sid:=till.id;
     END IF;
     IF op IN ('close','summary') THEN
       SELECT jsonb_object_agg(k,coalesce(z.n,0)) INTO breakdown FROM unnest(ARRAY['Tunai','QRIS','Debit','Kredit','Transfer']) k
         LEFT JOIN (SELECT e.tender,sum(e.net) n FROM public.pos_till_log e WHERE e.shift_id=sid GROUP BY e.tender) z ON z.tender=k;
       SELECT jsonb_object_agg(k,coalesce(z.n,0)) INTO debit_edc FROM unnest(ARRAY['BCA','BNI','Tidak tercatat']) k
        LEFT JOIN (SELECT coalesce(e.outcome->>'edc_bank','Tidak tercatat') bank,sum(e.net) n FROM public.pos_till_log e
           WHERE e.shift_id=sid AND e.tender='Debit' GROUP BY 1) z ON z.bank=k;
       expected:=till.float_cash+(breakdown->>'Tunai')::bigint;
       result:=jsonb_build_object('shift',sid,'opened',till.opened,'float',till.float_cash,'expected',expected,'net',breakdown,'debit_edc',debit_edc);
       IF op='summary' THEN RETURN result; END IF;
       counted:=(p->>'cash')::bigint;
       IF counted IS NULL OR counted NOT BETWEEN 0 AND 9007199254740991 OR p->'summary' IS DISTINCT FROM result
         OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Periksa rekonsiliasi'; END IF;
       result:=result||jsonb_build_object('counted',counted,'difference',counted-expected);
       UPDATE public.pos_till_shifts SET closed=clock_timestamp(),reconciliation=result WHERE id=sid;
     END IF;
     IF op IN ('request','approve','decline','execute') THEN
       IF NOT cfg.store_reversals OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Koreksi terkunci'; END IF;
       IF op='request' THEN target:=(p->>'sale')::uuid;
       ELSE
         SELECT c.* INTO STRICT job FROM public.pos_till_cases c JOIN public.pos_store_sales s ON c.sale_id=s.request_id
           WHERE c.id=(p->>'case')::uuid AND s.warehouse_id=wh FOR UPDATE OF c;
         target:=job.sale_id;
       END IF;
       SELECT * INTO STRICT old FROM public.pos_store_sales s WHERE s.request_id=target AND s.warehouse_id=wh FOR UPDATE;
       doc:=old.receipt;
       IF op IN ('approve','decline') THEN
         IF NOT supervisor_ok OR job.requester=actor_id OR job.status<>'Menunggu' THEN RAISE EXCEPTION 'Supervisor berbeda wajib'; END IF;
         UPDATE public.pos_till_cases SET supervisor=actor_id,decided=clock_timestamp(),status=CASE WHEN op='approve' THEN 'Disetujui' ELSE 'Ditolak' END WHERE id=job.id;
         result:=jsonb_build_object('case',job.id);
       ELSE
         IF coalesce((doc->>'earned')::bigint,0)<>0 OR coalesce((doc->>'spent')::bigint,0)<>0
          OR EXISTS (SELECT FROM public.pos_store_ledger l WHERE l.sale_id=old.request_id)
          OR (old.customer IS NOT NULL AND (cfg.loyalty
               OR NOT (doc ?& ARRAY['earned','spent','balance']) OR doc->'earned' NOT IN ('null'::jsonb,'0'::jsonb)
               OR doc->'balance' IS DISTINCT FROM 'null'::jsonb OR doc->'spent' IS DISTINCT FROM '0'::jsonb
               OR NOT EXISTS (SELECT FROM public.pos_store_customers c WHERE c.id=old.customer AND c.warehouse_id=wh)))
          OR coalesce(doc->>'method','') NOT IN ('Tunai','QRIS','Debit','Kredit','Transfer','Gratis') THEN RAISE EXCEPTION 'Metode asal atau kebijakan member tidak didukung'; END IF;
         IF doc->>'method'='Gratis' AND ((doc->>'total')::bigint IS DISTINCT FROM 0 OR NOT doc ? 'promo') THEN RAISE EXCEPTION 'Struk gratis tidak sah'; END IF;
         IF op='request' THEN
           IF (old.actor<>actor_id AND NOT supervisor_ok) OR p->>'reason' IS NULL OR p->>'reason' NOT IN ('Ukuran','Kondisi','Salah transaksi','Berubah pikiran')
             OR p->>'kind' IS NULL OR p->>'kind' NOT IN ('Void','Retur','Tukar') THEN RAISE EXCEPTION 'Permintaan ditolak'; END IF;
           IF EXISTS (SELECT FROM public.pos_till_cases ac WHERE ac.sale_id=target AND ac.status IN ('Menunggu','Disetujui'))
           THEN RAISE EXCEPTION 'Pengajuan koreksi masih aktif. Buka Riwayat atau Persetujuan.'; END IF;
           memo:=p->>'kind';
           IF memo='Void' THEN
             SELECT jsonb_agg(jsonb_build_object('movement',x->>'movement','qty',x->'qty','location',x->'location','qc','NORMAL')) INTO parts FROM jsonb_array_elements(doc->'lines') x;
           ELSE parts:=p->'parts'; END IF;
           IF memo='Tukar' THEN repl:=p->'replacement'; END IF;
         ELSE
           IF job.requester<>actor_id OR job.supervisor IS NULL OR job.supervisor=actor_id OR job.status<>'Disetujui'
             OR p->'physical' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Belum disetujui atau belum diterima'; END IF;
           memo:=job.kind;parts:=job.parts;repl:=job.replacement;
         END IF;
         IF jsonb_typeof(parts) IS DISTINCT FROM 'array' OR jsonb_array_length(parts) NOT BETWEEN 1 AND 100
           OR EXISTS(SELECT FROM jsonb_array_elements(parts) x GROUP BY x->>'movement' HAVING count(*)>1)
           OR (memo='Tukar' AND jsonb_array_length(parts)<>1) THEN RAISE EXCEPTION 'Baris tidak sah'; END IF;
         diff:=0; rec:='[]';
         FOR lin IN SELECT value FROM jsonb_array_elements(parts) ORDER BY value->>'movement' LOOP
           SELECT x INTO STRICT orig_line FROM jsonb_array_elements(doc->'lines') x WHERE x->>'movement'=lin->>'movement';
           SELECT m.id INTO STRICT original FROM public.stock_movements m
             JOIN public.locations l ON l.id=m.from_location_id JOIN public.stock_areas a ON a.id=l.area_id
             WHERE m.movement_no=(orig_line->>'movement')::bigint AND m.reference_no='POS-'||target::text
              AND m.movement_type='outbound' AND m.sales_channel='Offline Store' AND m.transaction_type='sale'
              AND m.variant_id=(orig_line->>'variant')::uuid AND m.from_location_id=(orig_line->>'location')::uuid
              AND a.warehouse_id=wh AND m.quantity=(orig_line->>'qty')::int FOR UPDATE OF m;
           units:=(lin->>'qty')::int;quality:=lin->>'qc';dest:=(lin->>'location')::uuid;
           IF units IS NULL OR units<1 OR units+(SELECT coalesce(sum(z.units),0) FROM public.pos_till_returns z WHERE z.original_id=original)>(orig_line->>'qty')::int
             OR quality IS NULL OR quality NOT IN ('NORMAL','DEFECT','REJECT') OR (memo='Void' AND dest<>(orig_line->>'location')::uuid)
             THEN RAISE EXCEPTION 'Sisa tidak cukup'; END IF;
           SELECT l.code INTO STRICT proof FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id
             WHERE l.id=dest AND l.is_active AND a.is_active AND a.warehouse_id=wh AND upper(a.area_type::text)=quality FOR SHARE OF l,a;
           SELECT coalesce(sum(z.units),0) INTO prior_qty FROM public.pos_till_returns z WHERE z.original_id=original;
           credit:=units*public.wms_pos_promo_integral_rupiah_v1(orig_line->'price');
           IF doc ? 'promo' THEN
             IF (orig_line->>'participants')::int>0 THEN
               -- Sale snapshot consumes discounted units first. Remaining units refund at list.
               credit:=credit-ceil((orig_line->>'discount')::numeric*least(prior_qty+units,(orig_line->>'participants')::int)/(orig_line->>'participants')::int)
                           +ceil((orig_line->>'discount')::numeric*least(prior_qty,(orig_line->>'participants')::int)/(orig_line->>'participants')::int);
             ELSE
             credit:=floor((orig_line->>'net')::numeric*(prior_qty+units)/(orig_line->>'qty')::int)
                    -floor((orig_line->>'net')::numeric*prior_qty/(orig_line->>'qty')::int);
             END IF;
             IF credit IS NULL OR credit<0 THEN RAISE EXCEPTION 'Snapshot harga tidak sah'; END IF;
             orig_line:=orig_line||jsonb_build_object('net',credit,'discount',units*public.wms_pos_promo_integral_rupiah_v1(orig_line->'price')-credit,'offset',prior_qty);
           END IF;
           diff:=diff-credit;
           rec:=rec||jsonb_build_array(orig_line||jsonb_build_object('qty',units,'qc',quality,'location',dest,'destination',proof));
           IF op='execute' THEN
             -- STORE-only counterpart of v65 stock pair. Standard inventory and movement triggers remain active.
             PERFORM 1 FROM public.product_variants v JOIN public.products b ON b.id=v.product_id WHERE v.id=(orig_line->>'variant')::uuid AND v.is_active AND b.is_active FOR SHARE OF v,b;
             IF NOT FOUND THEN RAISE EXCEPTION 'SKU tidak aktif'; END IF;
             INSERT INTO public.inventory(variant_id,location_id,qty_on_hand,updated_at) VALUES((orig_line->>'variant')::uuid,dest,units,clock_timestamp())
             ON CONFLICT(variant_id,location_id) DO UPDATE SET qty_on_hand=public.inventory.qty_on_hand+excluded.qty_on_hand,updated_at=clock_timestamp();
             INSERT INTO public.stock_movements(movement_type,variant_id,to_location_id,quantity,reason,reference_no,notes,created_by)
              VALUES('return_in',(orig_line->>'variant')::uuid,dest,units,'Return customer','STORE-'||job.id::text,memo||' POS '||target::text,actor_id) RETURNING id INTO ret;
             INSERT INTO public.pos_till_returns VALUES(ret,job.id,original,units,quality);
           END IF;
         END LOOP;
         IF memo='Tukar' THEN
           SELECT i.variant_id,i.location_id,i.qty_on_hand,v.selling_price,v.sku,b.name,l.code INTO STRICT src
            FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
            JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
            WHERE i.variant_id=(repl->>'variant')::uuid AND i.location_id=(repl->>'location')::uuid AND a.warehouse_id=wh
            AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL' AND l.is_active AND a.is_active AND v.is_active AND b.is_active
            AND NOT coalesce(v.is_non_sale,false) AND v.selling_price BETWEEN 1 AND 1000000000 AND v.selling_price=trunc(v.selling_price)
            AND v.selling_price=(repl->>'price')::numeric AND i.qty_on_hand>=units AND v.id<>(orig_line->>'variant')::uuid FOR UPDATE OF i FOR SHARE OF l,a,v,b;
           diff:=diff+units*src.selling_price::bigint;
           newitem:=jsonb_build_object('variant',src.variant_id,'location',src.location_id,'price',src.selling_price,'qty',units,'sku',src.sku,'product',src.name,'rack',src.code);
           IF op='execute' THEN
             SELECT * INTO STRICT moved FROM public.post_outbound_transaction(src.variant_id,src.location_id,units,'STORE-X-'||job.id::text,'sale','Offline Store',0,'Tukar POS');
             IF moved.new_movement_no IS NULL OR moved.source_qty_after IS DISTINCT FROM src.qty_on_hand-units THEN RAISE EXCEPTION 'Stok berubah'; END IF;
             newitem:=newitem||jsonb_build_object('movement',moved.new_movement_no::text);
           END IF;
         END IF;
         IF doc->>'method'='Gratis' AND (memo='Tukar' OR diff IS DISTINCT FROM 0) THEN
           RAISE EXCEPTION 'Struk gratis: hanya retur atau void tanpa refund';
         END IF;
         IF op='request' THEN
           INSERT INTO public.pos_till_cases(id,sale_id,requester,kind,reason,parts,replacement,delta)
            VALUES(req,target,actor_id,memo,p->>'reason',rec,newitem,diff);
           result:=jsonb_build_object('case',req,'delta',diff);
         ELSE
           IF job.delta<>diff OR (p->>'delta')::bigint IS DISTINCT FROM diff OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
            OR job.parts IS DISTINCT FROM rec OR job.replacement IS DISTINCT FROM (newitem-'movement') THEN RAISE EXCEPTION 'Periksa selisih'; END IF;
           pay:=doc->>'method';
           proof:=NULL;
           IF diff<>0 AND pay<>'Tunai' THEN
             IF NOT cfg.staff_payments THEN RAISE EXCEPTION 'Konfirmasi pembayaran staf belum aktif'; END IF;
             IF p->'evidence' IS NOT NULL AND p->'evidence'<>'null'::jsonb AND jsonb_typeof(p->'evidence')<>'string' THEN RAISE EXCEPTION 'Nomor bukti opsional tidak valid'; END IF;
             proof:=nullif(upper(btrim(p->>'evidence')),'');
             IF proof IS NOT NULL AND (proof COLLATE "C" !~ '^[A-Z0-9 -]{1,32}$' OR regexp_replace(proof,'[ -]','','g') ~ '[0-9]{7}') THEN RAISE EXCEPTION 'Nomor bukti opsional tidak valid'; END IF;
             IF proof IS NOT NULL THEN
             IF pay='Transfer' THEN
               INSERT INTO public.pos_transfer_correction_refs(warehouse_id,ref_hash,request_id,case_id,actor_id)
               VALUES(wh,sha256(convert_to(proof,'UTF8')),req,job.id,actor_id);
             ELSE
               INSERT INTO public.pos_store_evidence(ref,warehouse_id,method,amount,verified_at,source,verified_by_staff,card_type)
                VALUES(proof,wh,CASE WHEN pay='QRIS' THEN pay ELSE 'Kartu' END,abs(diff),clock_timestamp(),'staff',actor_id,CASE WHEN pay<>'QRIS' THEN pay END);
             END IF;
             END IF;
           END IF;
           result:=jsonb_build_object('sale',target,'case',job.id,'kind',memo,'delta',diff,'method',pay,'lines',rec,'replacement',newitem,'manual_confirmation',CASE WHEN diff=0 THEN 'no_balance' ELSE 'staff_confirmed' END,'external_reference_provided',proof IS NOT NULL,'edc_bank',CASE WHEN pay='Debit' THEN doc->>'edc_bank' END,'cashier_name',cashier_name,'style',style,'manual',true);
         END IF;
         IF doc ? 'promo' AND op='execute' THEN result:=result||jsonb_build_object('promo',doc->'promo'); END IF;
       END IF;
     END IF;
   END IF;
   IF op NOT IN ('checkout','prepare_payment') THEN
     result:=result||jsonb_build_object('request',req,'action',op,'time',clock_timestamp(),'operator',left(actor_id::text,8));
     INSERT INTO public.pos_till_log(id,wh_id,actor_id,shift_id,action,fingerprint,outcome,tender,net)
      VALUES(req,wh,actor_id,sid,op,stamp,result,NULLIF(pay,'Gratis'),CASE WHEN op='execute' THEN diff ELSE 0 END);
     IF op='execute' THEN UPDATE public.pos_till_cases SET status='Selesai',completion=req WHERE id=job.id; END IF;
     RETURN result;
   END IF;
 END IF;

 IF op='search' THEN
   IF length(btrim(coalesce(p->>'q',''))) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Masukkan SKU atau barcode'; END IF;
   IF (SELECT count(DISTINCT variant_id) FROM public.wms_product_search_v1(p->>'q') WHERE relevance=0)>1 THEN RAISE EXCEPTION 'Barcode atau SKU ambigu. Cari SKU lengkap.'; END IF;
   RETURN (SELECT coalesce(jsonb_agg(x),'[]') FROM (
    SELECT v.id variant,l.id location,v.sku,v.barcode,b.name product,v.color,v.size,
      l.code rack,l.name source,i.qty_on_hand qty,v.selling_price price
    FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id
    JOIN public.products b ON b.id=v.product_id JOIN public.wms_product_search_v1(p->>'q') sr ON sr.variant_id=v.id JOIN public.locations l ON l.id=i.location_id
    JOIN public.stock_areas a ON a.id=l.area_id
    WHERE a.warehouse_id=wh AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL' AND NOT EXISTS (SELECT FROM public.ce_rack cr WHERE l.id IN (cr.rack,cr.stage)) AND NOT EXISTS (SELECT FROM public.ce_gate cg JOIN public.pos_event_p0 pe ON pe.id=cg.event WHERE pe.wh=a.warehouse_id AND cg.enabled AND pe.state='approved' AND clock_timestamp()>=pe.starts AND clock_timestamp()<pe.ends)
      AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
      AND i.qty_on_hand>0 AND v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price
    ORDER BY sr.relevance,v.sku,l.code LIMIT 60
   ) x);
 END IF;
 IF op='join' THEN
   IF NOT cfg.crm OR NOT cfg.loyalty OR p->'opt_in' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Persetujuan anggota wajib'; END IF;
   PERFORM public.wms_require_live();
   cust:=(p->>'customer')::uuid;
   IF NOT EXISTS(SELECT FROM public.pos_store_customers WHERE id=cust AND warehouse_id=wh) THEN RAISE EXCEPTION 'Profil tidak tersedia'; END IF;
   INSERT INTO public.pos_store_members(customer_id,enrolled_by) VALUES(cust,actor_id) ON CONFLICT DO NOTHING;
   SELECT balance INTO STRICT points FROM public.pos_store_members WHERE customer_id=cust;
   RETURN jsonb_build_object('id',cust,'balance',points);
 END IF;
 IF op IN ('find','create') THEN
   IF NOT cfg.crm THEN RAISE EXCEPTION 'CRM belum aktif'; END IF;
   IF jsonb_typeof(p->'phone') IS DISTINCT FROM 'string' OR char_length(p->>'phone')>32
      OR (op='find' AND p-ARRAY['store','phone']<>'{}'::jsonb)
      OR (op='create' AND p-ARRAY['store','phone','name','birthday','profile_consent']<>'{}'::jsonb)
   THEN RAISE EXCEPTION 'Data pelanggan tidak valid'; END IF;
   tel:=regexp_replace(p->>'phone','[ ().-]','','g');
   IF coalesce(tel,'') !~ '^(0|\+62|62)8[1-9][0-9]{7,10}$' THEN RAISE EXCEPTION 'Nomor HP tidak valid'; END IF;
   tel:=regexp_replace(tel,'^(0|\+62)','62');
   IF op='create' THEN
     PERFORM public.wms_require_live();
     IF p->'profile_consent' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Persetujuan simpan profil wajib'; END IF;
     IF jsonb_typeof(p->'name') IS DISTINCT FROM 'string' OR char_length(btrim(p->>'name')) NOT BETWEEN 1 AND 80
        OR p->>'name' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Nama pelanggan tidak valid'; END IF;
     dob:=nullif(p->>'birthday','');
     IF dob IS NOT NULL THEN
       IF dob !~ '^[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'Tanggal lahir tidak valid'; END IF;
       BEGIN PERFORM ('2000-'||dob)::date;
       EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'Tanggal lahir tidak valid'; END;
     END IF;
     INSERT INTO public.pos_store_customers(warehouse_id,phone,display_name,birthday_mmdd,whatsapp,created_by)
     VALUES(wh,tel,btrim(p->>'name'),dob,false,actor_id)
     ON CONFLICT(phone) DO NOTHING;
     IF NOT FOUND THEN RAISE EXCEPTION 'Nomor terdaftar. Gunakan Cari.'; END IF;
   END IF;
   RETURN coalesce((SELECT jsonb_build_object('id',c.id,'name',c.display_name,'balance',CASE WHEN cfg.loyalty THEN m.balance END) FROM public.pos_store_customers c LEFT JOIN public.pos_store_members m ON m.customer_id=c.id WHERE c.phone=tel AND c.warehouse_id=wh),'{}');
 END IF;
 IF op NOT IN ('checkout','prepare_payment') OR op IS NULL OR NOT cfg.sales THEN RAISE EXCEPTION 'Penjualan POS terkunci'; END IF;
 PERFORM public.wms_require_live();
 req:=(p->>'request')::uuid;
 IF req IS NULL THEN RAISE EXCEPTION 'Request wajib'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pos:'||req::text,0));
 SELECT * INTO old FROM public.pos_store_sales WHERE request_id=req;
 IF FOUND THEN
   IF old.actor<>actor_id OR old.warehouse_id<>wh OR old.payload<>p THEN RAISE EXCEPTION 'Konflik request'; END IF;
   RETURN old.receipt;
 END IF;
 cust:=(p->>'customer')::uuid;
 IF NOT supervisor_ok AND (coalesce((p->>'redeem')::bigint,0)<>0 OR
       (cust IS NOT NULL AND NOT (cfg.crm AND NOT cfg.loyalty))) THEN RAISE EXCEPTION 'CRM terkunci'; END IF;
 IF cust IS NOT NULL AND (NOT cfg.crm OR NOT EXISTS(SELECT FROM public.pos_store_customers WHERE id=cust AND warehouse_id=wh)) THEN RAISE EXCEPTION 'Pelanggan tidak tersedia'; END IF;
 spend:=coalesce((p->>'redeem')::bigint,0);
 IF cfg.loyalty AND cust IS NOT NULL THEN
   SELECT balance INTO points FROM public.pos_store_members WHERE customer_id=cust FOR UPDATE;
   member:=FOUND;
 END IF;
 IF spend<0 OR spend>coalesce(points,0) OR (spend>0 AND NOT member)
 OR (member AND ((p->>'earn_step')::integer IS DISTINCT FROM cfg.earn_step
             OR (p->>'redeem_value')::integer IS DISTINCT FROM cfg.redeem_value)) THEN
   RAISE EXCEPTION 'Periksa saldo atau aturan poin'; END IF;
 IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 100
 OR EXISTS(SELECT FROM jsonb_array_elements(p->'lines') x GROUP BY (x->>'variant')::uuid,(x->>'location')::uuid HAVING count(*)>1)
 THEN RAISE EXCEPTION 'Keranjang tidak valid'; END IF;
 IF cfg.promo_live THEN
   IF cfg.loyalty OR member THEN RAISE EXCEPTION 'Kebijakan kombinasi belum tersedia'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('pos-promo:'||wh,0));
   PERFORM i.variant_id FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id
    JOIN public.products b ON b.id=v.product_id JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
    JOIN jsonb_to_recordset(p->'lines') j(variant uuid,location uuid) ON i.variant_id=j.variant AND i.location_id=j.location
    WHERE a.warehouse_id=wh ORDER BY i.variant_id,i.location_id FOR UPDATE OF i FOR SHARE OF v,b,l,a;
   deal:=public.wms_pos_promo_pilot('quote',p);
   IF p ? 'choice' THEN
     IF deal->'invalid' IS DISTINCT FROM 'false'::jsonb OR
       (deal-ARRAY['ttl','options','invalid']) IS DISTINCT FROM p->'promo'
       OR p - ARRAY['request','shift','store','customer','redeem','earn_step','redeem_value','total','paid','confirmed','payment_source','method','evidence','edc_bank','lines','promo','choice'] <> '{}'
       OR EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j WHERE j-ARRAY['variant','location','price','qty'] <> '{}')
       THEN RAISE EXCEPTION 'Promo berubah. Pilih ulang dan tinjau pesanan.'; END IF;
   ELSIF (deal-ARRAY['ttl','allocation']) IS DISTINCT FROM p->'promo' THEN RAISE EXCEPTION 'Promo berubah'; END IF;
 ELSIF p ?| ARRAY['choice','promo'] THEN RAISE EXCEPTION 'Promo terkunci'; END IF;
 IF deal->>'id' IS NOT NULL THEN
   deal:=deal||jsonb_build_object(
     'gross',public.wms_pos_promo_integral_rupiah_v1(deal->'gross'),
     'saving',public.wms_pos_promo_integral_rupiah_v1(deal->'saving'),
     'allocation',(SELECT coalesce(jsonb_agg(z||jsonb_build_object(
       'net',public.wms_pos_promo_integral_rupiah_v1(z->'net'),
       'discount',public.wms_pos_promo_integral_rupiah_v1(z->'discount')) ORDER BY ord),'[]'::jsonb)
       FROM jsonb_array_elements(deal->'allocation') WITH ORDINALITY AS a(z,ord)));
 END IF;
 FOR line IN SELECT value FROM jsonb_array_elements(p->'lines') ORDER BY (value->>'variant')::uuid,(value->>'location')::uuid LOOP
   amount:=(line->>'qty')::integer;
   SELECT i.variant_id,i.location_id,i.qty_on_hand,v.selling_price,b.name,v.sku,v.color,v.size,l.code INTO STRICT item
   FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
   JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
   WHERE i.variant_id=(line->>'variant')::uuid AND i.location_id=(line->>'location')::uuid
   AND a.warehouse_id=wh AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL'
   AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
   AND v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price
   FOR UPDATE OF i FOR SHARE OF v,b,l,a;
   IF amount IS NULL OR amount NOT BETWEEN 1 AND 9999 OR item.qty_on_hand<amount
      OR item.selling_price IS DISTINCT FROM (line->>'price')::numeric THEN RAISE EXCEPTION 'Stok atau harga berubah'; END IF;
   total:=total+amount*item.selling_price::bigint;
   IF op='checkout' THEN
   IF who='sales_coordinator' THEN
     INSERT INTO public.wms_sc_checkout_context(tx,actor,warehouse_id) VALUES(pg_current_xact_id(),actor_id,wh);
     SELECT * INTO STRICT moved FROM public.wms_sc_outbound_core(item.variant_id,item.location_id,amount,'POS-'||req::text,'sale','Offline Store',0,'POS Store');
     DELETE FROM public.wms_sc_checkout_context WHERE tx=pg_current_xact_id() AND actor=actor_id;
   ELSE
   SELECT * INTO STRICT moved FROM public.post_outbound_transaction(item.variant_id,item.location_id,amount,'POS-'||req::text,'sale','Offline Store',0,'POS Store');
   END IF;
   IF moved.new_movement_no IS NULL OR moved.source_qty_after IS DISTINCT FROM item.qty_on_hand-amount THEN RAISE EXCEPTION 'Movement tidak sesuai'; END IF;
   ELSE
     SELECT NULL::bigint AS new_movement_no INTO moved;
   END IF;
   receipt_lines:=receipt_lines||jsonb_build_array(jsonb_build_object('movement',moved.new_movement_no::text,'variant',item.variant_id,'location',item.location_id,
    'qty',amount,'price',item.selling_price,'sku',item.sku,'size',item.size,'color',item.color,'product',item.name,'rack',item.code));
   IF deal->>'id' IS NOT NULL THEN
     SELECT z INTO STRICT detail FROM jsonb_array_elements(deal->'allocation') z
      WHERE (z->>'variant')::uuid=item.variant_id AND (z->>'location')::uuid=item.location_id;
     receipt_lines:=jsonb_set(receipt_lines,'{-1}',(receipt_lines->-1)||detail);
   END IF;
 END LOOP;
 gross:=total;
 IF deal->>'id' IS NOT NULL THEN
   total:=gross-(deal->>'saving')::bigint;
   IF total<>(SELECT sum((x->>'net')::bigint) FROM jsonb_array_elements(receipt_lines) x) OR total<0 THEN RAISE EXCEPTION 'Alokasi gagal'; END IF;
 END IF;
 IF member THEN
   IF spend>gross/cfg.redeem_value THEN RAISE EXCEPTION 'Penukaran melebihi belanja'; END IF;
   total:=gross-spend*cfg.redeem_value;
   earned:=total/cfg.earn_step;
   points:=points-spend+earned;
 END IF;
 pay:=p->>'method';paid:=(p->>'paid')::bigint;
 IF p ? 'edc_bank' AND (p->>'payment_source' IS DISTINCT FROM 'staff_confirmed' OR pay IS DISTINCT FROM 'Debit')
 THEN RAISE EXCEPTION 'Mesin EDC hanya untuk Debit yang dikonfirmasi staf'; END IF;
 IF total IS DISTINCT FROM (p->>'total')::bigint OR paid IS NULL OR paid<total OR paid>9007199254740991 THEN RAISE EXCEPTION 'Jumlah tidak sesuai'; END IF;
 IF (p->>'paid') !~ '^[0-9]+$' OR (p->>'total') !~ '^[0-9]+$' THEN RAISE EXCEPTION 'Rupiah harus bulat'; END IF;
 IF op='prepare_payment' AND (p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR p->>'evidence' IS NOT NULL
    OR pay IS NULL OR pay NOT IN ('Tunai','Debit','Kredit','QRIS','Transfer','Gratis')
    OR (pay IN ('Tunai','Gratis') AND p ? 'payment_source')
    OR ((pay IN ('Debit','Kredit','QRIS','Transfer')) AND p->>'payment_source' IS DISTINCT FROM 'staff_confirmed'))
   THEN RAISE EXCEPTION 'Metode belum siap'; END IF;
 IF pay='Gratis' THEN
   IF NOT cfg.promo_live OR sid IS NULL OR gross<=0 OR total<>0 OR paid<>0
      OR p ? 'payment_source' OR p->>'evidence' IS NOT NULL OR cust IS NOT NULL OR spend<>0
      OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR jsonb_typeof(p->'choice') IS DISTINCT FROM 'object'
      OR deal->>'mode' IS DISTINCT FROM 'selected' OR deal->>'scope' IS DISTINCT FROM 'receipt'
      OR (deal->>'saving')::bigint IS DISTINCT FROM gross
      OR NOT EXISTS(SELECT FROM public.pos_pilot_promos g JOIN public.pos_pilot_audit a
          ON a.promo=g.id AND a.rev=g.rev AND a.actor=g.reviewer AND a.action IN ('approve','publish')
         WHERE g.id=(deal->>'id')::uuid AND g.rev=(deal->>'rev')::int AND g.wh=(p->>'store')::uuid AND g.state='approved'
          AND g.kind='cart' AND a.actor_role IN ('owner','admin'))
   THEN RAISE EXCEPTION 'Nota gratis tidak sah'; END IF;
 ELSIF cfg.promo_live AND total=0 AND deal->>'scope'='receipt' THEN
   RAISE EXCEPTION 'Gunakan alur nota gratis tanpa pembayaran';
 ELSIF p->>'payment_source'='staff_confirmed' THEN
   IF NOT cfg.staff_payments OR sid IS NULL OR pay IS NULL OR pay NOT IN ('QRIS','Debit','Kredit','Transfer')
      OR paid<>total OR total<=0 OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR p->>'evidence' IS NOT NULL
      OR (pay='Debit' AND (jsonb_typeof(p->'edc_bank') IS DISTINCT FROM 'string' OR coalesce(p->>'edc_bank','') NOT IN ('BCA','BNI')))
      OR p - ARRAY['request','shift','store','customer','redeem','earn_step','redeem_value','total','paid','confirmed','payment_source','method','evidence','edc_bank','lines','promo','choice']::text[] <> '{}'::jsonb
      OR EXISTS (SELECT FROM jsonb_array_elements(p->'lines') AS x WHERE x - ARRAY['variant','location','price','qty']::text[] <> '{}'::jsonb)
   THEN RAISE EXCEPTION 'Konfirmasi pembayaran staf atau pilihan EDC tidak sah'; END IF;
 ELSIF p ? 'payment_source' THEN
   proof:=p->>'evidence';
   IF p->>'payment_source' IS DISTINCT FROM 'staff' OR NOT cfg.staff_payments
      OR pay IS NULL OR pay NOT IN ('QRIS','Debit','Kredit') OR paid<>total OR total<=0
      OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR proof IS NULL OR jsonb_typeof(p->'evidence')<>'string'
      OR proof COLLATE "C" !~ '^[A-Z0-9]{8,32}$' OR proof !~ '[A-Z]' OR proof !~ '[0-9]' OR proof ~ '[0-9]{7}'
      OR p - ARRAY['request','shift','store','customer','redeem','earn_step','redeem_value','total','paid','confirmed','payment_source','method','evidence','lines','promo','choice']::text[] <> '{}'::jsonb
      OR EXISTS (SELECT FROM jsonb_array_elements(p->'lines') AS x WHERE x - ARRAY['variant','location','price','qty']::text[] <> '{}'::jsonb)
   THEN RAISE EXCEPTION 'Konfirmasi staf tidak sah'; END IF;
   INSERT INTO public.pos_store_evidence(ref,warehouse_id,method,amount,verified_at,source,verified_by_staff,card_type)
   VALUES(proof,wh,CASE WHEN pay='QRIS' THEN pay ELSE 'Kartu' END,total,clock_timestamp(),'staff',actor_id,
          CASE WHEN pay<>'QRIS' THEN pay END);
 ELSIF pay='Tunai' AND p->'confirmed'='true'::jsonb AND p->>'evidence' IS NULL THEN NULL;
 ELSIF supervisor_ok AND pay IN ('QRIS','Kartu') AND paid=total THEN
   SELECT ref INTO STRICT proof FROM public.pos_store_evidence e WHERE e.source='legacy' AND ref=p->>'evidence' AND warehouse_id=wh AND method=pay AND e.amount=total FOR UPDATE;
 ELSE RAISE EXCEPTION 'Bukti pembayaran belum sah'; END IF;
 IF op='prepare_payment' THEN
   RETURN jsonb_build_object('request',req,'total',total,'shift',sid,'status','ready');
 END IF;
 result:=jsonb_build_object('request',req,'gross',gross,'spent',spend,'earned',earned,'balance',points,'total',total,'change',paid-total,'lines',receipt_lines);
 IF deal->>'id' IS NOT NULL THEN result:=result||jsonb_build_object('promo',
   CASE WHEN p ? 'choice' THEN deal-ARRAY['ttl','allocation','options','invalid'] ELSE p->'promo' END); END IF;
 IF p->>'payment_source'='staff_confirmed' THEN
   result:=result||jsonb_build_object('method',pay,'payment_source','staff_confirmed','edc_bank',p->>'edc_bank');
 ELSIF p->>'payment_source'='staff' THEN
   result:=result||jsonb_build_object('method',pay,'payment_source','staff');
 END IF;
 receipt_at:=clock_timestamp();
 receipt_day:=(receipt_at AT TIME ZONE 'Asia/Jakarta')::date;
 INSERT INTO public.pos_store_receipt_daily AS daily(warehouse_id,business_date,last_no)
 VALUES(wh,receipt_day,1)
 ON CONFLICT(warehouse_id,business_date) DO UPDATE SET last_no=daily.last_no+1
 RETURNING last_no INTO STRICT receipt_seq;
 public_receipt_no:='POS-STORE-'||to_char(receipt_day,'YYYYMMDD')||'-'||lpad(receipt_seq::text,greatest(4,length(receipt_seq::text)),'0');
 result:=result||jsonb_build_object('receipt_no',public_receipt_no,'style',style,'time',receipt_at,'operator',left(actor_id::text,8),'cashier_name',cashier_name,'shift',sid,
    'method',pay,'paid',paid,'action','checkout');
 INSERT INTO public.pos_till_log(id,wh_id,actor_id,shift_id,action,fingerprint,outcome,tender,net)
 VALUES(req,wh,actor_id,sid,op,stamp,result,NULLIF(pay,'Gratis'),total);
 INSERT INTO public.pos_store_sales VALUES(req,wh,actor_id,cust,proof,p,result,now());
 IF member THEN
   UPDATE public.pos_store_members SET balance=points WHERE customer_id=cust;
   INSERT INTO public.pos_store_ledger(sale_id,customer_id,earned,spent,balance_after,earn_step,redeem_value)
     VALUES(req,cust,earned,spend,points,cfg.earn_step,cfg.redeem_value);
 END IF;
 RETURN result;
END;$function$;

CREATE OR REPLACE FUNCTION public.wms_pos_promo_pilot(op text, p jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'Asia/Jakarta'
AS $function$
DECLARE
 uid uuid:=auth.uid(); direct boolean:=false; who text; whid uuid; boss boolean; t timestamptz;
 r public.pos_pilot_promos%ROWTYPE; k text; dest uuid[]; live_mode boolean; promos_mode boolean; facts jsonb; proposal jsonb; result jsonb;
BEGIN
 SELECT role::text INTO STRICT who FROM public.profiles WHERE id=uid AND is_active FOR SHARE;
 boss:=who IN ('owner','admin');
 IF who IS NULL OR who NOT IN ('sales_coordinator','operational_manager','owner','admin','warehouse_manager','warehouse_staff')
 OR (who IN ('warehouse_manager','warehouse_staff') AND op IS DISTINCT FROM 'quote')
 THEN RAISE EXCEPTION 'denied'; END IF;
 SELECT c.warehouse_id INTO STRICT whid FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active FOR SHARE OF c,w;
 IF who<>'sales_coordinator' THEN PERFORM public.wms_assert_warehouse_active(whid); END IF;
 -- Coordinator has only this narrow authoring capability, never an inventory permission.
 IF who<>'sales_coordinator' AND public.wms_can_operate(whid) IS NOT TRUE THEN RAISE EXCEPTION 'denied'; END IF;
 IF (boss OR who='operational_manager') AND public.wms_v675_financial_read() IS NOT TRUE THEN RAISE EXCEPTION 'denied'; END IF;
 IF op NOT IN ('quote','search','list') THEN PERFORM pg_advisory_xact_lock(hashtextextended('pos-promo:'||whid,0)); END IF;
 IF op='quote' AND who IN ('sales_coordinator','operational_manager') AND public.wms_store_access_allowed(whid,'pos_checkout') THEN
   PERFORM public.wms_store_access_lock(whid,'pos_checkout');
 ELSIF who='sales_coordinator' THEN
   IF op='quote' OR (SELECT granted FROM public.pos_promo_access WHERE wh=whid AND person=uid ORDER BY seq DESC LIMIT 1) IS NOT TRUE THEN RAISE EXCEPTION 'assignment'; END IF;
 ELSIF NOT boss THEN
   PERFORM 1 FROM public.wms_staff_warehouses WHERE profile_id=uid AND warehouse_id=whid FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'denied'; END IF;
 END IF;
 SELECT sales,promo_live INTO live_mode,promos_mode FROM public.pos_store_control WHERE singleton AND loyalty IS FALSE
 AND ((NOT sales AND NOT promo_live) OR (sales
     AND NOT EXISTS (SELECT 1 FROM public.ce_gate WHERE enabled)
     AND ((promo_live AND op='quote') OR op IN ('list','search','assign','create','edit','submit','approve','reject','deactivate','publish'))))
 FOR SHARE;
 IF NOT FOUND OR p IS NULL OR jsonb_typeof(p)<>'object' OR (op<>'list' AND (p->>'store')::uuid IS DISTINCT FROM whid)
 OR (p ? 'store' AND (p->>'store')::uuid IS DISTINCT FROM whid) THEN RAISE EXCEPTION 'denied'; END IF;
 t:=clock_timestamp();
 IF op='assign' AND boss THEN
   PERFORM 1 FROM public.profiles WHERE id=(p->>'person')::uuid AND role::text='sales_coordinator' AND is_active FOR SHARE;
   IF NOT FOUND OR jsonb_typeof(p->'granted') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'assignment'; END IF;
   INSERT INTO public.pos_promo_access(wh,person,actor,granted) VALUES(whid,(p->>'person')::uuid,uid,(p->>'granted')::boolean);
   RETURN '{}';
 END IF;
 IF op='search' THEN
   IF length(btrim(coalesce(p->>'q',''))) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'query'; END IF;
   IF p->>'view'='variants' THEN
     IF p->>'kind' IS DISTINCT FROM 'sku' OR length(btrim(p->>'q'))<2 OR (p-ARRAY['store','kind','q','view'])<>'{}'::jsonb
     THEN RAISE EXCEPTION 'query'; END IF;
     RETURN (
       WITH term AS (SELECT regexp_replace(lower(btrim(p->>'q')),'[[:space:]]+',' ','g') q),
       variants AS (
        SELECT v.id,v.sku label,b.id product_id,b.name product_name,b.product_code, pv.color,pv.size,
         sr.relevance rank,
         lower(v.sku)=t.q exact_sku
        FROM public.pos_promo_catalog v
        JOIN public.product_variants pv ON pv.id=v.id
        JOIN public.products b ON b.id=pv.product_id JOIN public.wms_product_search_v1(p->>'q') sr ON sr.variant_id=v.id CROSS JOIN term t
        WHERE v.wh=whid
        ORDER BY rank, product_name, label, v.id LIMIT 80)
       SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.rank,x.product_name,x.label,x.id),'[]'::jsonb) FROM variants x
     );
   END IF;
   IF p->>'kind'='sku' THEN
     RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',z.id,'label',z.label) ORDER BY z.rank,z.label,z.id),'[]'::jsonb) FROM (
       SELECT DISTINCT v.id,v.sku label,sr.relevance rank FROM public.pos_promo_catalog v
       JOIN public.wms_product_search_v1(p->>'q') sr ON sr.variant_id=v.id WHERE v.wh=whid ORDER BY rank,label,v.id LIMIT 30) z);
   END IF;
   RETURN (SELECT coalesce(jsonb_agg(z),'[]') FROM (
     SELECT DISTINCT CASE WHEN p->>'kind'='sku' THEN v.id ELSE v.category_id END id,
      CASE WHEN p->>'kind'='sku' THEN v.sku ELSE v.category END label
     FROM public.pos_promo_catalog v WHERE v.wh=whid AND strpos(lower(CASE WHEN p->>'kind'='sku' THEN v.sku ELSE v.category END),lower(p->>'q'))>0
     ORDER BY 2,1 LIMIT 30) z);
 END IF;
 IF op='quote' THEN
   IF jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 100 OR jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'cart'; END IF;
   WITH cart AS (
    SELECT v.id variant,l.id location,b.category_id,x.qty::numeric qty,x.price::numeric price,x.qty*v.selling_price subtotal, hpp.cost promo_cost
    FROM jsonb_to_recordset(p->'lines') x(variant uuid,location uuid,qty int,price bigint)
    JOIN public.inventory i ON i.variant_id=x.variant AND i.location_id=x.location
    JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
    JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
    LEFT JOIN public.pos_promo_catalog hpp ON hpp.wh=whid AND hpp.id=v.id
    WHERE a.warehouse_id=whid AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL'
      AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
      AND x.qty BETWEEN 1 AND least(9999,i.qty_on_hand) AND i.qty_on_hand>=x.qty
      AND v.selling_price=x.price AND x.price BETWEEN 1 AND 1000000000
   ), totals AS (
    SELECT sum(subtotal) gross FROM cart HAVING count(*)=jsonb_array_length(p->'lines')
      AND count(DISTINCT (variant,location))=count(*) AND sum(subtotal)<=9007199254740991
   ), marked AS (
    SELECT d.id,c.*,d.formula,d.components,d.pack,d.bonus,d.amount,d.gift_kind,
     (d.components->>c.variant::text)::numeric need,
     coalesce(CASE WHEN ss.promo IS NOT NULL THEN c.promo_cost IS NOT NULL AND ss.signature=d.signature
       AND ss.catalog->c.variant::text = jsonb_build_array(c.category_id,c.price,c.promo_cost)
       ELSE d.kind='cart' OR (d.kind='sku' AND c.variant=ANY(d.targets)) OR (d.kind='category' AND c.category_id=ANY(d.targets)) END,false) buys,
     coalesce((d.gift_kind='sku' AND c.variant=ANY(d.gifts)) OR (d.gift_kind='category' AND c.category_id=ANY(d.gifts)),false) free
    FROM public.pos_pilot_promos d CROSS JOIN cart c
    LEFT JOIN public.pos_receipt_promo_scope_v1 ss ON ss.promo=d.id AND ss.rev=d.rev AND ss.wh=d.wh
    WHERE d.wh=whid AND d.state='approved' AND d.starts<=t AND t<d.ends
      AND (ss.promo IS NOT NULL OR d.threshold<=(SELECT gross FROM totals))
   ), counts AS (
    SELECT m.*,sum(qty) OVER(PARTITION BY id,variant) sku_units,
     sum(qty) OVER(PARTITION BY id,variant ORDER BY location)-qty earlier,
     sum(qty) FILTER(WHERE buys) OVER(PARTITION BY id) bought,
     sum(qty) FILTER(WHERE free) OVER(PARTITION BY id) gifts_in,
     sum(qty) OVER(PARTITION BY id,free ORDER BY price DESC,variant,location)-qty earlier_free,
     bool_or(buys AND free) OVER(PARTITION BY id) overlap_found
    FROM marked m WHERE buys OR free
   ), packs AS (
    SELECT id,min(div(sku_units,need)) packs,sum(price*need) pack_value
    FROM counts WHERE need IS NOT NULL AND earlier=0 GROUP BY id
    HAVING count(*)=(SELECT cardinality(d.targets) FROM public.pos_pilot_promos d WHERE d.id=counts.id)
   ), picked AS (
    SELECT c.*,p.packs,p.pack_value,
     greatest(0,least(qty,CASE
       WHEN components<>'{}' THEN coalesce(p.packs,0)*need-earlier
       WHEN gift_kind<>'same' THEN CASE WHEN free AND gifts_in>=bonus AND bought>=pack
         THEN least(div(gifts_in,bonus),div(bought,pack))*bonus-earlier_free ELSE 0 END
       WHEN formula='gift' THEN div(sku_units,pack+bonus)*(pack+bonus)-earlier
       WHEN formula='bundle' THEN div(sku_units,pack)*pack-earlier ELSE qty END)) used
    FROM counts c LEFT JOIN packs p USING(id) WHERE NOT overlap_found
   ), weights AS (
    SELECT *,CASE
      WHEN formula='special' THEN greatest(0,price-amount)*used
      WHEN formula='bundle' AND components='{}' THEN greatest(0,price*pack-amount)*used
      ELSE price*used END part
    FROM picked
   ), amounts AS (
    SELECT id,sum(part) weight,sum(used*price) basis,max(bought) units,
     max(packs*greatest(0,pack_value-amount)) bundle_cut FROM weights GROUP BY id
   ), priced AS (
    SELECT d.id,d.rev,d.title,d.minimum,e.weight,
     least(e.basis,d.maximum,CASE
       WHEN d.components<>'{}' THEN e.bundle_cut
       WHEN d.formula='bundle' THEN div(e.weight,d.pack)
       WHEN d.formula='gift' AND d.gift_kind='same' THEN div(e.weight*d.bonus,d.pack+d.bonus)
       WHEN d.formula IN ('special','gift') THEN e.weight
       WHEN d.unit='Rp' THEN d.amount ELSE round(e.basis*d.amount/100) END) saving
    FROM amounts e JOIN public.pos_pilot_promos d USING(id) WHERE e.units>=d.min_qty
   ), options AS MATERIALIZED (
    SELECT c.*,CASE WHEN d.kind='cart' THEN 'receipt' ELSE 'sku' END scope
    FROM priced c JOIN public.pos_pilot_promos d USING(id)
    LEFT JOIN public.pos_receipt_promo_scope_v1 ss ON ss.promo=d.id AND ss.rev=d.rev AND ss.wh=d.wh
    WHERE c.saving>0 AND c.saving>=c.minimum
      AND (CASE WHEN ss.promo IS NULL THEN
         (NOT (p ? 'choice') OR (d.signature IS NOT NULL AND d.signature=public.pos_promo_margin(d)->>'signature'))
         AND (NOT live_mode OR NOT EXISTS(SELECT FROM cart WHERE promo_cost IS NULL))
       ELSE d.signature=ss.signature
         AND d.threshold<=(SELECT coalesce(sum(m.subtotal),0) FROM marked m WHERE m.id=c.id AND m.buys)
         AND (NOT (d.unit='%' AND d.amount=100)
           OR (c.saving=(SELECT gross FROM totals) AND NOT EXISTS(SELECT FROM marked m WHERE m.id=c.id AND NOT m.buys))) END)
   ), best AS (
    SELECT * FROM options o WHERE NOT (p ? 'choice') OR p->'choice'='"best"'::jsonb
     OR p->'choice'=jsonb_build_object('id',o.id,'rev',o.rev)
    ORDER BY saving DESC,id LIMIT 1
   ), split AS (
    SELECT c.*,b.saving,b.weight,coalesce(w.used,0) used,coalesce(w.part,0) part
    FROM cart c CROSS JOIN best b LEFT JOIN weights w ON w.id=b.id AND w.variant=c.variant AND w.location=c.location
   ), cumulative AS (
    SELECT *,sum(part) OVER(ORDER BY variant,location) upto FROM split
   ), allocated AS (
    SELECT *,div(2*saving*upto+weight,2*weight)-div(2*saving*(upto-part)+weight,2*weight) cut FROM cumulative
   )
   SELECT jsonb_build_object('gross',gross,'saving',coalesce(best.saving,0),'title',best.title,
    'id',best.id,'rev',best.rev,'allocation',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'variant',variant,'location',location,'participants',used,'discount',cut,'net',subtotal-cut) ORDER BY variant,location) FROM allocated),'[]'),
    'ttl',least(30,extract(epoch FROM (SELECT min(boundary)-t FROM public.pos_pilot_promos d
     CROSS JOIN LATERAL (VALUES(d.starts),(d.ends)) z(boundary)
     WHERE d.wh=whid AND d.state='approved' AND boundary>t AND isfinite(boundary)))))
   ||CASE WHEN p ? 'choice' THEN jsonb_build_object(
     'scope',best.scope,'mode',CASE WHEN p->'choice'='"best"'::jsonb THEN 'best' ELSE 'selected' END,
     'invalid',p->'choice'<>'"best"'::jsonb AND best.id IS NULL,
     'options',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'rev',rev,'title',title,'saving',saving,'scope',scope)
       ORDER BY saving DESC,id),'[]') FROM options)) ELSE '{}'::jsonb END
   INTO STRICT result FROM totals LEFT JOIN best ON true;
   IF live_mode AND result->>'id' IS NULL AND p->'choice' IS DISTINCT FROM '"none"'::jsonb
     AND EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j WHERE NOT EXISTS(
       SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND v.id=(j->>'variant')::uuid AND v.cost IS NOT NULL))
   THEN RAISE SQLSTATE 'P7501'; END IF;
   IF p->'choice'='"none"'::jsonb THEN
     IF NOT live_mode THEN RAISE EXCEPTION 'Pilihan harga normal hanya untuk POS Reguler aktif'; END IF;
     -- The preceding CTE strictly validates cart, stock and unit prices. Keep eligible choices visible.
     RETURN result||jsonb_build_object('saving',0,'title',NULL,'id',NULL,'rev',NULL,'scope',NULL,'mode','none',
       'allocation','[]'::jsonb,'invalid',false);
   END IF;
   IF live_mode AND result->>'id' IS NOT NULL THEN
     SELECT * INTO STRICT r FROM public.pos_pilot_promos WHERE id=(result->>'id')::uuid FOR SHARE;
     IF r.state<>'approved' OR r.wh<>whid OR r.rev<>(result->>'rev')::int OR r.starts>clock_timestamp() OR r.ends<=clock_timestamp() OR r.signature IS NULL OR r.signature IS DISTINCT FROM coalesce(
         (SELECT s.signature FROM public.pos_receipt_promo_scope_v1 s WHERE s.promo=r.id AND s.rev=r.rev AND s.wh=r.wh),
         public.pos_promo_margin(r)->>'signature')
       OR EXISTS(SELECT FROM public.pos_receipt_promo_scope_v1 s
         CROSS JOIN LATERAL jsonb_array_elements(result->'allocation') j
         LEFT JOIN public.pos_promo_catalog v ON v.wh=r.wh AND v.id=(j->>'variant')::uuid
         WHERE s.promo=r.id AND s.rev=r.rev AND s.wh=r.wh
           AND (j->>'participants')::int>0
           AND (v.cost IS NULL OR s.catalog->v.id::text IS DISTINCT FROM jsonb_build_array(v.category_id,v.price,v.cost)))
       OR (SELECT sum((j->>'discount')::numeric) FROM jsonb_array_elements(result->'allocation') j) IS DISTINCT FROM (result->>'saving')::numeric
       OR EXISTS(SELECT FROM jsonb_array_elements(result->'allocation') j JOIN public.pos_promo_catalog v
          ON v.id=(j->>'variant')::uuid AND v.wh=whid
          WHERE (j->>'net')::numeric<0 OR (j->>'discount')::numeric>v.price*(j->>'participants')::int
          OR ((j->>'participants')::int>0 AND v.price-ceil((j->>'discount')::numeric/nullif((j->>'participants')::int,0))<v.cost
            AND NOT EXISTS(SELECT FROM public.pos_pilot_audit a WHERE a.promo=r.id AND a.rev=r.rev AND a.actor=r.reviewer AND a.action IN ('approve','publish') AND a.actor_role IN ('owner','admin'))))
       THEN RAISE EXCEPTION 'approval stale'; END IF;
   END IF;
   RETURN result;
 END IF;
 IF op='list' THEN
   RETURN jsonb_build_object('store',whid,'owner',who='owner','boss',boss,'manager',boss OR who='operational_manager','regular_sales',live_mode,'regular_promo_live',live_mode AND promos_mode,'rows',(SELECT coalesce(jsonb_agg(
    (to_jsonb(d)-'author'-'reviewer'-'wh'-'signature')||jsonb_build_object(
      'mine',d.author=uid,'choices',(SELECT jsonb_agg(jsonb_build_object('id',z.id,'label',z.label)) FROM
       (SELECT DISTINCT CASE WHEN d.kind='sku' THEN v.id ELSE v.category_id END id,CASE WHEN d.kind='sku' THEN v.sku ELSE v.category END label
        FROM public.pos_promo_catalog v WHERE v.wh=whid AND (CASE WHEN d.kind='sku' THEN v.id ELSE v.category_id END)=ANY(d.targets)) z),
      'rewards',(SELECT jsonb_agg(jsonb_build_object('id',z.id,'label',z.label)) FROM
       (SELECT DISTINCT CASE WHEN d.gift_kind='sku' THEN v.id ELSE v.category_id END id,CASE WHEN d.gift_kind='sku' THEN v.sku ELSE v.category END label
        FROM public.pos_promo_catalog v WHERE v.wh=whid AND (CASE WHEN d.gift_kind='sku' THEN v.id ELSE v.category_id END)=ANY(d.gifts)) z),
      'margin',CASE WHEN boss AND public.wms_v675_financial_read() THEN public.pos_receipt_promo_facts_v1(d)->'margin' END,
      'scope_snapshot',EXISTS(SELECT FROM public.pos_receipt_promo_scope_v1 s WHERE s.promo=d.id AND s.rev=d.rev AND s.wh=d.wh),
      'partial_hpp',public.pos_receipt_promo_partial_v1(d),
      'hpp_issue',CASE WHEN d.ends>t AND d.state IN ('draft','submitted','approved') THEN missing.info END,
      'needs_reapproval',d.state='approved' AND d.ends>t AND d.signature IS DISTINCT FROM coalesce(
         (SELECT s.signature FROM public.pos_receipt_promo_scope_v1 s WHERE s.promo=d.id AND s.rev=d.rev AND s.wh=d.wh),
         public.pos_promo_margin(d)->>'signature'),
      'review',d.author<>uid AND d.state='submitted' AND d.ends>t AND
       (boss OR (who='operational_manager' AND d.author_role<>'operational_manager')),
      'phase',CASE WHEN d.state IN ('inactive','rejected') THEN d.state WHEN d.ends<=t THEN 'expired' WHEN d.state<>'approved' THEN d.state
       WHEN t<d.starts THEN 'scheduled' ELSE 'active' END,
      'starts',to_char(d.starts,'YYYY-MM-DD"T"HH24:MI'),'ends',CASE WHEN d.ends='infinity'::timestamptz THEN 'infinity' ELSE to_char(d.ends,'YYYY-MM-DD"T"HH24:MI') END)
     ORDER BY d.ends DESC,d.id),'[]') FROM public.pos_pilot_promos d
      LEFT JOIN LATERAL (
       SELECT CASE WHEN max(z.total_count)>0 THEN jsonb_build_object('count',max(z.total_count),'skus',jsonb_agg(z.sku ORDER BY z.sku)) END info
       FROM (
        SELECT x.sku,count(*) OVER() total_count FROM (
         SELECT DISTINCT v.sku FROM public.pos_promo_catalog v WHERE v.wh=d.wh AND v.cost IS NULL
         AND (d.kind='cart' OR (d.kind='sku' AND v.id=ANY(d.targets)) OR (d.kind='category' AND v.category_id=ANY(d.targets))
             OR (d.gift_kind='sku' AND v.id=ANY(d.gifts)) OR (d.gift_kind='category' AND v.category_id=ANY(d.gifts)))
        ) x ORDER BY x.sku LIMIT 15
       ) z
      ) missing ON d.ends>t AND d.state IN ('draft','submitted','approved')
      WHERE d.wh=whid AND (d.author=uid OR (d.state<>'draft' AND (boss OR (who='operational_manager' AND d.state='approved') OR
       (who='operational_manager' AND d.author_role IN ('sales_coordinator','owner','admin')))))));
 END IF;
 direct:=op='publish' OR coalesce(p->'publish'='true'::jsonb,false);
 IF op IS NULL OR op NOT IN ('create','edit','submit','approve','reject','deactivate','publish') OR
    (p-ARRAY['store','id','rev','terms','confirmed','publish'])<>'{}'
    OR (p ? 'publish' AND (op NOT IN ('create','edit') OR p->'publish' IS DISTINCT FROM 'true'::jsonb))
    OR (direct AND p->'confirmed' IS DISTINCT FROM 'true'::jsonb) OR (NOT direct AND p ? 'confirmed')
    OR (op='create' AND p ?| ARRAY['id','rev'])
    OR (op NOT IN ('create','edit') AND p ? 'terms') THEN RAISE EXCEPTION 'invalid'; END IF;
 IF op<>'create' THEN
   SELECT * INTO STRICT r FROM public.pos_pilot_promos d WHERE d.wh=whid AND d.id=(p->>'id')::uuid AND d.rev=(p->>'rev')::int
    AND ((op IN ('edit','submit') AND d.author=uid AND d.state<>'submitted'
         AND (op<>'edit' OR NOT live_mode OR d.state<>'approved') AND (NOT direct OR d.state='draft'))
    OR (op='publish' AND boss AND d.author=uid AND d.author_role IN ('owner','admin') AND d.state='draft')
    OR (op='deactivate' AND d.state='approved' AND (boss OR who='operational_manager')) OR (op IN ('approve','reject') AND d.author<>uid AND d.state='submitted' AND
        (boss OR (who='operational_manager' AND d.author_role<>'operational_manager')))) FOR UPDATE;
 END IF;
 IF op IN ('create','edit') THEN
   proposal:=p->'terms'; k:=proposal->>'kind';
   IF jsonb_typeof(proposal) IS DISTINCT FROM 'object' OR jsonb_typeof(proposal->'title') IS DISTINCT FROM 'string'
    OR (proposal-ARRAY['title','kind','targets','gift_kind','gifts','components','formula','min_qty','pack','bonus','threshold','unit','amount','minimum','maximum','starts','ends'])<>'{}'
    OR EXISTS(SELECT FROM unnest(ARRAY['starts','ends']) f WHERE NOT (f='ends' AND coalesce(proposal->>f,'')='infinity') AND coalesce(proposal->>f,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]$')
    OR coalesce(proposal->>'amount','') !~ '^[0-9]{1,16}([.][0-9]{1,2})?$' THEN RAISE EXCEPTION 'terms'; END IF;
   IF jsonb_typeof(proposal->'targets') IS DISTINCT FROM 'array' OR jsonb_array_length(proposal->'targets')>100 THEN RAISE EXCEPTION 'targets'; END IF;
   dest:=ARRAY(SELECT DISTINCT x::uuid FROM jsonb_array_elements_text(proposal->'targets') x);
   IF cardinality(dest)<>jsonb_array_length(proposal->'targets') OR EXISTS(SELECT FROM unnest(dest) a WHERE NOT EXISTS(
     SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND a=CASE WHEN k='sku' THEN v.id ELSE v.category_id END)) THEN RAISE EXCEPTION 'target'; END IF;
   r.gift_kind:=coalesce(proposal->>'gift_kind','same');
   r.components:=coalesce(proposal->'components','{}');
   r.gifts:=ARRAY(SELECT DISTINCT x::uuid FROM jsonb_array_elements_text(proposal->'gifts') x);
   IF cardinality(r.gifts)<>coalesce(jsonb_array_length(proposal->'gifts'),0)
    OR EXISTS(SELECT FROM unnest(r.gifts) g WHERE NOT EXISTS(SELECT FROM public.pos_promo_catalog v
      WHERE v.wh=whid AND g=CASE WHEN r.gift_kind='sku' THEN v.id ELSE v.category_id END))
    OR (r.components<>'{}' AND (ARRAY(SELECT key FROM jsonb_object_keys(r.components) key ORDER BY key)
     IS DISTINCT FROM ARRAY(SELECT a::text FROM unnest(dest) a ORDER BY 1)
     OR EXISTS(SELECT FROM jsonb_each_text(r.components) WHERE coalesce(value,'') !~ '^[1-9][0-9]{0,3}$')))
   THEN RAISE EXCEPTION 'components'; END IF;
   r.formula:=proposal->>'formula';r.min_qty:=(proposal->>'min_qty')::int;r.pack:=(proposal->>'pack')::int;r.bonus:=(proposal->>'bonus')::int;r.signature:=NULL;
   r.title:=btrim(proposal->>'title'); r.kind:=k; r.targets:=dest; r.threshold:=(proposal->>'threshold')::bigint;
   r.unit:=proposal->>'unit'; r.amount:=(proposal->>'amount')::numeric;
   r.minimum:=(proposal->>'minimum')::bigint; r.maximum:=(proposal->>'maximum')::bigint;
   r.starts:=(proposal->>'starts')::timestamptz; r.ends:=(proposal->>'ends')::timestamptz;
   r.state:='draft'; r.reviewer:=NULL;
   IF op='create' THEN r.id:=gen_random_uuid(); r.wh:=whid; r.author:=uid; r.author_role:=who; r.rev:=0;
   ELSIF who='operational_manager' THEN r.author_role:=who; END IF;
 ELSIF op='submit' THEN
   IF r.state<>'draft' THEN RAISE EXCEPTION 'draft'; END IF;
   IF who='operational_manager' THEN r.author_role:=who; END IF;
   r.state:='submitted';
 ELSIF op='deactivate' THEN r.state:='inactive';
 ELSIF op='publish' THEN NULL;
 ELSE
   IF op='approve' THEN
     IF EXISTS(SELECT FROM unnest(r.targets) id0 WHERE NOT EXISTS(SELECT FROM public.pos_promo_catalog v
       WHERE v.wh=whid AND id0=CASE WHEN r.kind='sku' THEN v.id ELSE v.category_id END)) THEN RAISE EXCEPTION 'target'; END IF;
     facts:=public.pos_receipt_promo_facts_v1(r);
     IF facts->>'margin' IS NULL OR ((facts->>'margin')::numeric<0 AND NOT boss) THEN RAISE EXCEPTION 'margin'; END IF;
     r.signature:=facts->>'signature';
   END IF;
   r.state:=CASE WHEN op='approve' THEN 'approved' ELSE 'rejected' END; r.reviewer:=uid;
 END IF;
 IF direct THEN
   IF NOT boss OR r.author IS DISTINCT FROM uid OR r.author_role NOT IN ('owner','admin') OR r.state<>'draft'
     OR EXISTS(SELECT FROM unnest(r.targets) id0 WHERE NOT EXISTS(SELECT FROM public.pos_promo_catalog v
       WHERE v.wh=whid AND id0=CASE WHEN r.kind='sku' THEN v.id ELSE v.category_id END))
   THEN RAISE SQLSTATE 'P7503'; END IF;
   facts:=public.pos_receipt_promo_facts_v1(r);
   IF facts->>'margin' IS NULL OR facts->>'signature' IS NULL
   THEN RAISE SQLSTATE 'P7503'; END IF;
   r.signature:=facts->>'signature'; r.reviewer:=uid; r.state:='approved';
 END IF;
 IF op IN ('create','edit','submit','approve','publish') AND r.gift_kind<>'same' AND (
  EXISTS(SELECT FROM unnest(r.gifts) g WHERE NOT EXISTS(SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND
    g=CASE WHEN r.gift_kind='sku' THEN v.id ELSE v.category_id END))
  OR EXISTS(SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND
    (CASE WHEN r.kind='sku' THEN v.id ELSE v.category_id END)=ANY(r.targets) AND
    (CASE WHEN r.gift_kind='sku' THEN v.id ELSE v.category_id END)=ANY(r.gifts)))
 THEN RAISE EXCEPTION 'overlap'; END IF;
 IF op<>'deactivate' AND r.ends<=clock_timestamp() THEN RAISE EXCEPTION 'expired'; END IF;
 r.rev:=r.rev+1;
 IF op='create' THEN INSERT INTO public.pos_pilot_promos SELECT r.*;
 ELSE UPDATE public.pos_pilot_promos SET (rev,state,reviewer,title,kind,targets,gift_kind,gifts,components,formula,min_qty,pack,bonus,signature,threshold,unit,amount,minimum,maximum,starts,ends,author_role)=
  (r.rev,r.state,r.reviewer,r.title,r.kind,r.targets,r.gift_kind,r.gifts,r.components,r.formula,r.min_qty,r.pack,r.bonus,r.signature,r.threshold,r.unit,r.amount,r.minimum,r.maximum,r.starts,r.ends,r.author_role)
  WHERE id=r.id AND wh=whid; END IF;
 INSERT INTO public.pos_pilot_audit VALUES(r.id,r.rev,uid,who,CASE WHEN direct THEN 'publish' ELSE op END,clock_timestamp(),to_jsonb(r));
 RETURN jsonb_build_object('id',r.id,'rev',r.rev)||CASE WHEN direct THEN
  jsonb_build_object('phase',CASE WHEN r.starts>clock_timestamp() THEN 'scheduled' WHEN live_mode AND promos_mode THEN 'active' ELSE 'approved' END)
  ELSE '{}'::jsonb END;
EXCEPTION
 WHEN SQLSTATE 'P7501' THEN RAISE EXCEPTION 'POS_PROMO_HPP';
 WHEN SQLSTATE 'P7502' THEN RAISE EXCEPTION 'Promo berubah. Cek ulang harga dan promo.';
 WHEN SQLSTATE 'P7503' THEN RAISE;
 WHEN OTHERS THEN RAISE EXCEPTION 'Akses, status, versi atau syarat promo tidak valid';
END $function$;
COMMIT;
