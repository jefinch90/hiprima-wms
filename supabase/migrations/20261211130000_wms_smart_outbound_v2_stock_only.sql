-- Smart Outbound V4 stock-only: additive migration. REVIEW & UAT before applying to production.
-- No existing data or RPC is changed by installation.
BEGIN;
SET LOCAL lock_timeout='5s';
DO $check$
DECLARE legacy_def text;
BEGIN
 IF to_regprocedure('public.post_outbound_transaction(uuid,uuid,integer,text,text,text,numeric,text)') IS NULL OR
    to_regprocedure('public.wms_assert_outbound_location(uuid,text,text)') IS NULL OR
    to_regprocedure('public.wms_can_operate(uuid)') IS NULL OR
    to_regprocedure('public.wms_sale_warehouse_key(text)') IS NULL OR
    to_regprocedure('public.wms_require_live()') IS NULL OR
    to_regprocedure('public.assert_wms_role(public.app_user_role[])') IS NULL THEN
   RAISE EXCEPTION 'STOP: required existing RPC contract missing';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='public.post_outbound_transaction(uuid,uuid,integer,text,text,text,numeric,text)'::regprocedure AND proargnames[4:8]=ARRAY['p_reference_no','p_transaction_type','p_sales_channel','p_discount_amount','p_notes']::text[]) THEN
   RAISE EXCEPTION 'STOP: existing outbound parameter contract changed';
 END IF;
 SELECT pg_get_functiondef('public.post_outbound_transaction(uuid,uuid,integer,text,text,text,numeric,text)'::regprocedure) INTO legacy_def;
 IF legacy_def ~* 'sales_transactions' THEN RAISE EXCEPTION 'STOP: existing outbound writer has financial persistence; stock-only contract requires review'; END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.stock_movements'::regclass AND tgfoid IN (to_regprocedure('public.wms_guard_movement_access()'),to_regprocedure('public.wms_guard_movement_location()')) AND tgenabled IN ('O','A') AND NOT tgisinternal)<>2 OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.inventory'::regclass AND tgfoid=to_regprocedure('public.wms_guard_inventory_write()') AND tgenabled IN ('O','A') AND NOT tgisinternal) THEN RAISE EXCEPTION 'STOP: stock guards missing'; END IF;
 IF EXISTS(SELECT 1 FROM public.wms_runtime_state WHERE id=1 AND phase<>'PREPARATION') OR NOT EXISTS(SELECT 1 FROM public.wms_runtime_state WHERE id=1) THEN
   RAISE EXCEPTION 'Installation only in PREPARATION';
 END IF;
END $check$;
CREATE TABLE public.wms_outbound_batch_v1 (
 request_id uuid PRIMARY KEY, actor uuid NOT NULL REFERENCES auth.users(id),
 payload jsonb NOT NULL, receipt jsonb NOT NULL DEFAULT '{}'::jsonb,
 batch_reference text UNIQUE,
 transaction_date date,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.wms_outbound_batch_sequence_v1 (
 transaction_date date NOT NULL,
 channel text NOT NULL,
 last_number bigint NOT NULL CHECK (last_number > 0),
 PRIMARY KEY (transaction_date,channel)
);
ALTER TABLE public.wms_outbound_batch_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_outbound_batch_sequence_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_outbound_batch_v1 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.wms_outbound_batch_sequence_v1 FROM PUBLIC, anon, authenticated;
-- Exact canonical channel names, never client supplied warehouse routing.
CREATE FUNCTION public.wms_outbound_batch_warehouse_v1(p_type text,p_channel text,p_warehouse text)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE k text; w uuid;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 IF p_type IS NULL OR p_type NOT IN ('sale','sample','giveaway','internal_use','other') THEN RAISE EXCEPTION 'Jenis transaksi tidak valid'; END IF;
 IF p_type='sale' THEN
   IF p_channel IS NULL OR p_channel NOT IN ('TikTok Shop','Shopee','Tokopedia','Lazada','Website','WhatsApp','Offline Store','Bazaar/Event','Wholesale/Reseller','Other') THEN RAISE EXCEPTION 'Sales channel tidak valid'; END IF;
   k:=public.wms_sale_warehouse_key(p_channel);
   IF k IS NULL OR (p_warehouse IS NOT NULL AND p_warehouse<>k) THEN RAISE EXCEPTION 'Gudang tidak sesuai channel'; END IF;
 ELSE
   IF p_channel IS NOT NULL THEN RAISE EXCEPTION 'Non-sale tidak boleh memiliki channel'; END IF;
   k:=p_warehouse;
 END IF;
 IF k IS NULL OR k NOT IN ('UTAMA','STORE') THEN RAISE EXCEPTION 'Gudang tidak valid'; END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses h ON h.id=c.warehouse_id AND h.is_active WHERE c.warehouse_key=k;
 IF public.wms_can_operate(w) IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses gudang ditolak'; END IF;
 RETURN w;
END $$;
REVOKE ALL ON FUNCTION public.wms_outbound_batch_warehouse_v1(text,text,text) FROM PUBLIC,anon,authenticated;
-- Scoped search; returns no HPP/financial information. JSON avoids PostgREST row cap.
CREATE FUNCTION public.wms_outbound_batch_catalog_v1(p_type text,p_channel text,p_warehouse text,p_search text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE w uuid; result jsonb; n int;
BEGIN
 w:=public.wms_outbound_batch_warehouse_v1(p_type,p_channel,p_warehouse);
 IF length(trim(coalesce(p_search,'')))<2 THEN RAISE EXCEPTION 'Cari minimal dua karakter'; END IF;
 WITH v AS (
 SELECT pv.id AS variant_id,pv.sku,p.product_code,p.name AS product_name,pv.color,pv.size,pv.barcode,l.id AS location_id,l.code AS rack,i.qty_on_hand AS available,c.warehouse_key
 FROM public.inventory i JOIN public.product_variants pv ON pv.id=i.variant_id JOIN public.products p ON p.id=pv.product_id
 JOIN public.locations l ON l.id=i.location_id AND l.is_active
 JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND upper(a.area_type::text)='NORMAL'
 JOIN public.wms_warehouse_config c ON c.warehouse_id=a.warehouse_id
 WHERE a.warehouse_id=w AND i.qty_on_hand>0 AND pv.is_active AND p.is_active
 AND (p_type<>'sale' OR NOT coalesce(pv.is_non_sale,false))
 AND (strpos(lower(pv.sku),lower(trim(p_search)))>0 OR strpos(lower(p.product_code),lower(trim(p_search)))>0 OR strpos(lower(p.name),lower(trim(p_search)))>0 OR strpos(lower(coalesce(pv.color,'')),lower(trim(p_search)))>0 OR strpos(lower(coalesce(pv.size,'')),lower(trim(p_search)))>0 OR pv.barcode=trim(p_search))
 ORDER BY CASE WHEN lower(pv.sku)=lower(trim(p_search)) OR pv.barcode=trim(p_search) THEN 0 ELSE 1 END,pv.sku,l.code
 LIMIT 200)
 SELECT count(*)::int,coalesce(jsonb_agg(to_jsonb(v)),'[]'::jsonb) INTO n,result FROM v;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wms_outbound_batch_catalog_v1(text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_outbound_batch_catalog_v1(text,text,text,text) TO authenticated;
-- Shared read-only validator. Re-run inside post after locks.
CREATE FUNCTION public.wms_outbound_batch_validate_v1(p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r record; w uuid; s record; n int; q bigint;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 IF p_rows IS NULL OR jsonb_typeof(p_rows)<>'array' THEN RAISE EXCEPTION 'Format batch tidak valid'; END IF;
 n:=jsonb_array_length(p_rows);
 IF pg_column_size(p_rows)>1048576 OR n NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Batch harus 1-500 baris'; END IF;
 IF (SELECT count(*) FROM (SELECT DISTINCT transaction_type,channel,warehouse_key FROM jsonb_to_recordset(p_rows) x(transaction_type text,channel text,warehouse_key text)) scopes)<>1 THEN RAISE EXCEPTION 'Satu batch hanya untuk satu jenis/channel/gudang'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) x WHERE jsonb_typeof(x)<>'object' OR NOT (x ? 'variant_id' AND x ? 'location_id' AND x ? 'qty' AND x ? 'transaction_type' AND x ? 'channel' AND x ? 'warehouse_key' AND x ? 'notes') OR (x - ARRAY['variant_id','location_id','qty','transaction_type','channel','warehouse_key','order_ref','notes','transaction_date']::text[])<>'{}'::jsonb OR jsonb_typeof(x->'qty') IS DISTINCT FROM 'number') THEN RAISE EXCEPTION 'Tipe data baris tidak valid'; END IF;
 FOR r IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(variant_id uuid,location_id uuid,qty numeric,transaction_type text,channel text,warehouse_key text,order_ref text,notes text,transaction_date text) LOOP
   IF r.variant_id IS NULL OR r.location_id IS NULL OR r.qty IS NULL OR r.qty<>trunc(r.qty) OR r.qty NOT BETWEEN 1 AND 100000 OR coalesce(r.order_ref<>trim(r.order_ref),false) OR length(coalesce(r.order_ref,''))>120 OR length(coalesce(r.notes,''))>500 THEN RAISE EXCEPTION 'Qty, referensi atau catatan tidak valid'; END IF;
   IF r.transaction_date IS NOT NULL AND r.transaction_date<>to_char((now() at time zone 'Asia/Jakarta')::date,'YYYY-MM-DD') THEN RAISE EXCEPTION 'Tanggal transaksi harus hari ini setelah cutover'; END IF;
   IF r.warehouse_key IS NULL OR r.warehouse_key NOT IN ('UTAMA','STORE') THEN RAISE EXCEPTION 'Gudang batch wajib dipilih'; END IF;
   w:=public.wms_outbound_batch_warehouse_v1(r.transaction_type,r.channel,r.warehouse_key);
   PERFORM public.wms_assert_outbound_location(r.location_id,r.transaction_type,r.channel);
   SELECT pv.sku,pv.is_non_sale INTO STRICT s FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id AND p.is_active JOIN public.locations l ON l.id=r.location_id JOIN public.stock_areas a ON a.id=l.area_id AND a.warehouse_id=w WHERE pv.id=r.variant_id AND pv.is_active;
   IF r.transaction_type='sale' AND coalesce(s.is_non_sale,false) THEN RAISE EXCEPTION 'SKU non-sale tidak boleh dijual: %',s.sku; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_rows) x(variant_id uuid,location_id uuid,channel text,transaction_type text,order_ref text) GROUP BY variant_id,location_id,lower(coalesce(channel,'')),transaction_type,nullif(lower(trim(order_ref)),'') HAVING count(*)>1) THEN RAISE EXCEPTION 'Baris SKU/rak/order duplikat; gabungkan qty'; END IF;
 IF EXISTS(SELECT 1 FROM (SELECT variant_id,location_id,sum(qty) qty FROM jsonb_to_recordset(p_rows) x(variant_id uuid,location_id uuid,qty numeric) GROUP BY 1,2) d LEFT JOIN public.inventory i ON i.variant_id=d.variant_id AND i.location_id=d.location_id WHERE i.id IS NULL OR i.qty_on_hand<d.qty) THEN RAISE EXCEPTION 'Total kebutuhan salah satu SKU/rak melebihi stok aktual'; END IF;
 -- Reject repeated order across earlier outbound transactions; batch may include multiple lines per order.
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_rows) x(order_ref text,channel text,transaction_type text) JOIN public.stock_movements m ON lower(trim(m.reference_no))=lower(x.order_ref) AND regexp_replace(lower(coalesce(m.sales_channel,'')),'[^a-z0-9]','','g')=regexp_replace(lower(coalesce(x.channel,'')),'[^a-z0-9]','','g') AND m.movement_type::text='outbound' WHERE trim(coalesce(x.order_ref,''))<>'' ) THEN RAISE EXCEPTION 'Nomor order/referensi sudah pernah diposting; cek histori'; END IF;
 SELECT sum(qty)::bigint INTO q FROM jsonb_to_recordset(p_rows) x(qty numeric);
 RETURN jsonb_build_object('lines',n,'qty',q,'phase',(SELECT phase FROM public.wms_runtime_state WHERE id=1),'validated',true);
END $$;
REVOKE ALL ON FUNCTION public.wms_outbound_batch_validate_v1(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_outbound_batch_validate_v1(jsonb) TO authenticated;
-- Single database transaction for all lines. Existing stock RPC remains the writer.
CREATE FUNCTION public.wms_outbound_batch_post_v1(p_request_id uuid,p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp SET lock_timeout='5s' AS $$
DECLARE old_batch record; r record; result record; v record; move_id uuid; before_qty integer; has_sales boolean; receipt jsonb:='[]'::jsonb; summary jsonb; w uuid; actor_id uuid:=auth.uid(); v_batch_reference text; v_transaction_date date; v_sequence bigint; v_channel text; v_warehouse_key text;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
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
 summary:=public.wms_outbound_batch_validate_v1(p_rows);
 -- Lock all involved positions in deterministic order; recheck after concurrent writes.
 PERFORM i.id FROM public.inventory i JOIN (SELECT DISTINCT variant_id,location_id FROM jsonb_to_recordset(p_rows) x(variant_id uuid,location_id uuid)) d USING(variant_id,location_id) ORDER BY i.id FOR UPDATE OF i;
 PERFORM pv.id FROM public.product_variants pv JOIN (SELECT DISTINCT variant_id FROM jsonb_to_recordset(p_rows) x(variant_id uuid)) d ON d.variant_id=pv.id ORDER BY pv.id FOR SHARE OF pv;
 LOCK TABLE public.stock_movements IN SHARE ROW EXCLUSIVE MODE;
 summary:=public.wms_outbound_batch_validate_v1(p_rows);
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
 FOR r IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(variant_id uuid,location_id uuid,qty integer,transaction_type text,channel text,warehouse_key text,order_ref text,notes text,transaction_date text) ORDER BY variant_id,location_id,order_ref LOOP
   w:=public.wms_outbound_batch_warehouse_v1(r.transaction_type,r.channel,r.warehouse_key);
   PERFORM public.wms_assert_outbound_location(r.location_id,r.transaction_type,r.channel);
   SELECT pv.sku INTO STRICT v FROM public.product_variants pv WHERE pv.id=r.variant_id FOR SHARE;
   SELECT qty_on_hand INTO STRICT before_qty FROM public.inventory WHERE variant_id=r.variant_id AND location_id=r.location_id;
   -- Explicit named parameters preserve verified legacy argument order.
   SELECT * INTO STRICT result FROM public.post_outbound_transaction(p_variant_id=>r.variant_id,p_from_location_id=>r.location_id,p_quantity=>r.qty,p_reference_no=>coalesce(nullif(trim(r.order_ref),''),v_batch_reference),p_transaction_type=>r.transaction_type,p_sales_channel=>r.channel,p_discount_amount=>0,p_notes=>left(concat('BATCH ',v_batch_reference,' | ',coalesce(r.notes,'')),600));
   IF result.source_qty_after IS DISTINCT FROM before_qty-r.qty OR (SELECT qty_on_hand FROM public.inventory WHERE variant_id=r.variant_id AND location_id=r.location_id) IS DISTINCT FROM before_qty-r.qty THEN RAISE EXCEPTION 'Rekonsiliasi stok gagal'; END IF;
   SELECT m.id INTO STRICT move_id FROM public.stock_movements m WHERE m.movement_no=result.new_movement_no AND m.variant_id=r.variant_id AND m.from_location_id=r.location_id AND m.quantity=r.qty AND m.created_by=actor_id AND m.movement_type::text='outbound' AND m.reference_no=coalesce(nullif(trim(r.order_ref),''),v_batch_reference) AND m.transaction_type=r.transaction_type AND m.sales_channel IS NOT DISTINCT FROM r.channel;
   -- Stock-only: if an existing trigger/writer created financial data, abort the entire batch.
   IF to_regclass('public.sales_transactions') IS NOT NULL THEN
     EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.sales_transactions WHERE stock_movement_id=$1)' INTO has_sales USING move_id;
     IF has_sales THEN RAISE EXCEPTION 'Unexpected financial record; stock-only batch cancelled'; END IF;
   END IF;
   receipt:=receipt||jsonb_build_array(jsonb_build_object('movement_no',result.new_movement_no,'order_ref',coalesce(nullif(trim(r.order_ref),''),v_batch_reference),'sku',v.sku,'warehouse_key',r.warehouse_key,'location_id',r.location_id,'qty',r.qty,'stock_before',before_qty,'stock_after',result.source_qty_after));
 END LOOP;
 IF jsonb_array_length(receipt)<>(summary->>'lines')::int THEN RAISE EXCEPTION 'Jumlah movement tidak cocok'; END IF;
 summary:=summary||jsonb_build_object('request_id',p_request_id,'batch_reference',v_batch_reference,'transaction_date',v_transaction_date,'status','POSTED','receipt',receipt);
 UPDATE public.wms_outbound_batch_v1 SET receipt=summary WHERE request_id=p_request_id;
 RETURN summary;
END $$;
REVOKE ALL ON FUNCTION public.wms_outbound_batch_post_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_outbound_batch_post_v1(uuid,jsonb) TO authenticated;
CREATE FUNCTION public.wms_outbound_batch_daily_v1(p_date date DEFAULT ((now() at time zone 'Asia/Jakarta')::date))
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE b record; scope record; w uuid; actor_name text; batch_count int:=0; batch_qty bigint:=0; total_lines int:=0; batches jsonb:='[]'::jsonb;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 IF p_date IS NULL OR p_date>(now() at time zone 'Asia/Jakarta')::date THEN RAISE EXCEPTION 'Tanggal rekap tidak valid'; END IF;
 FOR b IN SELECT * FROM public.wms_outbound_batch_v1 WHERE transaction_date=p_date AND receipt->>'status'='POSTED' LOOP
   SELECT transaction_type,channel,warehouse_key INTO scope
   FROM jsonb_to_recordset(b.payload) x(transaction_type text,channel text,warehouse_key text) LIMIT 1;
   SELECT c.warehouse_id INTO w FROM public.wms_warehouse_config c WHERE c.warehouse_key=scope.warehouse_key;
   IF w IS NULL OR public.wms_can_operate(w) IS DISTINCT FROM true THEN CONTINUE; END IF;
   batch_count:=batch_count+1;
   batch_qty:=batch_qty+(b.receipt->>'qty')::bigint;
   total_lines:=total_lines+(b.receipt->>'lines')::int;
   SELECT p.full_name INTO actor_name FROM public.profiles p WHERE p.id=b.actor;
   batches:=batches||jsonb_build_array(jsonb_build_object(
     'request_id',b.request_id,'batch_reference',b.batch_reference,
     'transaction_date',b.transaction_date,'posted_at',b.created_at,'actor',b.actor,'actor_name',coalesce(actor_name,'Petugas WMS'),
     'channel',coalesce(scope.channel,'NON-SALE'),'warehouse_key',scope.warehouse_key,
     'qty',(b.receipt->>'qty')::bigint,'lines',(b.receipt->>'lines')::int,
     'receipt',b.receipt->'receipt'));
 END LOOP;
 RETURN jsonb_build_object('date',p_date,'batch_count',batch_count,'batch_qty',batch_qty,'total_lines',total_lines,'batches',batches);
END $$;
REVOKE ALL ON FUNCTION public.wms_outbound_batch_daily_v1(date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_outbound_batch_daily_v1(date) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
