BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='40s';
-- Shared QC draft across selected inter-warehouse documents, not stock.
CREATE TABLE public.wms_combined_receive_draft_v1(
 line_id uuid PRIMARY KEY REFERENCES public.wms_interwarehouse_transfer_lines(id),
 qty integer NOT NULL CHECK(qty>0),
 location uuid NOT NULL REFERENCES public.locations(id),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.wms_combined_receive_log_v1(
 request_id uuid PRIMARY KEY, actor uuid NOT NULL REFERENCES auth.users(id),
 warehouse_id uuid NOT NULL, docs uuid[] NOT NULL, op text NOT NULL CHECK(op IN ('scan','undo','post','reset_line')),
 payload jsonb NOT NULL, result jsonb NOT NULL, undo_of uuid UNIQUE REFERENCES public.wms_combined_receive_log_v1(request_id),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wms_combined_receive_draft_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_combined_receive_log_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_combined_receive_draft_v1,public.wms_combined_receive_log_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX wms_combined_receive_log_actor_idx ON public.wms_combined_receive_log_v1(actor,created_at DESC);
-- Enforce selection in the same source/destination and Event group; no access extension.
CREATE FUNCTION public.wms_combined_receive_scope_v1(p_docs uuid[]) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE w uuid; src uuid; ev uuid; n int;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff','operational_manager']::public.app_user_role[]);
 IF auth.uid() IS NULL OR cardinality(p_docs) NOT BETWEEN 1 AND 10 OR EXISTS(SELECT FROM unnest(p_docs) u GROUP BY u HAVING u IS NULL OR count(*)>1) THEN RAISE EXCEPTION 'Pilih 1–10 dokumen yang berbeda';END IF;
 SELECT d.destination_warehouse_id,d.source_warehouse_id,o.event INTO STRICT w,src,ev FROM public.wms_interwarehouse_transfers d LEFT JOIN public.ce_refill_origin_v1 o ON o.transfer=d.id WHERE d.id=p_docs[1];
 PERFORM public.wms_assert_warehouse_active(w);
 IF public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses gudang penerima ditolak';END IF;
 SELECT count(*) INTO n FROM public.wms_interwarehouse_transfers d LEFT JOIN public.ce_refill_origin_v1 o ON o.transfer=d.id WHERE d.id=ANY(p_docs) AND d.destination_warehouse_id=w AND d.source_warehouse_id=src AND o.event IS NOT DISTINCT FROM ev;
 IF n<>cardinality(p_docs) THEN RAISE EXCEPTION 'Pilih kiriman dengan gudang asal, tujuan dan Event yang sama';END IF;
 RETURN w;
END $f$;
CREATE FUNCTION public.wms_combined_receive_eligible_v1(p_doc uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
 SELECT EXISTS(SELECT FROM public.wms_interwarehouse_transfers d WHERE d.id=p_doc AND d.status='IN_TRANSIT'
 AND NOT EXISTS(SELECT FROM public.wms_transfer_inspections_v63 i WHERE i.transfer_id=d.id AND i.outcome='ISSUE')
 AND NOT EXISTS(SELECT FROM public.wms_transfer_partial_events pe WHERE pe.transfer_id=d.id AND pe.payload->>'smart_qc' IS DISTINCT FROM 'true')
 AND NOT EXISTS(SELECT FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE l.transfer_id=d.id AND c.status<>'rejected')
 AND NOT EXISTS(SELECT FROM public.ce_refill_origin_v1 o WHERE o.transfer=d.id AND NOT EXISTS(SELECT FROM public.ce_r3_mode m WHERE m.event=o.event AND m.phase IN ('prepared','active','closing'))))
$f$;
-- Ordinary receiving remains usable on other lines/docs. An unposted shared QC draft must be resolved first.
CREATE FUNCTION public.wms_combined_receive_guard_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
BEGIN
 IF (NEW.partial_received_qty IS DISTINCT FROM OLD.partial_received_qty OR NEW.receive_movement_no IS DISTINCT FROM OLD.receive_movement_no OR NEW.qty IS DISTINCT FROM OLD.qty)
 AND EXISTS(SELECT FROM public.wms_combined_receive_draft_v1 x WHERE x.line_id=OLD.id)
 THEN RAISE EXCEPTION 'Barang memiliki scan gabungan belum diposting. Selesaikan lewat Smart Scan Gabungan';END IF;
 RETURN NEW;
END $f$;
CREATE TRIGGER wms_combined_receive_guard_v1 BEFORE UPDATE OF partial_received_qty,receive_movement_no,qty ON public.wms_interwarehouse_transfer_lines FOR EACH ROW EXECUTE FUNCTION public.wms_combined_receive_guard_v1();
CREATE FUNCTION public.wms_combined_receive_doc_guard_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
BEGIN
 IF NEW.status IS DISTINCT FROM OLD.status AND EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines l JOIN public.wms_combined_receive_draft_v1 z ON z.line_id=l.id WHERE l.transfer_id=OLD.id) THEN RAISE EXCEPTION 'Masih ada draf scan gabungan. Selesaikan atau batalkan draf sebelum menutup surat jalan';END IF;
 RETURN NEW;
END $f$;
CREATE TRIGGER wms_combined_receive_doc_guard_v1 BEFORE UPDATE OF status ON public.wms_interwarehouse_transfers FOR EACH ROW EXECUTE FUNCTION public.wms_combined_receive_doc_guard_v1();
CREATE FUNCTION public.wms_combined_receive_state_v1(p_docs uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE w uuid;
BEGIN
 w:=public.wms_combined_receive_scope_v1(p_docs);
 RETURN jsonb_build_object('docs',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',d.id,'no',d.transfer_no,'status',d.status,'eligible',public.wms_combined_receive_eligible_v1(d.id),'event',o.event,'sent',x.sent,'received',x.received,'remaining',x.remaining,'ready',x.ready) ORDER BY d.dispatched_at,d.id)
 FROM public.wms_interwarehouse_transfers d LEFT JOIN public.ce_refill_origin_v1 o ON o.transfer=d.id CROSS JOIN LATERAL
 (SELECT coalesce(sum(l.qty),0) sent,coalesce(sum(CASE WHEN d.status='RECEIVED' THEN l.qty ELSE l.partial_received_qty END),0) received,
 coalesce(sum(CASE WHEN d.status='IN_TRANSIT' THEN l.qty-l.partial_received_qty ELSE 0 END),0) remaining,
 coalesce(sum(CASE WHEN public.wms_combined_receive_eligible_v1(d.id) AND z.qty=l.qty-l.partial_received_qty THEN z.qty ELSE 0 END),0) ready
 FROM public.wms_interwarehouse_transfer_lines l LEFT JOIN public.wms_combined_receive_draft_v1 z ON z.line_id=l.id WHERE l.transfer_id=d.id) x WHERE d.id=ANY(p_docs)),'[]'::jsonb),
 'lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l.id,'doc',d.id,'no',d.transfer_no,'sku',v.sku,'qc',l.qc,'sent',l.qty,'received',CASE WHEN d.status='RECEIVED' THEN l.qty ELSE l.partial_received_qty END,
 'remaining',CASE WHEN d.status='IN_TRANSIT' THEN l.qty-l.partial_received_qty ELSE 0 END,'checked',coalesce(z.qty,0),'rack',coalesce(dest.code,''),'ready',public.wms_combined_receive_eligible_v1(d.id) AND z.qty IS NOT NULL AND z.qty=l.qty-l.partial_received_qty,'eligible',public.wms_combined_receive_eligible_v1(d.id)) ORDER BY v.sku,l.qc,d.dispatched_at,l.id)
 FROM public.wms_interwarehouse_transfer_lines l JOIN public.wms_interwarehouse_transfers d ON d.id=l.transfer_id JOIN public.product_variants v ON v.id=l.variant_id LEFT JOIN public.wms_combined_receive_draft_v1 z ON z.line_id=l.id LEFT JOIN public.locations dest ON dest.id=z.location WHERE d.id=ANY(p_docs)),'[]'::jsonb),
 'operators',COALESCE((SELECT jsonb_agg(jsonb_build_object('actor',a.actor,'name',coalesce(p.full_name,'Petugas'),'at',a.at) ORDER BY a.at DESC) FROM (SELECT actor,max(created_at) at FROM public.wms_combined_receive_log_v1 WHERE warehouse_id=w AND docs&&p_docs AND op='scan' AND created_at>now()-interval '5 minutes' GROUP BY actor) a LEFT JOIN public.profiles p ON p.id=a.actor),'[]'::jsonb),
 'last_scan',(SELECT jsonb_build_object('request_id',e.request_id,'result',e.result) FROM public.wms_combined_receive_log_v1 e WHERE e.actor=auth.uid() AND e.op='scan' AND e.docs<@p_docs AND NOT EXISTS(SELECT FROM public.wms_combined_receive_log_v1 u WHERE u.undo_of=e.request_id) ORDER BY e.created_at DESC,e.request_id DESC LIMIT 1));
END $f$;
CREATE FUNCTION public.wms_combined_receive_action_v1(p_request uuid,p_docs uuid[],p_op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE a uuid:=auth.uid(); w uuid; sorted uuid[]; prev public.wms_combined_receive_log_v1%ROWTYPE; original public.wms_combined_receive_log_v1%ROWTYPE;
 v uuid; ev uuid; qc_choice text; code text; q int; loc uuid; rack_count int; opts jsonb; choices jsonb; qc_count int; sku_name text;
 available bigint; left_qty int; take_qty int; alloc jsonb:='[]'; result jsonb; r record; d record; lines jsonb; x jsonb; n bigint:=0; undo_id uuid;
BEGIN
 IF p_request IS NULL OR p_op NOT IN ('scan','undo','post','reset_line') OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>100000 THEN RAISE EXCEPTION 'Permintaan tidak sah';END IF;
 w:=public.wms_combined_receive_scope_v1(p_docs);
 SELECT array_agg(z ORDER BY z) INTO sorted FROM unnest(p_docs) z;
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM pg_advisory_xact_lock(hashtextextended('WMS:COMBINED:RECEIVE:'||w::text,0));
 -- Serialize with every original receipt/correction. Deterministic doc lock order.
 PERFORM 1 FROM public.wms_interwarehouse_transfers d1 WHERE d1.id=ANY(sorted) ORDER BY d1.id FOR UPDATE;
 SELECT * INTO prev FROM public.wms_combined_receive_log_v1 WHERE request_id=p_request;
 IF FOUND THEN
  IF prev.actor IS DISTINCT FROM a OR prev.warehouse_id IS DISTINCT FROM w OR prev.docs IS DISTINCT FROM sorted OR prev.op IS DISTINCT FROM p_op OR prev.payload IS DISTINCT FROM p THEN RAISE EXCEPTION 'Request ID sudah digunakan';END IF;
  RETURN prev.result;
 END IF;
 IF p_op='scan' THEN
  code:=p->>'code';qc_choice:=nullif(p->>'qc','');loc:=nullif(p->>'location','')::uuid;
  IF jsonb_typeof(p->'qty') IS DISTINCT FROM 'number' OR (p->>'qty')!~'^[1-9][0-9]{0,5}$' OR length(code)>120 OR public.wms_sku_search_key_v1(code)='' OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Scan dan qty fisik wajib valid';END IF;
  q:=(p->>'qty')::int;
  SELECT count(*),min(id::text)::uuid,min(sku) INTO qc_count,v,sku_name FROM public.product_variants pv WHERE public.wms_sku_code_eq_v1(pv.sku,code) OR public.wms_sku_code_eq_v1(pv.barcode,code);
  IF qc_count<>1 THEN RAISE EXCEPTION '%',CASE WHEN qc_count=0 THEN 'Barcode tidak ditemukan' ELSE 'Barcode ambigu di master. Cek SKU unik' END;END IF;
  SELECT count(DISTINCT l.qc),jsonb_agg(DISTINCT l.qc) INTO qc_count,choices FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=ANY(sorted) AND l.variant_id=v;
  IF qc_count=0 THEN RAISE EXCEPTION 'SKU tidak ada dalam surat jalan terpilih';END IF;
  IF qc_choice IS NULL AND qc_count>1 THEN RETURN jsonb_build_object('status','CHOOSE_QC','sku',sku_name,'options',choices);END IF;
  IF qc_choice IS NULL THEN SELECT min(l.qc) INTO qc_choice FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=ANY(sorted) AND l.variant_id=v;END IF;
  IF NOT EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=ANY(sorted) AND l.variant_id=v AND l.qc=qc_choice) THEN RAISE EXCEPTION 'Kondisi QC tidak sesuai surat jalan';END IF;
  SELECT o.event INTO ev FROM public.ce_refill_origin_v1 o WHERE o.transfer=sorted[1];
  SELECT count(*),jsonb_agg(jsonb_build_object('id',de.id,'code',de.code) ORDER BY de.code) INTO rack_count,opts
   FROM public.locations de JOIN public.stock_areas sa ON sa.id=de.area_id WHERE de.is_active AND sa.is_active AND sa.warehouse_id=w AND upper(sa.area_type::text)=qc_choice
    AND CASE WHEN ev IS NOT NULL THEN EXISTS(SELECT FROM public.ce_rack c WHERE c.event=ev AND c.qc=qc_choice AND c.stage=de.id) ELSE NOT EXISTS(SELECT FROM public.ce_rack c WHERE de.id IN(c.stage,c.rack,c.reserve)) END;
  IF rack_count=0 THEN RAISE EXCEPTION 'Rak penerimaan belum tersedia';END IF;
  IF loc IS NULL AND rack_count=1 THEN loc:=(opts->0->>'id')::uuid;END IF;
  IF loc IS NULL AND rack_count>1 THEN RETURN jsonb_build_object('status','CHOOSE_RACK','sku',sku_name,'qc',qc_choice,'options',opts);END IF;
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(opts) z WHERE (z->>'id')::uuid=loc) THEN RAISE EXCEPTION 'Rak tujuan tidak sesuai';END IF;
  IF ev IS NOT NULL AND NOT EXISTS(SELECT FROM public.ce_r3_label WHERE event=ev AND variant=v AND ce_r3_label.qc=qc_choice) THEN RAISE EXCEPTION 'SKU/QC belum terdaftar di Event';END IF;
  SELECT COALESCE(sum(l.qty-l.partial_received_qty-coalesce(z.qty,0)),0) INTO available
   FROM public.wms_interwarehouse_transfer_lines l LEFT JOIN public.wms_combined_receive_draft_v1 z ON z.line_id=l.id WHERE l.transfer_id=ANY(sorted) AND l.variant_id=v AND l.qc=qc_choice AND public.wms_combined_receive_eligible_v1(l.transfer_id) AND (z.location IS NULL OR z.location=loc);
  IF available<q THEN RAISE EXCEPTION 'Qty melebihi sisa yang bisa discan atau kiriman ditahan koreksi';END IF;
  left_qty:=q;
  FOR r IN SELECT l.id,l.transfer_id,l.qty-l.partial_received_qty-coalesce(z.qty,0) free,coalesce(z.qty,0) checked,l.qty-l.partial_received_qty remaining,d1.transfer_no,de.code rack_code
   FROM public.wms_interwarehouse_transfer_lines l JOIN public.wms_interwarehouse_transfers d1 ON d1.id=l.transfer_id LEFT JOIN public.wms_combined_receive_draft_v1 z ON z.line_id=l.id
   JOIN public.locations de ON de.id=loc WHERE l.transfer_id=ANY(sorted) AND l.variant_id=v AND l.qc=qc_choice AND public.wms_combined_receive_eligible_v1(l.transfer_id) AND l.qty-l.partial_received_qty>coalesce(z.qty,0) AND (z.location IS NULL OR z.location=loc)
   ORDER BY d1.dispatched_at,d1.id,l.id LOOP
   EXIT WHEN left_qty=0;
   take_qty:=least(left_qty,r.free);
   INSERT INTO public.wms_combined_receive_draft_v1 AS draft(line_id,qty,location) VALUES(r.id,take_qty,loc)
   ON CONFLICT(line_id) DO UPDATE SET qty=draft.qty+EXCLUDED.qty,updated_at=now();
   alloc:=alloc||jsonb_build_array(jsonb_build_object('line_id',r.id,'doc',r.transfer_id,'no',r.transfer_no,'qty',take_qty,'checked',r.checked+take_qty,'remaining',r.remaining,'rack',r.rack_code));left_qty:=left_qty-take_qty;
  END LOOP;
  IF left_qty<>0 THEN RAISE EXCEPTION 'Sisa kiriman berubah';END IF;
  result:=jsonb_build_object('status','SCANNED','request_id',p_request,'sku',sku_name,'qc',qc_choice,'qty',q,'allocations',alloc);
 ELSIF p_op='reset_line' THEN
  PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager']::public.app_user_role[]);
  IF length(btrim(coalesce(p->>'reason',''))) NOT BETWEEN 5 AND 500 OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Alasan dan konfirmasi pemeriksaan ulang wajib';END IF;
  SELECT z.qty INTO STRICT q FROM public.wms_combined_receive_draft_v1 z JOIN public.wms_interwarehouse_transfer_lines l ON l.id=z.line_id WHERE z.line_id=(p->>'line_id')::uuid AND l.transfer_id=ANY(sorted) FOR UPDATE OF z;
  IF q IS DISTINCT FROM (p->>'expected_qty')::int THEN RAISE EXCEPTION 'Draf berubah. Muat ulang';END IF;
  DELETE FROM public.wms_combined_receive_draft_v1 WHERE line_id=(p->>'line_id')::uuid;
  result:=jsonb_build_object('status','RESET','request_id',p_request,'qty',q);
 ELSIF p_op='undo' THEN
  undo_id:=(p->>'scan_id')::uuid;
  SELECT * INTO STRICT original FROM public.wms_combined_receive_log_v1 e WHERE e.request_id=undo_id AND e.actor=a AND e.op='scan' AND e.docs<@sorted;
  IF EXISTS(SELECT FROM public.wms_combined_receive_log_v1 e WHERE e.undo_of=undo_id) THEN RAISE EXCEPTION 'Scan sudah dibatalkan';END IF;
  IF EXISTS(SELECT FROM public.wms_combined_receive_log_v1 e WHERE e.actor=a AND e.op='scan' AND e.docs<@sorted AND (e.created_at,e.request_id)>(original.created_at,original.request_id) AND NOT EXISTS(SELECT FROM public.wms_combined_receive_log_v1 u WHERE u.undo_of=e.request_id)) THEN RAISE EXCEPTION 'Batalkan scan terakhir Anda dahulu';END IF;
  FOR r IN SELECT z.line_id,z.qty FROM jsonb_to_recordset(original.result->'allocations') z(line_id uuid,qty int) LOOP
   IF EXISTS(SELECT FROM public.wms_combined_receive_log_v1 e WHERE e.op='reset_line' AND e.payload->>'line_id'=r.line_id::text AND e.created_at>=original.created_at) THEN RAISE EXCEPTION 'Draf pernah dibatalkan. Cek ulang fisik';END IF;
   SELECT draft.qty INTO STRICT q FROM public.wms_combined_receive_draft_v1 draft WHERE draft.line_id=r.line_id FOR UPDATE;
   IF q<r.qty THEN RAISE EXCEPTION 'Barang sudah diterima atau draf berubah; undo ditolak';END IF;
   IF q=r.qty THEN DELETE FROM public.wms_combined_receive_draft_v1 WHERE line_id=r.line_id;
   ELSE UPDATE public.wms_combined_receive_draft_v1 SET qty=qty-r.qty,updated_at=now() WHERE line_id=r.line_id;END IF;
   n:=n+r.qty;
  END LOOP;
  result:=jsonb_build_object('status','UNDONE','request_id',p_request,'qty',n);
 ELSE
  IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 2000
  OR EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j WHERE jsonb_typeof(j)<>'object' OR j-ARRAY['line_id','qty']<>'{}'::jsonb OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR (j->>'qty')!~'^[1-9][0-9]{0,9}$')
  OR EXISTS(SELECT FROM jsonb_to_recordset(p->'lines') j(line_id uuid) GROUP BY j.line_id HAVING j.line_id IS NULL OR count(*)>1) THEN RAISE EXCEPTION 'Konfirmasi dan daftar baris lengkap wajib';END IF;
  IF EXISTS(SELECT FROM jsonb_to_recordset(p->'lines') j(line_id uuid,qty int) LEFT JOIN public.wms_interwarehouse_transfer_lines l ON l.id=j.line_id LEFT JOIN public.wms_combined_receive_draft_v1 z ON z.line_id=l.id
    WHERE l.id IS NULL OR NOT (l.transfer_id=ANY(sorted)) OR NOT public.wms_combined_receive_eligible_v1(l.transfer_id) OR z.qty IS DISTINCT FROM j.qty OR j.qty<>l.qty-l.partial_received_qty) THEN RAISE EXCEPTION 'Daftar siap terima sudah berubah. Muat ulang';END IF;
  FOR d IN SELECT d1.id,COALESCE(sum(l.qty-l.partial_received_qty),0) remaining FROM public.wms_interwarehouse_transfers d1 JOIN public.wms_interwarehouse_transfer_lines l ON l.transfer_id=d1.id WHERE d1.id=ANY(sorted) GROUP BY d1.id ORDER BY d1.id LOOP
   SELECT jsonb_agg(jsonb_build_object('line_id',l.id,'qty',j.qty,'location',z.location,'confirmed',true) ORDER BY l.id) INTO lines
   FROM jsonb_to_recordset(p->'lines') j(line_id uuid,qty int) JOIN public.wms_interwarehouse_transfer_lines l ON l.id=j.line_id JOIN public.wms_combined_receive_draft_v1 z ON z.line_id=l.id WHERE l.transfer_id=d.id;
   IF lines IS NULL THEN CONTINUE;END IF;
   -- Atomic within this transaction, restoring drafts if any original receipt fails.
   DELETE FROM public.wms_combined_receive_draft_v1 WHERE line_id IN(SELECT (j->>'line_id')::uuid FROM jsonb_array_elements(lines) j);
   x:=public.wms_post_smart_receive_v1(md5(p_request::text||':'||d.id::text)::uuid,d.id,lines,d.remaining);
   n:=n+(x->>'received_now')::bigint;alloc:=alloc||jsonb_build_array(x);
  END LOOP;
  IF n<=0 THEN RAISE EXCEPTION 'Tidak ada baris siap terima';END IF;
  result:=jsonb_build_object('status','POSTED','request_id',p_request,'qty',n,'receipts',alloc);
 END IF;
 INSERT INTO public.wms_combined_receive_log_v1(request_id,actor,warehouse_id,docs,op,payload,result,undo_of) VALUES(p_request,a,w,sorted,p_op,p,result,undo_id);
 RETURN result;
END $f$;
REVOKE ALL ON FUNCTION public.wms_combined_receive_scope_v1(uuid[]),public.wms_combined_receive_eligible_v1(uuid),public.wms_combined_receive_guard_v1(),public.wms_combined_receive_doc_guard_v1(),public.wms_combined_receive_state_v1(uuid[]),public.wms_combined_receive_action_v1(uuid,uuid[],text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_combined_receive_state_v1(uuid[]),public.wms_combined_receive_action_v1(uuid,uuid[],text,jsonb) TO authenticated;
COMMIT;
