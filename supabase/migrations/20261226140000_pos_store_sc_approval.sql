BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='20s';

DO $baseline$
BEGIN
 IF md5(replace(pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '86d437eb85d77f25dad89add06b840c0'
 OR NOT EXISTS(SELECT FROM public.pos_store_control WHERE singleton AND sales AND NOT store_reversals)
 THEN RAISE EXCEPTION 'Baseline POS atau flag koreksi berubah'; END IF;
END
$baseline$;

CREATE FUNCTION public.wms_pos_store_supervisor_v1(op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $sc$
DECLARE
 me uuid:=auth.uid(); wh uuid; who text; label text; enabled boolean; req uuid; f text;
 entry public.pos_till_log%ROWTYPE; job public.pos_till_cases%ROWTYPE; result jsonb;
BEGIN
 SELECT u.role::text,nullif(btrim(u.full_name),'') INTO who,label
 FROM public.profiles u WHERE u.id=me AND u.is_active IS TRUE FOR SHARE;
 IF who IS DISTINCT FROM 'sales_coordinator' OR op IS NULL OR op NOT IN ('access','queue','status','approve','decline')
 OR p IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Akses persetujuan ditolak'; END IF;
 SELECT c.warehouse_id INTO STRICT wh FROM public.wms_warehouse_config c
 JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active IS TRUE
 WHERE c.warehouse_key='STORE' FOR SHARE OF c,w;
 PERFORM 1 FROM public.wms_staff_warehouses WHERE warehouse_id=wh AND profile_id=me FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Penugasan STORE wajib'; END IF;
 SELECT sales AND store_reversals INTO STRICT enabled FROM public.pos_store_control WHERE singleton FOR SHARE;
 IF op='access' THEN
   IF p <> '{}'::jsonb THEN RAISE EXCEPTION 'Parameter tidak sah'; END IF;
   RETURN jsonb_build_object('store',wh,'manager',false,'supervisor',true,'correction_only',true,
     'shift',NULL,'sales',false,'crm',false,'loyalty',false,'staff_payments',false,'promo_live',false,
     'earn_step',NULL,'redeem_value',NULL,'cashier_name',label,
     'reversals',enabled,'style',jsonb_build_object('logo',false,'header','STORE','footer',''));
 END IF;
 IF (p->>'store')::uuid IS DISTINCT FROM wh THEN RAISE EXCEPTION 'Gudang berubah'; END IF;
 IF op='queue' THEN
   IF p-ARRAY['store']<>'{}'::jsonb THEN RAISE EXCEPTION 'Parameter tidak sah'; END IF;
   IF NOT enabled THEN RETURN '[]'::jsonb; END IF;
   RETURN (SELECT coalesce(jsonb_agg(d ORDER BY requested,id),'[]'::jsonb) FROM (
     SELECT c.id,c.requested,jsonb_build_object('id',c.id,'kind',c.kind,'reason',c.reason,'status',c.status,
        'sale_id',coalesce(s.receipt->>'receipt_no',s.request_id::text),'method',s.receipt->>'method',
        'mine',c.requester=me,'delta',c.delta,
        'parts',(SELECT coalesce(jsonb_agg(jsonb_build_object('movement',x->>'movement','sku',x->>'sku','qty',x->'qty','qc',x->>'qc','destination',x->>'destination')),'[]'::jsonb)
           FROM jsonb_array_elements(c.parts) x),
        'replacement',CASE WHEN jsonb_typeof(c.replacement)='object' THEN
           jsonb_build_object('sku',c.replacement->>'sku','qty',c.replacement->'qty','rack',c.replacement->>'rack') END) d
     FROM public.pos_till_cases c JOIN public.pos_store_sales s ON s.request_id=c.sale_id AND s.warehouse_id=wh
     WHERE c.status IN ('Menunggu','Disetujui') ORDER BY c.requested,c.id LIMIT 100
   ) q);
 END IF;
 req:=(p->>'request')::uuid;
 IF req IS NULL THEN RAISE EXCEPTION 'Request wajib'; END IF;
 IF op='status' THEN
   IF p-ARRAY['store','request','action','payload']<>'{}'::jsonb
    OR coalesce(p->>'action','') NOT IN ('approve','decline') OR jsonb_typeof(p->'payload') IS DISTINCT FROM 'object'
    OR p->'payload'->>'request' IS DISTINCT FROM req::text OR p->'payload'->>'store' IS DISTINCT FROM wh::text
   THEN RAISE EXCEPTION 'Status tidak sah'; END IF;
   IF NOT pg_try_advisory_xact_lock(hashtextextended('pos:'||req::text,0)) THEN RETURN '{"status":"unknown"}'; END IF;
   f:=encode(sha256(convert_to((p->'payload')::text,'UTF8')),'hex');
 ELSE
   IF p-ARRAY['store','request','shift','case']<>'{}'::jsonb OR p->>'shift' IS NOT NULL OR p->>'case' IS NULL
   THEN RAISE EXCEPTION 'Parameter persetujuan tidak sah'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('pos:'||req::text,0));
   f:=encode(sha256(convert_to(p::text,'UTF8')),'hex');
 END IF;
 SELECT * INTO entry FROM public.pos_till_log e WHERE e.id=req;
 IF FOUND THEN
   IF entry.actor_id IS DISTINCT FROM me OR entry.wh_id IS DISTINCT FROM wh OR entry.fingerprint IS DISTINCT FROM f
   OR entry.outcome->>'approval_lane' IS DISTINCT FROM 'SC_STORE'
   OR entry.action IS DISTINCT FROM (CASE WHEN op='status' THEN p->>'action' ELSE op END)
   THEN RAISE EXCEPTION 'Konflik request'; END IF;
   RETURN entry.outcome;
 END IF;
 IF op='status' THEN RETURN '{"status":"unknown"}'; END IF;
 IF NOT enabled OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Koreksi terkunci'; END IF;
 SELECT c.* INTO STRICT job FROM public.pos_till_cases c JOIN public.pos_store_sales z ON z.request_id=c.sale_id AND z.warehouse_id=wh
 WHERE c.id=(p->>'case')::uuid FOR UPDATE OF c;
 PERFORM 1 FROM public.pos_store_sales z WHERE z.request_id=job.sale_id AND z.warehouse_id=wh FOR UPDATE;
 IF NOT FOUND OR job.status<>'Menunggu' OR job.requester=me THEN RAISE EXCEPTION 'Supervisor berbeda wajib'; END IF;
 UPDATE public.pos_till_cases
 SET supervisor=me,decided=clock_timestamp(),status=CASE WHEN op='approve' THEN 'Disetujui' ELSE 'Ditolak' END WHERE id=job.id;
 result:=jsonb_build_object('request',req,'action',op,'case',job.id,'time',clock_timestamp(),'approval_lane','SC_STORE');
 INSERT INTO public.pos_till_log(id,wh_id,actor_id,shift_id,action,fingerprint,outcome,tender,net)
 VALUES(req,wh,me,NULL,op,f,result,NULL,0);
 RETURN result;
END
$sc$;
REVOKE ALL ON FUNCTION public.wms_pos_store_supervisor_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_pos_store_supervisor_v1(text,jsonb) TO authenticated;
COMMIT;
