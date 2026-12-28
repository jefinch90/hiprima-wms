BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
-- Extend existing Owner-only, atomic Store Lt.2 transfer to matching DEFECT area.
-- No tables, role grants or stock edits. Exact source guards preserve later fixes.
DO $patch$
DECLARE f regprocedure:='public.wms_event_supplement_display_v1(text,jsonb)'::regprocedure;
 s text; old text; replacement text; patched text; acl aclitem[]; owner_id oid;
BEGIN
 SELECT proacl,proowner INTO STRICT acl,owner_id FROM pg_proc WHERE oid=f;
 s:=pg_get_functiondef(f); patched:=s;
 IF has_function_privilege('anon',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected RPC ACL'; END IF;
 FOR old,replacement IN SELECT * FROM (VALUES
  ($old$ IF approved_line IS NOT NULL AND q<>'NORMAL' THEN RAISE EXCEPTION 'SKU dan kondisi sudah terdaftar. Gunakan Refill / Koreksi Cepat';END IF;
$old$,$new$$new$),
  ($old$WHERE q='NORMAL' AND i.variant_id=v AND i.qty_on_hand>0 AND z.warehouse_id=w AND z.is_active AND l.is_active AND upper(z.area_type::text)='NORMAL' AND upper(z.code)='NORMAL'$old$,$new$WHERE i.variant_id=v AND i.qty_on_hand>0 AND z.warehouse_id=w AND z.is_active AND l.is_active AND upper(z.area_type::text)=q AND upper(z.code)=q$new$),
  ($old$kind<>'store' OR q<>'NORMAL' OR approved_line->>'eligible'$old$,$new$kind<>'store' OR approved_line->>'eligible'$new$),
  ($old$IF q<>'NORMAL' OR coalesce(p->>'expectedDisplay','')$old$,$new$IF coalesce(p->>'expectedDisplay','')$new$),
  ($old$AND upper(z.area_type::text)='NORMAL' AND upper(z.code)='NORMAL' AND upper(btrim(l.code::text))~'^(S2-R[0-9]{2}-[A-Z]|[0-9]{1,2}[A-Z])$'$old$,$new$AND upper(z.area_type::text)=q AND upper(z.code)=q AND upper(btrim(l.code::text))~'^(S2-R[0-9]{2}-[A-Z]|[0-9]{1,2}[A-Z])$'$new$),
  ($old$Sumber bukan rak Normal Reguler Store Lt.2$old$,$new$Sumber bukan rak Store Lt.2 dengan QC yang sesuai$new$),
  ($old$left('Alokasi Normal Store Lt.2 ke Display Event · '||reason,500)$old$,$new$left('Alokasi '||initcap(lower(q))||' Store Lt.2 ke Display Event · '||reason,500)$new$)
 ) AS patches(old,replacement) LOOP
  IF (length(patched)-length(replace(patched,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Baseline Store Lt.2 berbeda: %',left(old,100); END IF;
  patched:=replace(patched,old,replacement);
 END LOOP;
 EXECUTE patched;
 IF pg_get_functiondef(f) IS DISTINCT FROM patched OR NOT EXISTS(SELECT FROM pg_proc WHERE oid=f AND proacl IS NOT DISTINCT FROM acl AND proowner=owner_id) THEN RAISE EXCEPTION 'RPC/ACL mismatch'; END IF;
END $patch$;
NOTIFY pgrst,'reload schema';
COMMIT;
