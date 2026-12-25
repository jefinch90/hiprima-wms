BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- One target source for the selected clearance event; historical defaults unchanged.
CREATE FUNCTION public.wms_event_sales_target_v1(eid uuid) RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path='' AS $f$
 SELECT CASE WHEN eid='19aaeb49-3aeb-422f-9027-30fbda8a45e1'::uuid THEN 125000000::bigint ELSE 75000000::bigint END
$f$;
REVOKE ALL ON FUNCTION public.wms_event_sales_target_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
DO $patch$
DECLARE f regprocedure:='public.wms_clearance(text,jsonb)'::regprocedure;s text;d text;acl aclitem[];own oid;
BEGIN
 SELECT pg_get_functiondef(oid),proacl,proowner INTO s,acl,own FROM pg_proc WHERE oid=f;
 IF (length(s)-length(replace(s,'''target'',75000000','')))/length('''target'',75000000')<>1 THEN RAISE EXCEPTION 'Target baseline mismatch';END IF;
 d:=replace(s,'''target'',75000000','''target'',public.wms_event_sales_target_v1(eid)');
 EXECUTE d;
 IF pg_get_functiondef(f) IS DISTINCT FROM d OR NOT EXISTS(SELECT FROM pg_proc WHERE oid=f AND proacl IS NOT DISTINCT FROM acl AND proowner=own) THEN RAISE EXCEPTION 'Report patch mismatch';END IF;
END $patch$;
-- Read-only consistent snapshot. Never invoke checkout/plan or take their locks.
-- Return only fields necessary for analysis, not customer names/phones or raw bodies.
CREATE FUNCTION public.wms_event_sales_analysis_v1(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid(); who text; w uuid; eid uuid; e public.pos_event_p0%ROWTYPE; phase text;
 rec jsonb; items jsonb; net bigint; methods jsonb; pending_count int; void_count int; ans jsonb;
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
 RETURN jsonb_build_object('id',eid,'phase',coalesce(phase,'unprepared'),'name',e.name,'starts',e.starts,'ends',e.ends,'updated',statement_timestamp(),
  'target',public.wms_event_sales_target_v1(eid),'net',net,'methods',methods,'receipts',rec,'products',items,'pending_payments',pending_count,'pending_void',void_count);
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_sales_analysis_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_sales_analysis_v1(text,jsonb) TO authenticated;
COMMIT;
