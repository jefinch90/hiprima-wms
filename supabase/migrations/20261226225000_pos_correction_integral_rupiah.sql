BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
DO $patch$
DECLARE
 f regprocedure:='public.wms_pos_store_v1(text,jsonb)'::regprocedure;
 body text:=replace(pg_get_functiondef(f),chr(13),'');
 old text:=$old$(orig_line->>'price')::bigint$old$;
 revised text:=$new$public.wms_pos_promo_integral_rupiah_v1(orig_line->'price')$new$;
BEGIN
 IF encode(sha256(convert_to(body,'UTF8')),'hex')<>'7862e46735815855623c835a575321f028e9cb4d084f20fe1d30b3d828d2ac37'
 OR length(body)-length(replace(body,old,''))<>2*length(old)
 OR NOT (SELECT prosecdef FROM pg_proc WHERE oid=f)
 OR has_function_privilege('anon',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE')
 THEN RAISE EXCEPTION 'Baseline koreksi POS berbeda'; END IF;
 EXECUTE replace(body,old,revised);
END $patch$;
COMMIT;
