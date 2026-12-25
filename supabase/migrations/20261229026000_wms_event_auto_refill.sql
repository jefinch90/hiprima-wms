BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
-- One confirmed refill across multiple physical tiang. Each group uses the
-- existing official movement RPC; any group failure rolls the entire batch back.
CREATE FUNCTION public.wms_event_auto_refill_v1(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $f$
DECLARE a uuid:=auth.uid(); who text; w uuid; eid uuid; req uuid; g jsonb; n int;
 prev public.ce_display_request_v1%ROWTYPE; item jsonb; current_position uuid; ans jsonb; results jsonb:='[]';
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF a IS NULL OR who IS NULL OR who NOT IN ('owner','admin','warehouse_manager','warehouse_staff')
 OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses refill ditolak'; END IF;
 SELECT warehouse_id INTO STRICT w FROM public.wms_warehouse_config WHERE warehouse_key='STORE';
 IF public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses STORE ditolak';END IF;
 PERFORM public.wms_require_live();
 eid:=(p->>'id')::uuid; req:=(p->>'request')::uuid;
 IF eid IS NULL OR req IS NULL OR jsonb_typeof(p->'groups') IS DISTINCT FROM 'array'
 OR jsonb_array_length(p->'groups') NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Draf refill tidak lengkap';END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(p->'groups') j WHERE jsonb_typeof(j) IS DISTINCT FROM 'object'
 OR j->>'request' IS NULL OR j->>'position' IS NULL OR (j->>'request')::uuid=req
 OR jsonb_typeof(j->'lines') IS DISTINCT FROM 'array') THEN RAISE EXCEPTION 'Tiang dan draf wajib';END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(p->'groups') j WHERE jsonb_array_length(j->'lines') NOT BETWEEN 1 AND 200)
 OR EXISTS(SELECT FROM jsonb_array_elements(p->'groups') j GROUP BY (j->>'position')::uuid HAVING count(*)>1)
 OR EXISTS(SELECT FROM jsonb_array_elements(p->'groups') j GROUP BY (j->>'request')::uuid HAVING count(*)>1)
 THEN RAISE EXCEPTION 'Tiang atau nomor permintaan ganda';END IF;
 SELECT count(*) INTO n FROM jsonb_array_elements(p->'groups') g0 CROSS JOIN LATERAL jsonb_array_elements(g0->'lines') l;
 IF n NOT BETWEEN 1 AND 200 OR EXISTS(SELECT FROM jsonb_array_elements(p->'groups') g0
 CROSS JOIN LATERAL jsonb_array_elements(g0->'lines') l GROUP BY (l->>'variant')::uuid,l->>'qc' HAVING count(*)>1)
 THEN RAISE EXCEPTION 'Ukuran draf atau SKU/kondisi ganda';END IF;
 -- Same lock order as existing display and checkout. Parent request is durable.
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-display:'||req,0));
 SELECT * INTO prev FROM public.ce_display_request_v1 WHERE id=req;
 IF FOUND THEN
  IF prev.actor<>a OR prev.event<>eid OR prev.op<>'move' OR prev.payload<>p THEN RAISE EXCEPTION 'Nomor permintaan telah digunakan';END IF;
  RETURN prev.result;
 END IF;
 IF EXISTS(SELECT FROM public.ce_reserve_request_v1 WHERE id=req)
 OR EXISTS(SELECT FROM jsonb_array_elements(p->'groups') j JOIN public.ce_display_request_v1 d ON d.id=(j->>'request')::uuid)
 OR EXISTS(SELECT FROM jsonb_array_elements(p->'groups') j JOIN public.ce_reserve_request_v1 d ON d.id=(j->>'request')::uuid)
 THEN RAISE EXCEPTION 'Nomor permintaan telah digunakan';END IF;
 FOR g IN SELECT value FROM jsonb_array_elements(p->'groups') ORDER BY value->>'position' LOOP
  FOR item IN SELECT value FROM jsonb_array_elements(g->'lines') LOOP
   SELECT d.location INTO current_position FROM public.ce_display_position_v1 d
    WHERE d.event=eid AND d.variant=(item->>'variant')::uuid AND d.qc=item->>'qc';
   IF item->'expected_position' IS DISTINCT FROM coalesce(to_jsonb(current_position),'null'::jsonb)
    THEN RAISE EXCEPTION 'Posisi tiang berubah. Periksa ulang draf';END IF;
  END LOOP;
  ans:=public.wms_event_display_v1('move',jsonb_build_object('id',eid,'request',(g->>'request')::uuid,'position',(g->>'position')::uuid,'lines',g->'lines'));
  IF ans->>'request' IS DISTINCT FROM ((g->>'request')::uuid)::text OR ans->>'status' IS DISTINCT FROM 'POSTED'
   OR jsonb_typeof(ans->'results') IS DISTINCT FROM 'array'
   OR jsonb_array_length(ans->'results') IS DISTINCT FROM jsonb_array_length(g->'lines')
   OR EXISTS(SELECT FROM jsonb_array_elements(ans->'results') x WHERE x->'ok' IS DISTINCT FROM 'true'::jsonb)
  THEN RAISE EXCEPTION 'Mutasi belum lengkap';END IF;
  results:=results||(ans->'results');
 END LOOP;
 ans:=jsonb_build_object('request',req,'status','POSTED','results',results);
 INSERT INTO public.ce_display_request_v1(id,event,actor,op,payload,result) VALUES(req,eid,a,'move',p,ans);
 RETURN ans;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_auto_refill_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_auto_refill_v1(jsonb) TO authenticated;
COMMIT;
