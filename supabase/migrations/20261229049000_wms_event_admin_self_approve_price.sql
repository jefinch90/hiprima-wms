BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Explicitly record Admin self-approval for Event price-only applications.
-- Existing Owner and scoped stock allocation approvals retain their original flags and constraints.
ALTER TABLE public.ce_supplement_v1 ADD COLUMN admin_self_approved boolean NOT NULL DEFAULT false;
ALTER TABLE public.ce_supplement_v1 DROP CONSTRAINT ce_supplement_owner_review_check;
ALTER TABLE public.ce_supplement_v1 ADD CONSTRAINT ce_supplement_owner_review_check CHECK(
 (admin_self_approved AND NOT owner_self_approved AND lt1_admin_batch_request IS NULL AND event_sku_admin_request IS NULL
  AND reviewer IS NOT NULL AND reviewer=author AND state='approved')
 OR
 (NOT admin_self_approved AND (
  (((lt1_admin_batch_request IS NOT NULL AND event_sku_admin_request IS NULL) OR (lt1_admin_batch_request IS NULL AND event_sku_admin_request IS NOT NULL))
    AND NOT owner_self_approved AND reviewer IS NOT NULL AND reviewer=author AND state='approved')
  OR (lt1_admin_batch_request IS NULL AND event_sku_admin_request IS NULL AND
    ((owner_self_approved AND reviewer IS NOT NULL AND reviewer=author AND state='approved') OR (NOT owner_self_approved AND (reviewer IS NULL OR reviewer<>author))))
  )));
DO $patch$
DECLARE src text; patched text; old text; replacement text; acl aclitem[]; owner_id oid; allocation text; lt1 text; single_sku text; quick text;
 f regprocedure:='public.wms_clearance_supplement_v1(text,jsonb)'::regprocedure;
BEGIN
 SELECT proacl,proowner INTO STRICT acl,owner_id FROM pg_proc WHERE oid=f;
 src:=pg_get_functiondef(f); patched:=src;
 allocation:=pg_get_functiondef('public.wms_event_supplement_display_v1(text,jsonb)'::regprocedure);
 lt1:=pg_get_functiondef('public.ce_lt1_admin_approve_v1(text,jsonb)'::regprocedure);
 single_sku:=pg_get_functiondef('public.ce_event_sku_admin_approve_v1(text,jsonb)'::regprocedure);
 quick:=pg_get_functiondef('public.wms_event_quick_correction_v1(text,jsonb)'::regprocedure);
 IF md5(src)<>'284995c1b4abd76a5faf6dd6e8b93565' OR md5(allocation)<>'c00acb9546e2e418075422bcdc209755' OR md5(single_sku)<>'acae344d0b9f79d677d4d4f38ad580df'
   OR has_function_privilege('anon',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE')
 THEN RAISE EXCEPTION 'Baseline Event price approval/ACL berbeda';END IF;
 FOR old,replacement IN SELECT * FROM (VALUES
 ($o$d public.ce_supplement_v1; arr jsonb;$o$,$n$d public.ce_supplement_v1; actor_role text; arr jsonb;$n$),
 ($o$THEN RAISE EXCEPTION 'Hanya Owner/Admin STORE'; END IF;$o$,$n$THEN RAISE EXCEPTION 'Hanya Owner/Admin STORE'; END IF;
 SELECT x.role::text INTO STRICT actor_role FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text IN ('owner','admin') FOR SHARE;$n$),
 ($o$IF d.state<>'submitted' OR (d.author=a AND NOT (op='approve' AND EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text='owner'))) THEN RAISE EXCEPTION 'Pengajuan harus ditinjau Owner/Admin lain'; END IF;$o$,$n$IF d.state<>'submitted' OR (d.author=a AND op<>'approve') THEN RAISE EXCEPTION 'Pengajuan harus ditinjau Owner/Admin; tolak pengajuan sendiri tidak diizinkan'; END IF;$n$),
 ($o$UPDATE public.ce_supplement_v1 SET state='approved',reviewer=a,reviewed=clock_timestamp(),owner_self_approved=(d.author=a) WHERE id=d.id RETURNING * INTO d;$o$,$n$UPDATE public.ce_supplement_v1 SET state='approved',reviewer=a,reviewed=clock_timestamp(),owner_self_approved=(d.author=a AND actor_role='owner'),admin_self_approved=(d.author=a AND actor_role='admin') WHERE id=d.id RETURNING * INTO d;$n$)
 ) AS pairs(o,n) LOOP
 IF (length(patched)-length(replace(patched,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Baseline approval berbeda: %',left(old,100);END IF;
 patched:=replace(patched,old,replacement);
 END LOOP;
 EXECUTE patched;
 IF pg_get_functiondef(f) IS DISTINCT FROM patched OR NOT EXISTS(SELECT FROM pg_proc WHERE oid=f AND proacl IS NOT DISTINCT FROM acl AND proowner=owner_id)
 OR pg_get_functiondef('public.wms_event_supplement_display_v1(text,jsonb)'::regprocedure) IS DISTINCT FROM allocation
 OR pg_get_functiondef('public.ce_lt1_admin_approve_v1(text,jsonb)'::regprocedure) IS DISTINCT FROM lt1
 OR pg_get_functiondef('public.ce_event_sku_admin_approve_v1(text,jsonb)'::regprocedure) IS DISTINCT FROM single_sku
 OR pg_get_functiondef('public.wms_event_quick_correction_v1(text,jsonb)'::regprocedure) IS DISTINCT FROM quick
 THEN RAISE EXCEPTION 'RPC di luar scope berubah';END IF;
END $patch$;
NOTIFY pgrst,'reload schema';
COMMIT;
