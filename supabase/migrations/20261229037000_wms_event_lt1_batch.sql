BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';

-- Event allocation from REGULER physical display, not an adjustment or a sale.
-- The event ledger remains in its own NORMAL virtual rack.
CREATE TABLE public.ce_lt1_batch_v1(
 request uuid PRIMARY KEY, event uuid NOT NULL REFERENCES public.pos_event_p0(id),
 actor uuid NOT NULL REFERENCES public.profiles(id), payload jsonb NOT NULL,
 result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.ce_lt1_batch_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_lt1_batch_v1 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_event_lt1_batch_v1(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $f$
DECLARE a uuid:=auth.uid(); eid uuid; w uuid; req uuid; e public.pos_event_p0%ROWTYPE;
 rr public.ce_rack%ROWTYPE; old public.ce_lt1_batch_v1%ROWTYPE; r record;
 rows0 jsonb; places jsonb; batch0 jsonb; new_prices jsonb; ans jsonb; moves jsonb;
 refs jsonb:='[]'::jsonb; wave0 int; expected_src int; expected_dst int; prev uuid;
 ap jsonb; ids uuid[]; code text; n int; qsum bigint; price_id text;
BEGIN
 IF op IS NULL OR op NOT IN('list','resolve','post','status','cancel') OR jsonb_typeof(p) IS DISTINCT FROM 'object'
 OR octet_length(p::text)>100000 OR a IS NULL OR NOT EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text='owner')
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hanya Owner dapat memakai Alokasi Batch Lt.1';END IF;
 eid:=(p->>'id')::uuid;
 SELECT warehouse_id INTO STRICT w FROM public.wms_warehouse_config WHERE warehouse_key='STORE';
 IF eid IS NULL OR w IS DISTINCT FROM (p->>'store')::uuid OR public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION 'Akses Store ditolak';END IF;
 IF op IN('post','status','cancel') THEN
  req:=(p->>'request')::uuid;
  IF req IS NULL THEN RAISE EXCEPTION 'Nomor permintaan wajib';END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ce-lt1-batch:'||req,0)) THEN RAISE EXCEPTION 'Permintaan masih diproses, cek status dahulu';END IF;
  SELECT * INTO old FROM public.ce_lt1_batch_v1 WHERE request=req;
  IF FOUND THEN
   IF old.actor<>a OR old.event<>eid OR (op='post' AND old.payload IS DISTINCT FROM p) THEN RAISE EXCEPTION 'Nomor permintaan sudah digunakan';END IF;
   RETURN old.result;
  END IF;
  IF op='status' THEN RETURN '{"status":"not_found"}';END IF;
  IF op='cancel' THEN
   IF NOT EXISTS(SELECT FROM public.pos_event_p0 WHERE id=eid AND wh=w) THEN RAISE EXCEPTION 'Event tidak ditemukan';END IF;
   ans:=jsonb_build_object('status','cancelled','request',req);
   INSERT INTO public.ce_lt1_batch_v1(request,event,actor,payload,result) VALUES(req,eid,a,p,ans);
   RETURN ans;
  END IF;
 END IF;
 PERFORM public.wms_require_live();
 IF op='post' THEN
  -- Fail fast during live checkout instead of waiting on an active cashier.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0)) OR NOT pg_try_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0)) THEN
   RAISE EXCEPTION 'POS Event sedang sibuk. Cek status lalu coba ulang.';
  END IF;
  SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w FOR UPDATE NOWAIT;
 ELSE SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w;
 END IF;
 IF e.state<>'approved' OR e.ends<=clock_timestamp() OR NOT EXISTS(SELECT FROM public.ce_r3_mode WHERE event=eid AND phase IN('prepared','active')) THEN RAISE EXCEPTION 'Event tidak menerima alokasi';END IF;
 SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc='NORMAL';
 IF rr.rack IS NULL OR rr.reserve IS NULL THEN RAISE EXCEPTION 'Rak Normal Event belum siap';END IF;
 IF op='resolve' THEN
  code:=btrim(public.wms_barcode_alias_resolve_v1(p->>'code'));
  IF coalesce(length(code),0) NOT BETWEEN 1 AND 80 THEN RETURN '{"status":"unknown"}';END IF;
  SELECT array_agg(x.id) INTO ids FROM (SELECT v.id FROM public.product_variants v WHERE public.wms_sku_code_eq_v1(v.sku,code) OR public.wms_sku_code_eq_v1(v.barcode,code) LIMIT 2) x;
  RETURN CASE WHEN coalesce(cardinality(ids),0)=1 THEN jsonb_build_object('status','match','variant',ids[1]) ELSE jsonb_build_object('status',CASE WHEN cardinality(ids)>1 THEN 'ambiguous' ELSE 'unknown' END) END;
 END IF;
 IF op='list' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'code',l.code) ORDER BY l.code),'[]') INTO places FROM public.locations l JOIN public.stock_areas z ON z.id=l.area_id
   WHERE z.warehouse_id=w AND z.is_active AND l.is_active AND upper(z.area_type::text)='NORMAL' AND upper(z.code)='NORMAL'
   AND upper(btrim(l.code::text))~'^D1-(T(0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])$'
   AND l.area_id=(SELECT area_id FROM public.locations WHERE id=rr.rack)
   AND NOT EXISTS(SELECT FROM public.ce_rack k WHERE l.id IN(k.rack,k.reserve,k.stage));
  WITH regular_held AS (
   SELECT DISTINCT j->>'variant' AS variant FROM public.pos_payment_attempts_v1 t CROSS JOIN LATERAL jsonb_array_elements(t.draft->'lines') j
    WHERE t.warehouse_id=w AND (t.state='paid_pending' OR (t.state='prepared' AND t.valid_until>clock_timestamp()))
  ),event_held AS (
   SELECT DISTINCT j->>'variant' AS variant FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_array_elements(t.draft->'lines') j
    WHERE t.event=eid AND t.state IN('prepared','paid_pending') AND j->>'qc'='NORMAL'
  ),prices AS (
   SELECT * FROM jsonb_to_recordset(e.lines) AS x(id uuid,qc text,master numeric,price numeric,eligible boolean) WHERE qc='NORMAL'
  ), data0 AS (
   SELECT v.id variant,v.sku,v.barcode,b.name AS product,v.selling_price master,i.location_id source,l.code AS source_code,i.qty_on_hand qty,
    pr.id IS NOT NULL registered,pr.price approved_price,d.location position,coalesce(ei.qty_on_hand,0) display_qty,
    CASE WHEN v.selling_price IS NULL OR v.selling_price<>trunc(v.selling_price) OR v.selling_price NOT BETWEEN 2 AND 1000000000 THEN 'Harga master tidak valid'
      WHEN NOT v.is_active OR NOT b.is_active OR coalesce(v.is_non_sale,false) THEN 'SKU tidak layak jual'
      WHEN pr.id IS NOT NULL AND (pr.eligible IS NOT TRUE OR pr.master IS DISTINCT FROM v.selling_price OR pr.price IS NULL OR pr.price<>trunc(pr.price) OR pr.price NOT BETWEEN 1 AND 1000000000) THEN 'Harga Event perlu diperiksa'
      WHEN rh.variant IS NOT NULL OR eh.variant IS NOT NULL THEN 'Sedang pembayaran'
      WHEN public.ce_correction_held_v1(eid,v.id,'NORMAL','sell')>0 OR EXISTS(SELECT FROM public.ce_quick_display_correction_v1 c WHERE c.event=eid AND c.variant=v.id AND c.qc='NORMAL' AND c.status='pending') THEN 'Koreksi tertunda'
      WHEN d.location IS NULL AND coalesce(ei.qty_on_hand,0)>0 THEN 'Catat posisi Event dahulu'
      WHEN d.location IS NOT NULL AND NOT EXISTS(SELECT FROM jsonb_array_elements(places) j WHERE j->>'id'=d.location::text) THEN 'Tiang Event tidak aktif'
      ELSE NULL END AS blocked
    FROM public.inventory i JOIN public.locations l ON l.id=i.location_id
    JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
    LEFT JOIN prices pr ON pr.id=v.id LEFT JOIN public.ce_display_position_v1 d ON d.event=eid AND d.variant=v.id AND d.qc='NORMAL'
    LEFT JOIN public.inventory ei ON ei.variant_id=v.id AND ei.location_id=rr.rack
    LEFT JOIN regular_held rh ON rh.variant=v.id::text LEFT JOIN event_held eh ON eh.variant=v.id::text
    WHERE i.qty_on_hand>0 AND EXISTS(SELECT FROM jsonb_array_elements(places) j WHERE j->>'id'=l.id::text)
  ) SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.source_code,d.sku,d.variant),'[]') INTO rows0 FROM data0 d;
  RETURN jsonb_build_object('rows',rows0,'places',places,'pending_prices',EXISTS(SELECT FROM public.ce_supplement_v1 WHERE event=eid AND state='submitted'));
 END IF;
 -- POST: all explicitly selected ready rows succeed together or roll back together.
 rows0:=p->'lines';
 IF p-ARRAY['id','store','request','lines','confirmed']<>'{}'::jsonb OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(rows0) IS DISTINCT FROM 'array' OR jsonb_array_length(rows0) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Konfirmasi fisik dan 1–100 baris wajib';END IF;
 n:=jsonb_array_length(rows0);
 IF EXISTS(SELECT FROM jsonb_array_elements(rows0) j WHERE jsonb_typeof(j) IS DISTINCT FROM 'object' OR j-ARRAY['variant','source','position','qty','expected','master','price','display_qty','position_before','registered']<>'{}'::jsonb
  OR NOT (j ?& ARRAY['variant','source','position','qty','expected','master','price','display_qty','position_before','registered'])
  OR jsonb_typeof(j->'registered') IS DISTINCT FROM 'boolean'
  OR coalesce(j->>'qty','')!~'^[1-9][0-9]{0,8}$' OR coalesce(j->>'expected','')!~'^[1-9][0-9]{0,8}$'
  OR coalesce(j->>'display_qty','')!~'^[0-9]{1,9}$' OR coalesce(j->>'price','')!~'^[1-9][0-9]{0,9}$' OR coalesce(j->>'master','')!~'^[1-9][0-9]{0,9}$') THEN RAISE EXCEPTION 'Format baris tidak sah';END IF;
 IF EXISTS(SELECT FROM jsonb_to_recordset(rows0) AS x(variant uuid,source uuid,position uuid,qty int,expected int,master numeric,price numeric,display_qty int,position_before uuid,registered boolean)
  WHERE variant IS NULL OR source IS NULL OR position IS NULL OR qty>expected OR source=rr.rack OR price>1000000000 OR master>1000000000)
 OR EXISTS(SELECT FROM jsonb_to_recordset(rows0) AS x(variant uuid,source uuid) GROUP BY variant,source HAVING count(*)>1)
 OR EXISTS(SELECT FROM jsonb_to_recordset(rows0) AS x(variant uuid,position uuid,price numeric,master numeric,display_qty int,position_before uuid,registered boolean) GROUP BY variant HAVING count(DISTINCT (position,price,master,display_qty,position_before,registered))>1)
 THEN RAISE EXCEPTION 'Periksa duplikat SKU/rak, qty, harga dan satu tiang Event per SKU';END IF;
 -- Stabilize source, catalog and target. Same lock order as official rack transfer.
 PERFORM v.id FROM public.product_variants v JOIN public.products b ON b.id=v.product_id
  WHERE v.id IN(SELECT x.variant FROM jsonb_to_recordset(rows0) AS x(variant uuid)) ORDER BY v.id FOR SHARE OF v,b NOWAIT;
 PERFORM l.id FROM public.locations l JOIN public.stock_areas z ON z.id=l.area_id
  WHERE l.id IN(SELECT x.source FROM jsonb_to_recordset(rows0) AS x(source uuid) UNION SELECT x.position FROM jsonb_to_recordset(rows0) AS x(position uuid) UNION SELECT rr.rack)
  ORDER BY l.id FOR SHARE OF l,z NOWAIT;
 PERFORM i.id FROM public.inventory i JOIN (SELECT DISTINCT x.variant,loc.id FROM jsonb_to_recordset(rows0) AS x(variant uuid,source uuid) CROSS JOIN LATERAL (VALUES(x.source),(rr.rack)) loc(id)) k
  ON i.variant_id=k.variant AND i.location_id=k.id ORDER BY i.variant_id,i.location_id FOR UPDATE OF i NOWAIT;
 -- A Regular prepare can write the payment journal after verifying inventory;
 -- this NOWAIT guard closes the race without waiting behind a tender.
 LOCK TABLE public.pos_payment_attempts_v1 IN SHARE MODE NOWAIT;
 FOR r IN SELECT x.*,v.sku,v.selling_price,v.is_active,v.is_non_sale,b.is_active AS product_active
  FROM jsonb_to_recordset(rows0) AS x(variant uuid,source uuid,position uuid,qty int,expected int,master numeric,price numeric,display_qty int,position_before uuid,registered boolean)
  LEFT JOIN public.product_variants v ON v.id=x.variant LEFT JOIN public.products b ON b.id=v.product_id ORDER BY x.variant,x.source LOOP
  IF r.sku IS NULL OR r.is_active IS NOT TRUE OR r.product_active IS NOT TRUE OR coalesce(r.is_non_sale,false) OR r.master IS DISTINCT FROM r.selling_price THEN RAISE EXCEPTION 'SKU/harga master berubah. Muat ulang: %',coalesce(r.sku,r.variant::text);END IF;
  IF (SELECT count(*) FROM public.locations l JOIN public.stock_areas z ON z.id=l.area_id
    JOIN public.locations dst ON dst.id=rr.rack AND dst.area_id=l.area_id
    WHERE l.id IN(r.source,r.position) AND z.warehouse_id=w AND z.is_active AND l.is_active AND upper(z.area_type::text)='NORMAL' AND upper(z.code)='NORMAL'
    AND upper(btrim(l.code::text))~'^D1-(T(0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])$'
    AND NOT EXISTS(SELECT FROM public.ce_rack k WHERE l.id IN(k.rack,k.reserve,k.stage)))<>(CASE WHEN r.source=r.position THEN 1 ELSE 2 END)
   THEN RAISE EXCEPTION 'Rak Reguler/tiang Event Lt.1 tidak valid: %',r.sku;END IF;
  SELECT qty_on_hand INTO expected_src FROM public.inventory WHERE variant_id=r.variant AND location_id=r.source;
  SELECT coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=r.variant AND location_id=rr.rack),0) INTO expected_dst;
  SELECT location INTO prev FROM public.ce_display_position_v1 WHERE event=eid AND variant=r.variant AND qc='NORMAL';
  IF expected_src IS DISTINCT FROM r.expected OR expected_src<r.qty OR expected_dst<>r.display_qty OR prev IS DISTINCT FROM r.position_before OR (prev IS NOT NULL AND prev<>r.position) OR (prev IS NULL AND expected_dst>0) THEN RAISE EXCEPTION 'Saldo/tiang berubah, cek fisik ulang: %',r.sku;END IF;
  SELECT j INTO ap FROM jsonb_array_elements(e.lines) j WHERE j->>'id'=r.variant::text AND j->>'qc'='NORMAL';
  IF r.registered IS DISTINCT FROM (ap IS NOT NULL) OR (ap IS NOT NULL AND (ap->'eligible' IS DISTINCT FROM 'true'::jsonb OR (ap->>'master')::numeric IS DISTINCT FROM r.master OR (ap->>'price')::numeric IS DISTINCT FROM r.price OR NOT EXISTS(SELECT FROM public.ce_r3_label WHERE event=eid AND variant=r.variant AND qc='NORMAL')))
   OR (ap IS NULL AND r.price>=r.master) THEN RAISE EXCEPTION 'Harga Event berubah atau tidak valid: %',r.sku;END IF;
  IF EXISTS(SELECT FROM public.pos_payment_attempts_v1 t CROSS JOIN LATERAL jsonb_array_elements(t.draft->'lines') j WHERE t.warehouse_id=w AND (t.state='paid_pending' OR (t.state='prepared' AND t.valid_until>clock_timestamp())) AND j->>'variant'=r.variant::text)
    OR EXISTS(SELECT FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_array_elements(t.draft->'lines') j WHERE t.event=eid AND t.state IN('prepared','paid_pending') AND j->>'variant'=r.variant::text AND j->>'qc'='NORMAL') THEN RAISE EXCEPTION 'SKU sedang dalam pembayaran: %',r.sku;END IF;
  IF public.ce_correction_held_v1(eid,r.variant,'NORMAL','sell')>0 OR EXISTS(SELECT FROM public.ce_quick_display_correction_v1 c WHERE c.event=eid AND c.variant=r.variant AND c.qc='NORMAL' AND c.status='pending') THEN RAISE EXCEPTION 'Koreksi tertunda: %',r.sku;END IF;
 END LOOP;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.variant,'sku',v.sku,'master',x.master,'qc','NORMAL','price',x.price,'eligible',true) ORDER BY x.variant),'[]') INTO new_prices
  FROM (SELECT DISTINCT variant,master,price FROM jsonb_to_recordset(rows0) AS x(variant uuid,master bigint,price bigint,registered boolean) WHERE NOT registered) x JOIN public.product_variants v ON v.id=x.variant;
 IF jsonb_array_length(new_prices)>0 THEN
  batch0:=public.wms_clearance_supplement_v1('submit',jsonb_build_object('id',eid,'store',w,'lines',new_prices));
  IF batch0->>'state' IS DISTINCT FROM 'submitted' OR batch0->>'id' IS NULL THEN RAISE EXCEPTION 'Pengajuan harga batch gagal';END IF;
  price_id:=batch0->>'id';
  batch0:=public.wms_clearance_supplement_v1('approve',jsonb_build_object('id',eid,'store',w,'batch',price_id));
  IF batch0->>'state' IS DISTINCT FROM 'approved' OR (batch0->>'count')::int IS DISTINCT FROM jsonb_array_length(new_prices) THEN RAISE EXCEPTION 'Persetujuan harga batch gagal';END IF;
 END IF;
 -- Each wave has one source per variant, matching the protected-rack permit PK.
 -- Multiple sources of one SKU remain one atomic batch with one approved price/position.
 FOR wave0 IN SELECT DISTINCT wave FROM (SELECT row_number() OVER(PARTITION BY variant ORDER BY source)::int wave FROM jsonb_to_recordset(rows0) AS x(variant uuid,source uuid)) x ORDER BY wave LOOP
  IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Izin mutasi tidak bersih';END IF;
  WITH x AS (SELECT *,row_number() OVER(PARTITION BY variant ORDER BY source)::int wave FROM jsonb_to_recordset(rows0) AS k(variant uuid,source uuid,qty int))
  INSERT INTO public.ce_permit SELECT txid_current(),rr.rack,x.variant,x.qty FROM x WHERE x.wave=wave0;
  WITH x AS (SELECT *,row_number() OVER(PARTITION BY variant ORDER BY source)::int wave FROM jsonb_to_recordset(rows0) AS k(variant uuid,source uuid,qty int))
  SELECT jsonb_agg(jsonb_build_object('variant_id',variant,'from_location_id',source,'to_location_id',rr.rack,'qty',qty,'confirmed',true) ORDER BY variant,source) INTO moves FROM x WHERE x.wave=wave0;
  batch0:=public.wms_post_rack_transfer_v63(md5(req::text||':lt1:'||wave0)::uuid,w,moves,NULL,'Alokasi batch Normal Display Reguler Lt.1 ke Event · '||req::text);
  IF batch0->>'status' IS DISTINCT FROM 'POSTED' OR jsonb_array_length(batch0->'movements') IS DISTINCT FROM jsonb_array_length(moves) OR EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Mutasi batch gagal';END IF;
  refs:=refs||jsonb_build_array(batch0->>'reference_no');
 END LOOP;
 FOR r IN SELECT variant,position,sum(qty) qty,max(display_qty) display_qty FROM jsonb_to_recordset(rows0) AS x(variant uuid,position uuid,qty int,display_qty int) GROUP BY variant,position LOOP
  IF NOT EXISTS(SELECT FROM public.ce_r3_label WHERE event=eid AND variant=r.variant AND qc='NORMAL') OR coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=r.variant AND location_id=rr.rack),0)<>r.display_qty+r.qty THEN RAISE EXCEPTION 'Saldo akhir Event tidak cocok';END IF;
  INSERT INTO public.ce_display_position_v1(event,variant,qc,location,changed_by) VALUES(eid,r.variant,'NORMAL',r.position,a) ON CONFLICT(event,variant,qc) DO NOTHING;
  IF NOT EXISTS(SELECT FROM public.ce_display_position_v1 WHERE event=eid AND variant=r.variant AND qc='NORMAL' AND location=r.position) THEN RAISE EXCEPTION 'Tiang Event berubah';END IF;
 END LOOP;
 IF EXISTS(SELECT FROM jsonb_to_recordset(rows0) AS x(variant uuid,source uuid,qty int,expected int) LEFT JOIN public.inventory i ON i.variant_id=x.variant AND i.location_id=x.source WHERE coalesce(i.qty_on_hand,0)<>x.expected-x.qty) THEN RAISE EXCEPTION 'Saldo akhir Reguler tidak cocok';END IF;
 SELECT sum(qty),count(DISTINCT variant) INTO qsum,expected_src FROM jsonb_to_recordset(rows0) AS x(variant uuid,qty int);
 ans:=jsonb_build_object('status','posted','request',req,'rows',n,'skus',expected_src,'qty',qsum,'references',refs,'price_batch',price_id);
 INSERT INTO public.ce_lt1_batch_v1(request,event,actor,payload,result) VALUES(req,eid,a,p,ans);
 RETURN ans;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_lt1_batch_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_lt1_batch_v1(text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
