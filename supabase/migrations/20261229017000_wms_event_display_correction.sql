BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE public.ce_display_correction_v1(
 id uuid PRIMARY KEY, event uuid NOT NULL REFERENCES public.pos_event_p0(id), variant uuid NOT NULL REFERENCES public.product_variants(id),
 qc text NOT NULL CHECK(qc IN ('NORMAL','DEFECT')), position uuid NOT NULL REFERENCES public.locations(id),
 expected_display integer NOT NULL CHECK(expected_display>0), physical_display integer NOT NULL CHECK(physical_display>=0),
 qty integer NOT NULL CHECK(qty>0 AND qty=expected_display-physical_display),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 5 AND 500), requester uuid NOT NULL REFERENCES public.profiles(id),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(), status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','posted','rejected')),
 approver uuid REFERENCES public.profiles(id), decided_at timestamptz, decision_note text, final_physical integer,
 result jsonb, CHECK((status='pending')=(approver IS NULL)), CHECK((status='pending')=(result IS NULL))
);
CREATE UNIQUE INDEX ce_display_correction_open_v1 ON public.ce_display_correction_v1(event,variant,qc) WHERE status='pending';
CREATE INDEX ce_display_correction_event_idx ON public.ce_display_correction_v1(event,requested_at DESC);
ALTER TABLE public.ce_display_correction_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_display_correction_v1 FROM PUBLIC,anon,authenticated,service_role;
-- Include pending correction qty in existing hold calculations used by checkout, refill and stock views.
CREATE OR REPLACE FUNCTION public.ce_correction_held_v1(eid uuid,v uuid,q text,b text) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
 SELECT coalesce((SELECT sum(c.qty) FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE c.event=eid AND l.variant_id=v AND upper(l.qc::text)=q AND c.bucket=b AND c.status IN ('pending','approved','confirmed')),0)
  + CASE WHEN b='sell' THEN coalesce((SELECT sum(x.qty) FROM public.ce_display_correction_v1 x WHERE x.event=eid AND x.variant=v AND x.qc=q AND x.status='pending'),0) ELSE 0 END
$f$;
REVOKE ALL ON FUNCTION public.ce_correction_held_v1(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_event_display_correction_v1(op text,p jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid(); who text; w uuid; eid uuid; phase text; boss boolean; canwork boolean; req uuid; c public.ce_display_correction_v1%ROWTYPE; rr public.ce_rack%ROWTYPE; v uuid; q text; pos uuid; display_now int; reserve_now int; display_after int; reserve_after int; physical int; expected int; n int; reason text; note text; move_result jsonb; ans jsonb;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF a IS NULL OR who IS NULL OR who NOT IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses koreksi display ditolak';END IF;
 PERFORM public.wms_require_live();
 SELECT warehouse_id INTO STRICT w FROM public.wms_warehouse_config WHERE warehouse_key='STORE';
 IF NOT coalesce(public.wms_can_operate(w),false) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses Gudang Store tidak tersedia';END IF;
 boss:=who IN ('owner','admin'); canwork:=who IN ('owner','admin','warehouse_manager','warehouse_staff');
 IF op='list' THEN
  IF (SELECT count(*) FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE e.wh=w AND e.state='approved' AND m.phase IN ('prepared','active','closing'))>1 THEN RAISE EXCEPTION 'Lebih dari satu Event aktif atau dipersiapkan';END IF;
  SELECT e.id,m.phase INTO eid,phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE e.wh=w AND e.state='approved' AND m.phase IN ('prepared','active','closing');
  RETURN jsonb_build_object('event',eid,'phase',phase,'boss',boss,'canWork',canwork,'actor',a,'owner',who='owner',
   'items',coalesce((SELECT jsonb_agg(jsonb_build_object('variant',pv.id,'sku',pv.sku,'barcode',pv.barcode,'aliases',public.wms_barcode_alias_codes_v1(pv.id),'product',b.name,'qc',d.qc,'position',d.location,'code',l.code,'display',i.qty_on_hand,'reserve',coalesce(r.qty_on_hand,0),'held',public.ce_correction_held_v1(eid,pv.id,d.qc,'sell')) ORDER BY l.code,pv.sku,d.qc)
    FROM public.ce_display_position_v1 d JOIN public.locations l ON l.id=d.location JOIN public.product_variants pv ON pv.id=d.variant JOIN public.products b ON b.id=pv.product_id JOIN public.ce_rack rackrow ON rackrow.event=d.event AND rackrow.qc=d.qc JOIN public.inventory i ON i.location_id=rackrow.rack AND i.variant_id=d.variant LEFT JOIN public.inventory r ON r.location_id=rackrow.reserve AND r.variant_id=d.variant WHERE d.event=eid AND i.qty_on_hand>0 AND rackrow.reserve IS NOT NULL),'[]'),
   'cases',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'sku',pv.sku,'qc',x.qc,'position',l.code,'expected',x.expected_display,'physical',x.physical_display,'qty',x.qty,'reason',x.reason,'requester',x.requester,'requester_name',u.full_name,'requested_at',x.requested_at,'status',x.status,'approver',u2.full_name,'decided_at',x.decided_at,'decision_note',x.decision_note,'current_display',coalesce(i.qty_on_hand,0),'current_reserve',coalesce(r.qty_on_hand,0)) ORDER BY x.requested_at DESC,x.id)
    FROM public.ce_display_correction_v1 x JOIN public.product_variants pv ON pv.id=x.variant JOIN public.locations l ON l.id=x.position JOIN public.profiles u ON u.id=x.requester LEFT JOIN public.profiles u2 ON u2.id=x.approver JOIN public.ce_rack rackrow ON rackrow.event=x.event AND rackrow.qc=x.qc LEFT JOIN public.inventory i ON i.location_id=rackrow.rack AND i.variant_id=x.variant LEFT JOIN public.inventory r ON r.location_id=rackrow.reserve AND r.variant_id=x.variant WHERE x.event=eid),'[]'));
 END IF;
 IF op NOT IN ('submit','approve','reject') OR NOT canwork OR (op<>'submit' AND NOT boss) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses tindakan koreksi ditolak';END IF;
 eid:=(p->>'event')::uuid;req:=(p->>'id')::uuid;
 IF eid IS NULL OR req IS NULL THEN RAISE EXCEPTION 'Event dan nomor koreksi wajib';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-display-correction:'||req,0));
 SELECT m.phase INTO STRICT phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE m.event=eid AND e.wh=w AND e.state='approved' FOR UPDATE OF m;
 IF phase NOT IN ('prepared','active','closing') THEN RAISE EXCEPTION 'Event tidak menerima koreksi';END IF;
 SELECT * INTO c FROM public.ce_display_correction_v1 WHERE id=req FOR UPDATE;
 IF op='submit' THEN
  v:=(p->>'variant')::uuid;q:=p->>'qc';pos:=(p->>'position')::uuid;reason:=btrim(p->>'reason');
  IF v IS NULL OR q NOT IN ('NORMAL','DEFECT') OR pos IS NULL OR coalesce(p->>'expected','')!~'^[1-9][0-9]{0,8}$' OR coalesce(p->>'physical','')!~'^[0-9]{1,9}$' OR coalesce(length(reason),0) NOT BETWEEN 5 AND 500 OR p->'found_in_reserve' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Periksa qty fisik dan barang cadangan';END IF;
  expected:=(p->>'expected')::int;physical:=(p->>'physical')::int;n:=expected-physical;
  IF n<1 THEN RAISE EXCEPTION 'Koreksi ini khusus qty display berlebih';END IF;
  IF c.id IS NOT NULL THEN IF (c.event,c.variant,c.qc,c.position,c.expected_display,c.physical_display,c.reason,c.requester) IS DISTINCT FROM (eid,v,q,pos,expected,physical,reason,a) THEN RAISE EXCEPTION 'Nomor koreksi sudah digunakan';END IF;RETURN jsonb_build_object('status',c.status,'id',c.id);END IF;
  IF phase NOT IN ('prepared','active') OR NOT EXISTS(SELECT 1 FROM public.pos_event_p0 WHERE id=eid AND ends>now()) THEN RAISE EXCEPTION 'Event telah masuk penutupan';END IF;
 ELSE
  IF c.id IS NULL OR c.event<>eid THEN RAISE EXCEPTION 'Pengajuan tidak ditemukan';END IF;
  IF c.status<>'pending' THEN
   IF c.approver=a AND (op='approve' AND c.status='posted' OR op='reject' AND c.status='rejected') THEN RETURN c.result;END IF;
   RAISE EXCEPTION 'Pengajuan sudah diputuskan';
  END IF;
  IF c.requester=a AND who<>'owner' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Admin tidak boleh menyetujui pengajuan sendiri';END IF;
  v:=c.variant;q:=c.qc;pos:=c.position;n:=c.qty;note:=btrim(p->>'note');
  IF coalesce(length(note),0) NOT BETWEEN 5 AND 500 OR coalesce(p->>'physical','')!~'^[0-9]{1,9}$' OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Konfirmasi fisik dan catatan keputusan wajib';END IF;
  physical:=(p->>'physical')::int;
 END IF;
 SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc=q;
 IF rr.reserve IS NULL OR NOT EXISTS(SELECT 1 FROM public.ce_display_position_v1 d WHERE d.event=eid AND d.variant=v AND d.qc=q AND d.location=pos) THEN RAISE EXCEPTION 'Posisi atau rak sudah berubah';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ce_r3_label WHERE event=eid AND variant=v AND qc=q) THEN RAISE EXCEPTION 'SKU/QC bukan Event';END IF;
 IF EXISTS(SELECT FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_to_recordset(t.draft->'lines') x(variant uuid,qc text) WHERE t.event=eid AND t.state IN ('prepared','paid_pending') AND x.variant=v AND x.qc=q) THEN RAISE EXCEPTION 'Selesaikan pembayaran SKU ini dahulu';END IF;
 SELECT i.qty_on_hand INTO display_now FROM public.inventory i WHERE i.location_id=rr.rack AND i.variant_id=v FOR UPDATE;
 SELECT i.qty_on_hand INTO reserve_now FROM public.inventory i WHERE i.location_id=rr.reserve AND i.variant_id=v FOR UPDATE;
 display_now:=coalesce(display_now,0);reserve_now:=coalesce(reserve_now,0);
 IF op='submit' THEN
  IF display_now<>expected OR public.ce_correction_held_v1(eid,v,q,'sell')<>0 OR public.ce_correction_held_v1(eid,v,q,'reserve')<>0 THEN RAISE EXCEPTION 'Saldo berubah atau ada koreksi lain; muat ulang';END IF;
  INSERT INTO public.ce_display_correction_v1(id,event,variant,qc,position,expected_display,physical_display,qty,reason,requester) VALUES(req,eid,v,q,pos,expected,physical,n,reason,a);
  RETURN jsonb_build_object('status','pending','id',req,'qty',n);
 END IF;
 IF op='reject' THEN
  IF physical<>display_now OR p->'physically_restored' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Tolak hanya jika semua barang kembali ke display dan qty fisik cocok';END IF;
  ans:=jsonb_build_object('id',req,'status','rejected','qty',n);
 ELSE
  IF physical<>display_now-n OR display_now<n OR public.ce_correction_held_v1(eid,v,q,'sell')<>n OR public.ce_correction_held_v1(eid,v,q,'reserve')<>0 OR p->'found_in_reserve' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Jumlah fisik, saldo atau koreksi lain berubah. Hitung ulang';END IF;
  INSERT INTO public.ce_permit VALUES(txid_current(),rr.rack,v,-n),(txid_current(),rr.reserve,v,n);
  move_result:=public.wms_post_rack_transfer_v63(req,w,jsonb_build_array(jsonb_build_object('variant_id',v,'from_location_id',rr.rack,'to_location_id',rr.reserve,'qty',n,'confirmed',true)),NULL,'Koreksi Display Event ke Cadangan Lt. 3 '||req::text);
  IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Mutasi koreksi belum lengkap';END IF;
  SELECT coalesce((SELECT qty_on_hand FROM public.inventory WHERE location_id=rr.rack AND variant_id=v),0),coalesce((SELECT qty_on_hand FROM public.inventory WHERE location_id=rr.reserve AND variant_id=v),0) INTO display_after,reserve_after;
  IF display_after<>display_now-n OR reserve_after<>reserve_now+n OR display_after+reserve_after<>display_now+reserve_now THEN RAISE EXCEPTION 'Total saldo tidak cocok';END IF;
  ans:=jsonb_build_object('id',req,'status','posted','qty',n,'display',display_after,'reserve',reserve_after,'movement',move_result);
 END IF;
 UPDATE public.ce_display_correction_v1 SET status=ans->>'status',approver=a,decided_at=clock_timestamp(),decision_note=note,final_physical=physical,result=ans WHERE id=req;
 RETURN ans;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_display_correction_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_display_correction_v1(text,jsonb) TO authenticated;
CREATE FUNCTION public.ce_display_correction_close_guard_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $f$
BEGIN IF NEW.phase='closed' AND EXISTS(SELECT 1 FROM public.ce_display_correction_v1 WHERE event=NEW.event AND status='pending') THEN RAISE EXCEPTION 'Selesaikan pengajuan koreksi display sebelum tutup Event';END IF;RETURN NEW;END $f$;
CREATE TRIGGER ce_display_correction_close_guard_v1 BEFORE UPDATE OF phase ON public.ce_r3_mode FOR EACH ROW EXECUTE FUNCTION public.ce_display_correction_close_guard_v1();
REVOKE ALL ON FUNCTION public.ce_display_correction_close_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
-- Role-scoped notice in the existing central task list.
CREATE FUNCTION public.ce_display_correction_actions_v1() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $f$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','event-display-correction:'||c.id,'module','Clearance Event','title','Koreksi display menunggu persetujuan','detail',v.sku||' · '||l.code||' · '||c.qty||' pcs ditahan','scope','Offline Store','state','Segera','at',c.requested_at,'pic','Owner / Admin','mine',(p.role::text='owner' OR (p.role::text='admin' AND c.requester<>p.id)),'action','Buka koreksi display','href','/event-refill/?koreksiDisplay=1','kind','event-display-correction')),'[]')
 FROM public.ce_display_correction_v1 c JOIN public.product_variants v ON v.id=c.variant JOIN public.locations l ON l.id=c.position JOIN public.pos_event_p0 e ON e.id=c.event JOIN public.profiles p ON p.id=auth.uid() AND p.is_active
 WHERE c.status='pending' AND public.wms_can_operate(e.wh) IS TRUE AND (p.role::text IN ('owner','admin') OR c.requester=p.id)
$f$;
REVOKE ALL ON FUNCTION public.ce_display_correction_actions_v1() FROM PUBLIC,anon,authenticated,service_role;
DO $patch$ DECLARE s text; needle text:='RETURN jsonb_build_object(''rows'',report||public.ce_correction_actions_v1(),'; BEGIN
 s:=pg_get_functiondef('public.wms_action_center_v1()'::regprocedure);
 IF length(s)-length(replace(s,needle,''))<>length(needle) THEN RAISE EXCEPTION 'Baseline Pusat Tindakan berbeda';END IF;
 EXECUTE replace(s,needle,'BEGIN report:=report||public.ce_display_correction_actions_v1(); EXCEPTION WHEN OTHERS THEN failures:=failures||jsonb_build_array(''Koreksi Display Event''); END; '||needle);
END $patch$;
COMMIT;
