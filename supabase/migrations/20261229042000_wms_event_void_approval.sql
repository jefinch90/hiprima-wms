BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Only the selected Event void can use the existing posting implementation.
CREATE TABLE public.ce_void_review_permit_v1(tx bigint,actor uuid,event uuid,store uuid,request uuid,sale uuid,PRIMARY KEY(tx,request));
CREATE TABLE public.ce_void_review_v1(
 request uuid PRIMARY KEY,event uuid NOT NULL REFERENCES public.pos_event_p0(id),
 sale uuid NOT NULL REFERENCES public.ce_log(req),asked uuid NOT NULL REFERENCES public.ce_log(req),
 reviewer uuid NOT NULL REFERENCES public.profiles(id),decision text NOT NULL CHECK(decision IN ('approve','reject')),
 payload jsonb NOT NULL,result jsonb NOT NULL,stamp timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(asked)
);
ALTER TABLE public.ce_void_review_permit_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ce_void_review_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_void_review_permit_v1,public.ce_void_review_v1 FROM PUBLIC,anon,authenticated,service_role;
-- Preserve original owner/admin/cashier behavior for every operation except the
-- exact transaction-local, wrapper-validated permit; no impersonation of actor.
DO $patch$
DECLARE f regprocedure:='public.wms_clearance(text,jsonb)'::regprocedure;
 s text:=pg_get_functiondef(f); n text:=$a$a:=public.wms_pos_store_v1('access','{}'); boss:=coalesce((a->>'manager')::boolean,false);$a$;
 p text:=$b$IF op='void' AND EXISTS(SELECT FROM public.ce_void_review_permit_v1 x WHERE x.tx=txid_current() AND x.actor=u AND x.event=eid AND x.request=req AND x.sale=target AND x.store=(p->>'store')::uuid) THEN
 a:=jsonb_build_object('store',p->>'store','manager',true);boss:=true;
 ELSE a:=public.wms_pos_store_v1('access','{}'); boss:=coalesce((a->>'manager')::boolean,false);END IF;$b$;
 n2 text:=$a$THEN 'Menunggu' ELSE NULL END)$a$;
 p2 text:=$b$THEN 'Menunggu' WHEN EXISTS(SELECT FROM public.ce_void_review_v1 vr WHERE vr.sale=b.req AND vr.decision='reject') THEN 'Ditolak' ELSE NULL END)$b$;
BEGIN
 IF length(s)-length(replace(s,n,''))<>length(n) OR length(s)-length(replace(s,n2,''))<>length(n2) THEN RAISE EXCEPTION 'Baseline void Event berubah';END IF;
 EXECUTE replace(replace(s,n,p),n2,p2);
 IF has_function_privilege('authenticated',f,'EXECUTE') OR has_function_privilege('anon',f,'EXECUTE') THEN RAISE EXCEPTION 'Core void tidak boleh diekspos';END IF;
END $patch$;
CREATE FUNCTION public.wms_event_void_approval_v1(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid(); who text; w uuid; eid uuid; req uuid; target uuid; asked_id uuid;
 q public.ce_log%ROWTYPE; v public.ce_void%ROWTYPE; prior public.ce_void_review_v1%ROWTYPE;
 phase text; answer jsonb; memo text; proof text;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active FOR SHARE;
 IF a IS NULL OR who IS NULL OR who NOT IN ('owner','admin','sales_coordinator') OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>15000 OR op IS NULL OR op NOT IN ('list','approve','reject') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses persetujuan void tidak tersedia';END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses z ON z.id=c.warehouse_id AND z.is_active WHERE c.warehouse_key='STORE' FOR SHARE OF c,z;
 IF who='sales_coordinator' THEN
  PERFORM 1 FROM public.wms_staff_warehouses WHERE profile_id=a AND warehouse_id=w FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Penugasan STORE wajib';END IF;
 ELSIF public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses STORE wajib';END IF;
 IF op='list' THEN
 IF p<>'{}'::jsonb THEN RAISE EXCEPTION 'Parameter daftar tidak sah';END IF;
 RETURN jsonb_build_object('actor',a,'role',who,
 'pending',coalesce((
 SELECT jsonb_agg(to_jsonb(x) ORDER BY stamp,sale) FROM (
 SELECT v0.sale,v0.asked,l.event,l.result->>'receipt_no' receipt,(l.result->>'total')::bigint amount,asked.body->>'reason' reason,
 asked.stamp,coalesce(u.full_name,'Kasir') cashier,l.result->'payments' payments,
 (l.actor<>a AND asked.actor<>a AND s.closed IS NULL) can_act, s.closed IS NULL shift_open,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('sku',i->>'sku','qc',i->>'qc','qty',i->'qty')),'[]') FROM jsonb_array_elements(l.result->'items') i) items
 FROM public.ce_void v0 JOIN public.ce_log l ON l.req=v0.sale AND l.action='checkout' JOIN public.ce_log asked ON asked.req=v0.asked
 JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=w JOIN public.ce_r3_mode m ON m.event=e.id AND m.phase IN ('active','closing')
 JOIN public.ce_shift s ON s.id=l.shift_id LEFT JOIN public.profiles u ON u.id=l.actor
 WHERE v0.approved IS NULL ORDER BY asked.stamp,v0.sale LIMIT 100
 ) x),'[]'),
 'history',coalesce((
 SELECT jsonb_agg(to_jsonb(x) ORDER BY stamp DESC) FROM (
 SELECT l.result->>'receipt_no' receipt,(l.result->>'total')::bigint amount,'Selesai' status,done.stamp,p0.full_name reviewer,COALESCE(r.payload->>'proof','') proof,COALESCE(r.payload->>'note','') note
 FROM public.ce_void v0 JOIN public.ce_log l ON l.req=v0.sale JOIN public.ce_log done ON done.req=v0.approved JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=w LEFT JOIN public.profiles p0 ON p0.id=done.actor LEFT JOIN public.ce_void_review_v1 r ON r.request=v0.approved
 UNION ALL
 SELECT l.result->>'receipt_no',(l.result->>'total')::bigint,'Ditolak',r.stamp,p0.full_name,'',r.payload->>'note'
 FROM public.ce_void_review_v1 r JOIN public.ce_log l ON l.req=r.sale JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=w LEFT JOIN public.profiles p0 ON p0.id=r.reviewer WHERE r.decision='reject'
 ORDER BY stamp DESC LIMIT 100
 ) x),'[]'));
 END IF;
 req:=(p->>'request')::uuid; target:=(p->>'sale')::uuid; asked_id:=(p->>'asked')::uuid; eid:=(p->>'event')::uuid;
 memo:=btrim(coalesce(p->>'note',''));proof:=btrim(coalesce(p->>'proof',''));
 IF req IS NULL OR target IS NULL OR asked_id IS NULL OR eid IS NULL OR length(memo)>500 OR length(proof)>120 THEN RAISE EXCEPTION 'Permintaan tidak sah';END IF;
 IF op='approve' AND (p->'physical' IS DISTINCT FROM 'true'::jsonb OR p->'refunded' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'Periksa barang dan pengembalian dana terlebih dahulu';END IF;
 IF op='reject' AND length(memo)<4 THEN RAISE EXCEPTION 'Alasan penolakan wajib';END IF;
 PERFORM set_config('lock_timeout','2s',true);
 PERFORM public.wms_require_live();
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-void-review:'||req,0));
 SELECT * INTO prior FROM public.ce_void_review_v1 WHERE request=req;
 IF FOUND THEN IF prior.reviewer<>a OR prior.event<>eid OR prior.decision<>op OR prior.payload<>p THEN RAISE EXCEPTION 'Nomor tindakan sudah terpakai';END IF; RETURN prior.result;END IF;
 SELECT m.phase INTO STRICT phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event AND e.wh=w WHERE m.event=eid FOR SHARE OF m,e;
 IF phase NOT IN ('active','closing') THEN RAISE EXCEPTION 'Event tidak aktif atau sudah ditutup';END IF;
 SELECT * INTO STRICT q FROM public.ce_log WHERE ce_log.req=target AND event=eid AND action='checkout';
 SELECT * INTO STRICT v FROM public.ce_void WHERE sale=target FOR UPDATE;
 IF v.asked<>asked_id OR v.approved IS NOT NULL OR q.actor=a OR EXISTS(SELECT FROM public.ce_log l WHERE l.req=v.asked AND l.actor=a) THEN RAISE EXCEPTION 'Pengajuan berubah atau transaksi milik sendiri';END IF;
 IF op='approve' THEN
  IF NOT EXISTS(SELECT FROM public.ce_shift WHERE id=q.shift_id AND event=eid AND closed IS NULL FOR UPDATE) THEN RAISE EXCEPTION 'Shift asal sudah ditutup; hubungi Owner';END IF;
  INSERT INTO public.ce_void_review_permit_v1 VALUES(txid_current(),a,eid,w,req,target);
  answer:=public.wms_clearance('void',jsonb_build_object('id',eid,'store',w,'request',req,'target',target,'confirmed',true,'refs','{}'::jsonb));
  IF answer->>'void' IS DISTINCT FROM target::text OR NOT EXISTS(SELECT FROM public.ce_void WHERE sale=target AND approved=req) THEN RAISE EXCEPTION 'Void tidak terverifikasi';END IF;
  DELETE FROM public.ce_void_review_permit_v1 WHERE tx=txid_current() AND request=req;
  answer:=answer||jsonb_build_object('request',req,'status','Selesai');
 ELSE
  answer:=jsonb_build_object('request',req,'status','Ditolak');
 END IF;
 INSERT INTO public.ce_void_review_v1(request,event,sale,asked,reviewer,decision,payload,result) VALUES(req,eid,target,asked_id,a,op,p,answer);
 -- Remove only the mutable queue entry after preserving the original request and decision.
 -- Original checkout and ask logs remain immutable. No inventory or tender writes for rejection.
 IF op='reject' THEN DELETE FROM public.ce_void WHERE sale=target AND asked=asked_id AND approved IS NULL;IF NOT FOUND THEN RAISE EXCEPTION 'Pengajuan sudah berubah';END IF;END IF;
 RETURN answer;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_void_approval_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_void_approval_v1(text,jsonb) TO authenticated;
-- Existing Action Center stays one source, with direct deep link for reviewers.
DO $action$
DECLARE f regprocedure:='public.wms_action_center_v1()'::regprocedure; s text:=pg_get_functiondef(f);
 n text:=$a$'pic','Owner / Admin','mine',boss,'action',CASE WHEN boss THEN 'Buka kontrol Event' ELSE 'Buka POS Event' END,'href',CASE WHEN boss THEN '/pos-promos/' ELSE '/pos/?event='||l.event END,'kind','event-void'$a$;
 p text:=$b$'pic','Sales Coordinator / Owner / Admin','mine',boss AND l.actor<>a,'action',CASE WHEN boss THEN 'Tinjau void' ELSE 'Buka POS Event' END,'href',CASE WHEN boss THEN '/pos-promos/' ELSE '/pos/?event='||l.event END,'kind','event-void'$b$;
 anchor text:=$a$RETURN jsonb_build_object('rows',report$a$;
 add_query text:=$q$
 IF sc_ok THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id','event-void:'||v.sale,'module','Kasir Store','title','Void Event menunggu persetujuan','detail',coalesce(l.result->>'receipt_no','Transaksi Event')||' · Periksa barang dan refund.','scope','Offline Store','state',CASE WHEN now()-asked.stamp>interval '1 day' THEN 'Terlambat' ELSE 'Menunggu' END,'at',asked.stamp,'pic','Sales Coordinator','mine',l.actor<>a AND asked.actor<>a,'action','Tinjau void','href','/pos/?persetujuan=1','kind','event-void')),'[]') INTO chunk
  FROM public.ce_void v JOIN public.ce_log l ON l.req=v.sale JOIN public.ce_log asked ON asked.req=v.asked JOIN public.pos_event_p0 e ON e.id=l.event JOIN public.ce_r3_mode m ON m.event=e.id
  WHERE e.wh=store_id AND v.approved IS NULL AND m.phase IN ('active','closing')
  AND NOT EXISTS(SELECT FROM jsonb_array_elements(report) j WHERE j->>'id'='event-void:'||v.sale);
  report:=report||chunk;
 END IF;
 RETURN jsonb_build_object('rows',report$q$;
BEGIN
 IF length(s)-length(replace(s,n,''))<>length(n) OR length(s)-length(replace(s,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Baseline notifikasi void berubah';END IF;
 EXECUTE replace(replace(s,n,p),anchor,add_query);
END $action$;
COMMIT;
