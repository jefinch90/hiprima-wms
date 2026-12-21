BEGIN;
CREATE FUNCTION public.wms_clearance_readiness_v1(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $body$
DECLARE a uuid:=auth.uid(); eid uuid:=(p->>'id')::uuid; w uuid; e public.pos_event_p0; m public.ce_r3_mode; cfg public.pos_store_control;
 old_id uuid; new_id uuid; n int; slot int; why text; result jsonb;
BEGIN
 PERFORM public.wms_require_live();
 IF a IS NULL OR eid IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR op IS NULL OR op NOT IN ('check','replace_cashier')
 OR NOT EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text IN ('owner','admin'))
 THEN RAISE EXCEPTION 'Hanya Owner/Admin STORE'; END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses x ON x.id=c.warehouse_id WHERE c.warehouse_key='STORE' AND x.is_active;
 IF w IS DISTINCT FROM (p->>'store')::uuid OR public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION 'Akses STORE ditolak';END IF;
 IF op='replace_cashier' THEN
  IF p-ARRAY['id','store','old','new','reason']<>'{}'::jsonb THEN RAISE EXCEPTION 'Data penggantian kasir tidak sah'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
  SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w FOR UPDATE;
  SELECT * INTO STRICT m FROM public.ce_r3_mode WHERE event=eid FOR UPDATE;
  old_id:=(p->>'old')::uuid;new_id:=(p->>'new')::uuid;why:=btrim(p->>'reason');
  slot:=array_position(m.cashiers,old_id);
  IF e.state<>'approved' OR clock_timestamp()>=e.ends OR m.phase<>'active' OR NOT EXISTS(SELECT FROM public.ce_gate g WHERE g.event=eid AND g.enabled)
  OR slot IS NULL OR new_id IS NULL OR new_id=ANY(m.cashiers) OR public.ce_r3_cashier_eligible(new_id,w) IS NOT TRUE
  OR why IS NULL OR length(why) NOT BETWEEN 3 AND 200 THEN RAISE EXCEPTION 'Pilih kasir pengganti STORE yang aktif dan isi alasan'; END IF;
  IF EXISTS(SELECT FROM public.ce_shift s WHERE s.event=eid AND s.actor IN (old_id,new_id) AND s.closed IS NULL)
  OR EXISTS(SELECT FROM public.ce_r3_attempt t WHERE t.event=eid AND t.actor IN (old_id,new_id) AND t.state IN ('prepared','paid_pending'))
  THEN RAISE EXCEPTION 'Selesaikan pembayaran dan tutup shift kasir lama sebelum mengganti'; END IF;
  m.cashiers[slot]:=new_id;
  UPDATE public.ce_r3_mode SET cashiers=m.cashiers WHERE event=eid;
  INSERT INTO public.ce_r3_audit(event,actor,action,detail) VALUES(eid,a,'replace_cashier',jsonb_build_object('old',old_id,'new',new_id,'reason',why));
  RETURN jsonb_build_object('cashiers',m.cashiers);
 END IF;

 SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w;
 SELECT * INTO m FROM public.ce_r3_mode WHERE event=eid;
 SELECT * INTO STRICT cfg FROM public.pos_store_control WHERE singleton;
 RETURN jsonb_build_object('phase',coalesce(m.phase,'unprepared'),
  'opening',jsonb_build_object(
   'scheduled',e.state='approved' AND clock_timestamp()>=e.starts AND clock_timestamp()<e.ends,
   'prepared',coalesce(m.phase='prepared',false),
   'two_cashiers',coalesce(cardinality(m.cashiers)=2 AND NOT EXISTS(SELECT FROM unnest(m.cashiers) c WHERE public.ce_r3_cashier_eligible(c,w) IS NOT TRUE),false),
   'regular_mode',cfg.sales AND NOT cfg.loyalty AND NOT EXISTS(SELECT FROM public.ce_gate WHERE enabled),
   'regular_shifts',(SELECT count(*) FROM public.pos_till_shifts WHERE wh_id=w AND closed IS NULL),
   'regular_payments',(SELECT count(*) FROM public.pos_payment_attempts_v1 WHERE warehouse_id=w AND state IN ('prepared','paid_pending')),
   'regular_cancellations',(SELECT count(*) FROM public.pos_checkout_cancel_requests WHERE warehouse_id=w AND state='pending'),
   'regular_corrections',(SELECT count(*) FROM public.pos_till_cases c JOIN public.pos_store_sales s ON s.request_id=c.sale_id WHERE s.warehouse_id=w AND c.status IN ('Menunggu','Disetujui')),
   'sellable_qty',(SELECT coalesce(sum(qty),0) FROM public.ce_available WHERE event=eid AND qty>0),
   'invalid_stock',(SELECT count(*) FROM public.ce_rack r JOIN public.inventory i ON i.location_id=r.rack AND i.qty_on_hand>0 WHERE r.event=eid AND NOT EXISTS(SELECT FROM public.ce_available v WHERE v.event=eid AND v.location=i.location_id AND v.variant=i.variant_id)),
   'transit_rows',(SELECT count(*) FROM public.ce_rack r JOIN public.inventory i ON i.location_id=r.stage AND i.qty_on_hand<>0 WHERE r.event=eid)),
  'closing',jsonb_build_object(
   'event_shifts',(SELECT count(*) FROM public.ce_shift WHERE event=eid AND closed IS NULL),
   'event_payments',(SELECT count(*) FROM public.ce_r3_attempt WHERE event=eid AND state IN ('prepared','paid_pending')),
   'event_voids',(SELECT count(*) FROM public.ce_void c JOIN public.ce_log l ON l.req=c.sale WHERE l.event=eid AND c.approved IS NULL),
   'balance_rows',(SELECT count(*) FROM public.ce_rack r JOIN public.inventory i ON i.location_id IN (r.rack,r.stage) WHERE r.event=eid AND i.qty_on_hand<>0),
   'returns',(SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('reference',d.transfer_no,'status',d.status)),'[]')
     FROM public.wms_interwarehouse_transfer_lines b JOIN public.wms_interwarehouse_transfers d ON d.id=b.transfer_id JOIN public.ce_rack r ON b.from_location_id=r.stage
     WHERE r.event=eid AND d.status<>'RECEIVED')),
  'cashiers',coalesce(to_jsonb(m.cashiers),'[]'::jsonb));
END
$body$;
REVOKE ALL ON FUNCTION public.wms_clearance_readiness_v1(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_readiness_v1(text,jsonb) TO authenticated;
COMMIT;
