BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Do not change procedure while a legacy Void could already have been refunded.
LOCK TABLE public.ce_void IN SHARE ROW EXCLUSIVE MODE NOWAIT;
DO $transition$ BEGIN
 IF EXISTS(SELECT FROM public.ce_void WHERE approved IS NULL) OR EXISTS(SELECT FROM public.ce_void_review_permit_v1) OR EXISTS(SELECT FROM public.ce_r3_attempt WHERE state='paid_pending') THEN RAISE EXCEPTION 'Transaksi/void lama belum selesai; tunda transisi prosedur';END IF;
END $transition$;
CREATE TABLE public.ce_void_execution_v2(
 request uuid PRIMARY KEY REFERENCES public.ce_log(req), approval uuid NOT NULL UNIQUE REFERENCES public.ce_void_review_v1(request), actor uuid NOT NULL REFERENCES public.profiles(id),
 payload jsonb NOT NULL,result jsonb NOT NULL,stamp timestamptz NOT NULL);
ALTER TABLE public.ce_void_execution_v2 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_void_execution_v2 FROM PUBLIC,anon,authenticated,service_role;
DO $core$
DECLARE f regprocedure:='public.wms_clearance(text,jsonb)'::regprocedure; s text:=pg_get_functiondef(f);
 n text:=$a$elsif op='void' and boss and p->'confirmed'='true'::jsonb then$a$;
 r text:=$b$elsif op='void' and boss and p->'confirmed'='true'::jsonb and EXISTS(SELECT FROM public.ce_void_review_permit_v1 vp WHERE vp.tx=txid_current() AND vp.actor=u AND vp.event=eid AND vp.request=req AND vp.sale=target AND vp.store=(p->>'store')::uuid) then$b$;
 n2 text:=$a$c.approved is null and b.actor<>u and b.event=eid$a$;
 r2 text:=$b$c.approved is null and b.actor=u and b.event=eid$b$;
 n3 text:=$a$THEN 'Menunggu' WHEN EXISTS(SELECT FROM public.ce_void_review_v1 vr$a$;
 r3 text:=$b$THEN CASE WHEN EXISTS(SELECT FROM public.ce_void cv JOIN public.ce_void_review_v1 rv ON rv.asked=cv.asked WHERE cv.sale=b.req AND rv.decision='approve' AND rv.result->>'status'='Disetujui') THEN 'Disetujui' ELSE 'Menunggu' END WHEN EXISTS(SELECT FROM public.ce_void_review_v1 vr$b$;
BEGIN
 IF length(s)-length(replace(s,n,''))<>length(n) OR length(s)-length(replace(s,n2,''))<>length(n2) OR length(s)-length(replace(s,n3,''))<>length(n3) THEN RAISE EXCEPTION 'Baseline inti Void berubah; hentikan';END IF;
 EXECUTE replace(replace(replace(s,n,r),n2,r2),n3,r3);
 IF has_function_privilege('authenticated',f,'EXECUTE') OR has_function_privilege('anon',f,'EXECUTE') THEN RAISE EXCEPTION 'ACL core gagal';END IF;
END $core$;
-- Keep exact old completed retries, but never let a cached UI initiate a new combined refund.
CREATE OR REPLACE FUNCTION public.wms_event_void_approval_v1(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $legacy$
DECLARE x public.ce_void_review_v1%ROWTYPE;
BEGIN
 IF op IN ('approve','reject') AND p->>'request' IS NOT NULL THEN
 SELECT * INTO x FROM public.ce_void_review_v1 WHERE request=(p->>'request')::uuid AND reviewer=auth.uid() AND decision=op AND payload=p AND result->>'status' IN ('Selesai','Ditolak');
 IF FOUND THEN RETURN x.result;END IF;END IF;
 RAISE EXCEPTION 'Prosedur Void telah diperbarui. Muat ulang WMS; jangan refund sebelum disetujui';
END $legacy$;
CREATE FUNCTION public.wms_event_void_approval_v2(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid(); who text; w uuid; eid uuid; req uuid; target uuid; asked_id uuid;
 q public.ce_log%ROWTYPE; v public.ce_void%ROWTYPE; prior public.ce_void_review_v1%ROWTYPE;
 phase text; answer jsonb; memo text; proof text; supervisor boolean:=false; execution public.ce_void_execution_v2%ROWTYPE;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active FOR SHARE;
 IF a IS NULL OR who IS NULL  OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>15000 OR op IS NULL OR op NOT IN ('list','approve','reject','execute') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses persetujuan void tidak tersedia';END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses z ON z.id=c.warehouse_id AND z.is_active WHERE c.warehouse_key='STORE' FOR SHARE OF c,z;
 IF who='sales_coordinator' THEN
  PERFORM 1 FROM public.wms_staff_warehouses WHERE profile_id=a AND warehouse_id=w FOR SHARE;
  supervisor:=FOUND;
  IF NOT supervisor AND public.wms_store_access_allowed(w,'pos_view') IS TRUE THEN PERFORM public.wms_store_access_lock(w,'pos_view');supervisor:=true;END IF;
 ELSIF who IN ('owner','admin') THEN supervisor:=public.wms_can_operate(w) IS TRUE;END IF;
 IF NOT supervisor AND NOT EXISTS(SELECT FROM public.ce_shift ss JOIN public.pos_event_p0 ee ON ee.id=ss.event WHERE ss.actor=a AND ee.wh=w AND (ss.closed IS NULL OR (op='execute' AND EXISTS(SELECT FROM public.ce_void_execution_v2 x WHERE x.request=(p->>'request')::uuid AND x.actor=a)))) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses persetujuan atau shift Event tidak tersedia';END IF;
 IF op='list' THEN
 IF p<>'{}'::jsonb THEN RAISE EXCEPTION 'Parameter daftar tidak sah';END IF;
 RETURN jsonb_build_object('actor',a,'role',who,'supervisor',supervisor,
 'pending',coalesce((
 SELECT jsonb_agg(to_jsonb(x) ORDER BY stamp,sale) FROM (
 SELECT v0.sale,v0.asked,l.event,l.result->>'receipt_no' receipt,(l.result->>'total')::bigint amount,asked.body->>'reason' reason,
 asked.stamp,coalesce(u.full_name,'Kasir') cashier,l.result->'payments' payments,
 (supervisor AND r.request IS NULL AND l.actor<>a AND asked.actor<>a AND s.closed IS NULL) can_act,
 (r.decision='approve' AND r.result->>'status'='Disetujui' AND l.actor=a AND asked.actor=a AND s.actor=a AND s.closed IS NULL) IS TRUE can_execute,
 CASE WHEN r.decision='approve' THEN 'Disetujui' ELSE 'Menunggu' END status,s.closed IS NULL shift_open,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('sku',i->>'sku','qc',i->>'qc','qty',i->'qty')),'[]') FROM jsonb_array_elements(l.result->'items') i) items
 FROM public.ce_void v0 JOIN public.ce_log l ON l.req=v0.sale AND l.action='checkout' JOIN public.ce_log asked ON asked.req=v0.asked
 JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=w JOIN public.ce_r3_mode m ON m.event=e.id AND m.phase IN ('active','closing')
 JOIN public.ce_shift s ON s.id=l.shift_id LEFT JOIN public.ce_void_review_v1 r ON r.asked=v0.asked LEFT JOIN public.profiles u ON u.id=l.actor
 WHERE v0.approved IS NULL AND (supervisor OR l.actor=a) ORDER BY asked.stamp,v0.sale LIMIT 100
 ) x),'[]'),
 'history',coalesce((
 SELECT jsonb_agg(to_jsonb(x) ORDER BY stamp DESC) FROM (
 SELECT l.result->>'receipt_no' receipt,(l.result->>'total')::bigint amount,'Selesai' status,done.stamp,coalesce(pr.full_name,p0.full_name) reviewer,COALESCE(x.payload->>'proof',r.payload->>'proof','') proof,COALESCE(x.payload->>'note',r.payload->>'note','') note
 FROM public.ce_void v0 JOIN public.ce_log l ON l.req=v0.sale JOIN public.ce_log done ON done.req=v0.approved JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=w LEFT JOIN public.profiles p0 ON p0.id=done.actor LEFT JOIN public.ce_void_review_v1 r ON r.asked=v0.asked LEFT JOIN public.ce_void_execution_v2 x ON x.request=v0.approved LEFT JOIN public.profiles pr ON pr.id=r.reviewer WHERE supervisor OR l.actor=a
 UNION ALL
 SELECT l.result->>'receipt_no',(l.result->>'total')::bigint,'Ditolak',r.stamp,p0.full_name,'',r.payload->>'note'
 FROM public.ce_void_review_v1 r JOIN public.ce_log l ON l.req=r.sale JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=w LEFT JOIN public.profiles p0 ON p0.id=r.reviewer WHERE r.decision='reject' AND (supervisor OR l.actor=a)
 ORDER BY stamp DESC LIMIT 100
 ) x),'[]'));
 END IF;
 req:=(p->>'request')::uuid; target:=(p->>'sale')::uuid; asked_id:=(p->>'asked')::uuid; eid:=(p->>'event')::uuid;
 memo:=btrim(coalesce(p->>'note',''));proof:=btrim(coalesce(p->>'proof',''));
 IF req IS NULL OR target IS NULL OR asked_id IS NULL OR eid IS NULL OR length(memo)>500 OR length(proof)>120 THEN RAISE EXCEPTION 'Permintaan tidak sah';END IF;
 IF op IN ('approve','reject') AND NOT supervisor THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Persetujuan hanya untuk supervisor';END IF;
 IF op='execute' AND (p->'physical' IS DISTINCT FROM 'true'::jsonb OR p->'refunded' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'Periksa barang dan pengembalian dana terlebih dahulu';END IF;
 IF op='approve' AND (coalesce(p->'physical','false')<>'false' OR coalesce(p->'refunded','false')<>'false') THEN RAISE EXCEPTION 'Persetujuan sebelum refund, muat ulang';END IF;
 IF op='reject' AND length(memo)<4 THEN RAISE EXCEPTION 'Alasan penolakan wajib';END IF;
 PERFORM set_config('lock_timeout','2s',true);
 PERFORM public.wms_require_live();
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-void-review:'||req,0));
 IF op='execute' THEN
 SELECT * INTO execution FROM public.ce_void_execution_v2 WHERE request=req;
 IF FOUND THEN IF execution.actor<>a OR execution.payload<>p THEN RAISE EXCEPTION 'Nomor tindakan sudah terpakai';END IF; RETURN execution.result;END IF;
 END IF;
 SELECT * INTO prior FROM public.ce_void_review_v1 WHERE request=req;
 IF FOUND THEN IF prior.reviewer<>a OR prior.event<>eid OR prior.decision<>op OR prior.payload<>p THEN RAISE EXCEPTION 'Nomor tindakan sudah terpakai';END IF; RETURN prior.result;END IF;
 SELECT m.phase INTO STRICT phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event AND e.wh=w WHERE m.event=eid FOR SHARE OF m,e;
 IF phase NOT IN ('active','closing') THEN RAISE EXCEPTION 'Event tidak aktif atau sudah ditutup';END IF;
 SELECT * INTO STRICT q FROM public.ce_log WHERE ce_log.req=target AND event=eid AND action='checkout';
 SELECT * INTO STRICT v FROM public.ce_void WHERE sale=target FOR UPDATE;
 IF v.asked<>asked_id OR v.approved IS NOT NULL THEN RAISE EXCEPTION 'Pengajuan berubah';END IF;
 IF NOT EXISTS(SELECT FROM public.ce_shift WHERE id=q.shift_id AND event=eid AND actor=q.actor AND closed IS NULL FOR UPDATE) THEN RAISE EXCEPTION 'Shift asal sudah ditutup; hubungi Owner';END IF;
 IF op='execute' THEN
  IF q.actor<>a OR NOT EXISTS(SELECT FROM public.ce_log l WHERE l.req=v.asked AND l.actor=a) THEN RAISE EXCEPTION 'Hanya kasir asal dapat menyelesaikan';END IF;
  SELECT * INTO prior FROM public.ce_void_review_v1 WHERE asked=asked_id AND sale=target AND event=eid AND decision='approve' AND result->>'status'='Disetujui' FOR SHARE;
  IF NOT FOUND OR prior.reviewer=a THEN RAISE EXCEPTION 'Persetujuan supervisor wajib';END IF;
  INSERT INTO public.ce_void_review_permit_v1 VALUES(txid_current(),a,eid,w,req,target);
  answer:=public.wms_clearance('void',jsonb_build_object('id',eid,'store',w,'request',req,'target',target,'confirmed',true,'refs','{}'::jsonb));
  IF answer->>'void' IS DISTINCT FROM target::text OR NOT EXISTS(SELECT FROM public.ce_void WHERE sale=target AND approved=req) THEN RAISE EXCEPTION 'Void tidak terverifikasi';END IF;
  DELETE FROM public.ce_void_review_permit_v1 WHERE tx=txid_current() AND request=req;
  answer:=answer||jsonb_build_object('request',req,'status','Selesai');
  INSERT INTO public.ce_void_execution_v2 VALUES(req,prior.request,a,p,answer,clock_timestamp());
  RETURN answer;
 END IF;
 IF q.actor=a OR EXISTS(SELECT FROM public.ce_log l WHERE l.req=v.asked AND l.actor=a) OR EXISTS(SELECT FROM public.ce_void_review_v1 WHERE asked=asked_id) THEN RAISE EXCEPTION 'Sudah ditinjau atau transaksi milik sendiri';END IF;
 IF op='approve' THEN
  answer:=jsonb_build_object('request',req,'status','Disetujui');
 ELSE
  answer:=jsonb_build_object('request',req,'status','Ditolak');
 END IF;
 INSERT INTO public.ce_void_review_v1(request,event,sale,asked,reviewer,decision,payload,result) VALUES(req,eid,target,asked_id,a,op,p,answer);
 -- Remove only the mutable queue entry after preserving the original request and decision.
 -- Original checkout and ask logs remain immutable. No inventory or tender writes for rejection.
 IF op='reject' THEN DELETE FROM public.ce_void WHERE sale=target AND asked=asked_id AND approved IS NULL;IF NOT FOUND THEN RAISE EXCEPTION 'Pengajuan sudah berubah';END IF;END IF;
 RETURN answer;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_void_approval_v2(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_void_approval_v2(text,jsonb) TO authenticated;

DO $actions$
DECLARE f regprocedure:='public.wms_action_center_v1()'::regprocedure; s text:=pg_get_functiondef(f);
 n text:=$a$RETURN jsonb_build_object('rows',report$a$;
 r text:=$b$SELECT coalesce(jsonb_agg(CASE WHEN z->>'kind'='event-void' THEN
 z||CASE WHEN EXISTS(SELECT FROM public.ce_void v JOIN public.ce_void_review_v1 r ON r.asked=v.asked WHERE 'event-void:'||v.sale=z->>'id' AND r.decision='approve' AND r.result->>'status'='Disetujui') THEN
 jsonb_build_object('title','VOID Event disetujui, belum diproses','detail','Kasir asal: selesaikan barang dan refund sesuai nota.','pic','Kasir pengaju','mine',EXISTS(SELECT FROM public.ce_void v JOIN public.ce_log l ON l.req=v.sale WHERE 'event-void:'||v.sale=z->>'id' AND l.actor=a),'action','Proses koreksi')
 ELSE jsonb_build_object('detail','Tinjau pengajuan sebelum refund.') END ELSE z END),'[]') INTO report FROM jsonb_array_elements(report) z;
 RETURN jsonb_build_object('rows',report$b$;
BEGIN
 IF length(s)-length(replace(s,n,''))<>length(n) THEN RAISE EXCEPTION 'Baseline notifikasi berubah';END IF;
 EXECUTE replace(s,n,r);
END $actions$;
COMMIT;
