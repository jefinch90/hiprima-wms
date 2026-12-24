BEGIN;
SET LOCAL lock_timeout='3s';
-- Positive physical display difference: only existing inventory is moved, never fabricated.
CREATE TABLE public.ce_quick_display_correction_v1(
 id uuid PRIMARY KEY,event uuid NOT NULL REFERENCES public.pos_event_p0(id),variant uuid NOT NULL REFERENCES public.product_variants(id),
 qc text NOT NULL CHECK(qc IN ('NORMAL','DEFECT')),position uuid NOT NULL REFERENCES public.locations(id),
 expected_display integer NOT NULL CHECK(expected_display>=0),physical_display integer NOT NULL,
 source_kind text NOT NULL CHECK(source_kind IN ('main','reserve')),source_location uuid NOT NULL REFERENCES public.locations(id),
 expected_source integer NOT NULL CHECK(expected_source>0),physical_source integer NOT NULL CHECK(physical_source>=0),
 qty integer NOT NULL CHECK(qty>0 AND qty=physical_display-expected_display AND qty=expected_source-physical_source),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 5 AND 500),requester uuid NOT NULL REFERENCES public.profiles(id),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','posted','rejected')),
 approver uuid REFERENCES public.profiles(id),decided_at timestamptz,decision_note text,result jsonb,
 CHECK((status='pending')=(approver IS NULL)),CHECK((status='pending')=(result IS NULL))
);
CREATE UNIQUE INDEX ce_quick_display_pending_v1 ON public.ce_quick_display_correction_v1(event,variant,qc) WHERE status='pending';
CREATE INDEX ce_quick_display_event_v1 ON public.ce_quick_display_correction_v1(event,requested_at DESC);
ALTER TABLE public.ce_quick_display_correction_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_quick_display_correction_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_event_quick_correction_v1(op text,p jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid();who text;w uuid;main_wh uuid;eid uuid;phase text;boss boolean;canwork boolean;req uuid;
 c public.ce_quick_display_correction_v1%ROWTYPE;rr public.ce_rack%ROWTYPE;v uuid;q text;pos uuid;prev uuid;
 expected int;physical int;n int;src uuid;src_kind text;src_expected int;src_physical int;reason text;note text;
 snap jsonb;source_now int;display_now int;reserve_now int;stage_now int;ans jsonb;step jsonb;doc uuid;line uuid;direct boolean;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF a IS NULL OR who IS NULL OR who NOT IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses koreksi Event ditolak';END IF;
 PERFORM public.wms_require_live();
 SELECT warehouse_id INTO STRICT w FROM public.wms_warehouse_config WHERE warehouse_key='STORE';
 SELECT warehouse_id INTO STRICT main_wh FROM public.wms_warehouse_config WHERE warehouse_key='UTAMA';
 IF public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses STORE ditolak';END IF;
 boss:=who IN ('owner','admin');canwork:=who IN ('owner','admin','warehouse_manager','warehouse_staff');
 IF op='list' THEN
  IF (SELECT count(*) FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE e.wh=w AND e.state='approved' AND m.phase IN ('prepared','active','closing'))>1 THEN RAISE EXCEPTION 'Lebih dari satu Event tersedia';END IF;
  SELECT e.id,m.phase INTO eid,phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE e.wh=w AND e.state='approved' AND m.phase IN ('prepared','active','closing');
  RETURN jsonb_build_object('event',eid,'phase',phase,'boss',boss,'owner',who='owner','canWork',canwork,'actor',a,
   'cases',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'variant',x.variant,'sku',pv.sku,'qc',x.qc,'position',l.code,'expected',x.expected_display,'physical',x.physical_display,'sourceKind',x.source_kind,'source',sl.code,'sourceExpected',x.expected_source,'sourcePhysical',x.physical_source,'qty',x.qty,'reason',x.reason,'requester',x.requester,'requesterName',u.full_name,'status',x.status,'requestedAt',x.requested_at,'approver',u2.full_name,'decisionNote',x.decision_note,'result',x.result) ORDER BY x.requested_at DESC,x.id)
   FROM public.ce_quick_display_correction_v1 x JOIN public.product_variants pv ON pv.id=x.variant JOIN public.locations l ON l.id=x.position JOIN public.locations sl ON sl.id=x.source_location JOIN public.profiles u ON u.id=x.requester LEFT JOIN public.profiles u2 ON u2.id=x.approver WHERE x.event=eid AND (boss OR x.requester=a)),'[]'));
 END IF;
 IF op NOT IN ('submit','approve','reject','decrease') OR NOT canwork OR (op IN ('approve','reject') AND NOT boss) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses tindakan ditolak';END IF;
 eid:=(p->>'event')::uuid;req:=(p->>'id')::uuid;
 IF eid IS NULL OR req IS NULL THEN RAISE EXCEPTION 'Event dan nomor koreksi wajib';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-quick-correction:'||req,0));
 SELECT m.phase INTO STRICT phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE m.event=eid AND e.wh=w AND e.state='approved' FOR UPDATE OF m;
 IF phase NOT IN ('prepared','active','closing') THEN RAISE EXCEPTION 'Event tidak menerima koreksi';END IF;
 direct:=p->'direct'='true'::jsonb;
 IF coalesce(direct,false) AND who<>'owner' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hanya Owner boleh langsung posting';END IF;
 IF op='decrease' THEN
  IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Konfirmasi fisik wajib';END IF;
  -- Existing negative correction retains its original validation, hold, audit and ACL.
  IF EXISTS(SELECT FROM public.ce_quick_display_correction_v1 x WHERE x.event=eid AND x.variant=(p->>'variant')::uuid AND x.qc=p->>'qc' AND x.status='pending') THEN RAISE EXCEPTION 'Selesaikan pengajuan penambahan display terlebih dahulu';END IF;
  ans:=public.wms_event_display_correction_v1('submit',p-ARRAY['direct','sourceKind','source','sourceExpected','sourcePhysical','confirmed']);
  IF coalesce(direct,false) AND ans->>'status'='pending' THEN
   ans:=public.wms_event_display_correction_v1('approve',jsonb_build_object('event',eid,'id',req,'physical',(p->>'physical')::int,'note',btrim(p->>'reason'),'confirmed',true,'found_in_reserve',true));
  END IF;
  RETURN ans;
 END IF;
 SELECT * INTO c FROM public.ce_quick_display_correction_v1 WHERE id=req FOR UPDATE;
 IF op='submit' THEN
  v:=(p->>'variant')::uuid;q:=p->>'qc';pos:=(p->>'position')::uuid;
  src_kind:=p->>'sourceKind';reason:=btrim(p->>'reason');
  IF v IS NULL OR q IS NULL OR q NOT IN ('NORMAL','DEFECT') OR pos IS NULL OR src_kind IS NULL OR src_kind NOT IN ('main','reserve')
   OR coalesce(p->>'expected','')!~'^[0-9]{1,9}$' OR coalesce(p->>'physical','')!~'^[0-9]{1,9}$'
   OR coalesce(p->>'sourceExpected','')!~'^[1-9][0-9]{0,8}$' OR coalesce(p->>'sourcePhysical','')!~'^[0-9]{1,9}$'
   OR coalesce(length(reason),0) NOT BETWEEN 5 AND 500 OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Hitung fisik display dan sumber stok';END IF;
  expected:=(p->>'expected')::int;physical:=(p->>'physical')::int;src_expected:=(p->>'sourceExpected')::int;src_physical:=(p->>'sourcePhysical')::int;n:=physical-expected;
  IF n<1 OR src_expected-src_physical<>n THEN RAISE EXCEPTION 'Selisih fisik sumber harus sama dengan tambahan display';END IF;
  SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc=q;
  src:=CASE WHEN src_kind='reserve' THEN rr.reserve ELSE (p->>'source')::uuid END;
  IF src IS NULL THEN RAISE EXCEPTION 'Sumber stok belum dipilih';END IF;
  IF c.id IS NOT NULL THEN
   IF (c.event,c.variant,c.qc,c.position,c.expected_display,c.physical_display,c.source_kind,c.source_location,c.expected_source,c.physical_source,c.reason,c.requester) IS DISTINCT FROM (eid,v,q,pos,expected,physical,src_kind,src,src_expected,src_physical,reason,a) THEN RAISE EXCEPTION 'Nomor koreksi sudah digunakan';END IF;
   RETURN coalesce(c.result,jsonb_build_object('id',req,'status',c.status,'qty',c.qty));
  END IF;
  note:=reason;
 ELSE
  IF c.id IS NULL OR c.event<>eid THEN RAISE EXCEPTION 'Pengajuan tidak ditemukan';END IF;
  IF c.status<>'pending' THEN
   IF c.approver=a AND ((op='approve' AND c.status='posted') OR (op='reject' AND c.status='rejected')) THEN RETURN c.result;END IF;
   RAISE EXCEPTION 'Pengajuan sudah diputuskan';
  END IF;
  IF c.requester=a AND who<>'owner' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Admin tidak boleh menyetujui pengajuan sendiri';END IF;
  note:=btrim(p->>'note');
  IF coalesce(length(note),0) NOT BETWEEN 5 AND 500 OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Konfirmasi fisik dan catatan keputusan wajib';END IF;
  IF op='reject' THEN
   ans:=jsonb_build_object('id',req,'status','rejected','qty',c.qty);
   UPDATE public.ce_quick_display_correction_v1 SET status='rejected',approver=a,decided_at=clock_timestamp(),decision_note=note,result=ans WHERE id=req;
   RETURN ans;
  END IF;
  v:=c.variant;q:=c.qc;pos:=c.position;expected:=c.expected_display;physical:=c.physical_display;src_kind:=c.source_kind;src:=c.source_location;src_expected:=c.expected_source;src_physical:=c.physical_source;n:=c.qty;
  IF coalesce(p->>'physical','')!~'^[0-9]{1,9}$' OR coalesce(p->>'sourcePhysical','')!~'^[0-9]{1,9}$' OR (p->>'physical')::int<>physical OR (p->>'sourcePhysical')::int<>src_physical THEN RAISE EXCEPTION 'Fisik berubah; tolak pengajuan dan hitung ulang';END IF;
 END IF;
 IF phase NOT IN ('prepared','active') OR NOT EXISTS(SELECT FROM public.pos_event_p0 WHERE id=eid AND ends>now()) THEN RAISE EXCEPTION 'Event sudah masuk penutupan';END IF;
 SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc=q;
 IF rr.reserve IS NULL OR NOT EXISTS(SELECT FROM public.locations l JOIN public.stock_areas sa ON sa.id=l.area_id WHERE l.id=pos AND l.is_active AND sa.is_active AND sa.warehouse_id=w AND upper(sa.area_type::text)='NORMAL' AND upper(sa.code)='NORMAL' AND upper(btrim(l.code::text))~'^D1-(T(0[1-9]|1[0-8])|DINDING|RAK-HITAM|P0[1-5])$') THEN RAISE EXCEPTION 'Rak Event atau tiang tidak valid';END IF;
 IF NOT EXISTS(SELECT FROM public.ce_r3_label lb JOIN public.product_variants pv ON pv.id=lb.variant JOIN public.products b ON b.id=pv.product_id WHERE lb.event=eid AND lb.variant=v AND lb.qc=q AND pv.is_active AND b.is_active AND NOT coalesce(pv.is_non_sale,false)) THEN RAISE EXCEPTION 'SKU/QC bukan Event yang aktif';END IF;
 SELECT location INTO prev FROM public.ce_display_position_v1 WHERE event=eid AND variant=v AND qc=q;
 IF (prev IS NOT NULL AND prev<>pos) OR (prev IS NULL AND expected>0) THEN RAISE EXCEPTION 'Posisi berbeda. Gunakan Pindah / Catat tiang terlebih dahulu';END IF;
 IF EXISTS(SELECT FROM public.ce_quick_display_correction_v1 x WHERE x.event=eid AND x.variant=v AND x.qc=q AND x.id<>req AND x.status='pending') THEN RAISE EXCEPTION 'SKU sudah mempunyai pengajuan koreksi';END IF;
 IF EXISTS(SELECT FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_to_recordset(t.draft->'lines') a1(variant uuid,qc text) WHERE t.event=eid AND t.state IN ('prepared','paid_pending') AND a1.variant=v AND a1.qc=q) THEN RAISE EXCEPTION 'Selesaikan pembayaran SKU ini dahulu';END IF;
 SELECT j INTO STRICT snap FROM jsonb_array_elements(public.ce_refill_snapshot_v1(eid,main_wh,w)) j WHERE j->>'variant'=v::text AND j->>'qc'=q;
 IF (snap->>'blocked')::int>0 OR (snap->>'shipping')::int>0 OR (snap->>'receiving')::int>0 OR (snap->>'display')::int IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Ada kiriman/koreksi tertunda atau saldo berubah; muat ulang';END IF;
 SELECT qty_on_hand INTO display_now FROM public.inventory WHERE variant_id=v AND location_id=rr.rack FOR UPDATE;
 SELECT qty_on_hand INTO reserve_now FROM public.inventory WHERE variant_id=v AND location_id=rr.reserve FOR UPDATE;
 SELECT qty_on_hand INTO stage_now FROM public.inventory WHERE variant_id=v AND location_id=rr.stage FOR UPDATE;
 SELECT qty_on_hand INTO source_now FROM public.inventory WHERE variant_id=v AND location_id=src FOR UPDATE;
 display_now:=coalesce(display_now,0);reserve_now:=coalesce(reserve_now,0);stage_now:=coalesce(stage_now,0);source_now:=coalesce(source_now,0);
 IF display_now<>expected OR stage_now<>0 OR source_now<>src_expected THEN RAISE EXCEPTION 'Saldo sumber/display berubah; hitung ulang';END IF;
 IF src_kind='reserve' THEN
  IF src<>rr.reserve OR (snap->>'reserve')::int<>src_expected THEN RAISE EXCEPTION 'Saldo Cadangan berubah';END IF;
 ELSE
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(snap->'racks') ra WHERE ra->>'id'=src::text AND (ra->>'qty')::int=src_expected)
   OR NOT EXISTS(SELECT FROM public.locations l JOIN public.stock_areas sa ON sa.id=l.area_id WHERE l.id=src AND l.is_active AND sa.is_active AND sa.warehouse_id=main_wh AND upper(sa.area_type::text)=q) THEN RAISE EXCEPTION 'Rak Gudang Utama/QC tidak cocok';END IF;
 END IF;
 IF op='submit' THEN
  INSERT INTO public.ce_quick_display_correction_v1(id,event,variant,qc,position,expected_display,physical_display,source_kind,source_location,expected_source,physical_source,qty,reason,requester)
  VALUES(req,eid,v,q,pos,expected,physical,src_kind,src,src_expected,src_physical,n,reason,a);
  IF NOT coalesce(direct,false) THEN RETURN jsonb_build_object('id',req,'status','pending','qty',n);END IF;
 END IF;
 -- Real mutations use exactly the existing dispatch, receive, allocate and display RPCs.
 -- PostgreSQL function execution is one transaction; any mismatch rolls back all steps.
 IF src_kind='main' THEN
  doc:=md5(req::text||':dispatch')::uuid;
  step:=public.wms_clearance_refill_v1('dispatch',jsonb_build_object('id',eid,'request',doc,'target',physical,'lines',jsonb_build_array(jsonb_build_object('variant_id',v,'from_location_id',src,'qty',n,'confirmed',true,'expected_display',expected))));
  SELECT l.id INTO STRICT line FROM public.wms_interwarehouse_transfer_lines l JOIN public.wms_interwarehouse_transfers d ON d.id=l.transfer_id JOIN public.ce_refill_origin_v1 o ON o.transfer=d.id AND o.event=eid WHERE l.transfer_id=doc AND l.variant_id=v AND l.from_location_id=src AND upper(l.qc::text)=q AND l.qty=n AND l.partial_received_qty=0 AND d.status='IN_TRANSIT' AND d.source_warehouse_id=main_wh AND d.destination_warehouse_id=w;
  IF (SELECT count(*) FROM public.wms_interwarehouse_transfer_lines WHERE transfer_id=doc)<>1 THEN RAISE EXCEPTION 'Isi kiriman tidak cocok';END IF;
  step:=public.wms_post_smart_receive_v1(md5(req::text||':receive')::uuid,doc,jsonb_build_array(jsonb_build_object('line_id',line,'qty',n,'location',rr.stage,'confirmed',true)),n);
  IF step->>'status' IS DISTINCT FROM 'RECEIVED' OR (step->>'received_now')::int IS DISTINCT FROM n OR (step->>'remaining')::int IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Penerimaan belum lengkap';END IF;
  step:=public.wms_event_reserve_v1('allocate',jsonb_build_object('id',eid,'request',md5(req::text||':allocate')::uuid,'lines',jsonb_build_array(jsonb_build_object('line',line,'rack',rr.rack,'display_qty',0,'reserve_qty',n,'inspected',true,'slow',q='NORMAL'))));
  IF step->>'status' IS DISTINCT FROM 'POSTED' OR jsonb_array_length(step->'results') IS DISTINCT FROM 1 OR step->'results'->0->'ok' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Alokasi cadangan gagal';END IF;
 END IF;
 step:=public.wms_event_display_v1('move',jsonb_build_object('id',eid,'request',md5(req::text||':display')::uuid,'position',pos,'lines',jsonb_build_array(jsonb_build_object('variant',v,'qc',q,'qty',n,'expected_display',expected,'confirmed',true))));
 IF step->>'status' IS DISTINCT FROM 'POSTED' OR step->'results'->0->'ok' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Pengisian display gagal';END IF;
 IF coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v AND location_id=rr.rack),0)<>physical
 OR coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v AND location_id=src),0)<>src_physical
 OR coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v AND location_id=rr.stage),0)<>stage_now
 OR coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v AND location_id=rr.reserve),0)<>(CASE WHEN src_kind='main' THEN reserve_now ELSE reserve_now-n END)
 OR NOT EXISTS(SELECT FROM public.ce_display_position_v1 WHERE event=eid AND variant=v AND qc=q AND location=pos)
 OR (src_kind='main' AND (NOT EXISTS(SELECT FROM public.ce_pass cp WHERE cp.line=(SELECT l.id FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=doc)) OR NOT EXISTS(SELECT FROM public.wms_interwarehouse_transfers WHERE id=doc AND status='RECEIVED')))
 THEN RAISE EXCEPTION 'Saldo akhir tidak cocok; koreksi dibatalkan';END IF;
 ans:=jsonb_build_object('id',req,'status','posted','qty',n,'display',physical,'source',src_physical,'transfer',doc,'transferNo',(SELECT transfer_no FROM public.wms_interwarehouse_transfers WHERE id=doc));
 UPDATE public.ce_quick_display_correction_v1 SET status='posted',approver=a,decided_at=clock_timestamp(),decision_note=note,result=ans WHERE id=req;
 RETURN ans;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_quick_correction_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_quick_correction_v1(text,jsonb) TO authenticated;
CREATE FUNCTION public.ce_quick_display_close_guard_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
BEGIN IF NEW.phase='closed' AND EXISTS(SELECT FROM public.ce_quick_display_correction_v1 WHERE event=NEW.event AND status='pending') THEN RAISE EXCEPTION 'Selesaikan Koreksi Cepat Stok sebelum menutup Event';END IF;RETURN NEW;END $f$;
CREATE TRIGGER ce_quick_display_close_guard_v1 BEFORE UPDATE OF phase ON public.ce_r3_mode FOR EACH ROW EXECUTE FUNCTION public.ce_quick_display_close_guard_v1();
REVOKE ALL ON FUNCTION public.ce_quick_display_close_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ce_quick_display_actions_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
SELECT coalesce(jsonb_agg(jsonb_build_object('id','event-quick-correction:'||c.id,'module','Clearance Event','title','Koreksi cepat stok menunggu','detail',v.sku||' · '||l.code||' · +'||c.qty||' pcs','scope','Offline Store','state','Segera','at',c.requested_at,'pic','Owner / Admin','mine',(p.role::text='owner' OR (p.role::text='admin' AND c.requester<>p.id)),'action','Buka Koreksi Cepat','href','/event-refill/?koreksiCepat=1','kind','event-quick-correction')),'[]')
FROM public.ce_quick_display_correction_v1 c JOIN public.product_variants v ON v.id=c.variant JOIN public.locations l ON l.id=c.position JOIN public.pos_event_p0 e ON e.id=c.event JOIN public.profiles p ON p.id=auth.uid() AND p.is_active
WHERE c.status='pending' AND public.wms_can_operate(e.wh) IS TRUE AND (p.role::text IN ('owner','admin') OR c.requester=p.id)
$f$;
REVOKE ALL ON FUNCTION public.ce_quick_display_actions_v1() FROM PUBLIC,anon,authenticated,service_role;
DO $patch$ DECLARE s text; needle text:='RETURN jsonb_build_object(''rows'',report||public.ce_correction_actions_v1(),'; BEGIN
 s:=pg_get_functiondef('public.wms_action_center_v1()'::regprocedure);
 IF length(s)-length(replace(s,needle,''))<>length(needle) THEN RAISE EXCEPTION 'Baseline Pusat Tindakan berbeda';END IF;
 EXECUTE replace(s,needle,'BEGIN report:=report||public.ce_quick_display_actions_v1(); EXCEPTION WHEN OTHERS THEN failures:=failures||jsonb_build_array(''Koreksi Cepat Stok Event''); END; '||needle);
END $patch$;
COMMIT;
