BEGIN;
CREATE TABLE IF NOT EXISTS wms_history_private.stock_ref_daily_v1 (
 prefix text NOT NULL CHECK(prefix IN ('TRR','RTI')), warehouse_code text NOT NULL,
 business_day date NOT NULL, last_no bigint NOT NULL CHECK(last_no>0),
 PRIMARY KEY(prefix,warehouse_code,business_day)
);
REVOKE ALL ON TABLE wms_history_private.stock_ref_daily_v1 FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION wms_history_private.next_stock_ref_v1(p_prefix text,p_wh uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE d date:=(statement_timestamp() AT TIME ZONE 'Asia/Jakarta')::date; n bigint; wc text; ref text;
BEGIN
 IF p_prefix NOT IN ('TRR','RTI') THEN RAISE EXCEPTION 'Jenis referensi invalid'; END IF;
 SELECT CASE c.warehouse_key WHEN 'UTAMA' THEN 'WH01' WHEN 'STORE' THEN 'STORE' END INTO wc
 FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id WHERE c.warehouse_id=p_wh AND w.is_active;
 IF wc IS NULL THEN RAISE EXCEPTION 'Kode gudang belum tersedia'; END IF;
 LOOP
  INSERT INTO wms_history_private.stock_ref_daily_v1 AS c(prefix,warehouse_code,business_day,last_no)
  VALUES(p_prefix,wc,d,1) ON CONFLICT(prefix,warehouse_code,business_day)
  DO UPDATE SET last_no=c.last_no+1 RETURNING last_no INTO n;
  ref:=p_prefix||'-'||wc||'-'||to_char(d,'YYMMDD')||'-'||lpad(n::text,greatest(3,length(n::text)),'0');
  EXIT WHEN NOT EXISTS(SELECT 1 FROM public.stock_movements m WHERE m.reference_no=ref)
   AND NOT EXISTS(SELECT 1 FROM public.wms_return_batches_v65 b WHERE b.payload->>'reference'=ref);
 END LOOP;
 RETURN ref;
END $f$;
REVOKE ALL ON FUNCTION wms_history_private.next_stock_ref_v1(text,uuid) FROM PUBLIC,anon,authenticated;
CREATE TABLE IF NOT EXISTS wms_history_private.return_in_auto_documents_v1 (
 request_id uuid PRIMARY KEY, actor uuid NOT NULL, warehouse_id uuid NOT NULL,
 wms_reference text NOT NULL UNIQUE, external_reference text
);
REVOKE ALL ON TABLE wms_history_private.return_in_auto_documents_v1 FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.wms_post_return_in_auto_v1(p_request_id uuid,p_warehouse_id uuid,p_lines jsonb,p_reason text,p_notes text,p_external_reference text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE a uuid:=auth.uid(); doc text:=nullif(btrim(p_external_reference),''); ref text; previous wms_history_private.return_in_auto_documents_v1%ROWTYPE; posted jsonb;
BEGIN
 IF a IS NULL OR p_request_id IS NULL OR (doc IS NOT NULL AND (length(doc)>100 OR doc ~ '[[:cntrl:]]')) THEN RAISE EXCEPTION 'Request atau bukti eksternal invalid'; END IF;
 PERFORM public.wms_sc_lock();
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_sc_active(p_warehouse_id);
 PERFORM pg_advisory_xact_lock(hashtextextended('wms_return_v65:'||p_request_id::text,0));
 SELECT * INTO previous FROM wms_history_private.return_in_auto_documents_v1 WHERE request_id=p_request_id;
 IF FOUND THEN
  IF previous.actor IS DISTINCT FROM a OR previous.warehouse_id IS DISTINCT FROM p_warehouse_id OR previous.external_reference IS DISTINCT FROM doc THEN RAISE EXCEPTION 'Request ID sudah dipakai dengan data berbeda'; END IF;
  RETURN public.wms_post_return_v65(p_request_id,p_warehouse_id,'IN',p_lines,previous.wms_reference,p_reason,p_notes);
 END IF;
 IF EXISTS(SELECT 1 FROM public.wms_return_batches_v65 WHERE request_id=p_request_id) THEN RAISE EXCEPTION 'Request lama sudah diposting; gunakan request awal'; END IF;
 ref:=wms_history_private.next_stock_ref_v1('RTI',p_warehouse_id);
 posted:=public.wms_post_return_v65(p_request_id,p_warehouse_id,'IN',p_lines,ref,p_reason,p_notes);
 IF posted->>'request_id' IS DISTINCT FROM p_request_id::text OR posted->>'direction' IS DISTINCT FROM 'IN' OR posted->>'reference' IS DISTINCT FROM ref THEN RAISE EXCEPTION 'Bukti retur tidak valid'; END IF;
 INSERT INTO wms_history_private.return_in_auto_documents_v1 VALUES(p_request_id,a,p_warehouse_id,ref,doc);
 RETURN posted;
END $f$;
REVOKE ALL ON FUNCTION public.wms_post_return_in_auto_v1(uuid,uuid,jsonb,text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_post_return_in_auto_v1(uuid,uuid,jsonb,text,text,text) TO authenticated;
CREATE OR REPLACE FUNCTION public.wms_post_rack_transfer_v63(p_request_id uuid, p_warehouse_id uuid, p_lines jsonb, p_reference text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_post_ref text; old_row public.wms_rack_transfer_batches_v63%ROWTYPE; r record; v_payload jsonb; v_result jsonb; v_moves jsonb:='[]'; v_ref text:=nullif(btrim(p_reference),''); v_note text:=nullif(btrim(p_notes),'');
BEGIN
 PERFORM public.wms_sc_lock();
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM public.wms_sc_active(p_warehouse_id);
 IF p_request_id IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Request invalid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 OR length(coalesce(v_ref,''))>100 OR length(coalesce(v_note,''))>500 THEN RAISE EXCEPTION 'Invalid batch length'; END IF;
 v_payload:=jsonb_build_object('lines',p_lines,'reference',v_ref,'notes',v_note);
 PERFORM pg_advisory_xact_lock(hashtextextended('WMS:RACK:V63:'||p_request_id::text,0));
 SELECT * INTO old_row FROM public.wms_rack_transfer_batches_v63 WHERE request_id=p_request_id;
 IF FOUND THEN
   IF old_row.actor IS DISTINCT FROM auth.uid() OR old_row.warehouse_id IS DISTINCT FROM p_warehouse_id OR old_row.payload IS DISTINCT FROM v_payload THEN RAISE EXCEPTION 'Request ID sudah dipakai'; END IF;
   RETURN old_row.result;
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) j WHERE jsonb_typeof(j) IS DISTINCT FROM 'object' OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR (j->>'qty') !~ '^[0-9]+$' OR jsonb_typeof(j->'confirmed') IS DISTINCT FROM 'boolean' OR j->'confirmed' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'Qty atau konfirmasi fisik invalid'; END IF;
 IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_lines) AS x(variant_id uuid,from_location_id uuid,to_location_id uuid,qty integer) GROUP BY x.variant_id,x.from_location_id HAVING count(*)>1) THEN RAISE EXCEPTION 'SKU dan rak asal berulang'; END IF;
 -- Lock existing source AND destination inventory in deterministic order. Missing destination rows handled by legacy upsert.
 PERFORM i.id FROM public.inventory i JOIN (SELECT DISTINCT x.variant_id, loc.id FROM jsonb_to_recordset(p_lines) AS x(variant_id uuid,from_location_id uuid,to_location_id uuid) CROSS JOIN LATERAL (VALUES(x.from_location_id),(x.to_location_id)) loc(id)) k ON k.variant_id=i.variant_id AND k.id=i.location_id ORDER BY i.variant_id,i.location_id FOR UPDATE OF i;
 -- Check all sources against original stock before the first movement; no funding from another line in the batch.
 FOR r IN SELECT * FROM jsonb_to_recordset(p_lines) AS x(variant_id uuid,from_location_id uuid,to_location_id uuid,qty integer) LOOP
  IF r.variant_id IS NULL OR r.from_location_id IS NULL OR r.to_location_id IS NULL OR r.from_location_id=r.to_location_id OR r.qty IS NULL OR r.qty<=0 THEN RAISE EXCEPTION 'Baris transfer invalid'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.locations f JOIN public.locations t ON t.area_id=f.area_id JOIN public.stock_areas a ON a.id=f.area_id WHERE f.id=r.from_location_id AND t.id=r.to_location_id AND f.is_active AND t.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id) THEN RAISE EXCEPTION 'Rak salah gudang/area'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory i WHERE i.variant_id=r.variant_id AND i.location_id=r.from_location_id AND i.qty_on_hand>=r.qty) THEN RAISE EXCEPTION 'Stok transfer tidak mencukupi'; END IF;
 END LOOP;
  v_post_ref:=CASE WHEN v_note='Event refill Cadangan Lt. 3 ke Display Lt. 1' THEN public.wms_next_transfer_ref_v1('RFL') ELSE wms_history_private.next_stock_ref_v1('TRR',p_warehouse_id) END;
FOR r IN SELECT * FROM jsonb_to_recordset(p_lines) AS x(variant_id uuid,from_location_id uuid,to_location_id uuid,qty integer) ORDER BY variant_id,from_location_id,to_location_id LOOP
  v_moves:=v_moves|| (SELECT jsonb_agg(to_jsonb(m)||jsonb_build_object('variant_id',r.variant_id,'from_location_id',r.from_location_id,'to_location_id',r.to_location_id)) FROM public.transfer_stock(r.variant_id,r.from_location_id,r.to_location_id,r.qty,v_post_ref,v_note) m);
 END LOOP;
 v_result:=jsonb_build_object('request_id',p_request_id,'status','POSTED','reference_no',v_post_ref,'movements',v_moves);
 INSERT INTO public.wms_rack_transfer_batches_v63(request_id,warehouse_id,actor,payload,result) VALUES(p_request_id,p_warehouse_id,auth.uid(),v_payload,v_result);
 RETURN v_result;
END;$function$
;
-- Only document labels for already-accessible movement references, never transaction data.
CREATE OR REPLACE FUNCTION wms_history_private.reference_labels_v1(p_refs text[])
RETURNS TABLE(raw_ref text,display_ref text) LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE who text; store_wh uuid;
BEGIN
 SELECT role::text INTO STRICT who FROM public.profiles WHERE id=auth.uid() AND is_active;
 IF who='sales_coordinator' THEN
  store_wh:=public.wms_store_access_wh(); PERFORM public.wms_store_access_lock(store_wh,'stock_view');
 ELSE
  PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff','viewer']::public.app_user_role[]);
 END IF;
 RETURN QUERY
 WITH requested AS (SELECT DISTINCT u.ref FROM unnest(p_refs) u(ref) WHERE u.ref ~* '^(TRR-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
 allowed AS (
 SELECT m.reference_no ref,min(m.movement_no) first_no,
  bool_or(m.movement_type::text='outbound' AND m.reason='Clearance') sale,
  bool_or(m.movement_type::text='inbound' AND m.reason='Clearance void') voided
 FROM requested r JOIN public.stock_movements m ON m.reference_no=r.ref
 LEFT JOIN public.locations f ON f.id=m.from_location_id LEFT JOIN public.stock_areas fa ON fa.id=f.area_id
 LEFT JOIN public.locations t ON t.id=m.to_location_id LEFT JOIN public.stock_areas ta ON ta.id=t.area_id
 WHERE (who<>'sales_coordinator' OR ((m.from_location_id IS NULL OR fa.warehouse_id=store_wh) AND (m.to_location_id IS NULL OR ta.warehouse_id=store_wh) AND (fa.warehouse_id=store_wh OR ta.warehouse_id=store_wh)))
 AND (who<>'operational_manager' OR public.wms_sc_visible(m.from_location_id,m.to_location_id))
 GROUP BY m.reference_no
 )
 SELECT a.ref,CASE
  WHEN a.sale AND e.action='checkout' AND e.result->>'receipt_no' ~ '^POS-EVENT-[0-9]{8}-[0-9]+$' THEN e.result->>'receipt_no'
  WHEN a.voided AND e.action='void' AND original.result->>'receipt_no' ~ '^POS-EVENT-[0-9]{8}-[0-9]+$' THEN 'VOID '||(original.result->>'receipt_no')
  WHEN upper(a.ref) LIKE 'TRR-%' THEN 'TRR-#'||a.first_no::text
  ELSE 'REF-#'||a.first_no::text END
 FROM allowed a
 LEFT JOIN public.ce_log e ON e.req=CASE WHEN upper(a.ref) NOT LIKE 'TRR-%' THEN a.ref::uuid ELSE NULL END AND (a.sale OR a.voided)
 LEFT JOIN public.ce_log original ON original.req=CASE WHEN e.body->>'target' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (e.body->>'target')::uuid END AND e.action='void' AND original.action='checkout';
END $f$;
REVOKE ALL ON FUNCTION wms_history_private.reference_labels_v1(text[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION wms_history_private.reference_labels_v1(text[]) TO authenticated;
CREATE OR REPLACE FUNCTION public.wms_movement_history_page_v2(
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
 ), labels AS MATERIALIZED (
  SELECT * FROM wms_history_private.reference_labels_v1(ARRAY(SELECT DISTINCT reference_no FROM scoped WHERE reference_no ~* '^(TRR-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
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
  SELECT s.*, n.actor_name, coalesce(l.display_ref,s.reference_no) display_reference,
    coalesce((s.reference_no='V472-FINAL-OPEN' AND s.movement_type='opening' AND s.reason='V4.7.2 fresh Normal baseline')
      OR (s.reference_no='V472-FINAL-CLOSE' AND s.movement_type='adjustment_out' AND s.reason='V4.7.2 close old Normal baseline'),false) cutover_flag,
    coalesce(s.reference_no ~* '^V473-REFRESH-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND s.reason='V4.7.3 Final Qty Refresh' AND s.movement_type IN ('adjustment_in','adjustment_out'),false) refresh_flag,
    CASE WHEN s.movement_type<>'outbound' THEN '' WHEN lower(btrim(coalesce(s.outbound_subtype,'')))='sale' THEN 'sale'
      WHEN lower(btrim(coalesce(s.outbound_subtype,''))) IN ('sample','giveaway','internal_use','other') THEN 'non_sale' ELSE 'unknown' END outbound_group,
    CASE WHEN s.movement_type<>'outbound' THEN '' ELSE CASE lower(btrim(coalesce(s.outbound_subtype,'')))
      WHEN 'sale' THEN 'Penjualan' WHEN 'sample' THEN 'Sampel' WHEN 'giveaway' THEN 'Giveaway'
      WHEN 'internal_use' THEN 'Pemakaian internal' WHEN 'other' THEN 'Lainnya' ELSE 'Belum terklasifikasi' END END outbound_label
  FROM scoped s LEFT JOIN names n ON n.actor_id=s.created_by LEFT JOIN labels l ON l.raw_ref=s.reference_no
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
    OR strpos(lower(concat_ws(' ',nullif(l.sku,''),nullif(l.product_code,''),nullif(l.product_name,''),nullif(l.from_location,''),nullif(l.to_location,''),nullif(l.reference_no,''),nullif(l.display_reference,''),nullif(l.reason,''),nullif(l.notes,''),nullif(l.sales_channel,''),nullif(l.movement_no::text,'0'),nullif(l.outbound_label,''),nullif(l.actor_name,''))),v_search)>0)
   AND (v_type='' OR (v_type='adjustment' AND left(l.movement_type,11)='adjustment_') OR l.movement_type=v_type)
   AND (v_reference='' OR strpos(lower(coalesce(l.reference_no,'')),v_reference)>0 OR strpos(lower(coalesce(l.display_reference,'')),v_reference)>0)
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
REVOKE ALL ON FUNCTION public.wms_movement_history_page_v2(uuid,jsonb,text,integer,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_movement_history_page_v2(uuid,jsonb,text,integer,integer) TO authenticated;
COMMIT;
