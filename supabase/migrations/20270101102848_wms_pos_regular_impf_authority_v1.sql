-- PREVIEW ONLY: do not deploy or activate prices without explicit Owner approval.
-- No seed, no stock write, no role expansion.
BEGIN;

-- 01_authority.sql
-- Isolated candidate: no activation, no price seeds and no inventory changes at migration time.
CREATE SCHEMA IF NOT EXISTS wms_pos_impf_private;
REVOKE ALL ON SCHEMA wms_pos_impf_private FROM PUBLIC,anon,authenticated;
CREATE TABLE wms_pos_impf_private.price_authority(
 warehouse uuid NOT NULL REFERENCES public.warehouses(id), variant uuid NOT NULL REFERENCES public.product_variants(id),
 location uuid NOT NULL REFERENCES public.locations(id), event uuid NOT NULL REFERENCES public.pos_event_p0(id),
 approved_price bigint NOT NULL CHECK(approved_price BETWEEN 1 AND 1000000000), enabled boolean NOT NULL DEFAULT false,
 approved_by uuid NOT NULL, approved_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(warehouse,variant,location)
);
ALTER TABLE wms_pos_impf_private.price_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_pos_impf_private.price_authority FROM PUBLIC,anon,authenticated;
-- Intentionally empty. Explicit, separate approval must seed/enable exact retained variants and their last approved Clearance prices.
CREATE OR REPLACE FUNCTION wms_pos_impf_private.price(p_wh uuid,p_variant uuid,p_location uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_price bigint;
BEGIN
 SELECT ap.approved_price INTO v_price
 FROM wms_pos_impf_private.price_authority ap
 JOIN public.pos_event_p0 e ON e.id=ap.event AND e.wh=ap.warehouse
 JOIN public.product_variants v ON v.id=ap.variant JOIN public.products b ON b.id=v.product_id
 JOIN public.locations l ON l.id=ap.location JOIN public.stock_areas a ON a.id=l.area_id
 JOIN public.warehouses w ON w.id=a.warehouse_id
 JOIN public.wms_warehouse_config c ON c.warehouse_id=w.id AND c.warehouse_key='STORE'
 WHERE ap.warehouse=p_wh AND ap.variant=p_variant AND ap.location=p_location AND ap.enabled
  AND ap.event='19aaeb49-3aeb-422f-9027-30fbda8a45e1'::uuid
  AND ap.location='a261d834-b7bb-4a9e-9ed9-181a649b987a'::uuid
  AND e.state IN('approved','inactive') AND e.reviewer IS NOT NULL AND e.ends<=clock_timestamp()
  AND a.warehouse_id=p_wh AND upper(a.area_type::text)='DEFECT' AND upper(a.code)='DEFECT'
  AND l.is_active AND a.is_active AND w.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
  AND v.hpp>0 AND ap.approved_price>=v.hpp
  AND NOT EXISTS(SELECT FROM public.ce_rack r WHERE p_location IN(r.rack,r.stage,r.reserve))
  AND (SELECT count(*) FROM jsonb_array_elements(e.lines) x WHERE x->>'id'=v.id::text AND x->>'qc'='DEFECT')=1
  AND EXISTS(SELECT FROM jsonb_array_elements(e.lines) x WHERE x->>'id'=v.id::text AND x->>'sku'=v.sku AND x->>'qc'='DEFECT'
   AND x->'eligible'='true'::jsonb AND jsonb_typeof(x->'price')='number' AND (x->>'price')::numeric=ap.approved_price
   AND jsonb_typeof(x->'master')='number' AND (x->>'master')::numeric>0)
 FOR SHARE OF ap,e,v,b,l,a,w,c;
 RETURN v_price;
END
$f$;
-- Exact approved Clearance label; any current master / active alias / legacy-normalized collision is rejected.
CREATE OR REPLACE FUNCTION wms_pos_impf_private.alias_variant(p_code text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE ids uuid[];v_id uuid;norm text:=public.wms_sku_search_key_v1(p_code);legacy text:=upper(regexp_replace(p_code,'[ -]+','','g'));
BEGIN
 IF length(btrim(coalesce(p_code,''))) NOT BETWEEN 1 AND 80 OR norm='' THEN RETURN NULL;END IF;
 SELECT array_agg(l.variant) INTO ids FROM public.ce_r3_label l WHERE l.event='19aaeb49-3aeb-422f-9027-30fbda8a45e1'::uuid AND l.qc='DEFECT' AND public.wms_sku_code_eq_v1(l.barcode,p_code);
 IF coalesce(cardinality(ids),0)=0 THEN RETURN NULL;END IF;
 IF cardinality(ids)<>1 OR EXISTS(SELECT FROM public.ce_r3_label l WHERE public.wms_sku_code_eq_v1(l.barcode,p_code) AND (l.event<>'19aaeb49-3aeb-422f-9027-30fbda8a45e1'::uuid OR l.qc<>'DEFECT' OR l.variant<>ids[1]))
 OR EXISTS(SELECT FROM public.product_variants v WHERE public.wms_sku_code_eq_v1(v.sku,p_code) OR public.wms_sku_code_eq_v1(v.barcode,p_code)
   OR upper(regexp_replace(v.sku,'[ -]+','','g'))=legacy OR upper(regexp_replace(v.barcode,'[ -]+','','g'))=legacy)
 OR EXISTS(SELECT FROM public.wms_barcode_alias_v1 a WHERE a.active AND a.code_key=norm)
 THEN RAISE EXCEPTION 'Barcode IMPF ambigu. Periksa label dan master; jangan pilih otomatis';END IF;
 RETURN ids[1];
END
$f$;
-- No general outbound change. This internal helper may only be reached by the existing authorized REGULAR POS checkout.
CREATE OR REPLACE FUNCTION wms_pos_impf_private.post_line(p_wh uuid,p_variant uuid,p_location uuid,p_qty int,p_req uuid,p_price bigint)
RETURNS TABLE(new_movement_no bigint,source_qty_after int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE v_actor uuid:=auth.uid();v_role text;v_qty int;v_after int;v_move bigint;v_cfg public.pos_store_control%ROWTYPE;
BEGIN
 IF v_actor IS NULL OR p_qty IS NULL OR p_qty NOT BETWEEN 1 AND 9999 OR p_req IS NULL OR p_price IS NULL THEN RAISE EXCEPTION 'Baris IMPF tidak sah';END IF;
 SELECT role::text INTO STRICT v_role FROM public.profiles WHERE id=v_actor AND is_active FOR SHARE;
 IF v_role NOT IN('owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff') THEN RAISE EXCEPTION 'Akses POS IMPF ditolak';END IF;
 PERFORM public.wms_require_live();
 IF public.wms_sale_warehouse_key('Offline Store') IS DISTINCT FROM 'STORE' OR NOT EXISTS(SELECT FROM public.wms_warehouse_config WHERE warehouse_key='STORE' AND warehouse_id=p_wh) THEN RAISE EXCEPTION 'Gudang POS IMPF tidak sah';END IF;
 SELECT * INTO STRICT v_cfg FROM public.pos_store_control WHERE singleton FOR SHARE;
 IF NOT v_cfg.sales AND coalesce((public.ce_pos3_prior_v1(p_wh,v_actor,false)->>'sales')::boolean,false) IS NOT TRUE THEN RAISE EXCEPTION 'POS Reguler terkunci';END IF;
 IF v_cfg.loyalty THEN RAISE EXCEPTION 'IMPF tidak mendukung loyalty lama';END IF;
 IF NOT EXISTS(SELECT FROM public.pos_till_shifts s WHERE s.wh_id=p_wh AND s.cashier=v_actor AND s.closed IS NULL) THEN RAISE EXCEPTION 'Shift POS wajib aktif';END IF;
 IF v_role='sales_coordinator' THEN
  IF public.wms_store_access_allowed(p_wh,'pos_checkout') IS NOT TRUE OR public.wms_sc_pos_context(p_wh) IS NOT TRUE THEN RAISE EXCEPTION 'Akses checkout IMPF ditolak';END IF;
 ELSE
  PERFORM public.wms_assert_warehouse_active(p_wh);
  IF public.wms_can_operate(p_wh) IS NOT TRUE THEN RAISE EXCEPTION 'Akses STORE ditolak';END IF;
  IF v_role NOT IN('owner','admin') AND NOT EXISTS(SELECT FROM public.wms_staff_warehouses WHERE profile_id=v_actor AND warehouse_id=p_wh) THEN
   IF v_role<>'operational_manager' OR public.wms_store_access_allowed(p_wh,'pos_checkout') IS NOT TRUE THEN RAISE EXCEPTION 'Penugasan STORE wajib';END IF;
  END IF;
 END IF;
 IF wms_pos_impf_private.price(p_wh,p_variant,p_location) IS DISTINCT FROM p_price THEN RAISE EXCEPTION 'Harga IMPF berubah atau belum disetujui';END IF;
 SELECT qty_on_hand INTO STRICT v_qty FROM public.inventory WHERE variant_id=p_variant AND location_id=p_location FOR UPDATE;
 IF v_qty<p_qty THEN RAISE EXCEPTION 'Stok IMPF kurang';END IF;
 UPDATE public.inventory SET qty_on_hand=qty_on_hand-p_qty,updated_at=clock_timestamp()
 WHERE variant_id=p_variant AND location_id=p_location RETURNING qty_on_hand INTO v_after;
 INSERT INTO public.stock_movements(movement_type,variant_id,from_location_id,to_location_id,quantity,reason,reference_no,notes,created_by,created_at,transaction_type,sales_channel)
 VALUES('outbound',p_variant,p_location,NULL,p_qty,'Barang keluar','POS-'||p_req::text,'POS Store IMPF',v_actor,clock_timestamp(),'sale','Offline Store') RETURNING movement_no INTO v_move;
 RETURN QUERY SELECT v_move,v_after;
END
$f$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA wms_pos_impf_private FROM PUBLIC,anon,authenticated;

-- 02_loyalty.sql
CREATE OR REPLACE FUNCTION public.wms_loyalty_pos_quote_v3(base jsonb, due bigint, spent bigint, available bigint, step bigint, point_value bigint, min_redeem integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
DECLARE l jsonb; out_lines jsonb:='[]'; pts bigint; n bigint; c numeric; prefix numeric:=0; capacity numeric:=0;
 line_idx int:=0; qty int; k int; full_net bigint; min_unit bigint; verified numeric:=0; eligible_net numeric:=0; due_after bigint;
BEGIN
 IF jsonb_typeof(base) IS DISTINCT FROM 'array' OR jsonb_array_length(base) NOT BETWEEN 1 AND 100
 OR due IS NULL OR due<0 OR spent IS NULL OR spent<0 OR available IS NULL OR spent>greatest(available,0)
 OR step IS NULL OR point_value IS NULL OR point_value<1 OR step<point_value OR min_redeem IS NULL OR min_redeem<1
 OR (spent<>0 AND spent<min_redeem) THEN RAISE EXCEPTION 'Jumlah atau aturan penukaran poin tidak valid'; END IF;
 FOR l IN SELECT value FROM jsonb_array_elements(base) LOOP
   qty:=(l->>'qty')::int; k:=coalesce((l->>'participants')::int,0);
   full_net:=public.wms_loyalty_line_net_v3(l,qty);
   IF l ? 'net' AND full_net IS DISTINCT FROM public.wms_pos_promo_integral_rupiah_v1(l->'net') THEN RAISE EXCEPTION 'Alokasi promo berubah'; END IF;
   min_unit:=CASE WHEN l->>'sale_qc'='DEFECT' THEN 0 WHEN k>0 THEN public.wms_loyalty_line_net_v3(l,1) ELSE full_net/qty END;
   IF min_unit IS NULL OR min_unit<0 THEN RAISE EXCEPTION 'Alokasi harga promo tidak sah'; END IF;
   verified:=verified+full_net;
   IF coalesce(l->>'sale_qc','NORMAL')<>'DEFECT' THEN eligible_net:=eligible_net+full_net;END IF;
   capacity:=capacity+(min_unit/point_value)::numeric*qty;
   out_lines:=out_lines||jsonb_build_array((l-'movement')||jsonb_build_object('capacity',(min_unit/point_value)::numeric*qty,'base_net',full_net));
 END LOOP;
 IF verified IS DISTINCT FROM due::numeric OR spent>capacity OR spent::numeric*point_value>due THEN RAISE EXCEPTION 'Poin melebihi batas barang yang dibayar'; END IF;
 base:=out_lines; out_lines:='[]'; due_after:=due-spent*point_value;
 FOR l IN SELECT value FROM jsonb_array_elements(base) LOOP
   line_idx:=line_idx+1;c:=(l->>'capacity')::numeric;
   pts:=CASE WHEN capacity=0 THEN 0 ELSE div(spent::numeric*(prefix+c),capacity)-div(spent::numeric*prefix,capacity) END;
   prefix:=prefix+c;n:=(l->>'base_net')::bigint-pts*point_value;
   out_lines:=out_lines||jsonb_build_array(jsonb_build_object('line',line_idx,'qty',l->'qty','spent',pts,'net',n,'base_line',l-'capacity'));
 END LOOP;
 RETURN jsonb_build_object('total',due_after,'spent',spent,'earned',div(eligible_net-spent::numeric*point_value,step)::bigint,'discount',spent*point_value,'lines',out_lines);
END;
$function$
;
CREATE OR REPLACE FUNCTION public.wms_loyalty_return_v2(cid uuid, sale_id uuid, case_id uuid, p_parts jsonb, p_apply boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE s public.wms_loyalty_receipts_v2%ROWTYPE;
 old public.wms_loyalty_returns_v2%ROWTYPE;
 normalized jsonb; part jsonb; orig jsonb; l jsonb;
 before_qty int; prior_refund bigint; eligible_net bigint; eligible_refund bigint:=0; give_back bigint:=0; reverse_earn bigint; refund_amt bigint:=0; rows jsonb:='[]'; result jsonb;
BEGIN
 IF case_id IS NULL OR p_apply IS NULL OR jsonb_typeof(p_parts) IS DISTINCT FROM 'array'
 OR jsonb_array_length(p_parts) NOT BETWEEN 1 AND 100
 OR EXISTS(SELECT FROM jsonb_array_elements(p_parts) z WHERE jsonb_typeof(z) IS DISTINCT FROM 'object'
     OR z-ARRAY['movement','qty']<>'{}'::jsonb OR coalesce(z->>'movement','') !~ '^[1-9][0-9]{0,17}$'
     OR coalesce(z->>'qty','') !~ '^[1-9][0-9]{0,3}$')
 OR EXISTS(SELECT FROM jsonb_array_elements(p_parts) z GROUP BY z->>'movement' HAVING count(*)>1)
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Baris retur poin tidak valid'; END IF;
 SELECT jsonb_agg(jsonb_build_object('movement',(x->>'movement')::bigint,'qty',(x->>'qty')::int) ORDER BY (x->>'movement')::bigint)
 INTO normalized FROM jsonb_array_elements(p_parts) x;
 PERFORM 1 FROM public.wms_loyalty_accounts_v2 WHERE customer=cid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Akun poin tidak ditemukan'; END IF;
 SELECT r.* INTO STRICT s FROM public.wms_loyalty_receipts_v2 r JOIN public.wms_loyalty_requests_v2 q ON q.id=r.sale
 WHERE r.sale=sale_id AND q.customer=cid AND q.state='sold';
 SELECT * INTO old FROM public.wms_loyalty_returns_v2 WHERE correction=case_id;
 IF FOUND THEN
  IF old.sale<>sale_id OR old.parts<>normalized THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Data koreksi berbeda'; END IF;
  RETURN old.breakdown;
 END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(s.allocation) x WHERE x->'base_line'->>'sale_qc'='DEFECT') THEN
 SELECT coalesce(sum((x->>'net')::bigint),0) INTO eligible_net FROM jsonb_array_elements(s.allocation) x WHERE coalesce(x->'base_line'->>'sale_qc','NORMAL')<>'DEFECT';
 SELECT coalesce(sum((x->>'refund')::bigint),0) INTO prior_refund FROM public.wms_loyalty_returns_v2 r
 CROSS JOIN LATERAL jsonb_array_elements(r.breakdown->'lines') x
 JOIN LATERAL jsonb_array_elements(s.allocation) o ON o->>'movement'=x->>'movement'
 WHERE r.sale=sale_id AND coalesce(o->'base_line'->>'sale_qc','NORMAL')<>'DEFECT';
 ELSE
  eligible_net:=s.net;
  SELECT coalesce(sum(r.refund),0) INTO prior_refund FROM public.wms_loyalty_returns_v2 r WHERE r.sale=sale_id;
 END IF;
 FOR part IN SELECT value FROM jsonb_array_elements(normalized) LOOP
  SELECT x INTO STRICT orig FROM jsonb_array_elements(s.allocation) x WHERE x->>'movement'=part->>'movement';
  SELECT coalesce(sum((x->>'qty')::int),0) INTO before_qty FROM public.wms_loyalty_returns_v2 r
    CROSS JOIN LATERAL jsonb_array_elements(r.parts) x WHERE r.sale=sale_id AND x->>'movement'=part->>'movement';
  l:=public.wms_loyalty_pos_refund_line_v3(orig,s.point_value,before_qty,(part->>'qty')::int);
  refund_amt:=refund_amt+(l->>'refund')::bigint;
  IF coalesce(orig->'base_line'->>'sale_qc','NORMAL')='DEFECT' THEN
   IF (orig->>'spent')::bigint<>0 OR (l->>'restore')::bigint<>0 THEN RAISE EXCEPTION 'Snapshot poin IMPF tidak sah';END IF;
  ELSE eligible_refund:=eligible_refund+(l->>'refund')::bigint;END IF;
  give_back:=give_back+(l->>'restore')::bigint;
  rows:=rows||jsonb_build_array(part||l);
 END LOOP;
 reverse_earn:=public.wms_loyalty_reverse_math_v1(eligible_net,prior_refund,eligible_refund,s.earn_step);
 result:=jsonb_build_object('refund',refund_amt,'restore',give_back,'reverse_earn',reverse_earn,'lines',rows);
 IF p_apply THEN
  PERFORM public.wms_loyalty_correct_v2(cid,sale_id,case_id,give_back,reverse_earn);
  INSERT INTO public.wms_loyalty_returns_v2 VALUES(case_id,sale_id,normalized,refund_amt,result);
 END IF;
 RETURN result;
END;
$function$
;

-- 03_promo.sql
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
impf_normal jsonb:='[]'; impf_alloc jsonb:='[]'; impf_gross bigint:=0; impf_line record; impf_price bigint;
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
 IF op='quote' AND public.ce_pos3_prior_v1(whid,uid,false)<>'{}'::jsonb THEN
   live_mode:=coalesce((public.ce_pos3_prior_v1(whid,uid,false)->>'sales')::boolean,false);
   promos_mode:=coalesce((public.ce_pos3_prior_v1(whid,uid,false)->>'promo_live')::boolean,false);
   IF NOT live_mode OR NOT promos_mode THEN RAISE EXCEPTION 'Promo Reguler tidak aktif';END IF;
 END IF;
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
   IF EXISTS(SELECT FROM jsonb_to_recordset(p->'lines') j(location uuid) JOIN public.locations l ON l.id=j.location JOIN public.stock_areas a ON a.id=l.area_id WHERE upper(a.area_type::text)='DEFECT') THEN
     IF EXISTS(SELECT FROM jsonb_to_recordset(p->'lines') j(variant uuid,location uuid) GROUP BY variant,location HAVING count(*)>1) THEN RAISE EXCEPTION 'cart'; END IF;
     FOR impf_line IN SELECT x, (x->>'variant')::uuid variant,(x->>'location')::uuid location,(x->>'qty')::int qty,(x->>'price')::bigint price FROM jsonb_array_elements(p->'lines') x LOOP
       IF EXISTS(SELECT FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE l.id=impf_line.location AND upper(a.area_type::text)='DEFECT') THEN
         impf_price:=wms_pos_impf_private.price(whid,impf_line.variant,impf_line.location);
         IF impf_price IS NULL OR impf_line.price IS DISTINCT FROM impf_price OR impf_line.qty IS NULL OR impf_line.qty NOT BETWEEN 1 AND 9999 OR NOT EXISTS(SELECT FROM public.inventory i WHERE i.variant_id=impf_line.variant AND i.location_id=impf_line.location AND i.qty_on_hand>=impf_line.qty) THEN RAISE EXCEPTION 'Stok atau harga IMPF berubah'; END IF;
         impf_gross:=impf_gross+impf_line.qty*impf_price;
         impf_alloc:=impf_alloc||jsonb_build_array(jsonb_build_object('variant',impf_line.variant,'location',impf_line.location,'participants',0,'discount',0,'net',impf_line.qty*impf_price));
       ELSE impf_normal:=impf_normal||jsonb_build_array(impf_line.x); END IF;
     END LOOP;
     IF jsonb_array_length(impf_normal)>0 THEN
       result:=public.wms_pos_promo_pilot('quote',p||jsonb_build_object('lines',impf_normal));
     ELSE
       result:=jsonb_build_object('gross',0,'saving',0,'title',NULL,'id',NULL,'rev',NULL,'allocation','[]'::jsonb,'ttl',30);
       IF p ? 'choice' THEN result:=result||jsonb_build_object('scope',NULL,'mode',CASE p->>'choice' WHEN 'none' THEN 'none' WHEN 'best' THEN 'best' ELSE 'selected' END,'invalid',p->>'choice' NOT IN ('none','best'),'options','[]'::jsonb); END IF;
     END IF;
     RETURN result||jsonb_build_object('gross',public.wms_pos_promo_integral_rupiah_v1(result->'gross')+impf_gross,'allocation',(SELECT jsonb_agg(x ORDER BY (x->>'variant')::uuid,(x->>'location')::uuid) FROM jsonb_array_elements((result->'allocation')||impf_alloc) x));
   END IF;
   WITH cart AS (
    SELECT v.id variant,l.id location,b.category_id,x.qty::numeric qty,x.price::numeric price,x.qty*v.selling_price subtotal, hpp.cost promo_cost
    FROM jsonb_to_recordset(p->'lines') x(variant uuid,location uuid,qty int,price bigint)
    JOIN public.inventory i ON i.variant_id=x.variant AND i.location_id=x.location
    JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
    JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
    LEFT JOIN public.pos_promo_catalog hpp ON hpp.wh=whid AND hpp.id=v.id
    WHERE a.warehouse_id=whid AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL' AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE l.id IN(cr.rack,cr.stage,cr.reserve))
      AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
      AND x.qty BETWEEN 1 AND least(9999,i.qty_on_hand) AND i.qty_on_hand>=x.qty
      AND v.selling_price=x.price AND x.price BETWEEN 1 AND 1000000000
   ), totals AS (
    SELECT sum(subtotal) gross FROM cart HAVING count(*)=jsonb_array_length(p->'lines')
      AND count(DISTINCT (variant,location))=count(*) AND sum(subtotal)<=9007199254740991
   ), marked AS (
    SELECT d.id,c.*,d.formula,d.components,d.pack,d.bonus,d.amount,d.gift_kind,
     (d.components->>c.variant::text)::numeric need,
     coalesce((d.kind='cart' OR (d.kind='sku' AND c.variant=ANY(d.targets)) OR (d.kind='category' AND c.category_id=ANY(d.targets)))
       AND (ss.promo IS NULL OR (ss.signature=d.signature AND (((public.wms_full_note_voucher_v1(d) OR public.wms_gift_all_sku_v1(d)) AND c.promo_cost>0) OR public.wms_promo_price_resilient_v1(ss.catalog->c.variant::text,c.category_id,c.price,c.promo_cost,d.formula,d.unit,d.amount,d.kind='cart')))),false) buys,
     coalesce(((d.gift_kind='sku' AND c.variant=ANY(d.gifts)) OR (d.gift_kind='category' AND c.category_id=ANY(d.gifts)))
       AND (ss.promo IS NULL OR (ss.signature=d.signature AND public.wms_promo_price_resilient_v1(ss.catalog->c.variant::text,c.category_id,c.price,c.promo_cost,d.formula,d.unit,d.amount,d.kind='cart'))),false) free
    FROM public.pos_pilot_promos d CROSS JOIN cart c
    LEFT JOIN public.pos_receipt_promo_scope_v1 ss ON ss.promo=d.id AND ss.rev=d.rev AND ss.wh=d.wh
    WHERE d.wh=whid AND d.state='approved' AND d.starts<=t AND t<d.ends
      AND ((ss.promo IS NOT NULL AND d.kind='cart') OR d.threshold<=(SELECT gross FROM totals))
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
    SELECT c.*,CASE WHEN d.kind='cart' THEN 'receipt' ELSE 'sku' END scope,public.wms_gift_all_sku_v1(d) manual_only
    FROM priced c JOIN public.pos_pilot_promos d USING(id)
    LEFT JOIN public.pos_receipt_promo_scope_v1 ss ON ss.promo=d.id AND ss.rev=d.rev AND ss.wh=d.wh
    WHERE c.saving>0 AND c.saving>=c.minimum
      AND (NOT public.wms_full_note_voucher_v1(d) OR NOT EXISTS(SELECT FROM marked m WHERE m.id=c.id AND NOT m.buys))
      AND (CASE WHEN ss.promo IS NULL THEN
         (NOT (p ? 'choice') OR (d.signature IS NOT NULL AND d.signature=public.pos_promo_margin(d)->>'signature'))
         AND (NOT live_mode OR NOT EXISTS(SELECT FROM cart WHERE promo_cost IS NULL))
       ELSE d.signature=ss.signature
         AND (d.kind<>'cart' OR d.threshold<=(SELECT coalesce(sum(m.subtotal),0) FROM marked m WHERE m.id=c.id AND m.buys))
         AND (NOT (d.unit='%' AND d.amount=100)
           OR (c.saving=(SELECT gross FROM totals) AND NOT EXISTS(SELECT FROM marked m WHERE m.id=c.id AND NOT m.buys))) END)
   ), best AS (
    SELECT * FROM options o WHERE ((NOT (p ? 'choice') OR p->'choice'='"best"'::jsonb) AND NOT o.manual_only)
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
     'options',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'rev',rev,'title',title,'saving',saving,'scope',scope,'manual_only',manual_only)
       ORDER BY manual_only,saving DESC,id),'[]') FROM options)) ELSE '{}'::jsonb END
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
           AND NOT coalesce((public.wms_full_note_voucher_v1(r) OR public.wms_gift_all_sku_v1(r)) AND v.cost>0,false)
           AND NOT public.wms_promo_price_resilient_v1(s.catalog->v.id::text,v.category_id,v.price,v.cost,r.formula,r.unit,r.amount,r.kind='cart'))
       OR (SELECT sum((j->>'discount')::numeric) FROM jsonb_array_elements(result->'allocation') j) IS DISTINCT FROM (result->>'saving')::numeric
       OR EXISTS(SELECT FROM jsonb_array_elements(result->'allocation') j JOIN public.pos_promo_catalog v
          ON v.id=(j->>'variant')::uuid AND v.wh=whid
          WHERE (j->>'net')::numeric<0 OR (j->>'discount')::numeric>v.price*(j->>'participants')::int
          OR ((j->>'participants')::int>0 AND v.price-ceil((j->>'discount')::numeric/nullif((j->>'participants')::int,0))<v.cost
            AND NOT EXISTS(SELECT FROM public.pos_receipt_promo_scope_v1 s WHERE s.promo=r.id AND s.rev=r.rev
             AND s.wh=r.wh AND s.signature=r.signature)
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
      'hpp_warning',CASE WHEN boss AND public.wms_v675_financial_read() AND d.state='approved' AND d.ends>t
        THEN public.wms_promo_hpp_warning_v1(d) END,
      'full_note_voucher',public.wms_full_note_voucher_v1(d),
      'full_note_gift',public.wms_gift_all_sku_v1(d),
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

-- 04_store.sql
CREATE OR REPLACE FUNCTION public.wms_pos_store_v1(op text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
 deal jsonb; detail jsonb; prior_qty int; credit bigint;
 loyalty_rule record; loyalty_on boolean:=false; loyalty_sale boolean:=false;
 loyalty_available bigint; loyalty_snap jsonb; loyalty_q jsonb; loyalty_parts jsonb;
 loyalty_existing public.wms_loyalty_requests_v2%ROWTYPE; loyalty_correction jsonb;
 loyalty_line jsonb; loyalty_return_line jsonb; loyalty_posted jsonb;
 points bigint; spend bigint; earned bigint; gross bigint; member boolean:=false;
 wh uuid; actor_id uuid:=auth.uid(); cfg public.pos_store_control%ROWTYPE;
 tel text; dob text; cust uuid; req uuid; old public.pos_store_sales%ROWTYPE;
 line jsonb; item record; moved record; total bigint:=0; paid bigint; pay text; proof text;
 impf_alias uuid; impf_rows jsonb; amount integer; receipt_lines jsonb:='[]'; result jsonb;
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
   IF op IS NULL OR op NOT IN ('access','search','open','summary','status','checkout','prepare_payment','close','history','find','create','join')
   THEN
    IF NOT (public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb AND op IN ('request','execute','racks','queue')) THEN RAISE EXCEPTION 'Operasi kasir tidak diizinkan';END IF;
   END IF;
   IF op IN ('open','close','checkout','prepare_payment','find','create','join') OR (op IN ('request','execute','racks','queue') AND public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb) THEN PERFORM public.wms_store_access_lock(wh,'pos_checkout'); END IF;
   sc_correction:=EXISTS(SELECT 1 FROM public.wms_staff_warehouses sw WHERE sw.profile_id=actor_id AND sw.warehouse_id=wh);
 ELSIF who='operational_manager' AND added_pos THEN
   IF NOT EXISTS(SELECT 1 FROM public.wms_staff_warehouses sw WHERE sw.profile_id=actor_id AND sw.warehouse_id=wh FOR SHARE) THEN
    PERFORM public.wms_store_access_lock(wh,'pos_view');
    IF op IS NULL OR op NOT IN ('access','search','open','summary','status','checkout','prepare_payment','close','history','find','create','join') THEN
    IF NOT (public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb AND op IN ('request','execute','racks','queue')) THEN RAISE EXCEPTION 'Operasi kasir tidak diizinkan';END IF;
   END IF;
    IF op IN ('open','close','checkout','prepare_payment','find','create','join') OR (op IN ('request','execute','racks','queue') AND public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb) THEN PERFORM public.wms_store_access_lock(wh,'pos_checkout'); END IF;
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
 IF NOT cfg.sales THEN
  IF public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb THEN
   cfg.sales:=coalesce((public.ce_pos3_prior_v1(wh,actor_id,false)->>'sales')::boolean,false);
   cfg.promo_live:=coalesce((public.ce_pos3_prior_v1(wh,actor_id,false)->>'promo_live')::boolean,false);
   cfg.staff_payments:=coalesce((public.ce_pos3_prior_v1(wh,actor_id,false)->>'staff_payments')::boolean,false);
  ELSIF supervisor_ok AND op IN ('approve','decline') AND public.ce_pos3_prior_v1(wh,actor_id,true)<>'{}'::jsonb THEN
   cfg.sales:=coalesce((public.ce_pos3_prior_v1(wh,actor_id,true)->>'sales')::boolean,false);
  END IF;
 END IF;
 SELECT d.* INTO loyalty_rule FROM public.wms_loyalty_live_rule_v2 l
 JOIN public.wms_store_loyalty_rule_drafts d USING(warehouse_id,revision)
 WHERE l.warehouse_id=wh AND l.enabled FOR SHARE OF l;
 loyalty_on:=FOUND AND cfg.sales AND cfg.crm AND cfg.store_reversals AND NOT cfg.loyalty
  AND (who NOT IN ('sales_coordinator','operational_manager') OR supervisor_ok OR added_checkout);
 SELECT * INTO till FROM public.pos_till_shifts t WHERE t.cashier=actor_id AND t.wh_id=wh AND t.closed IS NULL;
 sid:=till.id;
 SELECT s.style INTO style FROM public.pos_till_settings s WHERE s.wh_id=wh;
 style:=coalesce(style,'{"logo":true,"header":"OFFLINE STORE","footer":"Terima kasih sudah belanja!"}'::jsonb);
 IF op='access' THEN RETURN jsonb_build_object('store',wh,'sales',cfg.sales AND (who<>'sales_coordinator' OR added_checkout)
  AND (who<>'operational_manager' OR supervisor_ok OR added_checkout),'sc_correction',sc_correction,'pos3',public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb AND (public.ce_pos3_prior_v1(wh,actor_id,false)->>'closing_regular') IS DISTINCT FROM 'true','closing_regular',coalesce((public.ce_pos3_prior_v1(wh,actor_id,false)->>'closing_regular')::boolean,false),'pos3_review',supervisor_ok AND public.ce_pos3_prior_v1(wh,actor_id,true)<>'{}'::jsonb,'promo_live',cfg.promo_live AND cfg.sales,'staff_payments',cfg.sales AND cfg.staff_payments,
 'crm',cfg.crm AND (who<>'sales_coordinator' OR added_checkout) AND (supervisor_ok OR (cfg.sales AND NOT cfg.loyalty)),'loyalty',cfg.loyalty AND supervisor_ok,'loyalty_v2',loyalty_on,
 'earn_step',CASE WHEN loyalty_on THEN loyalty_rule.earn_step ELSE cfg.earn_step END,
 'redeem_value',CASE WHEN loyalty_on THEN loyalty_rule.redeem_value ELSE cfg.redeem_value END,
 'minimum_redeem',CASE WHEN loyalty_on THEN loyalty_rule.minimum_redeem END,
 'manager',manager,'supervisor',supervisor_ok,'self_approval',manager AND supervisor_ok,'shift',sid,'cashier_name',cashier_name,'style',style,'reversals',(cfg.sales OR (supervisor_ok AND public.ce_pos3_prior_v1(wh,actor_id,true)<>'{}'::jsonb)) AND cfg.store_reversals); END IF;
 IF (p->>'store')::uuid IS DISTINCT FROM wh THEN RAISE EXCEPTION 'Gudang berubah'; END IF;
 IF NOT supervisor_ok AND ((op='join' AND NOT loyalty_on) OR (op IN ('find','create') AND NOT (cfg.sales AND cfg.crm AND NOT cfg.loyalty))) THEN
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
    FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE a.warehouse_id=wh AND a.is_active AND l.is_active AND upper(a.area_type::text) IN ('NORMAL','DEFECT','REJECT')
 AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE l.id IN(cr.rack,cr.stage,cr.reserve)));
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
       loyalty_sale:=EXISTS(SELECT FROM public.wms_loyalty_receipts_v2 r
          JOIN public.wms_loyalty_requests_v2 h ON h.id=r.sale WHERE r.sale=target AND h.customer=old.customer AND h.state='sold');
       IF op IN ('approve','decline') THEN
         IF NOT supervisor_ok OR (job.requester=actor_id AND NOT manager) OR job.status<>'Menunggu' THEN RAISE EXCEPTION 'Supervisor berbeda wajib'; END IF;
         UPDATE public.pos_till_cases SET supervisor=actor_id,decided=clock_timestamp(),status=CASE WHEN op='approve' THEN 'Disetujui' ELSE 'Ditolak' END,
          self_approval_role=CASE WHEN job.requester=actor_id AND manager THEN who END WHERE id=job.id;
         result:=jsonb_build_object('case',job.id,'self_approved',op='approve' AND job.requester=actor_id AND manager,
          'self_approval_role',CASE WHEN job.requester=actor_id AND manager THEN who END);
       ELSE
         IF (NOT loyalty_sale AND (coalesce((doc->>'earned')::bigint,0)<>0 OR coalesce((doc->>'spent')::bigint,0)<>0
          OR EXISTS (SELECT FROM public.pos_store_ledger l WHERE l.sale_id=old.request_id)
          OR (old.customer IS NOT NULL AND (cfg.loyalty
               OR NOT (doc ?& ARRAY['earned','spent','balance']) OR doc->'earned' NOT IN ('null'::jsonb,'0'::jsonb)
               OR doc->'balance' IS DISTINCT FROM 'null'::jsonb OR doc->'spent' IS DISTINCT FROM '0'::jsonb
               OR NOT EXISTS (SELECT FROM public.pos_store_customers c WHERE c.id=old.customer AND c.warehouse_id=wh)))))
          OR coalesce(doc->>'method','') NOT IN ('Tunai','QRIS','Debit','Kredit','Transfer','Gratis') THEN RAISE EXCEPTION 'Metode asal atau kebijakan member tidak didukung'; END IF;
         IF doc->>'method'='Gratis' AND ((doc->>'total')::bigint IS DISTINCT FROM 0 OR NOT doc ? 'promo') THEN RAISE EXCEPTION 'Struk gratis tidak sah'; END IF;
         IF op='request' THEN
           IF (old.actor<>actor_id AND NOT supervisor_ok) OR p->>'reason' IS NULL OR p->>'reason' NOT IN ('Ukuran','Kondisi','Salah transaksi','Berubah pikiran')
             OR p->>'kind' IS NULL OR p->>'kind' NOT IN ('Void','Retur','Tukar') THEN RAISE EXCEPTION 'Permintaan ditolak'; END IF;
           IF EXISTS (SELECT FROM public.pos_till_cases ac WHERE ac.sale_id=target AND ac.status IN ('Menunggu','Disetujui'))
           THEN RAISE EXCEPTION 'Pengajuan koreksi masih aktif. Buka Riwayat atau Persetujuan.'; END IF;
           memo:=p->>'kind';
           IF memo='Void' THEN
             SELECT jsonb_agg(jsonb_build_object('movement',x->>'movement','qty',x->'qty','location',x->'location','qc',coalesce(x->>'sale_qc','NORMAL'))) INTO parts FROM jsonb_array_elements(doc->'lines') x;
           ELSE parts:=p->'parts'; END IF;
           IF memo='Tukar' THEN repl:=p->'replacement'; END IF;
         ELSE
           IF job.requester<>actor_id OR job.supervisor IS NULL
             OR (job.supervisor=actor_id AND (manager AND job.self_approval_role IN ('owner','admin')) IS NOT TRUE)
             OR job.status<>'Disetujui'
             OR p->'physical' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Belum disetujui atau belum diterima'; END IF;
           memo:=job.kind;parts:=job.parts;repl:=job.replacement;
         END IF;
         IF jsonb_typeof(parts) IS DISTINCT FROM 'array' OR jsonb_array_length(parts) NOT BETWEEN 1 AND 100
           OR EXISTS(SELECT FROM jsonb_array_elements(parts) x GROUP BY x->>'movement' HAVING count(*)>1)
           OR (memo='Tukar' AND jsonb_array_length(parts)<>1) THEN RAISE EXCEPTION 'Baris tidak sah'; END IF;
         IF loyalty_sale THEN
           IF memo='Tukar' THEN RAISE EXCEPTION 'Untuk struk Loyalty, lakukan Retur lalu transaksi baru'; END IF;
           SELECT jsonb_agg(jsonb_build_object('movement',x->>'movement','qty',x->'qty')) INTO loyalty_parts FROM jsonb_array_elements(parts) x;
           loyalty_correction:=public.wms_loyalty_return_v2(old.customer,target,CASE WHEN op='request' THEN req ELSE job.id END,loyalty_parts,false);
         END IF;
         diff:=0; rec:='[]';
         FOR lin IN SELECT value FROM jsonb_array_elements(parts) ORDER BY value->>'movement' LOOP
           SELECT x INTO STRICT orig_line FROM jsonb_array_elements(doc->'lines') x WHERE x->>'movement'=lin->>'movement';
           IF coalesce(orig_line->>'sale_qc','NORMAL')='DEFECT' AND memo<>'Void' THEN RAISE EXCEPTION 'IMPF hanya dapat Void'; END IF;
           SELECT m.id INTO STRICT original FROM public.stock_movements m
             JOIN public.locations l ON l.id=m.from_location_id JOIN public.stock_areas a ON a.id=l.area_id
             WHERE m.movement_no=(orig_line->>'movement')::bigint AND m.reference_no='POS-'||target::text
              AND m.movement_type='outbound' AND m.sales_channel='Offline Store' AND m.transaction_type='sale'
              AND m.variant_id=(orig_line->>'variant')::uuid AND m.from_location_id=(orig_line->>'location')::uuid
              AND a.warehouse_id=wh AND upper(a.area_type::text)=coalesce(orig_line->>'sale_qc','NORMAL') AND m.quantity=(orig_line->>'qty')::int FOR UPDATE OF m;
           units:=(lin->>'qty')::int;quality:=lin->>'qc';dest:=(lin->>'location')::uuid;
           IF units IS NULL OR units<1 OR units+(SELECT coalesce(sum(z.units),0) FROM public.pos_till_returns z WHERE z.original_id=original)>(orig_line->>'qty')::int
             OR quality IS NULL OR quality NOT IN ('NORMAL','DEFECT','REJECT') OR (memo='Void' AND (dest<>(orig_line->>'location')::uuid OR quality IS DISTINCT FROM coalesce(orig_line->>'sale_qc','NORMAL')))
             THEN RAISE EXCEPTION 'Sisa tidak cukup'; END IF;
           SELECT l.code INTO STRICT proof FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id
             WHERE l.id=dest AND l.is_active AND a.is_active AND a.warehouse_id=wh AND upper(a.area_type::text)=quality
    AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE dest IN(cr.rack,cr.stage,cr.reserve)) FOR SHARE OF l,a;
           SELECT coalesce(sum(z.units),0) INTO prior_qty FROM public.pos_till_returns z WHERE z.original_id=original;
           credit:=units*public.wms_pos_promo_integral_rupiah_v1(orig_line->'price');
           IF loyalty_sale THEN
             SELECT x INTO STRICT loyalty_return_line FROM jsonb_array_elements(loyalty_correction->'lines') x WHERE x->>'movement'=lin->>'movement';
             credit:=(loyalty_return_line->>'refund')::bigint;
             orig_line:=orig_line||jsonb_build_object('net',credit,'loyalty_restored',loyalty_return_line->'restore','offset',prior_qty);
           ELSIF doc ? 'promo' THEN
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
           rec:=rec||jsonb_build_array(orig_line||jsonb_build_object('qty',units,'qc',quality,'location',dest,'destination',proof)||CASE WHEN orig_line->>'sale_qc'='DEFECT' OR op='request' OR lin ? 'sale_qc' THEN jsonb_build_object('sale_qc',coalesce(orig_line->>'sale_qc','NORMAL')) ELSE '{}'::jsonb END);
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
    AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE i.location_id IN(cr.rack,cr.stage,cr.reserve))
            AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL' AND l.is_active AND a.is_active AND v.is_active AND b.is_active
            AND NOT coalesce(v.is_non_sale,false) AND v.selling_price BETWEEN 1 AND 1000000000 AND v.selling_price=trunc(v.selling_price)
            AND v.selling_price=(repl->>'price')::numeric AND i.qty_on_hand>=units AND v.id<>(orig_line->>'variant')::uuid FOR UPDATE OF i FOR SHARE OF l,a,v,b;
           diff:=diff+units*src.selling_price::bigint;
           newitem:=jsonb_build_object('variant',src.variant_id,'location',src.location_id,'price',src.selling_price,'qty',units,'sku',src.sku,'product',src.name,'rack',src.code);
           IF op='execute' THEN
             IF who='sales_coordinator' AND public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb THEN
              SELECT * INTO STRICT moved FROM public.wms_sc_outbound_core(src.variant_id,src.location_id,units,'STORE-X-'||job.id::text,'sale','Offline Store',0,'Tukar POS');
             ELSE
              SELECT * INTO STRICT moved FROM public.post_outbound_transaction(src.variant_id,src.location_id,units,'STORE-X-'||job.id::text,'sale','Offline Store',0,'Tukar POS');
             END IF;
             IF moved.new_movement_no IS NULL OR moved.source_qty_after IS DISTINCT FROM src.qty_on_hand-units THEN RAISE EXCEPTION 'Stok berubah'; END IF;
             newitem:=newitem||jsonb_build_object('movement',moved.new_movement_no::text);
           END IF;
         END IF;
         IF doc->>'method'='Gratis' AND (memo='Tukar' OR diff IS DISTINCT FROM 0) THEN
           RAISE EXCEPTION 'Struk gratis: hanya retur atau void tanpa refund';
         END IF;
         IF op='request' THEN
           IF p ? 'self_approve' AND (jsonb_typeof(p->'self_approve') IS DISTINCT FROM 'boolean'
              OR (p->'self_approve'='true'::jsonb AND (manager AND supervisor_ok) IS NOT TRUE))
           THEN RAISE EXCEPTION 'Persetujuan sendiri hanya Owner/Admin'; END IF;
           IF manager AND supervisor_ok AND p->'self_approve'='true'::jsonb THEN
             INSERT INTO public.pos_till_cases(id,sale_id,requester,kind,reason,parts,replacement,delta,supervisor,decided,status,self_approval_role)
              VALUES(req,target,actor_id,memo,p->>'reason',rec,newitem,diff,actor_id,clock_timestamp(),'Disetujui',who);
             result:=jsonb_build_object('case',req,'delta',diff,'self_approved',true,'self_approval_role',who);
           ELSE
             INSERT INTO public.pos_till_cases(id,sale_id,requester,kind,reason,parts,replacement,delta)
              VALUES(req,target,actor_id,memo,p->>'reason',rec,newitem,diff);
             result:=jsonb_build_object('case',req,'delta',diff);
           END IF;
         ELSE
           IF job.delta<>diff OR (p->>'delta')::bigint IS DISTINCT FROM diff OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
            OR job.parts IS DISTINCT FROM rec OR job.replacement IS DISTINCT FROM (newitem-'movement') THEN RAISE EXCEPTION 'Periksa selisih'; END IF;
           IF loyalty_sale THEN
             loyalty_correction:=public.wms_loyalty_return_v2(old.customer,target,job.id,loyalty_parts,true);
             IF diff IS DISTINCT FROM -(loyalty_correction->>'refund')::bigint THEN RAISE EXCEPTION 'Refund Loyalty tidak cocok'; END IF;
           END IF;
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
         IF loyalty_sale AND op='execute' THEN result:=result||jsonb_build_object('loyalty_return',loyalty_correction-'lines'); END IF;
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
   impf_alias:=wms_pos_impf_private.alias_variant(p->>'q');
   IF impf_alias IS NOT NULL THEN
     IF cfg.loyalty OR NOT cfg.sales OR (public.ce_pos3_prior_v1(wh,actor_id,false)='{}'::jsonb AND EXISTS(SELECT FROM public.ce_gate cg JOIN public.pos_event_p0 pe ON pe.id=cg.event WHERE pe.wh=(SELECT c.warehouse_id FROM public.wms_warehouse_config c WHERE c.warehouse_key='STORE') AND cg.enabled AND pe.state='approved' AND clock_timestamp()>=pe.starts AND clock_timestamp()<pe.ends)) THEN RAISE EXCEPTION 'IMPF tidak tersedia'; END IF;
     SELECT coalesce(jsonb_agg(x),'[]') INTO result FROM (
       SELECT v.id variant,l.id location,v.sku,p->>'q' barcode,b.name product,v.color,v.size,l.code rack,l.name source,i.qty_on_hand qty,pr.price,'DEFECT' qc,true impf_alias
       FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id JOIN public.locations l ON l.id=i.location_id
       CROSS JOIN LATERAL (SELECT wms_pos_impf_private.price(wh,v.id,l.id) price) pr
       WHERE v.id=impf_alias AND l.id='a261d834-b7bb-4a9e-9ed9-181a649b987a'::uuid AND i.qty_on_hand>0 AND pr.price IS NOT NULL
     ) x;
     IF result='[]' THEN RAISE EXCEPTION 'Label IMPF belum disetujui atau stok tidak tersedia'; END IF;
     RETURN result;
   END IF;
   IF (SELECT count(DISTINCT variant_id) FROM public.wms_product_search_v1(p->>'q') WHERE relevance=0)>1 THEN RAISE EXCEPTION 'Barcode atau SKU ambigu. Cari SKU lengkap.'; END IF;
   SELECT coalesce(jsonb_agg(x),'[]') INTO result FROM (
    SELECT v.id variant,l.id location,v.sku,v.barcode,b.name product,v.color,v.size,
      l.code rack,l.name source,i.qty_on_hand qty,v.selling_price price
    FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id
    JOIN public.products b ON b.id=v.product_id JOIN public.wms_product_search_v1(p->>'q') sr ON sr.variant_id=v.id JOIN public.locations l ON l.id=i.location_id
    JOIN public.stock_areas a ON a.id=l.area_id
    WHERE a.warehouse_id=wh AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL' AND NOT EXISTS (SELECT FROM public.ce_rack cr WHERE l.id IN (cr.rack,cr.stage,cr.reserve)) AND (public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb OR NOT EXISTS (SELECT FROM public.ce_gate cg JOIN public.pos_event_p0 pe ON pe.id=cg.event WHERE pe.wh=a.warehouse_id AND cg.enabled AND pe.state='approved' AND clock_timestamp()>=pe.starts AND clock_timestamp()<pe.ends))
      AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
      AND i.qty_on_hand>0 AND v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price
    ORDER BY sr.relevance,v.sku,l.code LIMIT 60
   ) x;
   IF cfg.sales AND NOT cfg.loyalty AND jsonb_array_length(result)<60 THEN
     SELECT coalesce(jsonb_agg(x),'[]') INTO impf_rows FROM (
       SELECT v.id variant,l.id location,v.sku,v.barcode,b.name product,v.color,v.size,l.code rack,l.name source,i.qty_on_hand qty,pr.price,'DEFECT' qc
       FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id JOIN public.locations l ON l.id=i.location_id
       JOIN public.wms_product_search_v1(p->>'q') sr ON sr.variant_id=v.id
       CROSS JOIN LATERAL (SELECT wms_pos_impf_private.price(wh,v.id,l.id) price) pr
       WHERE l.id='a261d834-b7bb-4a9e-9ed9-181a649b987a'::uuid AND i.qty_on_hand>0 AND pr.price IS NOT NULL
         AND (public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb OR NOT EXISTS(SELECT FROM public.ce_gate cg JOIN public.pos_event_p0 pe ON pe.id=cg.event WHERE pe.wh=(SELECT sa.warehouse_id FROM public.stock_areas sa WHERE sa.id=l.area_id) AND cg.enabled AND pe.state='approved' AND clock_timestamp()>=pe.starts AND clock_timestamp()<pe.ends))
       ORDER BY sr.relevance,v.sku LIMIT (60-jsonb_array_length(result))
     ) x;
     result:=result||impf_rows;
   END IF;
   RETURN result;
 END IF;
 IF op='join' THEN
   IF loyalty_on THEN
     IF p->'opt_in' IS DISTINCT FROM 'true'::jsonb OR p-ARRAY['store','customer','opt_in']<>'{}'::jsonb
     THEN RAISE EXCEPTION 'Persetujuan Loyalty wajib'; END IF;
     PERFORM public.wms_require_live();
     cust:=(p->>'customer')::uuid;
     IF NOT EXISTS(SELECT FROM public.pos_store_customers c WHERE c.id=cust AND c.warehouse_id=wh
       AND c.created_at>=(SELECT min(a.occurred_at) FROM public.wms_loyalty_live_audit_v2 a WHERE a.warehouse_id=wh AND a.enabled))
        OR EXISTS(SELECT FROM public.pos_store_members WHERE customer_id=cust)
     THEN RAISE EXCEPTION 'Profil tidak memenuhi syarat Loyalty'; END IF;
     INSERT INTO public.wms_loyalty_accounts_v2(customer,enrolled_by) VALUES(cust,actor_id) ON CONFLICT DO NOTHING;
     SELECT greatest(a.signed_points-coalesce((SELECT sum(h.spent) FROM public.wms_loyalty_requests_v2 h
       WHERE h.customer=a.customer AND h.state='prepared'),0),0)::bigint INTO STRICT points
     FROM public.wms_loyalty_accounts_v2 a WHERE a.customer=cust;
     RETURN jsonb_build_object('id',cust,'balance',points);
   END IF;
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
   RETURN coalesce((SELECT jsonb_build_object('id',c.id,'name',c.display_name,'balance',CASE WHEN loyalty_on AND a.customer IS NOT NULL THEN greatest(a.signed_points-coalesce((
      SELECT sum(h.spent) FROM public.wms_loyalty_requests_v2 h WHERE h.customer=a.customer AND h.state='prepared'),0),0)
      WHEN cfg.loyalty THEN m.balance END) FROM public.pos_store_customers c LEFT JOIN public.pos_store_members m ON m.customer_id=c.id
      LEFT JOIN public.wms_loyalty_accounts_v2 a ON a.customer=c.id WHERE c.phone=tel AND c.warehouse_id=wh),'{}');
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
 SELECT * INTO loyalty_existing FROM public.wms_loyalty_requests_v2 WHERE id=req;
 loyalty_sale:=FOUND OR (loyalty_on AND cust IS NOT NULL AND
    EXISTS(SELECT FROM public.wms_loyalty_accounts_v2 WHERE customer=cust)
    AND NOT EXISTS(SELECT FROM public.pos_store_members WHERE customer_id=cust));
 IF loyalty_sale AND (cust IS NULL OR cfg.loyalty OR
    (loyalty_existing.id IS NOT NULL AND (loyalty_existing.customer IS DISTINCT FROM cust OR loyalty_existing.state<>'prepared'))
    OR (op='checkout' AND (loyalty_existing.id IS NULL OR NOT EXISTS (
        SELECT FROM public.pos_payment_attempts_v1 j WHERE j.request_id=req AND j.cashier_id=actor_id
         AND j.warehouse_id=wh AND j.state='paid_pending' AND j.paid_order=p))))
 THEN RAISE EXCEPTION 'Pembayaran Loyalty belum disiapkan'; END IF;
 IF NOT supervisor_ok AND ((NOT loyalty_sale AND coalesce((p->>'redeem')::bigint,0)<>0) OR
       (cust IS NOT NULL AND NOT (cfg.crm AND NOT cfg.loyalty))) THEN RAISE EXCEPTION 'CRM terkunci'; END IF;
 IF cust IS NOT NULL AND (NOT cfg.crm OR NOT EXISTS(SELECT FROM public.pos_store_customers WHERE id=cust AND warehouse_id=wh)) THEN RAISE EXCEPTION 'Pelanggan tidak tersedia'; END IF;
 spend:=coalesce((p->>'redeem')::bigint,0);
 IF cfg.loyalty AND cust IS NOT NULL THEN
   SELECT balance INTO points FROM public.pos_store_members WHERE customer_id=cust FOR UPDATE;
   member:=FOUND;
 END IF;
 IF spend<0 OR (NOT loyalty_sale AND (spend>coalesce(points,0) OR (spend>0 AND NOT member)
 OR (member AND ((p->>'earn_step')::integer IS DISTINCT FROM cfg.earn_step
             OR (p->>'redeem_value')::integer IS DISTINCT FROM cfg.redeem_value)))) THEN
   RAISE EXCEPTION 'Periksa saldo atau aturan poin'; END IF;
 IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 100
 OR EXISTS(SELECT FROM jsonb_array_elements(p->'lines') x GROUP BY (x->>'variant')::uuid,(x->>'location')::uuid HAVING count(*)>1)
 THEN RAISE EXCEPTION 'Keranjang tidak valid'; END IF;
 IF cfg.loyalty AND EXISTS(SELECT FROM jsonb_to_recordset(p->'lines') j(location uuid) JOIN public.locations l ON l.id=j.location JOIN public.stock_areas a ON a.id=l.area_id WHERE upper(a.area_type::text)='DEFECT') THEN RAISE EXCEPTION 'IMPF tidak mendukung loyalty lama'; END IF;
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
   SELECT i.variant_id,i.location_id,i.qty_on_hand,CASE WHEN upper(a.area_type::text)='DEFECT' THEN wms_pos_impf_private.price(wh,v.id,l.id)::numeric ELSE v.selling_price END selling_price,b.name,v.sku,v.color,v.size,l.code,upper(a.area_type::text) sale_qc INTO STRICT item
   FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
   JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
   WHERE i.variant_id=(line->>'variant')::uuid AND i.location_id=(line->>'location')::uuid
   AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE i.location_id IN(cr.rack,cr.stage,cr.reserve))
   AND a.warehouse_id=wh AND ((upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL') OR (upper(a.area_type::text)='DEFECT' AND wms_pos_impf_private.price(wh,v.id,l.id) IS NOT NULL))
   AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
   AND (upper(a.area_type::text)='DEFECT' OR (v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price))
   FOR UPDATE OF i FOR SHARE OF v,b,l,a;
   IF amount IS NULL OR amount NOT BETWEEN 1 AND 9999 OR item.qty_on_hand<amount
      OR item.selling_price IS NULL OR item.selling_price IS DISTINCT FROM (line->>'price')::numeric THEN RAISE EXCEPTION 'Stok atau harga berubah'; END IF;
   total:=total+amount*item.selling_price::bigint;
   IF op='checkout' THEN
   IF who='sales_coordinator' THEN
     INSERT INTO public.wms_sc_checkout_context(tx,actor,warehouse_id) VALUES(pg_current_xact_id(),actor_id,wh);
     IF item.sale_qc='DEFECT' THEN SELECT * INTO STRICT moved FROM wms_pos_impf_private.post_line(wh,item.variant_id,item.location_id,amount,req,item.selling_price::bigint); ELSE SELECT * INTO STRICT moved FROM public.wms_sc_outbound_core(item.variant_id,item.location_id,amount,'POS-'||req::text,'sale','Offline Store',0,'POS Store'); END IF;
     DELETE FROM public.wms_sc_checkout_context WHERE tx=pg_current_xact_id() AND actor=actor_id;
   ELSE
   IF item.sale_qc='DEFECT' THEN SELECT * INTO STRICT moved FROM wms_pos_impf_private.post_line(wh,item.variant_id,item.location_id,amount,req,item.selling_price::bigint); ELSE SELECT * INTO STRICT moved FROM public.post_outbound_transaction(item.variant_id,item.location_id,amount,'POS-'||req::text,'sale','Offline Store',0,'POS Store'); END IF;
   END IF;
   IF moved.new_movement_no IS NULL OR moved.source_qty_after IS DISTINCT FROM item.qty_on_hand-amount THEN RAISE EXCEPTION 'Movement tidak sesuai'; END IF;
   ELSE
     SELECT NULL::bigint AS new_movement_no INTO moved;
   END IF;
   receipt_lines:=receipt_lines||jsonb_build_array(jsonb_build_object('movement',moved.new_movement_no::text,'variant',item.variant_id,'location',item.location_id,
    'qty',amount,'price',item.selling_price,'sku',item.sku,'size',item.size,'color',item.color,'product',item.name,'rack',item.code)||CASE WHEN item.sale_qc='DEFECT' THEN jsonb_build_object('sale_qc','DEFECT','qc','DEFECT') ELSE '{}'::jsonb END);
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
 IF loyalty_sale THEN
   IF loyalty_existing.id IS NOT NULL THEN
     loyalty_snap:=loyalty_existing.scope-'quote';
     loyalty_available:=loyalty_existing.spent;
   ELSE
     SELECT signed_points INTO STRICT loyalty_available FROM public.wms_loyalty_accounts_v2 WHERE customer=cust FOR UPDATE;
     loyalty_snap:=jsonb_build_object('revision',loyalty_rule.revision,'earn_step',loyalty_rule.earn_step,
       'point_value',loyalty_rule.redeem_value,'minimum_redeem',loyalty_rule.minimum_redeem,
       'draft',p-ARRAY['request','paid','confirmed'],'actor',actor_id);
   END IF;
   IF loyalty_snap->'draft' IS DISTINCT FROM (p-ARRAY['request','paid','confirmed'])
      OR loyalty_snap->>'actor' IS DISTINCT FROM actor_id::text
      OR (p->>'earn_step')::int IS DISTINCT FROM (loyalty_snap->>'earn_step')::int
      OR (p->>'redeem_value')::int IS DISTINCT FROM (loyalty_snap->>'point_value')::int THEN
     RAISE EXCEPTION 'Aturan poin atau isi pesanan berubah';
   END IF;
   loyalty_q:=public.wms_loyalty_pos_quote_v3(receipt_lines,total,spend,loyalty_available,
     (loyalty_snap->>'earn_step')::bigint,(loyalty_snap->>'point_value')::bigint,(loyalty_snap->>'minimum_redeem')::int);
   loyalty_snap:=loyalty_snap||jsonb_build_object('quote',loyalty_q);
   IF loyalty_existing.id IS NOT NULL AND loyalty_existing.scope IS DISTINCT FROM loyalty_snap THEN
      RAISE EXCEPTION 'Rincian poin berubah. Jangan tagih ulang.';
   END IF;
   total:=(loyalty_q->>'total')::bigint;
   earned:=(loyalty_q->>'earned')::bigint;
 ELSIF member THEN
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
   IF loyalty_sale THEN
     IF EXISTS(SELECT FROM public.pos_checkout_cancel_requests c WHERE c.request_id=req AND c.state IN ('pending','cancelled')) THEN
       RAISE EXCEPTION 'Pembatalan sedang diproses. Jangan terima pembayaran.';
     END IF;
     PERFORM public.wms_loyalty_payment_v2('prepare',cust,req,loyalty_snap,spend,earned);
   END IF;
   RETURN jsonb_build_object('request',req,'total',total,'shift',sid,'status','ready');
 END IF;
 IF loyalty_sale THEN
   loyalty_posted:=public.wms_loyalty_receipt_v2(cust,req,loyalty_snap,
     ARRAY(SELECT (x->>'movement')::bigint FROM jsonb_array_elements(receipt_lines) WITH ORDINALITY AS y(x,i) ORDER BY i));
   SELECT greatest(signed_points,0) INTO STRICT points FROM public.wms_loyalty_accounts_v2 WHERE customer=cust;
   SELECT jsonb_agg(x||jsonb_build_object('net',z->'net','loyalty_spent',z->'spent') ORDER BY i) INTO receipt_lines
     FROM jsonb_array_elements(receipt_lines) WITH ORDINALITY AS y(x,i)
     JOIN jsonb_array_elements(loyalty_posted->'lines') z ON z->>'movement'=x->>'movement';
 END IF;
 result:=jsonb_build_object('request',req,'gross',gross,'spent',spend,'earned',earned,'balance',points,'total',total,'change',paid-total,'lines',receipt_lines);
 IF loyalty_sale THEN result:=result||jsonb_build_object('loyalty_revision',loyalty_posted->'revision','loyalty_discount',loyalty_posted->'discount'); END IF;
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

-- 05_report.sql
CREATE OR REPLACE FUNCTION public.wms_pos_store_report_v1(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
 uid uuid:=auth.uid(); wh uuid; who text; start_day date; end_day date;
 lo timestamptz; hi timestamptz; snapshot timestamptz; cursor_pos integer;
 f_shift uuid; f_cashier text; f_method text; f_sku text; result jsonb;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=uid AND is_active IS TRUE;
 SELECT c.warehouse_id INTO STRICT wh FROM public.wms_warehouse_config c
 JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active IS TRUE WHERE c.warehouse_key='STORE';
 IF who IS NULL OR who NOT IN ('owner','admin','operational_manager')
 OR public.wms_can_operate(wh) IS NOT TRUE OR public.wms_v675_financial_read() IS NOT TRUE
 OR (who='operational_manager' AND NOT EXISTS(SELECT FROM public.wms_staff_warehouses WHERE profile_id=uid AND warehouse_id=wh))
 THEN RAISE EXCEPTION 'Akses laporan STORE ditolak'; END IF;
 IF p IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR (p->>'store')::uuid IS DISTINCT FROM wh
 OR p-ARRAY['store','from','to','cashier','shift','method','sku','offset','snapshot']<>'{}'::jsonb
 OR coalesce(p->>'from','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
 OR coalesce(p->>'to','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
 THEN RAISE EXCEPTION 'Filter laporan tidak sah'; END IF;
 start_day:=(p->>'from')::date; end_day:=(p->>'to')::date;
 IF start_day<date '2020-01-01' OR end_day-start_day NOT BETWEEN 0 AND 30
 OR end_day>(statement_timestamp() AT TIME ZONE 'Asia/Jakarta')::date
 THEN RAISE EXCEPTION 'Pilih maksimal 31 hari WIB'; END IF;
 lo:=start_day::timestamp AT TIME ZONE 'Asia/Jakarta'; hi:=(end_day+1)::timestamp AT TIME ZONE 'Asia/Jakarta';
 snapshot:=coalesce(nullif(p->>'snapshot','')::timestamptz,statement_timestamp());
 cursor_pos:=coalesce((p->>'offset')::int,0);
 f_shift:=nullif(btrim(p->>'shift'),'')::uuid; f_cashier:=nullif(lower(btrim(p->>'cashier')),'');
 f_sku:=nullif(upper(btrim(p->>'sku')),''); f_method:=nullif(p->>'method','');
 IF cursor_pos NOT BETWEEN 0 AND 20000 OR snapshot>statement_timestamp()
 OR coalesce(length(f_cashier),0)>100 OR coalesce(length(f_sku),0)>100
 OR (f_method IS NOT NULL AND f_method NOT IN ('Tunai','QRIS','Debit','Kredit','Transfer','Gratis'))
 THEN RAISE EXCEPTION 'Filter atau halaman laporan tidak sah'; END IF;

 WITH events AS MATERIALIZED (
   SELECT e.id,e.at_time,e.shift_id,e.action,e.net ledger,e.outcome data,
     coalesce(e.outcome->>'method',e.tender,'Tidak tercatat') method,
     coalesce(e.outcome->>'cashier_name',pr.full_name,left(e.actor_id::text,8)) cashier,
     coalesce(s.receipt->>'receipt_no',e.outcome->>'receipt_no',s.request_id::text,e.id::text) receipt,
     c.kind
   FROM public.pos_till_log e
   JOIN public.pos_store_sales s ON s.request_id=CASE WHEN e.action='checkout' THEN e.id ELSE (e.outcome->>'sale')::uuid END AND s.warehouse_id=wh
   LEFT JOIN public.pos_till_cases c ON c.completion=e.id AND c.sale_id=s.request_id AND c.status='Selesai'
   LEFT JOIN public.profiles pr ON pr.id=e.actor_id
   WHERE e.wh_id=wh AND e.at_time>=lo AND e.at_time<hi AND e.at_time<=snapshot
     AND (e.action='checkout' OR (e.action='execute' AND c.id IS NOT NULL))
     AND (f_shift IS NULL OR f_shift=e.shift_id)
 ), filtered AS MATERIALIZED (
   SELECT * FROM events WHERE (f_method IS NULL OR method=f_method)
     AND (f_cashier IS NULL OR strpos(lower(cashier),f_cashier)>0)
 ), raw AS (
   SELECT f.*,l.part,l.ord,CASE WHEN f.action='checkout' THEN 'Penjualan' ELSE f.kind END entry,
     CASE WHEN f.action='checkout' THEN 1 ELSE -1 END direction
   FROM filtered f CROSS JOIN LATERAL jsonb_array_elements(f.data->'lines') WITH ORDINALITY l(part,ord)
   UNION ALL
   SELECT f.*,f.data->'replacement',0::bigint,'Barang pengganti',1
   FROM filtered f WHERE f.action='execute' AND f.kind='Tukar' AND jsonb_typeof(f.data->'replacement')='object'
 ), lines AS MATERIALIZED (
   SELECT id,at_time,shift_id,method,cashier,receipt,entry,ord,
     coalesce(part->>'sale_qc','NORMAL') qc,part->>'sku' sku,part->>'product' product,public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'qty')::numeric)) qty,
     public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'price')::numeric))*public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'qty')::numeric)) gross,
     CASE WHEN entry='Barang pengganti' THEN public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'price')::numeric))*public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'qty')::numeric))
          ELSE coalesce(CASE WHEN part->>'net' IS NOT NULL THEN public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'net')::numeric)) END,public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'price')::numeric))*public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'qty')::numeric))-coalesce(CASE WHEN part->>'discount' IS NOT NULL THEN public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'discount')::numeric)) END,0)) END*direction net
   FROM raw
   WHERE f_sku IS NULL OR upper(part->>'sku')=f_sku
 ), totals AS (
   SELECT count(*) row_count,
     count(DISTINCT id) FILTER(WHERE entry='Penjualan') receipts,
     count(DISTINCT id) FILTER(WHERE entry IN ('Void','Retur','Tukar','Barang pengganti')) corrections,
     coalesce(sum(gross) FILTER(WHERE entry='Penjualan'),0) gross,
     coalesce(sum(gross-net) FILTER(WHERE entry='Penjualan'),0) discounts,
     coalesce(sum(-net) FILTER(WHERE entry IN ('Void','Retur','Tukar')),0) returns,
     coalesce(sum(net) FILTER(WHERE entry='Barang pengganti'),0) replacements,
     coalesce(sum(net),0) net,
     coalesce(sum(qty) FILTER(WHERE entry='Penjualan'),0) units_sold,
     coalesce(sum(qty) FILTER(WHERE entry IN ('Void','Retur','Tukar')),0) units_returned,
     coalesce(sum(qty) FILTER(WHERE entry='Barang pengganti'),0) units_replaced
   FROM lines
 ), methods AS (
   SELECT method,sum(net) net FROM lines GROUP BY method
 ), conditions AS (
 SELECT qc,coalesce(sum(net),0) net,coalesce(sum(qty) FILTER(WHERE entry='Penjualan'),0) units_sold,coalesce(sum(qty) FILTER(WHERE entry IN ('Void','Retur','Tukar')),0) units_returned FROM lines GROUP BY qc
 ), pg_rows AS (
   SELECT at_time,shift_id,method,cashier,receipt,entry,qc,sku,product,qty,gross,net,id sort_id,ord sort_ord
   FROM lines ORDER BY at_time DESC,id,ord OFFSET cursor_pos LIMIT 200
 )
 SELECT jsonb_build_object('snapshot',snapshot,
   'totals',to_jsonb(t),
   'ledger_difference',CASE WHEN f_sku IS NULL THEN t.net-(SELECT coalesce(sum(ledger),0) FROM filtered) END,
   'methods',coalesce((SELECT jsonb_object_agg(method,net) FROM methods),'{}'::jsonb),
   'conditions',coalesce((SELECT jsonb_object_agg(qc,to_jsonb(conditions)-'qc') FROM conditions),'{}'::jsonb),
   'rows',coalesce((SELECT jsonb_agg(to_jsonb(pg_rows)-ARRAY['sort_id','sort_ord'] ORDER BY at_time DESC,sort_id,sort_ord) FROM pg_rows),'[]'::jsonb))
 INTO result FROM totals t;
 RETURN result;
END;
$function$;

-- 06_forecast.sql
CREATE OR REPLACE FUNCTION wms_forecast_private.regular_pos_demand(p_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_result jsonb;
BEGIN
  IF NOT (COALESCE(current_setting('role',true)='service_role',false)
      OR (auth.uid() IS NOT NULL AND COALESCE(public.current_user_role()::text IN ('owner','admin','warehouse_manager','operational_manager','sales_coordinator'),false))) THEN
    RAISE EXCEPTION 'Akses forecast produksi ditolak' USING ERRCODE='42501';
  END IF;
  IF p_end IS NULL OR p_end >= (now() AT TIME ZONE 'Asia/Jakarta')::date OR p_end < date '2026-01-01' THEN
    RAISE EXCEPTION 'Tanggal forecast tidak valid';
  END IF;
  WITH w AS (select warehouse_id id from public.wms_warehouse_config where warehouse_key='STORE'),
logs AS MATERIALIZED (
 select l.id,l.action,l.at_time,l.outcome,c.kind,c.sale_id,orig.at_time original_time,
 coalesce(case when l.action='checkout' then l.outcome->'promo'->>'title' else orig.outcome->'promo'->>'title' end,'') promo,
 (sh.id is not null and ((l.action='checkout' and o.request_id is not null) or (l.action='execute' and c.id is not null and orig.id is not null and c.kind in ('Void','Retur','Tukar')))) linked
 from public.pos_till_log l join w on w.id=l.wh_id
 left join public.pos_till_shifts sh on sh.id=l.shift_id and sh.wh_id=w.id
 left join public.pos_store_sales o on o.request_id=case when l.action='checkout' then l.id else nullif(l.outcome->>'sale','')::uuid end and o.warehouse_id=w.id
 left join public.pos_till_cases c on l.action='execute' and c.completion=l.id and c.sale_id=o.request_id and c.status='Selesai'
 left join public.pos_till_log orig on orig.id=c.sale_id and orig.action='checkout' and orig.wh_id=w.id
 where l.at_time>=greatest(date '2026-12-20',p_end-89)::timestamp at time zone 'Asia/Jakarta'
 and l.at_time<((p_end+1)::timestamp at time zone 'Asia/Jakarta') and l.action in ('checkout','execute')
), pos_lines AS MATERIALIZED (
 select l.id,l.action,l.kind,l.linked,l.promo,
 (case when l.action='execute' and d.direction=-1 then coalesce(l.original_time,l.at_time) else l.at_time end at time zone 'Asia/Jakarta')::date sale_date,
 (l.at_time at time zone 'Asia/Jakarta')::date posted_date,
 d.part,d.direction,
 pv.id variant_id,
 (d.part->>'qty')::numeric qty,
 case when d.part->>'sale_qc'='DEFECT' then 'non_regular_qc' when l.promo~*'(clearance|defect|gift)' or coalesce((d.part->>'net')::numeric,(d.part->>'price')::numeric*(d.part->>'qty')::numeric)=0 then 'campaign'
 when (d.part->>'sale_qc'='NORMAL' OR lower(sa.area_type::text)='normal') and sa.warehouse_id=(select id from w) and coalesce((d.part->>'net')::numeric,(d.part->>'price')::numeric*(d.part->>'qty')::numeric)>0 then 'regular' when lower(sa.area_type::text) in ('defect','reject') and sa.warehouse_id=(select id from w) then 'non_regular_qc' else 'unverified_qc' end demand_type,
 (pv.id is not null and not pv.is_non_sale and lower(trim(coalesce(cat.name,''))) in ('rok','outer','celana','top','vest','hijab','blazer','dress','skirt','pants','culottes','tunic','tunik','inner','sweater','shirt','tops','jacket','cardigan','one set')) fashion,
 sa.area_type::text area_type
 from logs l cross join lateral (
 select j part,case when l.action='checkout' then 1 else -1 end direction from jsonb_array_elements(case when jsonb_typeof(l.outcome->'lines')='array' then l.outcome->'lines' else '[]'::jsonb end) j
 union all select l.outcome->'replacement',1 where l.kind='Tukar' and jsonb_typeof(l.outcome->'replacement')='object'
 ) d
 left join public.product_variants pv on pv.id=(d.part->>'variant')::uuid
 left join public.products p on p.id=pv.product_id left join public.categories cat on cat.id=p.category_id
 left join public.locations loc on loc.id=(d.part->>'location')::uuid left join public.stock_areas sa on sa.id=loc.area_id
),
  audit AS (
    SELECT count(*) AS logs,
      count(*) FILTER(WHERE NOT linked OR jsonb_typeof(outcome->'lines') IS DISTINCT FROM 'array'
        OR jsonb_array_length(CASE WHEN jsonb_typeof(outcome->'lines')='array' THEN outcome->'lines' ELSE '[]'::jsonb END)=0
        OR (kind='Tukar' AND jsonb_typeof(outcome->'replacement') IS DISTINCT FROM 'object')) AS bad_logs,
      count(*)-count(distinct id) AS duplicate_logs
    FROM logs
  ),
  line_audit AS (
    SELECT count(*) FILTER(WHERE NOT linked OR variant_id IS NULL OR qty IS NULL OR qty<=0 OR qty<>trunc(qty) OR demand_type='unverified_qc') AS bad_lines,
      coalesce(sum(qty) FILTER(WHERE linked AND fashion AND demand_type='regular' AND (action='checkout' OR kind='Tukar' AND direction=1)),0) gross_units,
      coalesce(sum(qty) FILTER(WHERE linked AND fashion AND demand_type='regular' AND kind='Void' AND direction=-1 AND sale_date BETWEEN greatest(date '2026-12-20',p_end-89) AND p_end),0) void_units,
      coalesce(sum(qty) FILTER(WHERE linked AND fashion AND demand_type='regular' AND kind='Retur' AND direction=-1 AND sale_date BETWEEN greatest(date '2026-12-20',p_end-89) AND p_end),0) return_units,
      coalesce(sum(qty) FILTER(WHERE action='checkout' AND demand_type IN ('campaign','non_regular_qc')),0) excluded_units
    FROM pos_lines
  ),
  demand AS (
    SELECT variant_id,sale_date,sum(qty*direction) AS units_sold
    FROM pos_lines
    WHERE linked AND fashion AND demand_type='regular'
      AND (action='checkout' OR kind='Void' OR kind='Tukar' AND direction=1)
      AND sale_date BETWEEN greatest(date '2026-12-20',p_end-89) AND p_end
    GROUP BY variant_id,sale_date
  )
  SELECT jsonb_build_object('warehouse_count',(select count(*) from w),'logs',a.logs,'bad_logs',a.bad_logs,
    'duplicate_logs',a.duplicate_logs,'bad_lines',b.bad_lines,'gross_units',b.gross_units,'void_units',b.void_units,
    'return_units',b.return_units,'excluded_units',b.excluded_units,
    'negative_demand_days',(select count(*) from demand where units_sold<0),
    'rows',coalesce((select jsonb_agg(to_jsonb(d) order by d.variant_id,d.sale_date) from demand d),'[]'::jsonb))
  INTO v_result FROM audit a CROSS JOIN line_audit b;
  IF (v_result->>'warehouse_count')::int<>1 OR (v_result->>'bad_logs')::int>0
      OR (v_result->>'duplicate_logs')::int>0 OR (v_result->>'bad_lines')::int>0 OR (v_result->>'negative_demand_days')::int>0 THEN
    RAISE EXCEPTION 'Sumber POS reguler belum valid: periksa tautan transaksi, SKU, QC atau duplikasi';
  END IF;
  RETURN v_result;
END;
$function$;

COMMIT;
