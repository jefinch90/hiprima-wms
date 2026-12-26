BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Admin direct approval is confined to the authorized Normal Lt.1 allocation RPC.
ALTER TABLE public.ce_supplement_v1 ADD COLUMN lt1_admin_batch_request uuid UNIQUE REFERENCES public.ce_lt1_batch_v1(request) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.ce_supplement_v1 DROP CONSTRAINT ce_supplement_owner_review_check;
ALTER TABLE public.ce_supplement_v1 ADD CONSTRAINT ce_supplement_owner_review_check CHECK(
 (lt1_admin_batch_request IS NOT NULL AND NOT owner_self_approved AND reviewer IS NOT NULL AND reviewer=author AND state='approved') OR
 (lt1_admin_batch_request IS NULL AND ((owner_self_approved AND reviewer IS NOT NULL AND reviewer=author AND state='approved') OR (NOT owner_self_approved AND (reviewer IS NULL OR reviewer<>author)))));
DO $patch$
DECLARE src text; next0 text; old_gate text; new_gate text; old_write text; new_write text; old_call text; new_call text;
BEGIN
 SELECT pg_get_functiondef('public.wms_clearance_supplement_v1(text,jsonb)'::regprocedure) INTO STRICT src;
 old_gate:=$a$IF d.state<>'submitted' OR (d.author=a AND NOT (op='approve' AND EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text='owner'))) THEN RAISE EXCEPTION 'Pengajuan harus ditinjau Owner/Admin lain'; END IF;$a$;
 new_gate:=$b$IF d.state<>'submitted' OR d.author<>a OR op<>'approve' OR (p->>'lt1_request') IS NULL OR NOT EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text='admin') OR EXISTS(SELECT FROM jsonb_array_elements(d.lines) x WHERE x->>'qc' IS DISTINCT FROM 'NORMAL') THEN RAISE EXCEPTION 'Persetujuan batch Lt.1 tidak sah'; END IF;$b$;
 old_write:=$a$UPDATE public.ce_supplement_v1 SET state='approved',reviewer=a,reviewed=clock_timestamp(),owner_self_approved=(d.author=a) WHERE id=d.id RETURNING * INTO d;$a$;
 new_write:=$b$UPDATE public.ce_supplement_v1 SET state='approved',reviewer=a,reviewed=clock_timestamp(),owner_self_approved=false,lt1_admin_batch_request=(p->>'lt1_request')::uuid WHERE id=d.id RETURNING * INTO d;$b$;
 IF length(src)-length(replace(src,old_gate,''))<>length(old_gate) OR length(src)-length(replace(src,old_write,''))<>length(old_write) THEN RAISE EXCEPTION 'Baseline approval berbeda';END IF;
 next0:=replace(replace(replace(src,'FUNCTION public.wms_clearance_supplement_v1(','FUNCTION public.ce_lt1_admin_approve_v1('),old_gate,new_gate),old_write,new_write);
 IF next0=src OR position('FUNCTION public.ce_lt1_admin_approve_v1(' in next0)=0 THEN RAISE EXCEPTION 'Helper tidak terbentuk';END IF;
 -- The helper is private, called only from the validated allocation transaction.
 EXECUTE next0;
 REVOKE ALL ON FUNCTION public.ce_lt1_admin_approve_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
 SELECT pg_get_functiondef('public.wms_event_lt1_batch_v1(text,jsonb)'::regprocedure) INTO STRICT src;
 old_gate:=$a$x.role::text='owner')$a$;
 new_gate:=$b$x.role::text IN('owner','admin'))$b$;
 old_call:=$a$batch0:=public.wms_clearance_supplement_v1('approve',jsonb_build_object('id',eid,'store',w,'batch',price_id));$a$;
 new_call:=$b$IF EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text='admin') THEN
   batch0:=public.ce_lt1_admin_approve_v1('approve',jsonb_build_object('id',eid,'store',w,'batch',price_id,'lt1_request',req));
  ELSE
   batch0:=public.wms_clearance_supplement_v1('approve',jsonb_build_object('id',eid,'store',w,'batch',price_id));
  END IF;$b$;
 IF length(src)-length(replace(src,old_gate,''))<>length(old_gate) OR length(src)-length(replace(src,old_call,''))<>length(old_call) THEN RAISE EXCEPTION 'Baseline Lt.1 berbeda';END IF;
 EXECUTE replace(replace(replace(src,old_gate,new_gate),old_call,new_call),'Hanya Owner dapat memakai Alokasi Batch Lt.1','Hanya Owner/Admin dapat memakai Alokasi Batch Lt.1');
END $patch$;
NOTIFY pgrst,'reload schema';
COMMIT;
