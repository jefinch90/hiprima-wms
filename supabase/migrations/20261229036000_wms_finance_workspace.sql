BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Role is only assigned by an explicit Owner action after release.
ALTER TYPE public.app_user_role ADD VALUE IF NOT EXISTS 'finance';
CREATE FUNCTION public.wms_finance_role_only_v1() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role::text='finance')
$$;
REVOKE ALL ON FUNCTION public.wms_finance_role_only_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_finance_role_only_v1() TO authenticated;

-- Additional defense across the core ledgers, catalog and operational control
-- tables. Existing role/warehouse ACLs stay unchanged. Statement-level, not per-row.
CREATE FUNCTION public.wms_finance_no_operational_write_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF public.wms_finance_role_only_v1() THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finance hanya dapat membaca data operasional dan mencatat audit.';
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.wms_finance_no_operational_write_v1() FROM PUBLIC,anon,authenticated,service_role;
DO $$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY[
 'inventory','stock_movements','sales_transactions','product_variants','products','product_variant_price_history',
 'locations','stock_areas','warehouses','wms_staff_warehouses','wms_store_account_access',
 'wms_interwarehouse_transfers','wms_interwarehouse_transfer_lines','stock_opname_sessions','stock_opname_locations','stock_opname_lines',
 'pos_store_control','pos_store_sales','pos_store_ledger','pos_store_customers','pos_store_members',
 'pos_till_shifts','pos_till_log','pos_till_cases','pos_till_returns','pos_payment_attempts_v1','pos_checkout_cancel_requests',
 'pos_pilot_promos','pos_pilot_audit','pos_promo_access','pos_event_p0','ce_rack','ce_gate','ce_shift','ce_log','ce_tender','ce_void',
 'ce_r3_mode','ce_r3_attempt','ce_display_position_v1','ce_reserve_request_v1','ce_supplement_v1','wms_v675_price_requests',
 'wms_warehouse_config','iseller_sales_daily','iseller_import_batches','iseller_sku_aliases'
 ] LOOP
  IF to_regclass('public.'||tbl) IS NOT NULL THEN
   EXECUTE format('CREATE TRIGGER wms_finance_no_operational_write_v1 BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.wms_finance_no_operational_write_v1()',tbl);
  END IF;
 END LOOP;
END $$;
-- Prevent Finance self-escalation or an Admin changing a Finance role by the legacy user editor.
CREATE FUNCTION public.wms_finance_profile_guard_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF (TG_OP='INSERT' AND NEW.role::text='finance') OR (TG_OP='UPDATE' AND (OLD.role::text='finance' OR NEW.role::text='finance') AND (OLD.role IS DISTINCT FROM NEW.role OR OLD.is_active IS DISTINCT FROM NEW.is_active)) THEN
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active AND p.role::text='owner') THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hanya Owner dapat mengubah akun Finance.';
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.wms_finance_profile_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER wms_finance_profile_guard_v1 BEFORE INSERT OR UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.wms_finance_profile_guard_v1();
-- Finance evidence remains the only bucket writable by Finance, even if an older
-- permissive storage policy exists.
CREATE POLICY wms_finance_workspace_storage_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK(NOT public.wms_finance_role_only_v1() OR (bucket_id='wms-finance-evidence' AND public.wms_finance_can_upload_v1(name)));
CREATE POLICY wms_finance_workspace_storage_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
 USING(NOT public.wms_finance_role_only_v1()) WITH CHECK(NOT public.wms_finance_role_only_v1());
CREATE POLICY wms_finance_workspace_storage_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING(NOT public.wms_finance_role_only_v1());

CREATE FUNCTION public.wms_finance_workspace_v1(op text,p jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $$
DECLARE a uuid:=auth.uid(); who text; target uuid; old_role text; q text; scope0 text; lo date; hi date; off0 int; lim int; ans jsonb; n bigint;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF who IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>4000 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses Finance tidak tersedia'; END IF;
 IF op='access' THEN RETURN jsonb_build_object('role',who,'allowed',who IN ('owner','admin') OR (who='finance' AND public.wms_finance_can_access_v1()),'owner',who='owner');END IF;
 IF op IN ('accounts','set_role','revoke_role') THEN
  IF who<>'owner' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hanya Owner mengelola role Finance'; END IF;
  IF op='accounts' THEN
   RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'name',x.full_name,'role',x.role::text,'audit',coalesce(f.enabled,false)) ORDER BY x.full_name,x.id)
    FROM public.profiles x LEFT JOIN public.wms_finance_access_v1 f ON f.profile_id=x.id
    WHERE x.is_active AND x.role::text IN ('warehouse_staff','warehouse_manager','viewer','operational_manager','sales_coordinator','finance')),'[]'::jsonb);
  END IF;
  target:=(p->>'profile')::uuid;
  SELECT role::text INTO old_role FROM public.profiles WHERE id=target AND is_active FOR UPDATE;
  IF target=a OR old_role IS NULL OR old_role NOT IN ('warehouse_staff','warehouse_manager','viewer','operational_manager','sales_coordinator','finance')
    OR old_role IS DISTINCT FROM p->>'expected_role' THEN RAISE EXCEPTION 'Akun berubah atau tidak dapat diberi role Finance. Muat ulang.'; END IF;
  IF op='set_role' THEN
   IF EXISTS(SELECT 1 FROM public.pos_till_shifts WHERE cashier=target AND closed IS NULL) OR EXISTS(SELECT 1 FROM public.ce_shift WHERE actor=target AND closed IS NULL)
      OR EXISTS(SELECT 1 FROM public.ce_r3_mode WHERE phase IN ('prepared','active','closing') AND target=ANY(cashiers)) THEN
    RAISE EXCEPTION 'Akun masih memiliki shift/penugasan kasir Event. Selesaikan atau pindahkan penugasan dulu.';
   END IF;
   -- Drop warehouse assignments: a Finance role must not inherit warehouse authority.
   DELETE FROM public.wms_staff_warehouses WHERE profile_id=target;
   UPDATE public.profiles SET role='finance'::public.app_user_role WHERE id=target;
   INSERT INTO public.wms_finance_access_v1(profile_id,enabled,changed_by) VALUES(target,true,a)
   ON CONFLICT(profile_id) DO UPDATE SET enabled=true,changed_by=a,changed_at=clock_timestamp();
  ELSE
   IF old_role<>'finance' THEN RAISE EXCEPTION 'Akun bukan Finance';END IF;
   UPDATE public.wms_finance_access_v1 SET enabled=false,changed_by=a,changed_at=clock_timestamp() WHERE profile_id=target;
   UPDATE public.profiles SET role='viewer'::public.app_user_role WHERE id=target;
  END IF;
  INSERT INTO public.wms_finance_history_v1(mode,actor,action,detail) VALUES('access',a,op,jsonb_build_object('profile',target,'previous_role',old_role,'new_role',CASE WHEN op='set_role' THEN 'finance' ELSE 'viewer' END));
  RETURN jsonb_build_object('ok',true);
 END IF;
 IF NOT (who IN ('owner','admin') OR (who='finance' AND public.wms_finance_can_access_v1())) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses laporan Finance ditolak';END IF;
 q:=lower(regexp_replace(btrim(coalesce(p->>'search','')),'[[:space:]]','','g'));
 IF length(q)>100 THEN RAISE EXCEPTION 'Pencarian terlalu panjang';END IF;
 off0:=coalesce((p->>'offset')::int,0);lim:=coalesce((p->>'limit')::int,100);
 IF off0 NOT BETWEEN 0 AND 100000 OR lim NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Batas laporan tidak sah';END IF;
 scope0:=coalesce(p->>'scope','all');
 IF scope0 NOT IN ('all','UTAMA','STORE','EVENT') THEN RAISE EXCEPTION 'Gudang tidak sah';END IF;
 IF op='products' THEN
  WITH r AS (SELECT v.sku,pd.name AS product,pd.product_code,pd.brand,v.color,v.size,v.hpp,v.selling_price,v.is_non_sale FROM public.product_variants v JOIN public.products pd ON pd.id=v.product_id
    WHERE q='' OR strpos(lower(regexp_replace(concat_ws(' ',v.sku,pd.name,pd.product_code,v.color,v.size),'[[:space:]]','','g')),q)>0),
  page AS (SELECT r.* FROM r ORDER BY sku,product_code,color,size OFFSET off0 LIMIT lim)
  SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY sku,product_code,color,size) FROM page),'[]'),'total',(SELECT count(*) FROM r)) INTO ans;
 ELSIF op='stock' THEN
  WITH active_loc AS (
   SELECT l.id,l.code,a0.area_type::text AS qc,
     CASE WHEN er.event IS NOT NULL THEN 'EVENT' ELSE c.warehouse_key END AS scope,
     CASE WHEN er.event IS NULL THEN w.name WHEN er.rack=l.id THEN 'Event · Display Lt.1' WHEN er.reserve=l.id THEN 'Event · Cadangan Lt.3' ELSE 'Event · Penerimaan' END AS location_group
   FROM public.locations l JOIN public.stock_areas a0 ON a0.id=l.area_id JOIN public.wms_warehouse_config c ON c.warehouse_id=a0.warehouse_id AND c.warehouse_key IN ('UTAMA','STORE')
   JOIN public.warehouses w ON w.id=c.warehouse_id
   LEFT JOIN LATERAL (SELECT rr.event,rr.rack,rr.reserve FROM public.ce_rack rr WHERE l.id IN(rr.rack,rr.reserve,rr.stage) LIMIT 1) er ON true),
  r AS (SELECT v.sku,pd.name AS product,l.scope,l.location_group,l.qc,sum(i.qty_on_hand)::bigint qty,v.hpp,
   CASE WHEN v.hpp>0 THEN sum(i.qty_on_hand)*v.hpp END value_hpp,
   string_agg(l.code||' ('||i.qty_on_hand||')',', ' ORDER BY l.code) racks
   FROM public.inventory i JOIN active_loc l ON l.id=i.location_id JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products pd ON pd.id=v.product_id
   WHERE i.qty_on_hand<>0 AND (scope0='all' OR l.scope=scope0) AND (q='' OR strpos(lower(regexp_replace(concat_ws(' ',v.sku,pd.name,l.code),'[[:space:]]','','g')),q)>0)
   GROUP BY v.id,v.sku,pd.name,l.scope,l.location_group,l.qc,v.hpp),
  page AS (SELECT r.* FROM r ORDER BY sku,scope,location_group,qc OFFSET off0 LIMIT lim)
  SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY sku,scope,location_group,qc) FROM page),'[]'),'total',(SELECT count(*) FROM r),
    'summary',jsonb_build_object('qty',coalesce((SELECT sum(qty) FROM r),0),'known_value',coalesce((SELECT sum(value_hpp) FROM r),0),'missing_hpp_qty',coalesce((SELECT sum(abs(qty)) FROM r WHERE value_hpp IS NULL),0))) INTO ans;
 ELSIF op IN ('movements','historical_sales') THEN
  lo:=(p->>'from')::date;hi:=(p->>'to')::date;
  IF lo IS NULL OR hi IS NULL OR lo<date '2020-01-01' OR hi-lo NOT BETWEEN 0 AND 30 OR hi>current_date THEN RAISE EXCEPTION 'Periode maksimal 31 hari WIB';END IF;
  IF op='movements' THEN
   WITH loc AS (SELECT l.id,l.code,a0.area_type::text qc,CASE WHEN er.event IS NOT NULL THEN 'EVENT' ELSE c.warehouse_key END AS scope,CASE WHEN er.event IS NOT NULL THEN 'Event / '||w.name ELSE w.name END AS wh FROM public.locations l JOIN public.stock_areas a0 ON a0.id=l.area_id JOIN public.wms_warehouse_config c ON c.warehouse_id=a0.warehouse_id AND c.warehouse_key IN('UTAMA','STORE') JOIN public.warehouses w ON w.id=c.warehouse_id LEFT JOIN LATERAL (SELECT rr.event FROM public.ce_rack rr WHERE l.id IN(rr.rack,rr.reserve,rr.stage) LIMIT 1) er ON true),
   r AS (SELECT m.movement_no::text AS movement,m.created_at AT TIME ZONE 'Asia/Jakarta' AS stamp,v.sku,pd.name AS product,m.movement_type::text AS type,m.quantity AS qty,m.transaction_type,m.reference_no,
    f.wh AS from_wh,f.code AS from_rack,f.qc AS from_qc,t.wh AS to_wh,t.code AS to_rack,t.qc AS to_qc
    FROM public.stock_movements m JOIN public.product_variants v ON v.id=m.variant_id JOIN public.products pd ON pd.id=v.product_id
    LEFT JOIN loc f ON f.id=m.from_location_id LEFT JOIN loc t ON t.id=m.to_location_id
    WHERE (f.id IS NOT NULL OR t.id IS NOT NULL) AND m.created_at>=lo::timestamp AT TIME ZONE 'Asia/Jakarta' AND m.created_at<(hi+1)::timestamp AT TIME ZONE 'Asia/Jakarta'
    AND (scope0='all' OR scope0 IN(f.scope,t.scope)) AND (q='' OR strpos(lower(regexp_replace(concat_ws(' ',v.sku,pd.name,m.reference_no,m.movement_no),'[[:space:]]','','g')),q)>0)),
   page AS (SELECT r.* FROM r ORDER BY stamp DESC,movement DESC OFFSET off0 LIMIT lim)
   SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY stamp DESC,movement DESC) FROM page),'[]'),'total',(SELECT count(*) FROM r)) INTO ans;
  ELSE
   WITH r AS (SELECT sale_date,source_channel,coalesce(sum(orders_count),0) orders,coalesce(sum(units_sold),0) units,coalesce(sum(units_returned),0) returned,
     coalesce(sum(gross_sales),0) gross,coalesce(sum(discount_amount),0) discount,coalesce(sum(refund_amount),0) refund,coalesce(sum(net_sales),0) net
     FROM public.iseller_sales_daily WHERE sale_date BETWEEN lo AND hi GROUP BY sale_date,source_channel),
   page AS (SELECT r.* FROM r ORDER BY sale_date DESC,source_channel OFFSET off0 LIMIT lim)
   SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY sale_date DESC,source_channel) FROM page),'[]'),'total',(SELECT count(*) FROM r)) INTO ans;
  END IF;
 ELSE RAISE EXCEPTION 'Operasi Finance tidak sah';END IF;
 RETURN ans||jsonb_build_object('as_of',statement_timestamp());
END $$;
REVOKE ALL ON FUNCTION public.wms_finance_workspace_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_finance_workspace_v1(text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
