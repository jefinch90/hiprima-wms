BEGIN;
-- Display positions are a physical placement reference; Event still sells from its existing QC rack.
CREATE TABLE public.ce_display_position_v1(
 event uuid NOT NULL REFERENCES public.pos_event_p0(id),
 variant uuid NOT NULL REFERENCES public.product_variants(id),
 qc text NOT NULL CHECK(qc IN ('NORMAL','DEFECT')),
 location uuid NOT NULL REFERENCES public.locations(id),
 changed_by uuid NOT NULL REFERENCES public.profiles(id),
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(event,variant,qc)
);
CREATE TABLE public.ce_display_request_v1(
 id uuid PRIMARY KEY, event uuid NOT NULL REFERENCES public.pos_event_p0(id),
 actor uuid NOT NULL REFERENCES public.profiles(id), op text NOT NULL CHECK(op IN ('move','position')),
 payload jsonb NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.ce_display_position_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ce_display_request_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_display_position_v1,public.ce_display_request_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_event_display_v1(op text,p jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $f$
DECLARE a uuid:=auth.uid(); who text; w uuid; eid uuid; req uuid; phase text; snap jsonb; positions jsonb; locations_json jsonb; loc uuid; item jsonb; v uuid; q text; prev uuid; display_qty integer; rr public.ce_rack%ROWTYPE; previous public.ce_display_request_v1%ROWTYPE; updates jsonb:='[]'; ans jsonb; n integer;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF a IS NULL OR who IS NULL OR who NOT IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses display Event tidak tersedia'; END IF;
 SELECT warehouse_id INTO STRICT w FROM public.wms_warehouse_config WHERE warehouse_key='STORE';
 IF op='list' THEN
   snap:=public.wms_event_reserve_v1('list','{}'); eid:=(snap->>'event')::uuid;
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'code',l.code::text) ORDER BY l.code::text),'[]')
     INTO locations_json FROM public.locations l JOIN public.stock_areas s ON s.id=l.area_id
     WHERE s.warehouse_id=w AND l.is_active AND s.is_active AND upper(s.area_type::text)='NORMAL' AND upper(s.code)='NORMAL'
     AND upper(btrim(l.code::text))~'^D1-(T(0[1-9]|1[0-8])|DINDING|RAK-HITAM|P0[1-5])$';
   SELECT coalesce(jsonb_agg(jsonb_build_object('variant',d.variant,'qc',d.qc,'location',d.location,'code',l.code::text) ORDER BY l.code::text,d.variant,d.qc),'[]')
     INTO positions FROM public.ce_display_position_v1 d JOIN public.locations l ON l.id=d.location WHERE d.event=eid;
   RETURN snap||jsonb_build_object('displayLocations',locations_json,'displayPositions',positions);
 END IF;
 IF op NOT IN ('move','position') OR who NOT IN ('owner','admin','warehouse_manager','warehouse_staff') OR NOT coalesce(public.wms_can_operate(w),false) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses pengisian display ditolak'; END IF;
 PERFORM public.wms_require_live();
 eid:=(p->>'id')::uuid; req:=(p->>'request')::uuid; loc:=(p->>'position')::uuid;
 IF eid IS NULL OR req IS NULL OR loc IS NULL OR jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Event, tiang dan draf wajib'; END IF;
 n:=jsonb_array_length(p->'lines');
 IF n NOT BETWEEN 1 AND 200 OR (op='position' AND n<>1) THEN RAISE EXCEPTION 'Ukuran draf tidak sesuai'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-display:'||req,0));
 SELECT * INTO previous FROM public.ce_display_request_v1 WHERE id=req;
 IF FOUND THEN
   IF previous.actor<>a OR previous.event<>eid OR previous.op<>op OR previous.payload<>p THEN RAISE EXCEPTION 'Nomor permintaan telah digunakan'; END IF;
   RETURN previous.result;
 END IF;
 -- Never adopt an already-used legacy request as a new physical position.
 IF EXISTS(SELECT FROM public.ce_reserve_request_v1 WHERE id=req) THEN RAISE EXCEPTION 'Nomor permintaan telah digunakan'; END IF;
 SELECT m.phase INTO STRICT phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE m.event=eid AND e.wh=w AND e.state='approved' FOR UPDATE OF m;
 IF phase NOT IN ('prepared','active') THEN RAISE EXCEPTION 'Event tidak menerima refill'; END IF;
 IF NOT EXISTS(SELECT FROM public.locations l JOIN public.stock_areas s ON s.id=l.area_id WHERE l.id=loc AND s.warehouse_id=w AND l.is_active AND s.is_active AND upper(s.area_type::text)='NORMAL' AND upper(s.code)='NORMAL' AND upper(btrim(l.code::text))~'^D1-(T(0[1-9]|1[0-8])|DINDING|RAK-HITAM|P0[1-5])$') THEN RAISE EXCEPTION 'Tiang display tidak aktif atau bukan lokasi Lt. 1'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j GROUP BY j->>'variant',j->>'qc' HAVING count(*)>1) THEN RAISE EXCEPTION 'SKU × QC ganda'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p->'lines') LOOP
   v:=(item->>'variant')::uuid; q:=item->>'qc';
   IF item->'confirmed' IS DISTINCT FROM 'true'::jsonb OR q IS NULL OR q NOT IN ('NORMAL','DEFECT') OR coalesce(item->>'expected_display','')!~'^[0-9]+$' THEN RAISE EXCEPTION 'Periksa fisik, kondisi dan posisi'; END IF;
   SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc=q;
   IF NOT EXISTS(SELECT FROM public.ce_r3_label l JOIN public.product_variants pv ON pv.id=l.variant JOIN public.products b ON b.id=pv.product_id WHERE l.event=eid AND l.variant=v AND l.qc=q AND pv.is_active AND b.is_active AND NOT coalesce(pv.is_non_sale,false)) THEN RAISE EXCEPTION 'SKU/QC belum layak jual'; END IF;
   SELECT d.location INTO prev FROM public.ce_display_position_v1 d WHERE d.event=eid AND d.variant=v AND d.qc=q;
   SELECT coalesce(i.qty_on_hand,0) INTO display_qty FROM public.inventory i WHERE i.location_id=rr.rack AND i.variant_id=v FOR UPDATE;
   display_qty:=coalesce(display_qty,0);
   IF op='move' THEN
     IF prev IS NOT NULL AND prev<>loc THEN RAISE EXCEPTION 'SKU sudah punya tiang lain. Ubah posisi secara resmi sebelum refill'; END IF;
     IF prev IS NULL AND display_qty>0 THEN RAISE EXCEPTION 'SKU sudah ada di display. Catat posisi barang fisik terlebih dulu'; END IF;
   ELSE
     IF display_qty<>(item->>'expected_display')::integer OR (display_qty=0 AND prev IS NULL) THEN RAISE EXCEPTION 'Saldo display berubah atau kosong; periksa ulang'; END IF;
     IF NOT (item->'previous_position' IS NOT DISTINCT FROM coalesce(to_jsonb(prev),'null'::jsonb)) THEN RAISE EXCEPTION 'Posisi telah berubah; muat ulang'; END IF;
     IF public.ce_correction_held_v1(eid,v,q,'sell')>0 THEN RAISE EXCEPTION 'Ada koreksi barang display belum selesai'; END IF;
   END IF;
   updates:=updates||jsonb_build_array(jsonb_build_object('line',v::text||'|'||q,'variant',v,'qc',q,'previous_position',prev,'position',loc,'ok',true));
 END LOOP;
 IF op='move' THEN
   -- Existing official movement and safeguards remain the only inventory-writing path.
   ans:=public.wms_event_reserve_v1('move',p);
   IF ans->>'request' IS DISTINCT FROM req::text OR ans->>'status' IS DISTINCT FROM 'POSTED' OR jsonb_array_length(ans->'results') IS DISTINCT FROM n OR EXISTS(SELECT FROM jsonb_array_elements(ans->'results') j WHERE j->'ok' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'Mutasi belum lengkap'; END IF;
 END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(updates) LOOP
   INSERT INTO public.ce_display_position_v1(event,variant,qc,location,changed_by) VALUES(eid,(item->>'variant')::uuid,item->>'qc',loc,a)
   ON CONFLICT(event,variant,qc) DO UPDATE SET location=excluded.location,changed_by=excluded.changed_by,changed_at=clock_timestamp()
   WHERE ce_display_position_v1.location IS DISTINCT FROM excluded.location;
 END LOOP;
 ans:=jsonb_build_object('request',req,'status',CASE WHEN op='move' THEN 'POSTED' ELSE 'POSITIONED' END,'results',updates);
 INSERT INTO public.ce_display_request_v1(id,event,actor,op,payload,result) VALUES(req,eid,a,op,p,ans);
 RETURN ans;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_display_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_display_v1(text,jsonb) TO authenticated;
COMMIT;
