-- Additive, read-only history API. Existing movement/posting and audit RPCs untouched.
-- Apply only after review, before frontend deploy. Rollback is simply returning frontend
-- to its prior commit; the new RPC may be removed independently.
BEGIN;
CREATE SCHEMA IF NOT EXISTS wms_history_private;
REVOKE ALL ON SCHEMA wms_history_private FROM PUBLIC;
GRANT USAGE ON SCHEMA wms_history_private TO authenticated;

-- Sales Coordinator uses exactly the old wms_scom_read_v1('movement') scope/redaction.
-- The helper is outside the exposed public API schema; even direct SQL calls enforce role/scope.
CREATE OR REPLACE FUNCTION wms_history_private.scom_rows_v1(p_warehouse_id uuid)
RETURNS TABLE(movement_id uuid,movement_no bigint,movement_type text,created_at timestamptz,
 variant_id uuid,sku text,product_code text,product_name text,quantity integer,
 from_location text,to_location text,reason text,reference_no text,sales_channel text,
 notes text,created_by uuid,outbound_subtype text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE uid uuid:=auth.uid(); who text; scope_ids uuid[];
BEGIN
 SELECT role::text INTO STRICT who FROM public.profiles WHERE id=uid AND is_active;
 IF who IS DISTINCT FROM 'sales_coordinator' THEN RAISE EXCEPTION 'Akses ditolak' USING ERRCODE='42501'; END IF;
 SELECT array_agg(w.warehouse_id) INTO scope_ids FROM public.wms_list_warehouses() w
 WHERE w.is_active AND w.warehouse_key IN ('STORE','UTAMA');
 IF scope_ids IS NULL OR (p_warehouse_id IS NOT NULL AND NOT p_warehouse_id=ANY(scope_ids)) THEN RAISE EXCEPTION 'scope' USING ERRCODE='42501'; END IF;
 PERFORM public.wms_store_access_lock(public.wms_store_access_wh(),'stock_view');
 scope_ids:=ARRAY[public.wms_store_access_wh()];
 IF p_warehouse_id IS NOT NULL AND NOT p_warehouse_id=ANY(scope_ids) THEN RAISE EXCEPTION 'Akses STORE ditolak' USING ERRCODE='42501'; END IF;
 RETURN QUERY
 SELECT m.id,m.movement_no,m.movement_type::text,m.created_at,m.variant_id,v.sku,p.product_code,p.name,m.quantity,
  CASE WHEN f.id IS NOT NULL THEN concat_ws(' / ',fw.name,f.code) END,
  CASE WHEN t.id IS NOT NULL THEN concat_ws(' / ',tw.name,t.code) END,
  m.reason,m.reference_no,m.sales_channel,NULL::text,NULL::uuid,
  CASE WHEN m.movement_type::text='outbound' THEN m.transaction_type::text END
 FROM public.stock_movements m JOIN public.product_variants v ON v.id=m.variant_id JOIN public.products p ON p.id=v.product_id
 LEFT JOIN public.locations f ON f.id=m.from_location_id LEFT JOIN public.stock_areas fa ON fa.id=f.area_id LEFT JOIN public.warehouses fw ON fw.id=fa.warehouse_id
 LEFT JOIN public.locations t ON t.id=m.to_location_id LEFT JOIN public.stock_areas ta ON ta.id=t.area_id LEFT JOIN public.warehouses tw ON tw.id=ta.warehouse_id
 WHERE (m.from_location_id IS NULL OR fa.warehouse_id=ANY(scope_ids)) AND (m.to_location_id IS NULL OR ta.warehouse_id=ANY(scope_ids))
 AND (fa.warehouse_id=ANY(scope_ids) OR ta.warehouse_id=ANY(scope_ids)) AND (p_warehouse_id IS NULL OR p_warehouse_id IN (fa.warehouse_id,ta.warehouse_id));
END $f$;
REVOKE ALL ON FUNCTION wms_history_private.scom_rows_v1(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION wms_history_private.scom_rows_v1(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.wms_movement_history_page_v1(
 p_warehouse_id uuid,p_filters jsonb,p_tab text,p_limit integer,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $f$
DECLARE
 v_role text; v_phase text; v_live_at timestamptz; v_runtime jsonb; v_result jsonb;
 v_search text:=lower(coalesce(p_filters->>'search',''));
 v_reference text:=lower(coalesce(p_filters->>'reference',''));
 v_type text:=coalesce(p_filters->>'type','');
 v_channel text:=coalesce(p_filters->>'salesChannel','');
 v_outbound text:=coalesce(p_filters->>'outbound','');
 v_from date:=nullif(p_filters->>'dateFrom','')::date;
 v_to date:=nullif(p_filters->>'dateTo','')::date;
BEGIN
 IF auth.uid() IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 10000000
 OR p_tab IS NULL OR p_tab NOT IN ('operational','migration','archive','unclassified','all')
 OR v_outbound NOT IN ('','sale','non_sale','unknown') THEN RAISE EXCEPTION 'Parameter histori tidak valid'; END IF;
 SELECT role::text INTO STRICT v_role FROM public.profiles WHERE id=auth.uid() AND is_active;
 IF v_role='sales_coordinator' THEN
  v_runtime:=public.wms_scom_read_v1('runtime',p_warehouse_id);
  v_phase:=v_runtime->>'phase'; v_live_at:=nullif(v_runtime->>'activation','')::timestamptz;
 ELSE
  PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff','viewer']::public.app_user_role[]);
  v_runtime:=public.wms_control_state(); v_phase:=v_runtime->>'phase';
  IF v_phase='LIVE' THEN v_live_at:=public.wms_stock_movement_go_live_at(); END IF;
 END IF;
 IF v_phase IS NULL OR v_phase NOT IN ('PREPARATION','IMPORTING','READY','LIVE') OR (v_phase='LIVE' AND v_live_at IS NULL) THEN RAISE EXCEPTION 'Status runtime WMS tidak valid'; END IF;
 WITH scoped AS MATERIALIZED (
  -- Normal roles retain the exact original SECURITY INVOKER RPC incl. RLS and role assertion.
  SELECT r.movement_id,r.movement_no,r.movement_type,r.created_at,r.variant_id,r.sku,r.product_code,
   r.product_name,r.quantity,r.from_location,r.to_location,r.reason,r.reference_no,r.sales_channel,r.notes,r.created_by,
   CASE WHEN r.movement_type='outbound' THEN m.transaction_type::text END outbound_subtype
  FROM public.wms_stock_movements_scoped(p_warehouse_id,NULL,NULL,2147483647,0) r
  LEFT JOIN public.stock_movements m ON m.id=r.movement_id
  WHERE v_role<>'sales_coordinator'
  UNION ALL
  SELECT s.* FROM wms_history_private.scom_rows_v1(p_warehouse_id) s WHERE v_role='sales_coordinator'
 ), actors AS MATERIALIZED (
  SELECT DISTINCT created_by AS actor_id FROM scoped WHERE created_by IS NOT NULL
 ), admin_groups AS (
  SELECT array_agg(actor_id) ids FROM (
   SELECT actor_id,(row_number() over(order by actor_id)-1)/100 AS batch
   FROM actors WHERE v_role IN ('owner','admin')
  ) a GROUP BY batch
 ), admin_names AS (
  SELECT n.actor_id,n.actor_name FROM admin_groups g CROSS JOIN LATERAL public.wms_movement_audit_actor_names(g.ids) n
 ), names AS MATERIALIZED (
  SELECT a.actor_id,CASE WHEN v_role IN ('owner','admin') THEN n.actor_name ELSE p.full_name END actor_name
  FROM actors a LEFT JOIN admin_names n USING(actor_id) LEFT JOIN public.profiles p ON p.id=a.actor_id
 ), flags AS MATERIALIZED (
  SELECT s.*, n.actor_name,
    coalesce((s.reference_no='V472-FINAL-OPEN' AND s.movement_type='opening' AND s.reason='V4.7.2 fresh Normal baseline')
      OR (s.reference_no='V472-FINAL-CLOSE' AND s.movement_type='adjustment_out' AND s.reason='V4.7.2 close old Normal baseline'),false) cutover_flag,
    coalesce(s.reference_no ~* '^V473-REFRESH-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND s.reason='V4.7.3 Final Qty Refresh' AND s.movement_type IN ('adjustment_in','adjustment_out'),false) refresh_flag,
    CASE WHEN s.movement_type<>'outbound' THEN '' WHEN lower(btrim(coalesce(s.outbound_subtype,'')))='sale' THEN 'sale'
      WHEN lower(btrim(coalesce(s.outbound_subtype,''))) IN ('sample','giveaway','internal_use','other') THEN 'non_sale' ELSE 'unknown' END outbound_group,
    CASE WHEN s.movement_type<>'outbound' THEN '' ELSE CASE lower(btrim(coalesce(s.outbound_subtype,'')))
      WHEN 'sale' THEN 'Penjualan' WHEN 'sample' THEN 'Sampel' WHEN 'giveaway' THEN 'Giveaway'
      WHEN 'internal_use' THEN 'Pemakaian internal' WHEN 'other' THEN 'Lainnya' ELSE 'Belum terklasifikasi' END END outbound_label
  FROM scoped s LEFT JOIN names n ON n.actor_id=s.created_by
 ), bound AS (
  SELECT min(created_at) FILTER(WHERE cutover_flag) cutover FROM flags
 ), labeled AS MATERIALIZED (
  SELECT f.*, CASE WHEN cutover_flag OR refresh_flag THEN 'migration'
   WHEN v_phase='LIVE' AND created_at>=v_live_at THEN 'operational'
   WHEN created_at<cutover THEN 'archive' ELSE 'unclassified' END category
  FROM flags f CROSS JOIN bound
 ), matched AS MATERIALIZED (
  SELECT l.* FROM labeled l
  WHERE (v_search='' OR public.wms_sku_code_contains_v1(l.sku,v_search) OR public.wms_sku_code_contains_v1(l.product_code,v_search)
    OR strpos(lower(concat_ws(' ',nullif(l.sku,''),nullif(l.product_code,''),nullif(l.product_name,''),nullif(l.from_location,''),nullif(l.to_location,''),nullif(l.reference_no,''),nullif(l.reason,''),nullif(l.notes,''),nullif(l.sales_channel,''),nullif(l.movement_no::text,'0'),nullif(l.outbound_label,''),nullif(l.actor_name,''))),v_search)>0)
   AND (v_type='' OR (v_type='adjustment' AND left(l.movement_type,11)='adjustment_') OR l.movement_type=v_type)
   AND (v_reference='' OR strpos(lower(coalesce(l.reference_no,'')),v_reference)>0)
   AND (v_outbound='' OR l.outbound_group=v_outbound)
   AND (v_channel='' OR l.sales_channel=v_channel)
   AND (v_from IS NULL OR (l.created_at AT TIME ZONE 'Asia/Jakarta')::date>=v_from)
   AND (v_to IS NULL OR (l.created_at AT TIME ZONE 'Asia/Jakarta')::date<=v_to)
 ), totals AS (SELECT category,count(*) n FROM labeled GROUP BY category),
 filtered AS (SELECT category,count(*) n FROM matched GROUP BY category),
 selected AS (
  SELECT m.* FROM matched m WHERE p_tab='all' OR m.category=p_tab
  ORDER BY m.movement_no DESC LIMIT p_limit OFFSET p_offset
 )
 SELECT jsonb_build_object(
   'phase',v_phase,'total',(SELECT count(*) FROM scoped),
   'counts',coalesce((SELECT jsonb_object_agg(category,n) FROM totals),'{}'::jsonb),
   'matched',coalesce((SELECT jsonb_object_agg(category,n) FROM filtered),'{}'::jsonb),
   'channels',coalesce((SELECT jsonb_agg(ch ORDER BY ch) FROM (SELECT DISTINCT btrim(sales_channel) ch FROM scoped WHERE btrim(sales_channel)<>'' ) c),'[]'::jsonb),
   'rows',coalesce((SELECT jsonb_agg(to_jsonb(s)-'cutover_flag'-'refresh_flag'-'outbound_group'-'outbound_label' ORDER BY s.movement_no DESC) FROM selected s),'[]'::jsonb)
 ) INTO v_result;
 RETURN v_result;
END $f$;
REVOKE ALL ON FUNCTION public.wms_movement_history_page_v1(uuid,jsonb,text,integer,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_movement_history_page_v1(uuid,jsonb,text,integer,integer) TO authenticated;
COMMIT;
