BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Extend the canonical active STORE Normal display location pattern with numbered wagons.
-- Preserve the rest of each live function (including roles, checkout locks and stock guards).
DO $patch$
DECLARE names text[]:=ARRAY['public.wms_display_control_v1(boolean)','public.wms_event_display_v1(text,jsonb)','public.wms_event_quick_correction_v1(text,jsonb)','public.wms_event_supplement_display_v1(text,jsonb)','public.wms_event_lt1_batch_v1(text,jsonb)'];
 counts int[]:=ARRAY[1,2,1,2,2];
 old_pattern text:='^D1-(T(0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])$';
 new_pattern text:='^D1-([TW](0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])$';
 f regprocedure; s text; patched text; acl aclitem[]; owner_id oid; i int;
BEGIN
 FOR i IN 1..array_length(names,1) LOOP
  f:=to_regprocedure(names[i]);
  IF f IS NULL THEN RAISE EXCEPTION 'Missing function %',names[i]; END IF;
  SELECT proacl,proowner INTO acl,owner_id FROM pg_proc WHERE oid=f;
  s:=pg_get_functiondef(f);
  IF (length(s)-length(replace(s,old_pattern,'')))/length(old_pattern)<>counts[i] OR strpos(s,new_pattern)>0 THEN RAISE EXCEPTION 'Unexpected display-validation baseline %',names[i]; END IF;
  IF has_function_privilege('anon',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected ACL %',names[i]; END IF;
  patched:=replace(s,old_pattern,new_pattern);
  EXECUTE patched;
  IF pg_get_functiondef(f) IS DISTINCT FROM patched OR NOT EXISTS(SELECT FROM pg_proc WHERE oid=f AND proacl IS NOT DISTINCT FROM acl AND proowner=owner_id) THEN RAISE EXCEPTION 'Function or ACL mismatch %',names[i];END IF;
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';
COMMIT;
