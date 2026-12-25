BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
CREATE OR REPLACE FUNCTION public.wms_event_supplement_display_v1(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE a uuid:=auth.uid();eid uuid;w uuid;main_wh uuid;v uuid;q text;req uuid;pos uuid;src uuid;kind text;reason text;
 e public.pos_event_p0%ROWTYPE;pv public.product_variants%ROWTYPE;old public.ce_supplement_display_v1%ROWTYPE;
 price bigint;qty int;se int;sf int;batch jsonb;posted jsonb;ans jsonb;rr public.ce_rack%ROWTYPE;
 sources jsonb;places jsonb;ids uuid[];code text;found_ok boolean; approved_line jsonb;prev_pos uuid;display_now int;source_now int;step jsonb;move_req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR op IS NULL OR op NOT IN ('resolve','inspect','post','status','cancel')
 OR NOT EXISTS(SELECT FROM public.profiles f WHERE f.id=a AND f.is_active AND f.role::text='owner') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hanya Owner dapat memakai Tambah SKU & Display';END IF;
 PERFORM public.wms_require_live();
 eid:=(p->>'id')::uuid;
 SELECT warehouse_id INTO STRICT w FROM public.wms_warehouse_config WHERE warehouse_key='STORE';
 SELECT warehouse_id INTO STRICT main_wh FROM public.wms_warehouse_config WHERE warehouse_key='UTAMA';
 IF w IS DISTINCT FROM (p->>'store')::uuid OR public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION 'Akses STORE ditolak';END IF;
 SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w;
 IF op IN ('post','status','cancel') THEN
  req:=(p->>'request')::uuid;
  IF req IS NULL THEN RAISE EXCEPTION 'Nomor permintaan wajib';END IF;
  IF op IN ('post','cancel') THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
   PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-supplement-display:'||req,0));
  SELECT * INTO old FROM public.ce_supplement_display_v1 WHERE request=req;
  IF FOUND THEN
   IF old.actor<>a OR old.event<>eid OR (op='post' AND old.payload<>p) THEN RAISE EXCEPTION 'Nomor permintaan berbeda';END IF;
   RETURN old.result;
  END IF;
  IF op='status' THEN RETURN '{"status":"not_found"}';END IF;
  IF op='cancel' THEN
   ans:=jsonb_build_object('status','cancelled','request',req);
   INSERT INTO public.ce_supplement_display_v1(request,event,actor,payload,result) VALUES(req,eid,a,p,ans);
   RETURN ans;
  END IF;
  SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w FOR UPDATE;
 END IF;
 IF e.state<>'approved' OR e.ends<=clock_timestamp() OR NOT EXISTS(SELECT FROM public.ce_r3_mode m WHERE m.event=eid AND m.phase IN ('prepared','active')) THEN RAISE EXCEPTION 'Event tidak menerima SKU susulan';END IF;
 IF op='resolve' THEN
  code:=btrim(public.wms_barcode_alias_resolve_v1(p->>'code'));
  IF length(code) NOT BETWEEN 1 AND 80 THEN RETURN '{"status":"unknown"}';END IF;
  SELECT array_agg(x.id) INTO ids FROM (SELECT x.id FROM public.product_variants x WHERE public.wms_sku_code_eq_v1(x.sku,code) OR public.wms_sku_code_eq_v1(x.barcode,code) LIMIT 2) x;
  IF coalesce(cardinality(ids),0)<>1 THEN RETURN jsonb_build_object('status',CASE WHEN cardinality(ids)>1 THEN 'ambiguous' ELSE 'unknown' END);END IF;
  RETURN jsonb_build_object('status','match','variant',ids[1]);
 END IF;
 v:=(p->>'variant')::uuid;q:=p->>'qc';
 IF v IS NULL OR q IS NULL OR q NOT IN ('NORMAL','DEFECT') THEN RAISE EXCEPTION 'Pilih SKU dan kondisi';END IF;
 SELECT x.* INTO STRICT pv FROM public.product_variants x JOIN public.products b ON b.id=x.product_id WHERE x.id=v AND x.is_active AND b.is_active AND NOT coalesce(x.is_non_sale,false);
 SELECT j INTO approved_line FROM jsonb_array_elements(e.lines) j WHERE j->>'id'=v::text AND j->>'qc'=q;
 IF approved_line IS NOT NULL AND q<>'NORMAL' THEN RAISE EXCEPTION 'SKU dan kondisi sudah terdaftar. Gunakan Refill / Koreksi Cepat';END IF;
 SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc=q;
 IF rr.reserve IS NULL THEN RAISE EXCEPTION 'Rak Event belum siap';END IF;
 SELECT location INTO prev_pos FROM public.ce_display_position_v1 WHERE event=eid AND variant=v AND qc=q;
 SELECT coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v AND location_id=rr.rack),0) INTO display_now;
 IF op='inspect' THEN
  SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.qty DESC,s.code),'[]') INTO sources FROM (
   SELECT l.id,l.code::text code,i.qty_on_hand qty,'main'::text kind FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas z ON z.id=l.area_id WHERE i.variant_id=v AND i.qty_on_hand>0 AND z.warehouse_id=main_wh AND public.wms_can_operate(main_wh) AND z.is_active AND l.is_active AND upper(z.area_type::text)=q AND approved_line IS NULL
   UNION ALL SELECT l.id,'Cadangan Lt. 3',i.qty_on_hand,'reserve' FROM public.inventory i JOIN public.locations l ON l.id=i.location_id WHERE i.variant_id=v AND i.location_id=rr.reserve AND i.qty_on_hand>0 AND approved_line IS NULL
   UNION ALL SELECT l.id,'Store Lt.2 · Rak '||l.code,i.qty_on_hand,'store' FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas z ON z.id=l.area_id
    WHERE q='NORMAL' AND i.variant_id=v AND i.qty_on_hand>0 AND z.warehouse_id=w AND z.is_active AND l.is_active AND upper(z.area_type::text)='NORMAL' AND upper(z.code)='NORMAL'
    AND upper(btrim(l.code::text))~'^(S2-R[0-9]{2}-[A-Z]|[0-9]{1,2}[A-Z])$'
    AND l.area_id=(SELECT area_id FROM public.locations WHERE id=rr.rack)
    AND NOT EXISTS(SELECT FROM public.ce_rack c WHERE l.id IN(c.rack,c.reserve,c.stage))
  ) s;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'code',l.code) ORDER BY l.code),'[]') INTO places FROM public.locations l JOIN public.stock_areas z ON z.id=l.area_id WHERE z.warehouse_id=w AND z.is_active AND l.is_active AND upper(z.area_type::text)='NORMAL' AND upper(z.code)='NORMAL' AND upper(btrim(l.code::text))~'^D1-(T(0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])$';
  found_ok:=NOT EXISTS(SELECT FROM public.inventory i WHERE i.variant_id=v AND i.qty_on_hand<>0)
    AND NOT EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines tl JOIN public.wms_interwarehouse_transfers td ON td.id=tl.transfer_id WHERE tl.variant_id=v AND td.status='IN_TRANSIT' AND tl.qty>tl.partial_received_qty);
  RETURN jsonb_build_object('sku',pv.sku,'master',pv.selling_price,'sources',sources,'places',places,'found',found_ok AND approved_line IS NULL,'approvedPrice',approved_line->'price','displayQty',display_now,'position',prev_pos);
 END IF;
 IF p-ARRAY['id','store','request','variant','qc','master','price','qty','position','sourceKind','source','sourceExpected','sourcePhysical','reason','confirmed','allChecked','expectedDisplay']<>'{}'::jsonb OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
 OR coalesce(p->>'qty','')!~'^[1-9][0-9]{0,8}$' OR coalesce(p->>'price','')!~'^[1-9][0-9]{0,9}$' OR coalesce(p->>'sourceExpected','')!~'^[0-9]{1,9}$' OR coalesce(p->>'sourcePhysical','')!~'^[0-9]{1,9}$'
 OR (p->>'master')::numeric IS DISTINCT FROM pv.selling_price THEN RAISE EXCEPTION 'Periksa harga, jumlah dan konfirmasi fisik';END IF;
 qty:=(p->>'qty')::int;price:=(p->>'price')::bigint;pos:=(p->>'position')::uuid;kind:=p->>'sourceKind';src:=(p->>'source')::uuid;se:=(p->>'sourceExpected')::int;sf:=(p->>'sourcePhysical')::int;reason:=btrim(p->>'reason');
 IF pos IS NULL OR kind IS NULL OR kind NOT IN ('main','reserve','found','store') OR length(coalesce(reason,'')) NOT BETWEEN 5 AND 500 OR (approved_line IS NULL AND price>=pv.selling_price) OR (kind<>'found' AND (src IS NULL OR se-sf<>qty)) OR (kind='found' AND (se<>0 OR sf<>0 OR p->'allChecked' IS DISTINCT FROM 'true'::jsonb)) THEN RAISE EXCEPTION 'Periksa qty, sumber, harga dan alasan';END IF;
 IF approved_line IS NOT NULL AND (kind<>'store' OR q<>'NORMAL' OR approved_line->>'eligible' IS DISTINCT FROM 'true' OR (approved_line->>'price')::numeric IS DISTINCT FROM price) THEN RAISE EXCEPTION 'Gunakan harga Event yang disetujui dan sumber Store Lt.2';END IF;
 IF kind='store' THEN
  IF q<>'NORMAL' OR coalesce(p->>'expectedDisplay','')!~'^[0-9]{1,9}$' OR (p->>'expectedDisplay')::int<>display_now OR (prev_pos IS NOT NULL AND prev_pos<>pos) OR (prev_pos IS NULL AND display_now>0) THEN RAISE EXCEPTION 'Saldo atau tiang Event berubah. Muat ulang';END IF;
  IF NOT EXISTS(SELECT FROM public.locations l JOIN public.stock_areas z ON z.id=l.area_id JOIN public.locations d ON d.id=rr.rack AND d.area_id=l.area_id WHERE l.id=src AND z.warehouse_id=w AND z.is_active AND l.is_active AND upper(z.area_type::text)='NORMAL' AND upper(z.code)='NORMAL' AND upper(btrim(l.code::text))~'^(S2-R[0-9]{2}-[A-Z]|[0-9]{1,2}[A-Z])$' AND NOT EXISTS(SELECT FROM public.ce_rack c WHERE l.id IN(c.rack,c.reserve,c.stage))) THEN RAISE EXCEPTION 'Sumber bukan rak Normal Reguler Store Lt.2';END IF;
  IF NOT EXISTS(SELECT FROM public.locations l JOIN public.stock_areas z ON z.id=l.area_id WHERE l.id=pos AND z.warehouse_id=w AND z.is_active AND l.is_active AND upper(z.area_type::text)='NORMAL' AND upper(z.code)='NORMAL' AND upper(btrim(l.code::text))~'^D1-(T(0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])$') THEN RAISE EXCEPTION 'Tiang tujuan tidak valid';END IF;
  -- Inventory locks match the Reguler prepare/checkout and rack transfer contracts. NOWAIT on payment journal prevents racing an unpublished payment; never wait behind a live tender.
  PERFORM 1 FROM public.inventory WHERE variant_id=v AND location_id IN(src,rr.rack) ORDER BY location_id FOR UPDATE NOWAIT;
  LOCK TABLE public.pos_payment_attempts_v1 IN SHARE MODE NOWAIT;
  SELECT qty_on_hand INTO source_now FROM public.inventory WHERE variant_id=v AND location_id=src;
  IF source_now IS DISTINCT FROM se OR se<qty OR coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v AND location_id=rr.rack),0)<>display_now THEN RAISE EXCEPTION 'Saldo aktual berubah. Cek ulang stok fisik';END IF;
  IF EXISTS(SELECT FROM public.pos_payment_attempts_v1 t CROSS JOIN LATERAL jsonb_array_elements(t.draft->'lines') j WHERE t.warehouse_id=w AND (t.state='paid_pending' OR (t.state='prepared' AND t.valid_until>clock_timestamp())) AND j->>'variant'=v::text)
   OR EXISTS(SELECT FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_array_elements(t.draft->'lines') j WHERE t.event=eid AND t.state IN('prepared','paid_pending') AND j->>'variant'=v::text AND j->>'qc'=q) THEN RAISE EXCEPTION 'SKU sedang dalam pembayaran. Selesaikan transaksi dahulu';END IF;
  IF public.ce_correction_held_v1(eid,v,q,'sell')>0 OR EXISTS(SELECT FROM public.ce_quick_display_correction_v1 c WHERE c.event=eid AND c.variant=v AND c.qc=q AND c.status='pending') THEN RAISE EXCEPTION 'SKU memiliki koreksi tertunda';END IF;
 END IF;
 -- Existing approvals enforce price, eligibility, pending batch, duplicate and Owner-only self approval.
 IF approved_line IS NULL THEN
 batch:=public.wms_clearance_supplement_v1('submit',jsonb_build_object('id',eid,'store',w,'lines',jsonb_build_array(jsonb_build_object('id',v,'sku',pv.sku,'master',pv.selling_price,'qc',q,'price',price,'eligible',true))));
 IF batch->>'state'<>'submitted' OR batch->>'id' IS NULL THEN RAISE EXCEPTION 'Pengajuan harga gagal';END IF;
 batch:=public.wms_clearance_supplement_v1('approve',jsonb_build_object('id',eid,'store',w,'batch',batch->>'id'));
 IF batch->>'state'<>'approved' OR (batch->>'count')::int IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Persetujuan harga gagal';END IF;
 END IF;
 IF kind='store' THEN
  IF NOT EXISTS(SELECT FROM public.ce_r3_label WHERE event=eid AND variant=v AND qc=q) THEN RAISE EXCEPTION 'Label Event belum terdaftar';END IF;
  IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Izin mutasi tidak bersih';END IF;
  move_req:=md5(req::text||':store-lt2-display')::uuid;
  INSERT INTO public.ce_permit VALUES(txid_current(),rr.rack,v,qty);
  step:=public.wms_post_rack_transfer_v63(move_req,w,jsonb_build_array(jsonb_build_object('variant_id',v,'from_location_id',src,'to_location_id',rr.rack,'qty',qty,'confirmed',true)),NULL,left('Alokasi Normal Store Lt.2 ke Display Event · '||reason,500));
  IF step->>'status' IS DISTINCT FROM 'POSTED' OR jsonb_array_length(step->'movements') IS DISTINCT FROM 1 OR EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) OR coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v AND location_id=src),0)<>sf OR coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v AND location_id=rr.rack),0)<>display_now+qty THEN RAISE EXCEPTION 'Saldo akhir mutasi tidak cocok';END IF;
  INSERT INTO public.ce_display_position_v1(event,variant,qc,location,changed_by) VALUES(eid,v,q,pos,a) ON CONFLICT(event,variant,qc) DO NOTHING;
  IF NOT EXISTS(SELECT FROM public.ce_display_position_v1 WHERE event=eid AND variant=v AND qc=q AND location=pos) THEN RAISE EXCEPTION 'Tiang berubah';END IF;
  posted:=jsonb_build_object('status','posted','qty',qty,'display',display_now+qty,'transferNo',step->>'reference_no','source',sf,'sourceKind','store');
 ELSE
 -- Quick correction does all real official stock movements, recount checks, hold/transfer guards and audit.
 posted:=public.wms_event_quick_correction_v1('submit',jsonb_build_object('event',eid,'id',req,'variant',v,'qc',q,'position',pos,'expected',0,'physical',qty,'sourceKind',kind,'source',src,'sourceExpected',se,'sourcePhysical',sf,'reason',reason,'confirmed',true,'allChecked',p->'allChecked','direct',true));
 IF posted->>'status' IS DISTINCT FROM 'posted' OR (posted->>'qty')::int IS DISTINCT FROM qty OR (posted->>'display')::int IS DISTINCT FROM qty THEN RAISE EXCEPTION 'Display gagal; seluruh proses dibatalkan';END IF;
 END IF;
 ans:=jsonb_build_object('status','posted','request',req,'sku',pv.sku,'qc',q,'price',price,'qty',qty,'position',pos,'correction',posted,'batch',batch->>'id');
 INSERT INTO public.ce_supplement_display_v1(request,event,actor,payload,result) VALUES(req,eid,a,p,ans);
 RETURN ans;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_supplement_display_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_supplement_display_v1(text,jsonb) TO authenticated;
COMMIT;
