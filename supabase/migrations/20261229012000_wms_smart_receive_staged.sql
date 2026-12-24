BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='40s';
-- Separate routine QC receipt from discrepancy correction; no historical data updates.
CREATE FUNCTION public.wms_smart_receive_state_v1(p_transfer_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE d public.wms_interwarehouse_transfers%ROWTYPE; eid uuid; ok boolean; why text;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff','operational_manager']::public.app_user_role[]);
 SELECT * INTO STRICT d FROM public.wms_interwarehouse_transfers WHERE id=p_transfer_id;
 PERFORM public.wms_assert_warehouse_active(d.destination_warehouse_id);
 IF public.wms_can_operate(d.destination_warehouse_id) IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses gudang tujuan ditolak'; END IF;
 SELECT event INTO eid FROM public.ce_refill_origin_v1 WHERE transfer=d.id;
 IF d.status<>'IN_TRANSIT' THEN why:='Dokumen sudah selesai';
 ELSIF EXISTS(SELECT FROM public.wms_transfer_inspections_v63 WHERE transfer_id=d.id AND outcome='ISSUE')
 OR EXISTS(SELECT FROM public.wms_transfer_partial_events pe WHERE pe.transfer_id=d.id AND pe.payload->>'smart_qc' IS DISTINCT FROM 'true')
 OR EXISTS(SELECT FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE l.transfer_id=d.id AND c.status<>'rejected') THEN why:='Dokumen memiliki koreksi. Gunakan alur koreksi yang sudah tersedia';
 ELSIF eid IS NOT NULL AND NOT EXISTS(SELECT FROM public.ce_r3_mode WHERE event=eid AND phase IN ('prepared','active','closing')) THEN why:='Event tidak menerima stok';
 END IF;
 ok:=why IS NULL;
 RETURN jsonb_build_object('status',d.status,'can_act',ok,'reason',why,'event',eid IS NOT NULL,
 'ambiguous_codes',COALESCE((WITH keys AS (
 SELECT DISTINCT public.wms_sku_search_key_v1(c.code) AS k FROM public.wms_interwarehouse_transfer_lines l JOIN public.product_variants v ON v.id=l.variant_id
 CROSS JOIN LATERAL (VALUES(v.sku),(v.barcode)) c(code) WHERE l.transfer_id=d.id AND public.wms_sku_search_key_v1(c.code)<>''
 ), catalog AS (SELECT v.id,public.wms_sku_search_key_v1(c.code) k FROM public.product_variants v CROSS JOIN LATERAL (VALUES(v.sku),(v.barcode)) c(code))
 SELECT jsonb_agg(k) FROM (SELECT keys.k FROM keys JOIN catalog USING(k) GROUP BY keys.k HAVING count(DISTINCT catalog.id)>1) ambiguity),'[]'::jsonb),
 'remaining',COALESCE((SELECT sum(qty-partial_received_qty) FROM public.wms_interwarehouse_transfer_lines WHERE transfer_id=d.id AND d.status='IN_TRANSIT'),0),
 'lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l.id,'variant',l.variant_id,'sku',v.sku,'barcode',v.barcode,'qc',l.qc,'sent',l.qty,
 'received',CASE WHEN d.status='RECEIVED' THEN l.qty ELSE l.partial_received_qty END,
 'remaining',CASE WHEN d.status='IN_TRANSIT' THEN l.qty-l.partial_received_qty ELSE 0 END,
 'from_rack',src.code,
 'racks',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',dest.id,'code',dest.code) ORDER BY dest.code)
   FROM public.locations dest JOIN public.stock_areas a ON a.id=dest.area_id
   WHERE dest.is_active AND a.is_active AND a.warehouse_id=d.destination_warehouse_id AND upper(a.area_type::text)=l.qc
   AND CASE WHEN eid IS NOT NULL THEN EXISTS(SELECT FROM public.ce_rack cr WHERE cr.event=eid AND cr.qc=l.qc AND cr.stage=dest.id)
   ELSE NOT EXISTS(SELECT FROM public.ce_rack cr WHERE dest.id IN(cr.stage,cr.rack,cr.reserve)) END),'[]'::jsonb))
 ORDER BY v.sku,l.qc,src.code,l.id) FROM public.wms_interwarehouse_transfer_lines l
 JOIN public.product_variants v ON v.id=l.variant_id JOIN public.locations src ON src.id=l.from_location_id WHERE l.transfer_id=d.id),'[]'::jsonb));
END $f$;
CREATE FUNCTION public.wms_post_smart_receive_v1(p_request_id uuid,p_transfer_id uuid,p_lines jsonb,p_expected_remaining bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE a uuid:=auth.uid(); d public.wms_interwarehouse_transfers%ROWTYPE; old public.wms_transfer_partial_events%ROWTYPE;
 eid uuid; r record; rem bigint; n bigint:=0; mv bigint; result jsonb; payload jsonb; moves jsonb:='[]';
BEGIN
 IF a IS NULL OR p_request_id IS NULL OR p_transfer_id IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array'
 OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 OR octet_length(p_lines::text)>85000 THEN RAISE EXCEPTION 'Permintaan penerimaan tidak sah'; END IF;
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff','operational_manager']::public.app_user_role[]);
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM pg_advisory_xact_lock(hashtextextended('WMS:TRANSFER:PARTIAL:'||p_request_id::text,0));
 SELECT * INTO STRICT d FROM public.wms_interwarehouse_transfers WHERE id=p_transfer_id FOR UPDATE;
 PERFORM public.wms_assert_warehouse_active(d.destination_warehouse_id);
 IF public.wms_can_operate(d.destination_warehouse_id) IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses gudang tujuan ditolak'; END IF;
 payload:=jsonb_build_object('smart_qc',true,'lines',p_lines,'expected_remaining',p_expected_remaining);
 SELECT * INTO old FROM public.wms_transfer_partial_events WHERE request_id=p_request_id;
 IF FOUND THEN
  IF old.actor IS DISTINCT FROM a OR old.transfer_id IS DISTINCT FROM d.id OR old.action<>'receive' OR old.payload IS DISTINCT FROM payload THEN RAISE EXCEPTION 'Request ID sudah dipakai'; END IF;
  RETURN old.result;
 END IF;
 IF d.status<>'IN_TRANSIT' OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Transfer tidak dalam perjalanan'; END IF;
 IF EXISTS(SELECT FROM public.wms_transfer_inspections_v63 WHERE transfer_id=d.id AND outcome='ISSUE')
 OR EXISTS(SELECT FROM public.wms_transfer_partial_events pe WHERE pe.transfer_id=d.id AND pe.payload->>'smart_qc' IS DISTINCT FROM 'true')
 OR EXISTS(SELECT FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE l.transfer_id=d.id AND c.status<>'rejected') THEN RAISE EXCEPTION 'Gunakan alur koreksi kiriman'; END IF;
 IF EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=d.id AND ((l.receive_movement_no IS NOT NULL AND l.partial_received_qty=0)
 OR NOT EXISTS(SELECT FROM public.stock_movements m JOIN public.locations loc ON loc.id=m.from_location_id JOIN public.stock_areas ar ON ar.id=loc.area_id
 WHERE m.movement_no=l.dispatch_movement_no AND m.movement_type::text='transfer' AND m.variant_id=l.variant_id AND m.quantity=l.qty AND m.from_location_id=l.from_location_id AND m.to_location_id IS NULL AND m.reference_no=d.transfer_no AND m.created_by=d.dispatched_by AND ar.warehouse_id=d.source_warehouse_id))) THEN RAISE EXCEPTION 'Riwayat kiriman belum terverifikasi'; END IF;
 SELECT coalesce(sum(qty-partial_received_qty),0) INTO rem FROM public.wms_interwarehouse_transfer_lines WHERE transfer_id=d.id;
 IF rem<=0 OR rem IS DISTINCT FROM p_expected_remaining THEN RAISE EXCEPTION 'Sisa kiriman berubah. Muat ulang'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(p_lines) j WHERE jsonb_typeof(j)<>'object' OR j-ARRAY['line_id','qty','location','confirmed']<>'{}'::jsonb
 OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR (j->>'qty')!~'^[1-9][0-9]{0,9}$' OR j->'confirmed' IS DISTINCT FROM 'true'::jsonb OR j->>'line_id' IS NULL OR j->>'location' IS NULL)
 OR EXISTS(SELECT FROM jsonb_to_recordset(p_lines) x(line_id uuid) GROUP BY line_id HAVING count(*)>1) THEN RAISE EXCEPTION 'Baris penerimaan tidak sah'; END IF;
 SELECT event INTO eid FROM public.ce_refill_origin_v1 WHERE transfer=d.id;
 IF eid IS NOT NULL AND NOT EXISTS(SELECT FROM public.ce_r3_mode WHERE event=eid AND phase IN ('prepared','active','closing')) THEN RAISE EXCEPTION 'Event tidak menerima stok'; END IF;
 FOR r IN SELECT x.*,l.variant_id,l.qty sent,l.partial_received_qty prior,l.qc FROM jsonb_to_recordset(p_lines) x(line_id uuid,qty integer,location uuid)
 LEFT JOIN public.wms_interwarehouse_transfer_lines l ON l.id=x.line_id AND l.transfer_id=d.id ORDER BY l.variant_id,x.location,x.line_id LOOP
  IF r.variant_id IS NULL OR r.qty<=0 OR r.qty<>r.sent-r.prior THEN RAISE EXCEPTION 'Terima hanya baris yang sudah lengkap QC'; END IF;
  PERFORM 1 FROM public.locations l JOIN public.stock_areas s ON s.id=l.area_id WHERE l.id=r.location AND l.is_active AND s.is_active AND s.warehouse_id=d.destination_warehouse_id AND upper(s.area_type::text)=r.qc FOR SHARE OF l,s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rak tujuan salah gudang atau QC'; END IF;
  IF eid IS NOT NULL THEN
   IF NOT EXISTS(SELECT FROM public.ce_rack WHERE event=eid AND qc=r.qc AND stage=r.location) OR NOT EXISTS(SELECT FROM public.ce_r3_label WHERE event=eid AND variant=r.variant_id AND qc=r.qc) THEN RAISE EXCEPTION 'SKU/QC atau rak penerimaan Event tidak sesuai'; END IF;
  ELSIF EXISTS(SELECT FROM public.ce_rack WHERE r.location IN(stage,rack,reserve)) THEN RAISE EXCEPTION 'Rak Event bukan tujuan transfer reguler'; END IF;
  INSERT INTO public.inventory AS v(variant_id,location_id,qty_on_hand,updated_at) VALUES(r.variant_id,r.location,r.qty,now()) ON CONFLICT(variant_id,location_id) DO UPDATE SET qty_on_hand=v.qty_on_hand+EXCLUDED.qty_on_hand,updated_at=now();
  INSERT INTO public.stock_movements(movement_type,variant_id,to_location_id,quantity,reason,reference_no,notes,created_by)
  VALUES('transfer',r.variant_id,r.location,r.qty,'Inter-Warehouse Receipt',d.transfer_no,'Smart Scan QC '||p_request_id::text,a) RETURNING movement_no INTO mv;
  UPDATE public.wms_interwarehouse_transfer_lines SET partial_received_qty=partial_received_qty+r.qty,to_location_id=r.location,receive_movement_no=mv WHERE id=r.line_id;
  INSERT INTO public.wms_transfer_partial_movements VALUES(mv,d.id,r.line_id,p_request_id);
  moves:=moves||jsonb_build_array(jsonb_build_object('line_id',r.line_id,'movement',mv,'qty',r.qty,'rack',r.location)); n:=n+r.qty;
 END LOOP;
 rem:=rem-n;
 IF rem=0 THEN UPDATE public.wms_interwarehouse_transfers SET status='RECEIVED',received_by=a,received_at=now(),received_payload=jsonb_build_object('partial',true,'smart_qc',true) WHERE id=d.id; END IF;
 result:=jsonb_build_object('request_id',p_request_id,'transfer_no',d.transfer_no,'status',CASE WHEN rem=0 THEN 'RECEIVED' ELSE 'PARTIAL' END,'received_now',n,'remaining',rem,'movements',moves);
 INSERT INTO public.wms_transfer_partial_events(request_id,transfer_id,actor,action,payload,result) VALUES(p_request_id,d.id,a,'receive',payload,result);
 RETURN result;
END $f$;
REVOKE ALL ON FUNCTION public.wms_smart_receive_state_v1(uuid),public.wms_post_smart_receive_v1(uuid,uuid,jsonb,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_smart_receive_state_v1(uuid),public.wms_post_smart_receive_v1(uuid,uuid,jsonb,bigint) TO authenticated;
-- Expose only a complete line with verified Smart Scan provenance, never unreceived remainder.
DO $p$
DECLARE s text; old text:='d.status=''IN_TRANSIT'' AND b.partial_received_qty=b.qty AND EXISTS(SELECT FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE l.transfer_id=d.id AND c.bucket=''transit'' AND c.status<>''rejected'')'; new text;
BEGIN
 SELECT pg_get_functiondef('public.ce_r3_incoming(uuid)'::regprocedure) INTO s;
 IF strpos(s,old)=0 OR strpos(substr(s,strpos(s,old)+length(old)),old)>0 THEN RAISE EXCEPTION 'Baseline alokasi Event berubah'; END IF;
 new:='d.status=''IN_TRANSIT'' AND b.partial_received_qty=b.qty AND (EXISTS(SELECT FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE l.transfer_id=d.id AND c.bucket=''transit'' AND c.status<>''rejected'') OR EXISTS(SELECT FROM public.wms_transfer_partial_movements pm JOIN public.wms_transfer_partial_events pe ON pe.request_id=pm.request_id WHERE pm.line_id=b.id AND pm.transfer_id=d.id AND pe.transfer_id=d.id AND pe.action=''receive'' AND pe.payload->>''smart_qc''=''true''))';
 EXECUTE replace(s,old,new);
END $p$;
COMMIT;
