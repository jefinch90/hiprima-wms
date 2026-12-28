BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Same narrowly audited Admin rule as Lt.1, confined to the single-SKU Event allocation menu.
-- No broad role grants; ordinary price approvals, Owner flows and Lt.1 helper stay unchanged.
ALTER TABLE public.ce_supplement_v1 ADD COLUMN event_sku_admin_request uuid UNIQUE
 REFERENCES public.ce_supplement_display_v1(request) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.ce_supplement_v1 DROP CONSTRAINT ce_supplement_owner_review_check;
ALTER TABLE public.ce_supplement_v1 ADD CONSTRAINT ce_supplement_owner_review_check CHECK(
 ((lt1_admin_batch_request IS NOT NULL AND event_sku_admin_request IS NULL) OR (lt1_admin_batch_request IS NULL AND event_sku_admin_request IS NOT NULL))
 AND NOT owner_self_approved AND reviewer IS NOT NULL AND reviewer=author AND state='approved'
 OR (lt1_admin_batch_request IS NULL AND event_sku_admin_request IS NULL AND
 ((owner_self_approved AND reviewer IS NOT NULL AND reviewer=author AND state='approved') OR (NOT owner_self_approved AND (reviewer IS NULL OR reviewer<>author)))));
DO $patch$
DECLARE src text; patched text; prior text; prior_lt1 text; prior_quick text; old text; replacement text; acl aclitem[]; owner_id oid;
 f regprocedure:='public.wms_event_supplement_display_v1(text,jsonb)'::regprocedure;
BEGIN
 prior:=pg_get_functiondef('public.wms_clearance_supplement_v1(text,jsonb)'::regprocedure);
 prior_lt1:=pg_get_functiondef('public.ce_lt1_admin_approve_v1(text,jsonb)'::regprocedure);
 prior_quick:=pg_get_functiondef('public.wms_event_quick_correction_v1(text,jsonb)'::regprocedure);
 IF to_regprocedure('public.ce_event_sku_admin_approve_v1(text,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Helper Lt.2 sudah ada';END IF;
 src:=prior; patched:=src;
 FOR old,replacement IN SELECT * FROM (VALUES
 ($o$FUNCTION public.wms_clearance_supplement_v1($o$,$n$FUNCTION public.ce_event_sku_admin_approve_v1($n$),
 ($o$op IS NULL OR op NOT IN ('list','submit','approve','reject')$o$,$n$op IS DISTINCT FROM 'approve'$n$),
 ($o$IF d.state<>'submitted' OR (d.author=a AND NOT (op='approve' AND EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text='owner'))) THEN RAISE EXCEPTION 'Pengajuan harus ditinjau Owner/Admin lain'; END IF;$o$,$n$IF d.state<>'submitted' OR d.author<>a OR op<>'approve' OR (p->>'sku_request') IS NULL OR NOT EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text='admin') OR jsonb_array_length(d.lines) IS DISTINCT FROM 1 OR EXISTS(SELECT FROM jsonb_array_elements(d.lines) x WHERE coalesce(x->>'qc','') NOT IN ('NORMAL','DEFECT')) THEN RAISE EXCEPTION 'Persetujuan alokasi SKU Event tidak sah'; END IF;$n$),
 ($o$UPDATE public.ce_supplement_v1 SET state='approved',reviewer=a,reviewed=clock_timestamp(),owner_self_approved=(d.author=a) WHERE id=d.id RETURNING * INTO d;$o$,$n$UPDATE public.ce_supplement_v1 SET state='approved',reviewer=a,reviewed=clock_timestamp(),owner_self_approved=false,event_sku_admin_request=(p->>'sku_request')::uuid WHERE id=d.id RETURNING * INTO d;$n$)
 ) AS pairs(o,n) LOOP
 IF (length(patched)-length(replace(patched,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Baseline helper Lt.2 berbeda: %',left(old,100);END IF;
 patched:=replace(patched,old,replacement);
 END LOOP;
 EXECUTE patched;
 REVOKE ALL ON FUNCTION public.ce_event_sku_admin_approve_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

 -- Admin direct initial display: private helper only; public Quick Correction remains owner-only.
 IF to_regprocedure('public.ce_event_sku_admin_display_v1(text,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Helper Admin display sudah ada';END IF;
 patched:=prior_quick;
 FOR old,replacement IN SELECT * FROM (VALUES
 ($o$FUNCTION public.wms_event_quick_correction_v1($o$,$n$FUNCTION public.ce_event_sku_admin_display_v1($n$),
 ($o$SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;$o$,$n$SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF who IS DISTINCT FROM 'admin' OR op IS DISTINCT FROM 'submit' OR p->'direct' IS DISTINCT FROM 'true'::jsonb OR p->>'expected' IS DISTINCT FROM '0' OR coalesce(p->>'sourceKind','') NOT IN ('main','reserve','found') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Khusus posting awal SKU Event oleh Admin';END IF;$n$),
 ($o$IF coalesce(direct,false) AND who<>'owner' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hanya Owner boleh langsung posting';END IF;$o$,$n$IF coalesce(direct,false) AND who<>'admin' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Khusus Admin di menu Tambah SKU Event';END IF;$n$)
 ) AS pairs(o,n) LOOP
 IF (length(patched)-length(replace(patched,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Baseline helper display berbeda: %',left(old,100);END IF;
 patched:=replace(patched,old,replacement);
 END LOOP;
 EXECUTE patched;
 REVOKE ALL ON FUNCTION public.ce_event_sku_admin_display_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
 SELECT proacl,proowner INTO STRICT acl,owner_id FROM pg_proc WHERE oid=f;
 src:=pg_get_functiondef(f); patched:=src;
 IF md5(src)<>'337243b1c8a4da28f6b71f1ecbcab8d5' OR has_function_privilege('anon',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE') THEN RAISE EXCEPTION 'Baseline RPC/ACL berbeda'; END IF;
 FOR old,replacement IN SELECT * FROM (VALUES
 ($o$move_req uuid;$o$,$n$move_req uuid; actor_is_admin boolean;$n$),
 ($o$OR NOT EXISTS(SELECT FROM public.profiles f WHERE f.id=a AND f.is_active AND f.role::text='owner') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hanya Owner dapat memakai Tambah SKU & Display';END IF;$o$,$n$OR NOT EXISTS(SELECT FROM public.profiles f WHERE f.id=a AND f.is_active AND f.role::text IN ('owner','admin')) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hanya Owner/Admin dapat memakai Tambah SKU & Display';END IF;
 SELECT role::text='admin' INTO STRICT actor_is_admin FROM public.profiles WHERE id=a AND is_active FOR SHARE;$n$),
 ($o$batch:=public.wms_clearance_supplement_v1('approve',jsonb_build_object('id',eid,'store',w,'batch',batch->>'id'));$o$,$n$IF actor_is_admin THEN
  batch:=public.ce_event_sku_admin_approve_v1('approve',jsonb_build_object('id',eid,'store',w,'batch',batch->>'id','sku_request',req));
 ELSE
  batch:=public.wms_clearance_supplement_v1('approve',jsonb_build_object('id',eid,'store',w,'batch',batch->>'id'));
 END IF;$n$),
 ($o$posted:=public.wms_event_quick_correction_v1('submit',jsonb_build_object('event',eid,'id',req,'variant',v,'qc',q,'position',pos,'expected',0,'physical',qty,'sourceKind',kind,'source',src,'sourceExpected',se,'sourcePhysical',sf,'reason',reason,'confirmed',true,'allChecked',p->'allChecked','direct',true));$o$,$n$IF actor_is_admin THEN
  posted:=public.ce_event_sku_admin_display_v1('submit',jsonb_build_object('event',eid,'id',req,'variant',v,'qc',q,'position',pos,'expected',0,'physical',qty,'sourceKind',kind,'source',src,'sourceExpected',se,'sourcePhysical',sf,'reason',reason,'confirmed',true,'allChecked',p->'allChecked','direct',true));
 ELSE
  posted:=public.wms_event_quick_correction_v1('submit',jsonb_build_object('event',eid,'id',req,'variant',v,'qc',q,'position',pos,'expected',0,'physical',qty,'sourceKind',kind,'source',src,'sourceExpected',se,'sourcePhysical',sf,'reason',reason,'confirmed',true,'allChecked',p->'allChecked','direct',true));
 END IF;$n$)
 ) AS pairs(o,n) LOOP
 IF (length(patched)-length(replace(patched,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Baseline alokasi Lt.2 berbeda: %',left(old,100); END IF;
 patched:=replace(patched,old,replacement);
 END LOOP;
 EXECUTE patched;
 IF pg_get_functiondef(f) IS DISTINCT FROM patched OR NOT EXISTS(SELECT FROM pg_proc WHERE oid=f AND proacl IS NOT DISTINCT FROM acl AND proowner=owner_id)
 OR pg_get_functiondef('public.wms_clearance_supplement_v1(text,jsonb)'::regprocedure) IS DISTINCT FROM prior
 OR pg_get_functiondef('public.ce_lt1_admin_approve_v1(text,jsonb)'::regprocedure) IS DISTINCT FROM prior_lt1
 OR pg_get_functiondef('public.wms_event_quick_correction_v1(text,jsonb)'::regprocedure) IS DISTINCT FROM prior_quick
 OR has_function_privilege('authenticated','public.ce_event_sku_admin_display_v1(text,jsonb)','EXECUTE') OR has_function_privilege('anon','public.ce_event_sku_admin_display_v1(text,jsonb)','EXECUTE')
 OR has_function_privilege('authenticated','public.ce_event_sku_admin_approve_v1(text,jsonb)','EXECUTE') OR has_function_privilege('anon','public.ce_event_sku_admin_approve_v1(text,jsonb)','EXECUTE')
 THEN RAISE EXCEPTION 'RPC atau ACL berubah di luar scope';END IF;
END $patch$;
NOTIFY pgrst,'reload schema';
COMMIT;
