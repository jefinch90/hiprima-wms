BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
CREATE TABLE public.ce_close_short_batch_v1(
 id uuid PRIMARY KEY,event uuid NOT NULL REFERENCES public.pos_event_p0(id),docs uuid[] NOT NULL,
 mode text NOT NULL CHECK(mode IN ('no_physical','return_source')),snapshot jsonb NOT NULL,counts jsonb NOT NULL,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 5 AND 500),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','closed','rejected')),
 requester uuid NOT NULL REFERENCES public.profiles(id),requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 approver uuid REFERENCES public.profiles(id),decided_at timestamptz,decision_note text);
CREATE TABLE public.ce_close_short_action_v1(
 id uuid PRIMARY KEY,event uuid NOT NULL REFERENCES public.pos_event_p0(id),actor uuid NOT NULL REFERENCES public.profiles(id),
 op text NOT NULL,payload jsonb NOT NULL,result jsonb NOT NULL,created_at timestamptz DEFAULT clock_timestamp());
ALTER TABLE public.ce_close_short_batch_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ce_close_short_action_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_close_short_batch_v1,public.ce_close_short_action_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ce_close_short_snapshot_v1(eid uuid,ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
 WITH lines AS (
 SELECT t.id doc,t.transfer_no transfer,t.status,l.id line,l.variant_id variant,l.from_location_id location,v.sku,upper(l.qc::text) qc,
 loc.code rack,l.qty sent,l.partial_received_qty received,l.qty-l.partial_received_qty remain,
 (loc.is_active AND sa.is_active AND sa.warehouse_id=t.source_warehouse_id AND upper(sa.area_type::text)=upper(l.qc::text)) valid,
 (l.receive_movement_no IS NOT NULL AND l.partial_received_qty=0) ambiguous
 FROM public.ce_refill_origin_v1 o JOIN public.wms_interwarehouse_transfers t ON t.id=o.transfer
 JOIN public.wms_warehouse_config wc ON wc.warehouse_id=t.source_warehouse_id AND wc.warehouse_key='UTAMA'
 JOIN public.pos_event_p0 e ON e.id=o.event AND e.wh=t.destination_warehouse_id
 JOIN public.wms_interwarehouse_transfer_lines l ON l.transfer_id=t.id JOIN public.product_variants v ON v.id=l.variant_id
 JOIN public.locations loc ON loc.id=l.from_location_id JOIN public.stock_areas sa ON sa.id=loc.area_id
 WHERE o.event=eid AND t.status='IN_TRANSIT' AND (ids IS NULL OR t.id=ANY(ids))
 ), docs AS (
 SELECT doc,transfer,status,sum(sent) sent,sum(received) received,sum(remain) remain,
 bool_or(ambiguous) OR EXISTS(SELECT FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE l.transfer_id=lines.doc AND c.status<>'rejected')
 OR EXISTS(SELECT FROM public.wms_combined_receive_draft_v1 z JOIN public.wms_interwarehouse_transfer_lines l ON l.id=z.line_id WHERE l.transfer_id=lines.doc)
 OR EXISTS(SELECT FROM public.wms_transfer_inspections_v63 i WHERE i.transfer_id=lines.doc AND i.outcome='ISSUE' AND i.acknowledged_at IS NULL)
 OR EXISTS(SELECT FROM public.ce_r3_incoming(eid) n WHERE n.transfer=lines.transfer)
 OR EXISTS(SELECT FROM public.ce_close_short_batch_v1 b WHERE b.event=eid AND b.status='pending' AND lines.doc=ANY(b.docs))
 blocked,
 coalesce(jsonb_agg(to_jsonb(lines) ORDER BY sku,qc,line) FILTER(WHERE remain>0),'[]') lines
 FROM lines GROUP BY doc,transfer,status HAVING sum(remain)>0
 ), src AS (
 SELECT l.variant,l.location,l.sku,l.qc,l.rack,sum(l.remain) remain,coalesce(i.qty_on_hand,0) balance,i.updated_at version,
 bool_and(l.valid) AND i.variant_id IS NOT NULL valid
 FROM lines l LEFT JOIN public.inventory i ON i.variant_id=l.variant AND i.location_id=l.location
 WHERE l.remain>0 GROUP BY l.variant,l.location,l.sku,l.qc,l.rack,i.qty_on_hand,i.updated_at,i.variant_id
 )
 SELECT jsonb_build_object('docs',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY transfer) FROM docs d),'[]'),
 'sources',coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY variant,location) FROM src s),'[]'),
 'sent',coalesce((SELECT sum(sent) FROM docs),0),'received',coalesce((SELECT sum(received) FROM docs),0),'remain',coalesce((SELECT sum(remain) FROM docs),0))
$f$;
REVOKE ALL ON FUNCTION public.ce_close_short_snapshot_v1(uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_event_close_short_v1(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE a uuid:=auth.uid(); who text; eid uuid:=(p->>'id')::uuid; req uuid; main_wh uuid; store_wh uuid;
 ids uuid[]; snap jsonb; stored jsonb; answer jsonb;b public.ce_close_short_batch_v1%ROWTYPE; old public.ce_close_short_action_v1%ROWTYPE;
 r record; d record; mode text; counts jsonb; memo text; current_phase text; physical int; mv bigint;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF a IS NULL OR who IS NULL OR who NOT IN ('owner','admin') OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>200000 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses Owner/Admin diperlukan';END IF;
 SELECT w.id INTO STRICT main_wh FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE c.warehouse_key='UTAMA';
 SELECT w.id INTO STRICT store_wh FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE c.warehouse_key='STORE';
 IF NOT coalesce(public.wms_can_operate(main_wh),false) OR NOT coalesce(public.wms_can_operate(store_wh),false) THEN RAISE EXCEPTION 'Akses kedua gudang diperlukan';END IF;
 SELECT m.phase INTO STRICT current_phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE m.event=eid AND e.wh=store_wh;
 IF op='list' THEN
 RETURN public.ce_close_short_snapshot_v1(eid,NULL)||jsonb_build_object('event',eid,'actor',a,'owner',who='owner','batches',
 coalesce((SELECT jsonb_agg(to_jsonb(x)||jsonb_build_object('requester_name',u.full_name,'approver_name',v.full_name) ORDER BY requested_at DESC)
 FROM (SELECT * FROM public.ce_close_short_batch_v1 WHERE event=eid ORDER BY requested_at DESC LIMIT 100) x JOIN public.profiles u ON u.id=x.requester LEFT JOIN public.profiles v ON v.id=x.approver),'[]'));
 END IF;
 IF current_phase NOT IN ('prepared','active','closing') THEN RAISE EXCEPTION 'Event sudah ditutup';END IF;
 IF op IN ('preview','submit') THEN
 IF jsonb_typeof(p->'docs') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Pilih dokumen';END IF;
 SELECT array_agg(DISTINCT x::uuid ORDER BY x::uuid) INTO ids FROM jsonb_array_elements_text(p->'docs') x;
 IF coalesce(cardinality(ids),0) NOT BETWEEN 1 AND 10 OR cardinality(ids)<>jsonb_array_length(p->'docs') THEN RAISE EXCEPTION 'Pilih 1-10 dokumen unik';END IF;
 IF op='preview' THEN
 snap:=public.ce_close_short_snapshot_v1(eid,ids);
 IF jsonb_array_length(snap->'docs')<>cardinality(ids) THEN RAISE EXCEPTION 'Dokumen berubah; muat ulang';END IF;
 RETURN snap;END IF;
 END IF;
 IF op NOT IN ('submit','approve','reject') THEN RAISE EXCEPTION 'Tindakan tidak dikenal';END IF;
 req:=(p->>'request')::uuid;
 IF req IS NULL THEN RAISE EXCEPTION 'Nomor permintaan wajib';END IF;
 PERFORM set_config('lock_timeout','2s',true);
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||store_wh,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-close-short:'||req,0));
 SELECT * INTO old FROM public.ce_close_short_action_v1 WHERE id=req;
 IF FOUND THEN
 IF old.actor<>a OR old.event<>eid OR old.op<>op OR old.payload<>p THEN RAISE EXCEPTION 'Nomor permintaan sudah digunakan';END IF;
 RETURN old.result;END IF;
 SELECT phase INTO STRICT current_phase FROM public.ce_r3_mode WHERE event=eid FOR SHARE;
 IF current_phase NOT IN ('prepared','active','closing') THEN RAISE EXCEPTION 'Event sudah ditutup';END IF;
 PERFORM public.wms_require_live();
 IF op='submit' THEN
 mode:=p->>'mode'; counts:=p->'counts';memo:=btrim(coalesce(p->>'reason',''));stored:=p->'snapshot';
 ELSE
 SELECT * INTO STRICT b FROM public.ce_close_short_batch_v1 WHERE id=(p->>'batch')::uuid AND event=eid FOR UPDATE;
 IF b.status<>'pending' OR (who='admin' AND b.requester=a) OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR length(btrim(coalesce(p->>'note',''))) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Perlu pemeriksaan fisik dan penyetuju berbeda (kecuali Owner)';END IF;
 IF op='reject' THEN
 UPDATE public.ce_close_short_batch_v1 SET status='rejected',approver=a,decided_at=clock_timestamp(),decision_note=p->>'note' WHERE id=b.id;
 answer:=jsonb_build_object('request',req,'status','rejected');
 INSERT INTO public.ce_close_short_action_v1(id,event,actor,op,payload,result) VALUES(req,eid,a,op,p,answer);RETURN answer;
 END IF;
 ids:=b.docs;mode:=b.mode;counts:=b.counts;memo:=b.reason;stored:=b.snapshot;
 -- Ignore only this pending request while calculating the locked fresh snapshot.
 UPDATE public.ce_close_short_batch_v1 SET status='closed' WHERE id=b.id;
 END IF;
 PERFORM 1 FROM public.wms_interwarehouse_transfers t WHERE t.id=ANY(ids) ORDER BY t.id FOR UPDATE;
 PERFORM 1 FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=ANY(ids) ORDER BY l.id FOR UPDATE;
 PERFORM 1 FROM public.inventory i WHERE EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=ANY(ids) AND l.qty>l.partial_received_qty AND i.variant_id=l.variant_id AND i.location_id=l.from_location_id) ORDER BY i.variant_id,i.location_id FOR UPDATE;
 snap:=public.ce_close_short_snapshot_v1(eid,ids);
 IF jsonb_array_length(snap->'docs')<>cardinality(ids) OR snap IS DISTINCT FROM stored OR EXISTS(SELECT FROM jsonb_to_recordset(snap->'docs') x(blocked boolean) WHERE blocked)
 OR EXISTS(SELECT FROM jsonb_to_recordset(snap->'sources') x(valid boolean) WHERE valid IS DISTINCT FROM true)
 OR mode NOT IN ('no_physical','return_source') OR mode IS NULL OR length(memo) NOT BETWEEN 5 AND 500 OR jsonb_typeof(counts) IS DISTINCT FROM 'object'
 OR (op='submit' AND p->'confirmed' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'Data berubah atau ada draf/koreksi terbuka. Muat ulang dan periksa fisik';END IF;
 FOR r IN SELECT * FROM jsonb_to_recordset(snap->'sources') s(variant uuid,location uuid,remain int,balance int) LOOP
 physical:=(counts->>(r.variant::text||':'||r.location::text))::int;
 IF physical IS DISTINCT FROM (r.balance+CASE WHEN mode='return_source' THEN r.remain ELSE 0 END) THEN RAISE EXCEPTION 'Hasil hitung fisik tidak cocok dengan jenis selisih';END IF;
 END LOOP;
 IF op='submit' THEN
 INSERT INTO public.ce_close_short_batch_v1(id,event,docs,mode,snapshot,counts,reason,requester) VALUES(req,eid,ids,mode,snap,counts,memo,a);
 answer:=jsonb_build_object('request',req,'batch',req,'status','pending','received_now',0);
 ELSE
 IF mode='return_source' THEN
 FOR r IN SELECT * FROM jsonb_to_recordset(snap->'sources') s(variant uuid,location uuid,remain int) LOOP
 UPDATE public.inventory SET qty_on_hand=qty_on_hand+r.remain,updated_at=now() WHERE variant_id=r.variant AND location_id=r.location;
 END LOOP;
 FOR r IN SELECT l.*,t.transfer_no FROM public.wms_interwarehouse_transfer_lines l JOIN public.wms_interwarehouse_transfers t ON t.id=l.transfer_id WHERE l.transfer_id=ANY(ids) AND l.qty>l.partial_received_qty ORDER BY l.id LOOP
 INSERT INTO public.stock_movements(movement_type,variant_id,to_location_id,quantity,reason,reference_no,notes,created_by) VALUES('transfer',r.variant_id,r.from_location_id,r.qty-r.partial_received_qty,'Event Transfer Correction Return',r.transfer_no,'Tutup Selisih '||b.id,a);
 END LOOP;
 END IF;
 FOR d IN SELECT * FROM jsonb_to_recordset(snap->'docs') x(doc uuid,transfer text,remain int,received int) LOOP
 INSERT INTO public.ce_correction_permit_v1 VALUES(txid_current(),d.doc);
 UPDATE public.wms_interwarehouse_transfers SET status='CLOSED_SHORT' WHERE id=d.doc;
 DELETE FROM public.ce_correction_permit_v1 WHERE tx=txid_current() AND doc=d.doc;
 INSERT INTO public.wms_transfer_partial_events(request_id,transfer_id,actor,action,payload,result) VALUES(md5(req::text||':'||d.doc)::uuid,d.doc,a,'close_short',jsonb_build_object('batch',b.id,'mode',mode,'note',memo,'expected_remaining',d.remain),jsonb_build_object('status','CLOSED_SHORT','transfer_no',d.transfer,'closed_short',d.remain,'received_now',0,'remaining',0));
 END LOOP;
 UPDATE public.ce_close_short_batch_v1 SET approver=a,decided_at=clock_timestamp(),decision_note=p->>'note' WHERE id=b.id;
 answer:=jsonb_build_object('request',req,'status','closed','documents',cardinality(ids),'closed_short',(snap->>'remain')::int,'received_preserved',(snap->>'received')::int,'returned_qty',CASE WHEN mode='return_source' THEN (snap->>'remain')::int ELSE 0 END);
 END IF;
 INSERT INTO public.ce_close_short_action_v1(id,event,actor,op,payload,result) VALUES(req,eid,a,op,p,answer);
 RETURN answer;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_close_short_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_close_short_v1(text,jsonb) TO authenticated;
COMMIT;
