BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Existing STORE POS view is an alternative to legacy role assignment, only for Event void.
-- Never grant other warehouse, stock, promo, checkout or regular correction permissions.
DO $patch$
DECLARE f regprocedure:='public.wms_event_void_approval_v1(text,jsonb)'::regprocedure;
 s text:=pg_get_functiondef(f);
 n text:=$a$IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Penugasan STORE wajib';END IF;$a$;
 p text:=$b$IF NOT FOUND THEN PERFORM public.wms_store_access_lock(w,'pos_view');END IF;$b$;
BEGIN
 IF length(s)-length(replace(s,n,''))<>length(n) THEN RAISE EXCEPTION 'Baseline akses void berubah';END IF;
 EXECUTE replace(s,n,p);
 IF NOT has_function_privilege('authenticated',f,'EXECUTE') OR has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated','public.wms_clearance(text,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'ACL guard gagal';END IF;
END $patch$;
DO $action$
DECLARE f regprocedure:='public.wms_action_center_v1()'::regprocedure;
 s text:=pg_get_functiondef(f);
 n text:=$a$IF sc_ok THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id','event-void:'||v.sale,$a$;
 p text:=$b$IF sc_ok OR (who='sales_coordinator' AND public.wms_store_access_allowed(store_id,'pos_view') IS TRUE) THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id','event-void:'||v.sale,$b$;
BEGIN
 IF length(s)-length(replace(s,n,''))<>length(n) THEN RAISE EXCEPTION 'Baseline notifikasi void berubah';END IF;
 EXECUTE replace(s,n,p);
END $action$;
COMMIT;
