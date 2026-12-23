BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='90s';
-- Dedicated Event reserve; never part of the sellable ce_available view.
ALTER TABLE public.ce_rack ADD COLUMN reserve uuid UNIQUE REFERENCES public.locations(id);
ALTER TABLE public.ce_rack ADD CONSTRAINT ce_rack_reserve_distinct CHECK(reserve IS NULL OR reserve NOT IN (rack,stage));
CREATE TABLE public.ce_reserve_request_v1(id uuid PRIMARY KEY,event uuid NOT NULL REFERENCES public.pos_event_p0(id),actor uuid NOT NULL REFERENCES public.profiles(id),op text NOT NULL,payload jsonb NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp());
ALTER TABLE public.ce_reserve_request_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_reserve_request_v1 FROM PUBLIC,anon,authenticated,service_role;
-- All reserve inventory changes use existing transaction-scoped permit gate.
DO $p$
DECLARE s text:=pg_get_functiondef('public.ce_guard()'::regprocedure);
BEGIN
 IF strpos(s,'rack=old.location_id OR stage=old.location_id')=0 OR strpos(s,'WHERE rack=new.location_id)')=0 THEN RAISE EXCEPTION 'Event inventory guard baseline mismatch';END IF;
 EXECUTE replace(replace(s,'rack=old.location_id OR stage=old.location_id','rack=old.location_id OR stage=old.location_id OR reserve=old.location_id'),'WHERE rack=new.location_id)','WHERE rack=new.location_id OR reserve=new.location_id)');
END $p$;
-- Provision one empty reserve per existing QC; allows existing sell/staging balances unchanged.
DO $p$
DECLARE s text:=pg_get_functiondef('public.ce_provision_guard()'::regprocedure);needle text:='if tg_table_name=''ce_gate'' then';
BEGIN
 IF strpos(s,needle)=0 THEN RAISE EXCEPTION 'Event provisioning baseline mismatch';END IF;
 EXECUTE replace(s,needle,$x$IF tg_table_name='ce_rack' THEN
  IF TG_OP='UPDATE' AND NEW.reserve IS DISTINCT FROM OLD.reserve THEN
   IF OLD.reserve IS NOT NULL OR NEW.reserve IS NULL OR (NEW.rack,NEW.stage,NEW.event,NEW.qc) IS DISTINCT FROM (OLD.rack,OLD.stage,OLD.event,OLD.qc) THEN RAISE EXCEPTION 'Rak cadangan Event tidak dapat ditimpa'; END IF;
   LOCK TABLE public.inventory IN SHARE ROW EXCLUSIVE MODE;
   IF EXISTS(SELECT FROM public.inventory WHERE location_id=NEW.reserve AND qty_on_hand<>0)
    OR EXISTS(SELECT FROM public.ce_rack WHERE NEW.reserve IN(rack,stage,reserve))
    OR NOT EXISTS(SELECT FROM public.locations l JOIN public.locations d ON d.area_id=l.area_id JOIN public.stock_areas a ON a.id=l.area_id JOIN public.pos_event_p0 e ON e.wh=a.warehouse_id WHERE l.id=NEW.reserve AND d.id=NEW.rack AND e.id=NEW.event AND upper(a.area_type::text)=NEW.qc AND l.is_active AND a.is_active AND e.state='approved')
    THEN RAISE EXCEPTION 'Rak cadangan harus kosong dan sesuai QC Event';END IF;
   RETURN NEW;
  END IF;
  IF TG_OP='INSERT' AND NEW.reserve IS NOT NULL THEN RAISE EXCEPTION 'Siapkan cadangan setelah rak utama tersedia'; END IF;
  IF EXISTS(SELECT FROM public.ce_rack WHERE reserve IN(NEW.rack,NEW.stage)) THEN RAISE EXCEPTION 'Lokasi sudah menjadi cadangan Event';END IF;
 END IF;
 if tg_table_name='ce_gate' then$x$);
END $p$;
-- Existing regular stock readers exclude reserve just as they exclude Event sell and receiving racks.
DO $p$
DECLARE f regprocedure;s text;d text;name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['wms_pos_store_v1(text,jsonb)','wms_display_control_v1(boolean)','wms_pos_focus_rows_v1(uuid,uuid)','wms_outbound_assert_qc_v2(uuid,uuid,text,text,text)','wms_outbound_batch_catalog_qc_v2(text,text,text,text,text)'] LOOP
  f:=to_regprocedure('public.'||name);
  IF f IS NULL THEN RAISE EXCEPTION 'Regular location exclusion missing: %',name;END IF;
  s:=pg_get_functiondef(f);d:=regexp_replace(s,'cr\.rack\s*,\s*cr\.stage','cr.rack,cr.stage,cr.reserve','g');d:=regexp_replace(d,'er\.rack\s*=\s*l\.id\s+OR\s+er\.stage\s*=\s*l\.id','er.rack=l.id OR er.stage=l.id OR er.reserve=l.id','g');
  IF s=d THEN RAISE EXCEPTION 'Regular location exclusion baseline mismatch: %',name;END IF;
  EXECUTE d;
 END LOOP;
END $p$;
-- Read-only refill quantities, preserving original display, available source and correction semantics.
DO $p$
DECLARE f regprocedure:='public.ce_refill_snapshot_v1(uuid,uuid,uuid)'::regprocedure;s text:=pg_get_functiondef(f);needle text:='r.rack,r.stage'; needle2 text:='coalesce(s.qty,0) main';
BEGIN
 IF strpos(s,needle)=0 OR strpos(s,needle2)=0 OR strpos(s,'public.ce_correction_held_v1(eid,a.variant,a.qc,''stage'')')=0 THEN RAISE EXCEPTION 'Refill snapshot baseline mismatch';END IF;
 s:=replace(s,needle,'r.rack,r.stage,r.reserve');
 s:=replace(s,needle2,'greatest(0,coalesce((SELECT i.qty_on_hand FROM public.inventory i WHERE i.location_id=a.reserve AND i.variant_id=a.variant),0)-public.ce_correction_held_v1(eid,a.variant,a.qc,''reserve''))::integer reserve, coalesce(s.qty,0) main');
 s:=replace(s,'public.ce_correction_held_v1(eid,a.variant,a.qc,''stage''))::integer blocked','public.ce_correction_held_v1(eid,a.variant,a.qc,''stage'')+public.ce_correction_held_v1(eid,a.variant,a.qc,''reserve''))::integer blocked');
 IF strpos(s,'''reserve''))::integer blocked')=0 THEN RAISE EXCEPTION 'Refill hold baseline mismatch';END IF;EXECUTE s;
END $p$;
-- Extend existing correction ledger to reserve without changing transit or display procedure.
ALTER TABLE public.ce_transfer_correction_v1 DROP CONSTRAINT ce_transfer_correction_v1_bucket_check, ADD CONSTRAINT ce_transfer_correction_v1_bucket_check CHECK(bucket IN ('transit','stage','sell','reserve'));
ALTER TABLE public.ce_transfer_correction_v1 DROP CONSTRAINT ce_transfer_correction_v1_check3, ADD CONSTRAINT ce_transfer_correction_v1_check3 CHECK(status<>'dispatch' OR (bucket IN ('stage','sell','reserve') AND return_transfer IS NOT NULL));
DO $p$
DECLARE s text:=pg_get_functiondef('public.wms_event_transfer_correction_v1(text,jsonb)'::regprocedure);
BEGIN
 IF strpos(s,'stage_loc uuid; sell_loc uuid;')=0 OR strpos(s,'rr.stage,rr.rack,cp.line IS NOT NULL displayed')=0 OR strpos(s,'''correction_doc'',EXISTS')=0 THEN RAISE EXCEPTION 'Correction baseline mismatch';END IF;
 s:=replace(s,'stage_loc uuid; sell_loc uuid;','stage_loc uuid; sell_loc uuid; reserve_loc uuid;');
 s:=replace(s,'rr.stage,rr.rack,cp.line IS NOT NULL displayed','rr.stage,rr.rack,rr.reserve,cp.line IS NOT NULL displayed');
 s:=replace(s,'x.bucket IN (''stage'',''sell'')','x.bucket IN (''stage'',''sell'',''reserve'')');
 s:=replace(s,'''correction_doc'',EXISTS',$x$'at_reserve',CASE WHEN b.displayed THEN greatest(0,least(b.received-coalesce((SELECT sum(x.qty) FROM public.ce_transfer_correction_v1 x WHERE x.line=b.id AND x.bucket IN ('stage','sell','reserve') AND x.status<>'rejected'),0),coalesce((SELECT i.qty_on_hand FROM public.inventory i WHERE i.location_id=b.reserve AND i.variant_id=b.variant_id),0)-public.ce_correction_held_v1(eid,b.variant_id,upper(b.qc::text),'reserve'))) ELSE 0 END,
   'correction_doc',EXISTS$x$);
 s:=replace(s,'rr2.stage,rr2.rack INTO STRICT stage_loc,sell_loc','rr2.stage,rr2.rack,rr2.reserve INTO STRICT stage_loc,sell_loc,reserve_loc');
 s:=replace(s,'bucket NOT IN (''transit'',''stage'',''sell'')','bucket NOT IN (''transit'',''stage'',''sell'',''reserve'')');
 s:=replace(s,'(bucket=''sell'') IS DISTINCT FROM EXISTS','(bucket IN (''sell'',''reserve'')) IS DISTINCT FROM EXISTS');
 s:=replace(s,'CASE WHEN bucket=''sell'' THEN sell_loc ELSE stage_loc END','CASE WHEN bucket=''sell'' THEN sell_loc WHEN bucket=''reserve'' THEN reserve_loc ELSE stage_loc END');
 s:=replace(s,'c.bucket NOT IN (''stage'',''sell'')','c.bucket NOT IN (''stage'',''sell'',''reserve'')');
 s:=replace(s,'CASE WHEN c.bucket=''sell'' THEN sell_loc ELSE stage_loc END','CASE WHEN c.bucket=''sell'' THEN sell_loc WHEN c.bucket=''reserve'' THEN reserve_loc ELSE stage_loc END');
 IF strpos(s,'INSERT INTO public.ce_permit VALUES(txid_current(),stage_loc,l.variant_id,-q);')=0 THEN RAISE EXCEPTION 'Correction dispatch baseline mismatch';END IF;
 s:=replace(s,'INSERT INTO public.ce_permit VALUES(txid_current(),stage_loc,l.variant_id,-q);','IF c.bucket=''sell'' THEN loc:=stage_loc;END IF; INSERT INTO public.ce_permit VALUES(txid_current(),loc,l.variant_id,-q);');
 s:=replace(s,'''from_location_id'',stage_loc,''qty'',q,''confirmed'',true)),''Koreksi Event ''','''from_location_id'',loc,''qty'',q,''confirmed'',true)),''Koreksi Event ''');
 IF strpos(s,'reserve_loc INTO')>0 OR strpos(s,'rr2.reserve INTO STRICT stage_loc,sell_loc,reserve_loc')=0 OR strpos(s,'''from_location_id'',loc,''qty'',q,''confirmed'',true)),''Koreksi Event ''')=0 THEN RAISE EXCEPTION 'Correction reserve branch incomplete';END IF;
 EXECUTE s;
END $p$;
-- Event plan and existing closing checks include dedicated reserve and return documents.
DO $p$
DECLARE s text:=pg_get_functiondef('public.wms_clearance_admin_v3(text,jsonb)'::regprocedure);needle text:='''stage_stock'',(SELECT';
BEGIN
 IF strpos(s,needle)=0 OR strpos(s,'b.from_location_id=r.stage')=0 OR strpos(s,'i.location_id IN (r.rack,r.stage)')=0 THEN RAISE EXCEPTION 'Event close baseline mismatch';END IF;
 s:=replace(s,needle,$x$'reserve_racks',(SELECT coalesce(jsonb_agg(jsonb_build_object('rack',r.reserve,'qc',r.qc,'code',l.code)),'[]') FROM public.ce_rack r JOIN public.locations l ON l.id=r.reserve WHERE r.event=eid),
 'reserve_stock',(SELECT coalesce(jsonb_agg(jsonb_build_object('sku',pv.sku,'variant',i.variant_id,'rack',r.reserve,'rack_code',l.code,'qc',r.qc,'qty',i.qty_on_hand)),'[]') FROM public.ce_rack r JOIN public.inventory i ON i.location_id=r.reserve AND i.qty_on_hand>0 JOIN public.product_variants pv ON pv.id=i.variant_id JOIN public.locations l ON l.id=r.reserve WHERE r.event=eid),
 'stage_stock',(SELECT$x$);
 s:=replace(s,'b.from_location_id=r.stage','b.from_location_id IN(r.stage,r.reserve)');
 s:=replace(s,'i.location_id IN (r.rack,r.stage)','i.location_id IN (r.rack,r.stage,r.reserve)');
 EXECUTE s;
END $p$;
DO $p$
DECLARE f regprocedure:=to_regprocedure('public.wms_clearance_readiness_v1(text,jsonb)');s text;
BEGIN
 IF f IS NULL THEN RAISE EXCEPTION 'Readiness missing';END IF;
 s:=pg_get_functiondef(f);
 IF strpos(s,'i.location_id IN (r.rack,r.stage)')=0 OR strpos(s,'b.from_location_id=r.stage')=0 THEN RAISE EXCEPTION 'Readiness baseline mismatch';END IF;
 EXECUTE replace(replace(s,'i.location_id IN (r.rack,r.stage)','i.location_id IN (r.rack,r.stage,r.reserve)'),'b.from_location_id=r.stage','b.from_location_id IN(r.stage,r.reserve)');
END $p$;
-- Also block close at phase transition (defense in depth).
CREATE FUNCTION public.ce_reserve_phase_guard_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF NEW.phase='closed' AND (EXISTS(SELECT FROM public.ce_rack r JOIN public.inventory i ON i.location_id=r.reserve WHERE r.event=NEW.event AND i.qty_on_hand<>0) OR EXISTS(SELECT FROM public.ce_rack r JOIN public.wms_interwarehouse_transfer_lines l ON l.from_location_id=r.reserve JOIN public.wms_interwarehouse_transfers d ON d.id=l.transfer_id WHERE r.event=NEW.event AND d.status<>'RECEIVED')) THEN RAISE EXCEPTION 'Selesaikan stok dan kiriman balik Cadangan Lt. 3';END IF;
 RETURN NEW;
END $f$;
CREATE TRIGGER ce_reserve_phase_guard_v1 BEFORE UPDATE OF phase ON public.ce_r3_mode FOR EACH ROW EXECUTE FUNCTION public.ce_reserve_phase_guard_v1();
REVOKE ALL ON FUNCTION public.ce_reserve_phase_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
-- Separate scoped API for new operations; existing legacy refill and POS checkout unchanged.
CREATE FUNCTION public.wms_event_reserve_v1(op text,p jsonb DEFAULT '{}'::jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid();who text;w uuid;main_wh uuid;eid uuid;phase text;boss boolean;canmove boolean;snapshot jsonb;req uuid;old public.ce_reserve_request_v1%ROWTYPE;r record;item jsonb;ref uuid;rr public.ce_rack%ROWTYPE;x record;v_id uuid;q int;display_q int;reserve_q int;available int;loc uuid;area uuid;reserve_code text;codes jsonb;ans jsonb;result jsonb:='[]';
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF a IS NULL OR who IS NULL OR who NOT IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Akses Event tidak tersedia'; END IF;
 SELECT warehouse_id INTO STRICT w FROM public.wms_warehouse_config WHERE warehouse_key='STORE';
 SELECT warehouse_id INTO STRICT main_wh FROM public.wms_warehouse_config WHERE warehouse_key='UTAMA';
 boss:=who IN ('owner','admin') AND coalesce(public.wms_can_operate(w),false);
 canmove:=who IN ('owner','admin','warehouse_manager','warehouse_staff') AND coalesce(public.wms_can_operate(w),false);
 IF op='list' THEN
  snapshot:=public.wms_clearance_refill_v1('list','{}');eid:=(snapshot->>'event')::uuid;
  RETURN snapshot||jsonb_build_object('reserveReady',eid IS NOT NULL AND EXISTS(SELECT FROM public.ce_rack WHERE event=eid) AND NOT EXISTS(SELECT FROM public.ce_rack WHERE event=eid AND reserve IS NULL),'canSetup',boss,'canMove',canmove);
 END IF;
 IF NOT canmove OR op NOT IN ('setup','allocate','move','return_reserve') OR (op<>'move' AND NOT boss) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses tindakan cadangan tidak diizinkan';END IF;
 PERFORM public.wms_require_live();
 eid:=(p->>'id')::uuid;req:=(p->>'request')::uuid;
 IF eid IS NULL OR req IS NULL THEN RAISE EXCEPTION 'Event dan permintaan wajib';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));PERFORM pg_advisory_xact_lock(hashtextextended('ce-reserve:'||req::text,0));
 SELECT * INTO old FROM public.ce_reserve_request_v1 WHERE id=req;
 IF FOUND THEN IF old.actor<>a OR old.event<>eid OR old.op<>op OR old.payload<>p THEN RAISE EXCEPTION 'Nomor permintaan sudah dipakai';END IF;RETURN old.result;END IF;
 SELECT m.phase INTO STRICT phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE m.event=eid AND e.wh=w AND e.state='approved' FOR UPDATE OF m;
 IF op='return_reserve' THEN
  IF phase<>'closing' OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR EXISTS(SELECT FROM public.ce_shift WHERE event=eid AND closed IS NULL) OR EXISTS(SELECT FROM public.ce_r3_attempt WHERE event=eid AND state IN ('prepared','paid_pending')) THEN RAISE EXCEPTION 'Tutup semua shift dan pembayaran dahulu';END IF;
  loc:=(p->>'rack')::uuid;v_id:=(p->>'variant')::uuid;q:=(p->>'qty')::int;
  SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND reserve=loc;
  SELECT qty_on_hand INTO STRICT available FROM public.inventory WHERE location_id=loc AND variant_id=v_id FOR UPDATE;
  IF q IS NULL OR q<1 OR q<>available OR public.ce_correction_held_v1(eid,v_id,rr.qc,'reserve')>0 THEN RAISE EXCEPTION 'Qty harus cocok dengan saldo fisik cadangan dan tidak ada koreksi tertunda';END IF;
  INSERT INTO public.ce_permit VALUES(txid_current(),loc,v_id,-q);
  ans:=public.wms_dispatch_transfer_v63(req,w,main_wh,jsonb_build_array(jsonb_build_object('variant_id',v_id,'from_location_id',loc,'qty',q,'confirmed',true)),'Sisa EVENT '||eid::text);
 ELSE
  IF phase NOT IN ('prepared','active') OR NOT EXISTS(SELECT FROM public.pos_event_p0 WHERE id=eid AND ends>now()) THEN RAISE EXCEPTION 'Event tidak menerima stok';END IF;
  IF op='setup' THEN
   FOR r IN SELECT * FROM public.ce_rack WHERE event=eid AND reserve IS NULL ORDER BY qc FOR UPDATE LOOP
    SELECT area_id INTO STRICT area FROM public.locations WHERE id=r.rack;
    reserve_code:='EVENT-'||upper(left(replace(eid::text,'-',''),8))||'-'||CASE WHEN r.qc='NORMAL' THEN 'N' ELSE 'D' END||'-L3';
    IF EXISTS(SELECT FROM public.locations WHERE area_id=area AND locations.code=reserve_code) THEN RAISE EXCEPTION 'Kode rak cadangan sudah ada';END IF;
    codes:=public.wms_v676_rack_save(area,jsonb_build_array(jsonb_build_object('code',reserve_code,'name',reserve_code)));
    SELECT (j->>'id')::uuid INTO STRICT loc FROM jsonb_array_elements(codes) j WHERE j->>'code'=reserve_code;
    UPDATE public.ce_rack SET reserve=loc WHERE rack=r.rack;
   END LOOP;
   ans:=jsonb_build_object('status','ready');
  ELSE
   IF EXISTS(SELECT FROM public.ce_rack WHERE event=eid AND reserve IS NULL) OR NOT EXISTS(SELECT FROM public.ce_rack WHERE event=eid) THEN RAISE EXCEPTION 'Siapkan rak cadangan Lt. 3 dahulu';END IF;
   IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Pilih 1–200 baris';END IF;
   IF op='allocate' THEN
    IF EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j GROUP BY j->>'line' HAVING count(*)>1) THEN RAISE EXCEPTION 'Baris ganda';END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(p->'lines') LOOP
     IF item->'inspected' IS DISTINCT FROM 'true'::jsonb OR coalesce(item->>'display_qty','')!~'^\d+$' OR coalesce(item->>'reserve_qty','')!~'^\d+$' THEN RAISE EXCEPTION 'Cek fisik dan jumlah alokasi wajib';END IF;
     display_q:=(item->>'display_qty')::int;reserve_q:=(item->>'reserve_qty')::int;
     SELECT * INTO STRICT x FROM public.ce_r3_incoming(eid) WHERE line=(item->>'line')::uuid AND rack=(item->>'rack')::uuid;
     SELECT * INTO STRICT rr FROM public.ce_rack WHERE rack=x.rack AND event=eid;
     IF display_q::bigint+reserve_q::bigint<>x.qty OR x.qty<1 OR (x.qc='NORMAL' AND item->'slow' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'Jumlah alokasi atau konfirmasi kondisi tidak cocok';END IF;
     SELECT qty_on_hand INTO STRICT available FROM public.inventory WHERE variant_id=x.variant AND location_id=x.stage FOR UPDATE;
     IF available-public.ce_correction_held_v1(eid,x.variant,x.qc,'stage')<x.qty THEN RAISE EXCEPTION 'Saldo penerimaan berubah atau ditahan koreksi';END IF;
     ref:=md5(req::text||':'||x.line::text)::uuid;
     INSERT INTO public.ce_pass VALUES(x.line,ref);
     IF display_q>0 THEN
      INSERT INTO public.ce_permit VALUES(txid_current(),x.stage,x.variant,-display_q),(txid_current(),rr.rack,x.variant,display_q);
      PERFORM public.wms_post_rack_transfer_v63(md5(ref::text||':display')::uuid,w,jsonb_build_array(jsonb_build_object('variant_id',x.variant,'from_location_id',rr.stage,'to_location_id',rr.rack,'qty',display_q,'confirmed',true)),NULL,'Event alokasi Display Lt. 1');
     END IF;
     IF reserve_q>0 THEN
      INSERT INTO public.ce_permit VALUES(txid_current(),x.stage,x.variant,-reserve_q),(txid_current(),rr.reserve,x.variant,reserve_q);
      PERFORM public.wms_post_rack_transfer_v63(md5(ref::text||':reserve')::uuid,w,jsonb_build_array(jsonb_build_object('variant_id',x.variant,'from_location_id',rr.stage,'to_location_id',rr.reserve,'qty',reserve_q,'confirmed',true)),NULL,'Event alokasi Cadangan Lt. 3');
     END IF;
     IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Mutasi alokasi belum lengkap';END IF;
     INSERT INTO public.ce_log(req,event,actor,action,body,result) VALUES(ref,eid,a,'receive',item,jsonb_build_object('display',display_q,'reserve',reserve_q,'qty',x.qty));
     result:=result||jsonb_build_array(jsonb_build_object('line',x.line,'ok',true));
    END LOOP;
   ELSE
    IF EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j GROUP BY j->>'variant',j->>'qc' HAVING count(*)>1) THEN RAISE EXCEPTION 'SKU × QC ganda';END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(p->'lines') LOOP
     IF item->'confirmed' IS DISTINCT FROM 'true'::jsonb OR coalesce(item->>'qty','')!~'^[1-9][0-9]*$' THEN RAISE EXCEPTION 'Periksa fisik dan qty aktual';END IF;
     v_id:=(item->>'variant')::uuid;q:=(item->>'qty')::int;
     SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc=item->>'qc';
     IF NOT EXISTS(SELECT FROM public.ce_r3_label l JOIN public.product_variants v ON v.id=l.variant JOIN public.products b ON b.id=v.product_id WHERE l.event=eid AND l.variant=v_id AND l.qc=rr.qc AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)) THEN RAISE EXCEPTION 'SKU/QC belum layak jual';END IF;
     SELECT qty_on_hand INTO STRICT available FROM public.inventory WHERE location_id=rr.reserve AND variant_id=v_id FOR UPDATE;
     IF q>available-public.ce_correction_held_v1(eid,v_id,rr.qc,'reserve') OR public.ce_correction_held_v1(eid,v_id,rr.qc,'sell')>0 THEN RAISE EXCEPTION 'Saldo cadangan kurang atau ada koreksi';END IF;
     IF coalesce((SELECT qty_on_hand FROM public.inventory WHERE location_id=rr.rack AND variant_id=v_id),0)>(item->>'expected_display')::int OR item->>'expected_display' IS NULL THEN RAISE EXCEPTION 'Display sudah bertambah, muat ulang draf';END IF;
     ref:=md5(req::text||':'||v_id::text||':'||rr.qc)::uuid;
     INSERT INTO public.ce_permit VALUES(txid_current(),rr.reserve,v_id,-q),(txid_current(),rr.rack,v_id,q);
     PERFORM public.wms_post_rack_transfer_v63(ref,w,jsonb_build_array(jsonb_build_object('variant_id',v_id,'from_location_id',rr.reserve,'to_location_id',rr.rack,'qty',q,'confirmed',true)),NULL,'Event refill Cadangan Lt. 3 ke Display Lt. 1');
     IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Mutasi refill belum lengkap';END IF;
     result:=result||jsonb_build_array(jsonb_build_object('line',v_id::text||'|'||rr.qc,'ok',true));
    END LOOP;
   END IF;
   ans:=jsonb_build_object('status','POSTED','results',result);
  END IF;
 END IF;
 IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Mutasi belum lengkap';END IF;
 ans:=ans||jsonb_build_object('request',req);
 INSERT INTO public.ce_reserve_request_v1(id,event,actor,op,payload,result) VALUES(req,eid,a,op,p,ans);
 RETURN ans;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_reserve_v1(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_reserve_v1(text,jsonb) TO authenticated;
COMMIT;
