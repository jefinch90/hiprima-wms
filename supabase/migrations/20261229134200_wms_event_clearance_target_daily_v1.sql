CREATE OR REPLACE FUNCTION public.wms_event_sales_analysis_v1(op text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'Asia/Jakarta'
AS $function$
DECLARE a uuid:=auth.uid(); who text; w uuid; eid uuid; e public.pos_event_p0%ROWTYPE; phase text;
 rec jsonb; items jsonb; net bigint; methods jsonb; pending_count int; void_count int; ans jsonb; clearance_daily jsonb;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses x ON x.id=c.warehouse_id AND x.is_active WHERE c.warehouse_key='STORE';
 IF a IS NULL OR who IS NULL OR who NOT IN ('owner','admin') OR jsonb_typeof(p) IS DISTINCT FROM 'object'
 OR op IS NULL OR op NOT IN ('list','detail') OR (p->>'store')::uuid IS DISTINCT FROM w OR public.wms_can_operate(w) IS NOT TRUE
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Analisis Event hanya tersedia untuk Owner/Admin STORE';END IF;
 IF op='list' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',a0.id,'name',a0.name,'starts',a0.starts,'ends',a0.ends,'phase',coalesce(m.phase,'unprepared')) ORDER BY (m.phase='active') DESC NULLS LAST,a0.starts DESC,a0.id),'[]') INTO ans
  FROM public.pos_event_p0 a0 LEFT JOIN public.ce_r3_mode m ON m.event=a0.id WHERE a0.wh=w AND a0.state IN ('approved','inactive');
  RETURN ans;
 END IF;
 eid:=(p->>'id')::uuid;
 SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w AND state IN ('approved','inactive');
 SELECT m.phase INTO phase FROM public.ce_r3_mode m WHERE m.event=eid;
 WITH sales AS MATERIALIZED (
 SELECT l.req,l.actor,l.shift_id,l.stamp,l.result,v.approved,v.asked
 FROM public.ce_log l LEFT JOIN public.ce_void v ON v.sale=l.req WHERE l.event=eid AND l.action='checkout'
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.req,'no',s.result->>'receipt_no','time',s.stamp,
  'actor',s.actor,'cashier',coalesce(nullif(s.result->>'cashier',''),nullif(pr.full_name,''),'Kasir tidak dikenal'),
  'shift',s.shift_id,'total',(s.result->>'total')::bigint,'status',CASE WHEN s.approved IS NOT NULL THEN 'voided' WHEN s.asked IS NOT NULL THEN 'void_pending' ELSE 'completed' END,
  'items',(SELECT coalesce(jsonb_agg(jsonb_build_object('variant',(j->>'variant')::uuid,'sku',j->>'sku','qc',j->>'qc','qty',(j->>'qty')::int,'price',(j->>'price')::bigint)),'[]') FROM jsonb_array_elements(s.result->'items') j),
  'payments',(SELECT coalesce(jsonb_agg(jsonb_build_object('kind',t.kind,'net',t.net) ORDER BY t.kind),'[]') FROM public.ce_tender t WHERE t.req=s.req)
 ) ORDER BY s.stamp,s.req),'[]') INTO rec FROM sales s LEFT JOIN public.profiles pr ON pr.id=s.actor;
 -- Include catalog variants and sold historical rows, never infer from a normalized SKU string.
 WITH keys AS (
  SELECT DISTINCT (j->>'id')::uuid variant,j->>'qc' qc FROM jsonb_array_elements(e.lines) j WHERE j->'eligible'='true'::jsonb
  UNION SELECT DISTINCT (j->>'variant')::uuid,j->>'qc' FROM jsonb_array_elements(rec) r CROSS JOIN LATERAL jsonb_array_elements(r->'items') j
 ), dims AS (
 SELECT k.variant,k.qc,pv.sku,b.name product,coalesce(nullif(btrim(b.brand::text),''),'Tanpa brand') brand,
  coalesce(d.qty_on_hand,0) display,coalesce(c.qty_on_hand,0) reserve,
  coalesce(public.ce_correction_held_v1(eid,k.variant,k.qc,'sell'),0)+coalesce(public.ce_correction_held_v1(eid,k.variant,k.qc,'reserve'),0) blocked,
  CASE WHEN tl.is_active THEN tl.code::text ELSE NULL END tiang
 FROM keys k JOIN public.product_variants pv ON pv.id=k.variant JOIN public.products b ON b.id=pv.product_id
 LEFT JOIN public.ce_rack rr ON rr.event=eid AND rr.qc=k.qc
 LEFT JOIN public.inventory d ON d.variant_id=k.variant AND d.location_id=rr.rack
 LEFT JOIN public.inventory c ON c.variant_id=k.variant AND c.location_id=rr.reserve
 LEFT JOIN public.ce_display_position_v1 dp ON dp.event=eid AND dp.variant=k.variant AND dp.qc=k.qc
 LEFT JOIN public.locations tl ON tl.id=dp.location
 WHERE k.qc IN ('NORMAL','DEFECT')
 )
 SELECT coalesce(jsonb_agg(to_jsonb(dims) ORDER BY sku,qc),'[]') INTO items FROM dims;
 SELECT coalesce(sum(t.net),0) INTO net FROM public.ce_tender t JOIN public.ce_log l ON l.req=t.req WHERE l.event=eid;
 SELECT coalesce(jsonb_object_agg(kind,n),'{}') INTO methods FROM (SELECT t.kind,sum(t.net) n FROM public.ce_tender t JOIN public.ce_log l ON l.req=t.req WHERE l.event=eid GROUP BY t.kind) z;
 SELECT count(*) INTO pending_count FROM public.ce_r3_attempt x WHERE x.event=eid AND x.state IN ('prepared','paid_pending');
 SELECT count(*) INTO void_count FROM public.ce_void v JOIN public.ce_log l ON l.req=v.sale WHERE l.event=eid AND v.approved IS NULL;
 -- Supplemental target classification only for the approved Clearance Sale event.
 IF eid = '19aaeb49-3aeb-422f-9027-30fbda8a45e1'::uuid THEN
  BEGIN
   IF (e.starts AT TIME ZONE 'Asia/Jakarta')::date = date '2026-12-25'
      AND ((e.ends - interval '1 microsecond') AT TIME ZONE 'Asia/Jakarta')::date = date '2026-12-29' THEN
    WITH pos AS MATERIALIZED (
      SELECT (l.at_time AT TIME ZONE 'Asia/Jakarta')::date dt,'regular'::text kind,l.net::numeric amount
      FROM public.pos_till_log l JOIN public.pos_till_shifts s ON s.id=l.shift_id AND s.wh_id=w
      WHERE l.wh_id=w AND l.at_time>=timestamptz '2026-12-25 00:00+07' AND l.at_time<least(statement_timestamp(),timestamptz '2026-12-30 00:00+07')
        AND l.action IN ('checkout','execute')
      UNION ALL
      SELECT (l.stamp AT TIME ZONE 'Asia/Jakarta')::date,'event',coalesce((SELECT sum(t.net) FROM public.ce_tender t WHERE t.req=l.req),0)
      FROM public.ce_log l JOIN public.ce_shift s ON s.id=l.shift_id AND s.event=l.event JOIN public.pos_event_p0 ep ON ep.id=l.event AND ep.wh=w
      WHERE l.event=eid AND l.stamp>=timestamptz '2026-12-25 00:00+07' AND l.stamp<least(statement_timestamp(),timestamptz '2026-12-30 00:00+07')
        AND (l.action='checkout' OR EXISTS(SELECT FROM public.ce_void v WHERE v.approved=l.req))
    ), days AS (
      SELECT d::date dt FROM generate_series(date '2026-12-25'::timestamp,least(date '2026-12-29',current_date)::timestamp,interval '1 day') d
    ), daily AS (
      SELECT d.dt,coalesce(sum(p.amount) FILTER(WHERE p.kind='event'),0) event,
       coalesce(sum(p.amount) FILTER(WHERE p.kind='regular'),0) regular
      FROM days d LEFT JOIN pos p ON p.dt=d.dt GROUP BY d.dt
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('date',dt,'event',event,'regular',regular) ORDER BY dt),'[]') INTO clearance_daily FROM daily;
   END IF;
  EXCEPTION WHEN OTHERS THEN
   clearance_daily:=NULL;
  END;
 END IF;
 RETURN jsonb_build_object('id',eid,'phase',coalesce(phase,'unprepared'),'name',e.name,'starts',e.starts,'ends',e.ends,'updated',statement_timestamp(),
  'target',public.wms_event_sales_target_v1(eid),'net',net,'methods',methods,'receipts',rec,'products',items,'pending_payments',pending_count,'pending_void',void_count) || CASE WHEN eid='19aaeb49-3aeb-422f-9027-30fbda8a45e1'::uuid THEN jsonb_build_object('clearance_target_daily',clearance_daily) ELSE '{}'::jsonb END;
END $function$
;
