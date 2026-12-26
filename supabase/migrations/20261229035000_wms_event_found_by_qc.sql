BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';
DO $pre$ BEGIN
 IF md5((SELECT prosrc FROM pg_proc WHERE oid='public.wms_event_quick_correction_v1(text,jsonb)'::regprocedure)) IS DISTINCT FROM 'ab243fe0662e9e84017c31cbdb82c566'
 THEN RAISE EXCEPTION 'Baseline koreksi berbeda; hentikan';END IF;
 IF has_function_privilege('anon','public.wms_event_quick_correction_v1(text,jsonb)','EXECUTE') OR NOT has_function_privilege('authenticated','public.wms_event_quick_correction_v1(text,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'ACL baseline berbeda';END IF;
END $pre$;
ALTER TABLE public.ce_quick_display_correction_v1 ADD COLUMN found_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(found_snapshot)='array');
CREATE FUNCTION public.ce_found_other_balances_v1(eid uuid,v uuid,target uuid,q text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $b$
 SELECT coalesce(jsonb_agg(jsonb_build_object('location',i.location_id,'rack',
  CASE WHEN er.rack=i.location_id THEN coalesce(dp.code,'Display Event (posisi belum tercatat)')
       WHEN er.reserve=i.location_id THEN 'Cadangan Event Lt.3'
       ELSE l.code END,
  'warehouse',coalesce(wc.warehouse_key,'LAINNYA'),'qc',upper(sa.area_type::text),'qty',i.qty_on_hand,
  'version',i.updated_at::text,
  'safe',coalesce(i.qty_on_hand>0 AND l.is_active AND sa.is_active AND wc.warehouse_key IN ('UTAMA','STORE')
   AND upper(sa.area_type::text) IN ('NORMAL','DEFECT') AND upper(sa.area_type::text)<>q
   AND (er.event IS NULL OR (er.event=eid AND er.qc=upper(sa.area_type::text)
     AND (er.reserve=i.location_id OR (er.rack=i.location_id AND dp.id IS NOT NULL)))),false))
  ORDER BY i.location_id),'[]'::jsonb)
 FROM public.inventory i
 JOIN public.locations l ON l.id=i.location_id
 JOIN public.stock_areas sa ON sa.id=l.area_id
 LEFT JOIN public.wms_warehouse_config wc ON wc.warehouse_id=sa.warehouse_id
 LEFT JOIN public.ce_rack er ON i.location_id IN (er.rack,er.reserve,er.stage)
 LEFT JOIN public.ce_display_position_v1 ep ON ep.event=er.event AND ep.variant=i.variant_id AND ep.qc=er.qc
 LEFT JOIN public.locations dp ON dp.id=ep.location AND dp.is_active
 WHERE i.variant_id=v AND i.location_id<>target AND i.qty_on_hand<>0
$b$;
REVOKE ALL ON FUNCTION public.ce_found_other_balances_v1(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ce_found_counts_v1(p_rows jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $b$
 SELECT coalesce(jsonb_object_agg(j->>'location',j->'qty'),'{}'::jsonb) FROM jsonb_array_elements(p_rows) j
$b$;
REVOKE ALL ON FUNCTION public.ce_found_counts_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.wms_event_quick_correction_v1(op text,p jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid();who text;w uuid;main_wh uuid;eid uuid;phase text;boss boolean;canwork boolean;req uuid;
 c public.ce_quick_display_correction_v1%ROWTYPE;rr public.ce_rack%ROWTYPE;v uuid;q text;pos uuid;prev uuid;
 expected int;physical int;n int;src uuid;src_kind text;src_expected int;src_physical int;reason text;note text;
 snap jsonb;source_now int;display_now int;reserve_now int;stage_now int;ans jsonb;step jsonb;doc uuid;line uuid;direct boolean;ver timestamptz;adjust_req uuid;adjust_ref text;adjust_line jsonb;other_rows jsonb;other_counts jsonb;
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
   'foundEligible',coalesce((SELECT jsonb_agg(lb.variant::text||'|'||lb.qc) FROM public.ce_r3_label lb JOIN public.ce_rack er ON er.event=lb.event AND er.qc=lb.qc
      WHERE lb.event=eid AND NOT EXISTS(SELECT FROM public.inventory i WHERE i.variant_id=lb.variant AND i.location_id<>er.rack AND i.qty_on_hand<>0)
      AND NOT EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines tl JOIN public.wms_interwarehouse_transfers td ON td.id=tl.transfer_id WHERE tl.variant_id=lb.variant AND td.status='IN_TRANSIT' AND tl.qty>tl.partial_received_qty)),'[]'),
   'cases',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'variant',x.variant,'sku',pv.sku,'qc',x.qc,'position',l.code,'expected',x.expected_display,'physical',x.physical_display,'sourceKind',x.source_kind,'source',CASE WHEN x.source_kind='found' THEN 'Barang ditemukan' ELSE sl.code END,'sourceExpected',x.expected_source,'sourcePhysical',x.physical_source,'qty',x.qty,'reason',x.reason,'requester',x.requester,'requesterName',u.full_name,'status',x.status,'requestedAt',x.requested_at,'approver',u2.full_name,'decisionNote',x.decision_note,'result',x.result,'foundSnapshot',x.found_snapshot) ORDER BY x.requested_at DESC,x.id)
   FROM public.ce_quick_display_correction_v1 x JOIN public.product_variants pv ON pv.id=x.variant JOIN public.locations l ON l.id=x.position JOIN public.locations sl ON sl.id=x.source_location JOIN public.profiles u ON u.id=x.requester LEFT JOIN public.profiles u2 ON u2.id=x.approver WHERE x.event=eid AND (boss OR x.requester=a)),'[]'));
 END IF;
 IF op='found_check' THEN
  IF NOT canwork THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses koreksi ditolak';END IF;
  eid:=(p->>'event')::uuid;v:=(p->>'variant')::uuid;q:=p->>'qc';
  IF q NOT IN ('NORMAL','DEFECT') OR NOT EXISTS(SELECT FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event JOIN public.ce_r3_label lb ON lb.event=e.id WHERE e.id=eid AND e.wh=w AND e.state='approved' AND m.phase IN ('prepared','active') AND lb.variant=v AND lb.qc=q) THEN RAISE EXCEPTION 'SKU/QC Event tidak tersedia';END IF;
  SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc=q;
  other_rows:=public.ce_found_other_balances_v1(eid,v,rr.rack,q);
  RETURN jsonb_build_object('eligible',NOT EXISTS(SELECT FROM jsonb_array_elements(other_rows) j WHERE j->'safe' IS DISTINCT FROM 'true'::jsonb)
   AND NOT EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines tl JOIN public.wms_interwarehouse_transfers td ON td.id=tl.transfer_id WHERE tl.variant_id=v AND td.status='IN_TRANSIT' AND tl.qty>tl.partial_received_qty)
   AND NOT EXISTS(SELECT FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_to_recordset(t.draft->'lines') a1(variant uuid,qc text) WHERE t.event=eid AND t.state IN ('prepared','paid_pending') AND a1.variant=v)
   AND NOT EXISTS(SELECT FROM public.ce_quick_display_correction_v1 x WHERE x.event=eid AND x.variant=v AND x.status='pending'),
   'rows',other_rows,'fingerprint',md5(other_rows::text));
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
  IF v IS NULL OR q IS NULL OR q NOT IN ('NORMAL','DEFECT') OR pos IS NULL OR src_kind IS NULL OR src_kind NOT IN ('main','reserve','found')
   OR coalesce(p->>'expected','')!~'^[0-9]{1,9}$' OR coalesce(p->>'physical','')!~'^[0-9]{1,9}$'
   OR (src_kind<>'found' AND coalesce(p->>'sourceExpected','')!~'^[1-9][0-9]{0,8}$') OR coalesce(p->>'sourcePhysical','')!~'^[0-9]{1,9}$'
   OR coalesce(length(reason),0) NOT BETWEEN 5 AND 500 OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Hitung fisik display dan sumber stok';END IF;
  expected:=(p->>'expected')::int;physical:=(p->>'physical')::int;src_expected:=(p->>'sourceExpected')::int;src_physical:=(p->>'sourcePhysical')::int;n:=physical-expected;
  IF n<1 OR (src_kind<>'found' AND src_expected-src_physical<>n) THEN RAISE EXCEPTION 'Selisih fisik sumber harus sama dengan tambahan display';END IF;
  IF src_kind='found' AND (p->'allChecked' IS DISTINCT FROM 'true'::jsonb OR src_expected IS DISTINCT FROM 0 OR src_physical IS DISTINCT FROM 0) THEN RAISE EXCEPTION 'Pastikan seluruh lokasi dan QC telah diperiksa';END IF;
  SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc=q;
  src:=CASE WHEN src_kind='found' THEN rr.rack WHEN src_kind='reserve' THEN rr.reserve ELSE (p->>'source')::uuid END;
  IF src IS NULL THEN RAISE EXCEPTION 'Sumber stok belum dipilih';END IF;
  IF c.id IS NOT NULL THEN
   IF (c.event,c.variant,c.qc,c.position,c.expected_display,c.physical_display,c.source_kind,c.source_location,c.expected_source,c.physical_source,c.reason,c.requester) IS DISTINCT FROM (eid,v,q,pos,expected,physical,src_kind,src,src_expected,src_physical,reason,a) THEN RAISE EXCEPTION 'Nomor koreksi sudah digunakan';END IF;
   IF src_kind='found' AND c.found_snapshot<>'[]'::jsonb AND (p->'otherCounts' IS DISTINCT FROM public.ce_found_counts_v1(c.found_snapshot) OR p->>'otherFingerprint' IS DISTINCT FROM md5(c.found_snapshot::text)) THEN RAISE EXCEPTION 'Bukti hitung ulang berbeda';END IF;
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
  reason:=c.reason;v:=c.variant;q:=c.qc;pos:=c.position;expected:=c.expected_display;physical:=c.physical_display;src_kind:=c.source_kind;src:=c.source_location;src_expected:=c.expected_source;src_physical:=c.physical_source;n:=c.qty;
  IF coalesce(p->>'physical','')!~'^[0-9]{1,9}$' OR coalesce(p->>'sourcePhysical','')!~'^[0-9]{1,9}$' OR (p->>'physical')::int<>physical OR (p->>'sourcePhysical')::int<>src_physical THEN RAISE EXCEPTION 'Fisik berubah; tolak pengajuan dan hitung ulang';END IF;
  IF src_kind='found' AND p->'allChecked' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Pastikan seluruh lokasi dan QC telah diperiksa ulang';END IF;
 END IF;
 IF phase NOT IN ('prepared','active') OR NOT EXISTS(SELECT FROM public.pos_event_p0 WHERE id=eid AND ends>now()) THEN RAISE EXCEPTION 'Event sudah masuk penutupan';END IF;
 SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc=q;
 IF rr.reserve IS NULL OR NOT EXISTS(SELECT FROM public.locations l JOIN public.stock_areas sa ON sa.id=l.area_id WHERE l.id=pos AND l.is_active AND sa.is_active AND sa.warehouse_id=w AND upper(sa.area_type::text)='NORMAL' AND upper(sa.code)='NORMAL' AND upper(btrim(l.code::text))~'^D1-(T(0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])$') THEN RAISE EXCEPTION 'Rak Event atau tiang tidak valid';END IF;
 IF NOT EXISTS(SELECT FROM public.ce_r3_label lb JOIN public.product_variants pv ON pv.id=lb.variant JOIN public.products b ON b.id=pv.product_id WHERE lb.event=eid AND lb.variant=v AND lb.qc=q AND pv.is_active AND b.is_active AND NOT coalesce(pv.is_non_sale,false)) THEN RAISE EXCEPTION 'SKU/QC bukan Event yang aktif';END IF;
 SELECT location INTO prev FROM public.ce_display_position_v1 WHERE event=eid AND variant=v AND qc=q;
 IF (prev IS NOT NULL AND prev<>pos) OR (prev IS NULL AND expected>0) THEN RAISE EXCEPTION 'Posisi berbeda. Gunakan Pindah / Catat tiang terlebih dahulu';END IF;
 IF EXISTS(SELECT FROM public.ce_quick_display_correction_v1 x WHERE x.event=eid AND x.variant=v AND x.qc=q AND x.id<>req AND x.status='pending') THEN RAISE EXCEPTION 'SKU sudah mempunyai pengajuan koreksi';END IF;
 IF EXISTS(SELECT FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_to_recordset(t.draft->'lines') a1(variant uuid,qc text) WHERE t.event=eid AND t.state IN ('prepared','paid_pending') AND a1.variant=v AND a1.qc=q) THEN RAISE EXCEPTION 'Selesaikan pembayaran SKU ini dahulu';END IF;
 SELECT j INTO STRICT snap FROM jsonb_array_elements(public.ce_refill_snapshot_v1(eid,main_wh,w)) j WHERE j->>'variant'=v::text AND j->>'qc'=q;
 IF (snap->>'blocked')::int>0 OR (snap->>'shipping')::int>0 OR (snap->>'receiving')::int>0 OR (snap->>'display')::int IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Ada kiriman/koreksi tertunda atau saldo berubah; muat ulang';END IF;
 IF src_kind='found' THEN
  -- Lock existing balances for this variant only; no global stock lock.
  PERFORM 1 FROM public.inventory WHERE variant_id=v ORDER BY location_id FOR UPDATE;
 END IF;
 SELECT qty_on_hand INTO display_now FROM public.inventory WHERE variant_id=v AND location_id=rr.rack FOR UPDATE;
 SELECT qty_on_hand INTO reserve_now FROM public.inventory WHERE variant_id=v AND location_id=rr.reserve FOR UPDATE;
 SELECT qty_on_hand INTO stage_now FROM public.inventory WHERE variant_id=v AND location_id=rr.stage FOR UPDATE;
 SELECT qty_on_hand INTO source_now FROM public.inventory WHERE variant_id=v AND location_id=src FOR UPDATE;
 display_now:=coalesce(display_now,0);reserve_now:=coalesce(reserve_now,0);stage_now:=coalesce(stage_now,0);source_now:=coalesce(source_now,0);
 IF display_now<>expected OR stage_now<>0 OR (src_kind<>'found' AND source_now<>src_expected) THEN RAISE EXCEPTION 'Saldo sumber/display berubah; hitung ulang';END IF;
 IF src_kind='found' THEN
  -- Opposite QC must be independently reconciled, never silently treated as found.
  other_rows:=public.ce_found_other_balances_v1(eid,v,rr.rack,q);
  other_counts:=public.ce_found_counts_v1(other_rows);
  IF EXISTS(SELECT FROM jsonb_array_elements(other_rows) j WHERE j->'safe' IS DISTINCT FROM 'true'::jsonb)
   OR EXISTS(SELECT FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_to_recordset(t.draft->'lines') a1(variant uuid,qc text) WHERE t.event=eid AND t.state IN ('prepared','paid_pending') AND a1.variant=v)
   OR EXISTS(SELECT FROM public.ce_quick_display_correction_v1 x WHERE x.event=eid AND x.variant=v AND x.id<>req AND x.status='pending')
   THEN RAISE EXCEPTION 'Ada stok QC sama, lokasi tidak valid atau transaksi tertunda';END IF;
  IF op='approve' AND c.found_snapshot IS DISTINCT FROM other_rows THEN RAISE EXCEPTION 'Saldo QC lain berubah; tolak pengajuan dan hitung ulang';END IF;
  IF other_rows<>'[]'::jsonb AND (p->'otherCounts' IS DISTINCT FROM other_counts OR (op='submit' AND p->>'otherFingerprint' IS DISTINCT FROM md5(other_rows::text))) THEN RAISE EXCEPTION 'Jumlah fisik setiap rak QC lain wajib sama dengan saldo WMS; hitung ulang';END IF;
  IF src<>rr.rack OR src_expected<>0 OR src_physical<>0 OR reserve_now<>0 OR (snap->>'main')::int<>0
   
   OR EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines tl JOIN public.wms_interwarehouse_transfers td ON td.id=tl.transfer_id WHERE tl.variant_id=v AND td.status='IN_TRANSIT' AND tl.qty>tl.partial_received_qty)
   THEN RAISE EXCEPTION 'Stok masih tercatat pada lokasi/QC lain atau dalam perjalanan. Lakukan pengecekan dulu';END IF;
 ELSIF src_kind='reserve' THEN
  IF src<>rr.reserve OR (snap->>'reserve')::int<>src_expected THEN RAISE EXCEPTION 'Saldo Cadangan berubah';END IF;
 ELSE
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(snap->'racks') ra WHERE ra->>'id'=src::text AND (ra->>'qty')::int=src_expected)
   OR NOT EXISTS(SELECT FROM public.locations l JOIN public.stock_areas sa ON sa.id=l.area_id WHERE l.id=src AND l.is_active AND sa.is_active AND sa.warehouse_id=main_wh AND upper(sa.area_type::text)=q) THEN RAISE EXCEPTION 'Rak Gudang Utama/QC tidak cocok';END IF;
 END IF;
 IF op='submit' THEN
  INSERT INTO public.ce_quick_display_correction_v1(id,event,variant,qc,position,expected_display,physical_display,source_kind,source_location,expected_source,physical_source,qty,reason,requester,found_snapshot)
  VALUES(req,eid,v,q,pos,expected,physical,src_kind,src,src_expected,src_physical,n,reason,a,coalesce(other_rows,'[]'::jsonb));
  IF NOT coalesce(direct,false) THEN RETURN jsonb_build_object('id',req,'status','pending','qty',n);END IF;
 END IF;
 IF src_kind='found' THEN
  -- Actual adjustment, not a transfer. All existing ACL, inventory and movement triggers remain enabled;
  -- ce_permit is a transaction-local, exactly scoped authorization consumed by the Event guard.
  adjust_req:=md5(req::text||':found-adjustment')::uuid;
  adjust_ref:='ADJ-EVT-'||upper(substr(replace(req::text,'-',''),1,12));
  IF EXISTS(SELECT FROM public.wms_adjustment_batches_v64 WHERE request_id=adjust_req)
   OR EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Permintaan adjustment sudah ada; cek riwayat';END IF;
  IF NOT EXISTS(SELECT FROM public.inventory WHERE variant_id=v AND location_id=rr.rack) THEN
    IF expected<>0 THEN RAISE EXCEPTION 'Saldo display berubah';END IF;
    INSERT INTO public.ce_permit VALUES(txid_current(),rr.rack,v,0);
    INSERT INTO public.inventory(variant_id,location_id,qty_on_hand) VALUES(v,rr.rack,0);
    IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Izin saldo awal belum terpakai';END IF;
  END IF;
  SELECT updated_at INTO STRICT ver FROM public.inventory WHERE variant_id=v AND location_id=rr.rack AND qty_on_hand=expected FOR UPDATE;
  INSERT INTO public.ce_permit VALUES(txid_current(),rr.rack,v,n);
  step:=public.wms_post_adjustment_v64(adjust_req,w,jsonb_build_array(jsonb_build_object('variant_id',v,'location_id',rr.rack,'expected_qty',expected,'physical_qty',physical,'stock_version',ver::text,'confirmed',true)),adjust_ref,'Barang ditemukan',left('Koreksi Event '||req::text||' · '||reason,500));
  adjust_line:=step->'lines'->0;
  IF step->>'request_id' IS DISTINCT FROM adjust_req::text OR step->>'reference' IS DISTINCT FROM adjust_ref OR jsonb_array_length(step->'lines') IS DISTINCT FROM 1
   OR adjust_line->>'adjustment_type' IS DISTINCT FROM 'adjustment_in' OR (adjust_line->>'system_qty_before')::int IS DISTINCT FROM expected
   OR (adjust_line->>'physical_qty_after')::int IS DISTINCT FROM physical OR (adjust_line->>'adjustment_qty')::int IS DISTINCT FROM n
   OR adjust_line->>'new_movement_no' IS NULL OR EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current())
   OR NOT EXISTS(SELECT FROM public.stock_movements sm WHERE sm.movement_no=(adjust_line->>'new_movement_no')::bigint AND sm.movement_type::text='adjustment_in' AND sm.variant_id=v AND sm.from_location_id IS NULL AND sm.to_location_id=rr.rack AND sm.quantity=n AND sm.reference_no=adjust_ref AND sm.created_by=a)
   OR coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v AND location_id=rr.rack),0)<>physical
   OR public.ce_found_other_balances_v1(eid,v,rr.rack,q) IS DISTINCT FROM other_rows
   OR EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines tl JOIN public.wms_interwarehouse_transfers td ON td.id=tl.transfer_id WHERE tl.variant_id=v AND td.status='IN_TRANSIT' AND tl.qty>tl.partial_received_qty)
   THEN RAISE EXCEPTION 'Bukti adjustment atau saldo akhir tidak cocok; semua perubahan dibatalkan';END IF;
  INSERT INTO public.ce_display_position_v1(event,variant,qc,location,changed_by) VALUES(eid,v,q,pos,a) ON CONFLICT(event,variant,qc) DO NOTHING;
  IF NOT EXISTS(SELECT FROM public.ce_display_position_v1 WHERE event=eid AND variant=v AND qc=q AND location=pos) THEN RAISE EXCEPTION 'Posisi display berubah';END IF;
  ans:=jsonb_build_object('id',req,'status','posted','qty',n,'display',physical,'adjustmentRequest',adjust_req,'adjustmentRef',adjust_ref,'movementNo',adjust_line->'new_movement_no','verifiedOtherCounts',other_counts);
  UPDATE public.ce_quick_display_correction_v1 SET status='posted',approver=a,decided_at=clock_timestamp(),decision_note=note,result=ans WHERE id=req;
  RETURN ans;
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

COMMIT;
