BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Read only: use durable stock movements into the event-specific sell rack,
-- recorded positions and checkouts (including voids), never infer from qty=0.
CREATE FUNCTION public.wms_event_display_history_v1(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
DECLARE a uuid:=auth.uid(); who text; w uuid; eid uuid; phase0 text; history0 jsonb;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses x ON x.id=c.warehouse_id AND x.is_active WHERE c.warehouse_key='STORE';
 IF a IS NULL OR who IS NULL OR who NOT IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') OR public.wms_can_operate(w) IS NOT TRUE OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses riwayat display Event ditolak'; END IF;
 eid:=(p->>'id')::uuid;
 SELECT coalesce(m.phase,'unprepared') INTO STRICT phase0 FROM public.pos_event_p0 e LEFT JOIN public.ce_r3_mode m ON m.event=e.id WHERE e.id=eid AND e.wh=w AND e.state IN ('approved','inactive');
 IF who NOT IN ('owner','admin') AND phase0 NOT IN ('active','prepared') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses histori Event ditolak'; END IF;
 WITH rack AS MATERIALIZED (SELECT r.rack,r.qc FROM public.ce_rack r WHERE r.event=eid),
 evidence AS (
 SELECT sm.variant_id variant,r.qc,sm.created_at first_seen FROM rack r JOIN public.stock_movements sm ON sm.to_location_id=r.rack WHERE sm.quantity>0
 UNION ALL SELECT dp.variant,dp.qc,dp.changed_at FROM public.ce_display_position_v1 dp WHERE dp.event=eid
 UNION ALL SELECT (j->>'variant')::uuid,j->>'qc',l.stamp FROM public.ce_log l CROSS JOIN LATERAL jsonb_array_elements(l.result->'items') j WHERE l.event=eid AND l.action='checkout'
 UNION ALL SELECT i.variant_id,r.qc,NULL::timestamptz FROM rack r JOIN public.inventory i ON i.location_id=r.rack WHERE i.qty_on_hand>0
 ), known AS (SELECT variant,qc,min(first_seen) first_seen FROM evidence WHERE variant IS NOT NULL AND qc IN ('NORMAL','DEFECT') GROUP BY variant,qc)
 SELECT coalesce(jsonb_agg(jsonb_build_object('variant',variant,'qc',qc,'first_seen',first_seen) ORDER BY variant,qc),'[]') INTO history0 FROM known;
 RETURN jsonb_build_object('event',eid,'history',history0);
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_display_history_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_display_history_v1(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
