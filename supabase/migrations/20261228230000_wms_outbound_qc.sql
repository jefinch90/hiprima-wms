-- Scoped outbound QC support: normal v1 and POS remain unchanged; reviewed production guards.
-- Additive QC-specific RPCs, existing v1 and POS untouched. Existing inventory and movement triggers remain enabled.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE FUNCTION public.wms_outbound_assert_qc_v2(p_w uuid,p_location uuid,p_qc text,p_type text,p_channel text)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='pg_catalog','public','pg_temp' AS $function$
BEGIN
 IF p_qc IS NULL OR p_qc NOT IN ('NORMAL','DEFECT') THEN RAISE EXCEPTION 'QC wajib Normal atau Defect'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE l.id=p_location AND l.is_active AND a.is_active AND a.warehouse_id=p_w AND upper(a.area_type::text)=p_qc AND NOT EXISTS(SELECT 1 FROM public.ce_rack er WHERE er.rack=l.id OR er.stage=l.id)) THEN RAISE EXCEPTION 'Rak/QC tidak sesuai gudang atau merupakan rak EVENT'; END IF;
 IF p_qc='NORMAL' THEN PERFORM public.wms_assert_outbound_location(p_location,p_type,p_channel); END IF;
END $function$;
CREATE FUNCTION public.wms_outbound_defect_core_v2(p_w uuid,p_variant uuid,p_location uuid,p_qty integer,p_reference text,p_type text,p_channel text,p_notes text)
RETURNS TABLE(new_movement_no bigint,source_qty_after integer,transaction_type text,sales_channel text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path='pg_catalog','public','pg_temp' AS $function$
DECLARE after_qty integer; move_no bigint;
BEGIN
 PERFORM public.wms_outbound_assert_qc_v2(p_w,p_location,'DEFECT',p_type,p_channel);
 IF auth.uid() IS NULL OR p_qty IS NULL OR p_qty<=0 OR nullif(trim(p_reference),'') IS NULL THEN RAISE EXCEPTION 'Data barang keluar tidak valid'; END IF;
 UPDATE public.inventory i SET qty_on_hand=i.qty_on_hand-p_qty,updated_at=now()
 WHERE i.variant_id=p_variant AND i.location_id=p_location AND i.qty_on_hand>=p_qty RETURNING i.qty_on_hand INTO after_qty;
 IF NOT FOUND THEN RAISE EXCEPTION 'Stok DEFECT tidak cukup'; END IF;
 INSERT INTO public.stock_movements AS sm(movement_type,variant_id,from_location_id,to_location_id,quantity,reason,reference_no,notes,created_by,created_at,transaction_type,sales_channel)
 VALUES('outbound',p_variant,p_location,NULL,p_qty,'Barang keluar',trim(p_reference),p_notes,auth.uid(),now(),p_type,p_channel) RETURNING sm.movement_no INTO move_no;
 RETURN QUERY SELECT move_no,after_qty,p_type,p_channel;
END $function$;

CREATE FUNCTION public.wms_outbound_batch_catalog_qc_v2(p_type text, p_channel text, p_warehouse text, p_search text, p_qc text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE w uuid; result jsonb; n int;
BEGIN
 w:=public.wms_outbound_batch_warehouse_v1(p_type,p_channel,p_warehouse);
 IF p_qc IS NULL OR p_qc NOT IN ('NORMAL','DEFECT') THEN RAISE EXCEPTION 'Pilih kondisi fisik Normal atau Defect'; END IF;
 IF length(trim(coalesce(p_search,'')))<2 THEN RAISE EXCEPTION 'Cari minimal dua karakter'; END IF;
 IF (SELECT count(DISTINCT variant_id) FROM public.wms_product_search_v1(p_search) WHERE relevance=0)>1 THEN RAISE EXCEPTION 'Barcode atau SKU ambigu. Cari SKU lengkap.'; END IF;
 WITH v AS (
 SELECT pv.id AS variant_id,pv.sku,p.product_code,p.name AS product_name,pv.color,pv.size,pv.barcode,l.id AS location_id,l.code AS rack,i.qty_on_hand AS available,c.warehouse_key,upper(a.area_type::text) AS qc
 FROM public.inventory i JOIN public.product_variants pv ON pv.id=i.variant_id JOIN public.products p ON p.id=pv.product_id JOIN public.wms_product_search_v1(p_search) sr ON sr.variant_id=pv.id
 JOIN public.locations l ON l.id=i.location_id AND l.is_active
 JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND upper(a.area_type::text)=p_qc
 JOIN public.wms_warehouse_config c ON c.warehouse_id=a.warehouse_id
 WHERE a.warehouse_id=w AND NOT EXISTS(SELECT 1 FROM public.ce_rack er WHERE er.rack=l.id OR er.stage=l.id) AND i.qty_on_hand>0 AND pv.is_active AND p.is_active
 AND (p_type<>'sale' OR NOT coalesce(pv.is_non_sale,false))

 ORDER BY sr.relevance,pv.sku,l.code
 LIMIT 200)
 SELECT count(*)::int,coalesce(jsonb_agg(to_jsonb(v)),'[]'::jsonb) INTO n,result FROM v;
 RETURN result;
END $function$;
CREATE FUNCTION public.wms_outbound_batch_validate_qc_v2(p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE r record; w uuid; s record; n int; q bigint;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 IF p_rows IS NULL OR jsonb_typeof(p_rows)<>'array' THEN RAISE EXCEPTION 'Format batch tidak valid'; END IF;
 n:=jsonb_array_length(p_rows);
 IF pg_column_size(p_rows)>1048576 OR n NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Batch harus 1-500 baris'; END IF;
 IF (SELECT count(*) FROM (SELECT DISTINCT transaction_type,channel,warehouse_key FROM jsonb_to_recordset(p_rows) x(transaction_type text,channel text,warehouse_key text)) scopes)<>1 THEN RAISE EXCEPTION 'Satu batch hanya untuk satu jenis/channel/gudang'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) x WHERE jsonb_typeof(x)<>'object' OR NOT (x ? 'variant_id' AND x ? 'location_id' AND x ? 'qty' AND x ? 'transaction_type' AND x ? 'channel' AND x ? 'warehouse_key' AND x ? 'notes' AND x ? 'qc') OR (x - ARRAY['variant_id','location_id','qty','transaction_type','channel','warehouse_key','order_ref','notes','transaction_date','qc']::text[])<>'{}'::jsonb OR jsonb_typeof(x->'qty') IS DISTINCT FROM 'number') THEN RAISE EXCEPTION 'Tipe data baris tidak valid'; END IF;
 FOR r IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(variant_id uuid,location_id uuid,qty numeric,transaction_type text,channel text,warehouse_key text,order_ref text,notes text,transaction_date text,qc text) LOOP
   IF r.variant_id IS NULL OR r.location_id IS NULL OR r.qty IS NULL OR r.qty<>trunc(r.qty) OR r.qty NOT BETWEEN 1 AND 100000 OR coalesce(r.order_ref<>trim(r.order_ref),false) OR length(coalesce(r.order_ref,''))>120 OR length(coalesce(r.notes,''))>500 THEN RAISE EXCEPTION 'Qty, referensi atau catatan tidak valid'; END IF;
   IF r.transaction_date IS NOT NULL AND r.transaction_date<>to_char((now() at time zone 'Asia/Jakarta')::date,'YYYY-MM-DD') THEN RAISE EXCEPTION 'Tanggal transaksi harus hari ini setelah cutover'; END IF;
   IF r.warehouse_key IS NULL OR r.warehouse_key NOT IN ('UTAMA','STORE') THEN RAISE EXCEPTION 'Gudang batch wajib dipilih'; END IF;
   w:=public.wms_outbound_batch_warehouse_v1(r.transaction_type,r.channel,r.warehouse_key);
   PERFORM public.wms_outbound_assert_qc_v2(w,r.location_id,r.qc,r.transaction_type,r.channel);
   SELECT pv.sku,pv.is_non_sale INTO STRICT s FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id AND p.is_active JOIN public.locations l ON l.id=r.location_id JOIN public.stock_areas a ON a.id=l.area_id AND a.warehouse_id=w WHERE pv.id=r.variant_id AND pv.is_active;
   IF r.transaction_type='sale' AND coalesce(s.is_non_sale,false) THEN RAISE EXCEPTION 'SKU non-sale tidak boleh dijual: %',s.sku; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_rows) x(variant_id uuid,location_id uuid,channel text,transaction_type text,order_ref text) GROUP BY variant_id,location_id,lower(coalesce(channel,'')),transaction_type,nullif(lower(trim(order_ref)),'') HAVING count(*)>1) THEN RAISE EXCEPTION 'Baris SKU/rak/order duplikat; gabungkan qty'; END IF;
 IF EXISTS(SELECT 1 FROM (SELECT variant_id,location_id,sum(qty) qty FROM jsonb_to_recordset(p_rows) x(variant_id uuid,location_id uuid,qty numeric) GROUP BY 1,2) d LEFT JOIN public.inventory i ON i.variant_id=d.variant_id AND i.location_id=d.location_id WHERE i.id IS NULL OR i.qty_on_hand<d.qty) THEN RAISE EXCEPTION 'Total kebutuhan salah satu SKU/rak melebihi stok aktual'; END IF;
 -- Reject repeated order across earlier outbound transactions; batch may include multiple lines per order.
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_rows) x(order_ref text,channel text,transaction_type text) JOIN public.stock_movements m ON lower(trim(m.reference_no))=lower(x.order_ref) AND regexp_replace(lower(coalesce(m.sales_channel,'')),'[^a-z0-9]','','g')=regexp_replace(lower(coalesce(x.channel,'')),'[^a-z0-9]','','g') AND m.movement_type::text='outbound' WHERE trim(coalesce(x.order_ref,''))<>'' ) THEN RAISE EXCEPTION 'Nomor order/referensi sudah pernah diposting; cek histori'; END IF;
 SELECT sum(qty)::bigint INTO q FROM jsonb_to_recordset(p_rows) x(qty numeric);
 RETURN jsonb_build_object('lines',n,'qty',q,'phase',(SELECT phase FROM public.wms_runtime_state WHERE id=1),'validated',true);
END $function$;
CREATE FUNCTION public.wms_outbound_batch_post_qc_v2(p_request_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE old_batch record; r record; result record; v record; move_id uuid; before_qty integer; has_sales boolean; receipt jsonb:='[]'::jsonb; summary jsonb; w uuid; actor_id uuid:=auth.uid(); v_batch_reference text; v_transaction_date date; v_sequence bigint; v_channel text; v_warehouse_key text;
BEGIN
 PERFORM public.wms_sc_lock();
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 IF actor_id IS NULL OR p_request_id IS NULL THEN RAISE EXCEPTION 'Request ID wajib'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('wms-outbound-batch:'||p_request_id::text,0));
 SELECT * INTO old_batch FROM public.wms_outbound_batch_v1 WHERE request_id=p_request_id;
 IF FOUND THEN
   IF old_batch.actor IS DISTINCT FROM actor_id OR old_batch.payload IS DISTINCT FROM p_rows THEN RAISE EXCEPTION 'Request ID telah dipakai dengan payload berbeda'; END IF;
   FOR r IN SELECT DISTINCT transaction_type,channel,warehouse_key FROM jsonb_to_recordset(p_rows) x(transaction_type text,channel text,warehouse_key text) LOOP
      PERFORM public.wms_outbound_batch_warehouse_v1(r.transaction_type,r.channel,r.warehouse_key);
   END LOOP;
   RETURN old_batch.receipt;
 END IF;
 PERFORM public.wms_require_live();
 -- Serialize with other inventory writers before duplicate/reference check. No phase mutation.
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 summary:=public.wms_outbound_batch_validate_qc_v2(p_rows);
 -- Lock rack and QC area metadata against concurrent changes.
 PERFORM l.id FROM public.locations l JOIN (SELECT DISTINCT location_id FROM jsonb_to_recordset(p_rows) x(location_id uuid)) d ON d.location_id=l.id ORDER BY l.id FOR SHARE OF l;
 PERFORM a.id FROM public.stock_areas a WHERE a.id IN (SELECT l.area_id FROM public.locations l JOIN (SELECT DISTINCT location_id FROM jsonb_to_recordset(p_rows) x(location_id uuid)) d ON d.location_id=l.id) ORDER BY a.id FOR SHARE OF a;
 -- Lock all involved positions in deterministic order; recheck after concurrent writes.
 PERFORM i.id FROM public.inventory i JOIN (SELECT DISTINCT variant_id,location_id FROM jsonb_to_recordset(p_rows) x(variant_id uuid,location_id uuid)) d USING(variant_id,location_id) ORDER BY i.id FOR UPDATE OF i;
 PERFORM pv.id FROM public.product_variants pv JOIN (SELECT DISTINCT variant_id FROM jsonb_to_recordset(p_rows) x(variant_id uuid)) d ON d.variant_id=pv.id ORDER BY pv.id FOR SHARE OF pv;
 LOCK TABLE public.stock_movements IN SHARE ROW EXCLUSIVE MODE;
 summary:=public.wms_outbound_batch_validate_qc_v2(p_rows);
 SELECT (now() at time zone 'Asia/Jakarta')::date INTO v_transaction_date;
 SELECT channel,warehouse_key INTO v_channel,v_warehouse_key
 FROM jsonb_to_recordset(p_rows) x(transaction_type text,channel text,warehouse_key text) LIMIT 1;
 IF v_channel IS NULL OR trim(v_channel)='' THEN v_channel:='NON-SALE'; END IF;
 v_channel:=upper(regexp_replace(trim(v_channel),'[^A-Za-z0-9]+','-','g'));
 INSERT INTO public.wms_outbound_batch_sequence_v1(transaction_date,channel,last_number)
 VALUES(v_transaction_date,v_channel,1)
 ON CONFLICT (transaction_date,channel)
 DO UPDATE SET last_number=public.wms_outbound_batch_sequence_v1.last_number+1
 RETURNING last_number INTO v_sequence;
 v_batch_reference:='OUT-'||to_char(v_transaction_date,'YYYYMMDD')||'-'||v_channel||'-'||lpad(v_sequence::text,greatest(3,length(v_sequence::text)),'0');
 INSERT INTO public.wms_outbound_batch_v1(request_id,actor,payload,batch_reference,transaction_date) VALUES(p_request_id,actor_id,p_rows,v_batch_reference,v_transaction_date);
 FOR r IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(variant_id uuid,location_id uuid,qty integer,transaction_type text,channel text,warehouse_key text,order_ref text,notes text,transaction_date text,qc text) ORDER BY variant_id,location_id,order_ref LOOP
   w:=public.wms_outbound_batch_warehouse_v1(r.transaction_type,r.channel,r.warehouse_key);
   PERFORM public.wms_outbound_assert_qc_v2(w,r.location_id,r.qc,r.transaction_type,r.channel);
   SELECT pv.sku INTO STRICT v FROM public.product_variants pv WHERE pv.id=r.variant_id FOR SHARE;
   SELECT qty_on_hand INTO STRICT before_qty FROM public.inventory WHERE variant_id=r.variant_id AND location_id=r.location_id;
   -- Explicit named parameters preserve verified legacy argument order.
   IF r.qc='NORMAL' THEN
     SELECT * INTO STRICT result FROM public.wms_sc_outbound_core(p_variant_id=>r.variant_id,p_from_location_id=>r.location_id,p_quantity=>r.qty,p_reference_no=>coalesce(nullif(trim(r.order_ref),''),v_batch_reference),p_transaction_type=>r.transaction_type,p_sales_channel=>r.channel,p_discount_amount=>0,p_notes=>left(concat('BATCH ',v_batch_reference,' | ',coalesce(r.notes,'')),600));
   ELSE
     SELECT * INTO STRICT result FROM public.wms_outbound_defect_core_v2(w,r.variant_id,r.location_id,r.qty,coalesce(nullif(trim(r.order_ref),''),v_batch_reference),r.transaction_type,r.channel,left(concat('BATCH ',v_batch_reference,' | QC DEFECT | ',coalesce(r.notes,'')),600));
   END IF;
   IF result.source_qty_after IS DISTINCT FROM before_qty-r.qty OR (SELECT qty_on_hand FROM public.inventory WHERE variant_id=r.variant_id AND location_id=r.location_id) IS DISTINCT FROM before_qty-r.qty THEN RAISE EXCEPTION 'Rekonsiliasi stok gagal'; END IF;
   SELECT m.id INTO STRICT move_id FROM public.stock_movements m WHERE m.movement_no=result.new_movement_no AND m.variant_id=r.variant_id AND m.from_location_id=r.location_id AND m.quantity=r.qty AND m.created_by=actor_id AND m.movement_type::text='outbound' AND m.reference_no=coalesce(nullif(trim(r.order_ref),''),v_batch_reference) AND m.transaction_type=r.transaction_type AND m.sales_channel IS NOT DISTINCT FROM r.channel;
   -- Stock-only: if an existing trigger/writer created financial data, abort the entire batch.
   IF to_regclass('public.sales_transactions') IS NOT NULL THEN
     EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.sales_transactions WHERE stock_movement_id=$1)' INTO has_sales USING move_id;
     IF has_sales THEN RAISE EXCEPTION 'Unexpected financial record; stock-only batch cancelled'; END IF;
   END IF;
   receipt:=receipt||jsonb_build_array(jsonb_build_object('movement_no',result.new_movement_no,'order_ref',coalesce(nullif(trim(r.order_ref),''),v_batch_reference),'sku',v.sku,'qc',r.qc,'warehouse_key',r.warehouse_key,'location_id',r.location_id,'qty',r.qty,'stock_before',before_qty,'stock_after',result.source_qty_after));
 END LOOP;
 IF jsonb_array_length(receipt)<>(summary->>'lines')::int THEN RAISE EXCEPTION 'Jumlah movement tidak cocok'; END IF;
 summary:=summary||jsonb_build_object('request_id',p_request_id,'batch_reference',v_batch_reference,'transaction_date',v_transaction_date,'status','POSTED','receipt',receipt);
 UPDATE public.wms_outbound_batch_v1 SET receipt=summary WHERE request_id=p_request_id;
 RETURN summary;
END $function$;
REVOKE ALL ON FUNCTION public.wms_outbound_assert_qc_v2(uuid,uuid,text,text,text),public.wms_outbound_defect_core_v2(uuid,uuid,uuid,integer,text,text,text,text),public.wms_outbound_batch_catalog_qc_v2(text,text,text,text,text),public.wms_outbound_batch_validate_qc_v2(jsonb),public.wms_outbound_batch_post_qc_v2(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_outbound_batch_catalog_qc_v2(text,text,text,text,text),public.wms_outbound_batch_validate_qc_v2(jsonb),public.wms_outbound_batch_post_qc_v2(uuid,jsonb) TO authenticated;
COMMIT;
