BEGIN;
SET LOCAL lock_timeout='3s';
-- Lookup keys only. Stored SKU, barcode, data, IDs and transaction payloads are not modified.
CREATE FUNCTION public.wms_sku_search_key_v1(v text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $f$
 SELECT lower(regexp_replace(translate(coalesce(v,''),chr(160)||chr(5760)||chr(8192)||chr(8193)||chr(8194)||chr(8195)||chr(8196)||chr(8197)||chr(8198)||chr(8199)||chr(8200)||chr(8201)||chr(8202)||chr(8232)||chr(8233)||chr(8239)||chr(8287)||chr(12288)||chr(65279),''),'[[:space:]]+','','g'))
$f$;
CREATE FUNCTION public.wms_sku_code_eq_v1(v text,q text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $f$
 SELECT public.wms_sku_search_key_v1(q)<>'' AND public.wms_sku_search_key_v1(v)=public.wms_sku_search_key_v1(q)
$f$;
CREATE FUNCTION public.wms_sku_code_contains_v1(v text,q text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $f$
 SELECT public.wms_sku_search_key_v1(q)<>'' AND strpos(public.wms_sku_search_key_v1(v),public.wms_sku_search_key_v1(q))>0
$f$;
REVOKE ALL ON FUNCTION public.wms_sku_search_key_v1(text),public.wms_sku_code_eq_v1(text,text),public.wms_sku_code_contains_v1(text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_sku_search_key_v1(text),public.wms_sku_code_eq_v1(text,text),public.wms_sku_code_contains_v1(text,text) TO authenticated;
-- Fail closed on baseline mismatch: change only the narrow search expressions in current functions.
-- CREATE OR REPLACE preserves the current function OID, ACL, owner, security mode and all other logic.

DO $patch$
DECLARE d text; old_def text; a text; b text;
BEGIN
 SELECT replace(pg_get_functiondef('public.wms_product_search_v1(text)'::regprocedure),chr(13),'') INTO STRICT d;
 old_def:=d;
 a:=$old$lower(btrim(v.sku))=t.q OR lower(btrim(v.barcode))=t.q$old$;
 b:=$new$public.wms_sku_code_eq_v1(v.sku,t.q) OR public.wms_sku_code_eq_v1(v.barcode,t.q)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_product_search_v1(text)'; END IF;
 d:=replace(d,a,b);
 a:=$old$lower(btrim(p.product_code))=t.q$old$;
 b:=$new$public.wms_sku_code_eq_v1(p.product_code,t.q)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_product_search_v1(text)'; END IF;
 d:=replace(d,a,b);
 a:=$old$strpos(lower(coalesce(v.sku,'')),t.q)=1 OR strpos(lower(coalesce(p.product_code,'')),t.q)=1$old$;
 b:=$new$public.wms_sku_search_key_v1(t.q)<>'' AND strpos(public.wms_sku_search_key_v1(v.sku),public.wms_sku_search_key_v1(t.q))=1 OR public.wms_sku_search_key_v1(t.q)<>'' AND strpos(public.wms_sku_search_key_v1(v.barcode),public.wms_sku_search_key_v1(t.q))=1 OR public.wms_sku_search_key_v1(t.q)<>'' AND strpos(public.wms_sku_search_key_v1(p.product_code),public.wms_sku_search_key_v1(t.q))=1$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_product_search_v1(text)'; END IF;
 d:=replace(d,a,b);
 a:=$old$strpos(lower(coalesce(v.sku,'')),t.q)>0 OR strpos(lower(coalesce(p.product_code,'')),t.q)>0$old$;
 b:=$new$public.wms_sku_code_contains_v1(v.sku,t.q) OR public.wms_sku_code_contains_v1(v.barcode,t.q) OR public.wms_sku_code_contains_v1(p.product_code,t.q)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_product_search_v1(text)'; END IF;
 d:=replace(d,a,b);
 IF d=old_def THEN RAISE EXCEPTION 'Tidak ada perubahan pencarian'; END IF;
 EXECUTE d;
END
$patch$;

DO $patch$
DECLARE d text; old_def text; a text; b text;
BEGIN
 SELECT replace(pg_get_functiondef('public.wms_clearance_original_v1(jsonb)'::regprocedure),chr(13),'') INTO STRICT d;
 old_def:=d;
 a:=$old$upper(btrim(x.sku))=upper(q) OR upper(btrim(x.barcode))=upper(q)$old$;
 b:=$new$public.wms_sku_code_eq_v1(x.sku,q) OR public.wms_sku_code_eq_v1(x.barcode,q)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_clearance_original_v1(jsonb)'; END IF;
 d:=replace(d,a,b);
 IF d=old_def THEN RAISE EXCEPTION 'Tidak ada perubahan pencarian'; END IF;
 EXECUTE d;
END
$patch$;

DO $patch$
DECLARE d text; old_def text; a text; b text;
BEGIN
 SELECT replace(pg_get_functiondef('public.wms_cycle_scan_resolve_v1(uuid,uuid,text)'::regprocedure),chr(13),'') INTO STRICT d;
 old_def:=d;
 a:=$old$v_code !~ '^[A-Za-z0-9][A-Za-z0-9 ._-]*$'$old$;
 b:=$new$public.wms_sku_search_key_v1(v_code)='' OR public.wms_sku_search_key_v1(v_code) ~ '[[:cntrl:]]'$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_cycle_scan_resolve_v1(uuid,uuid,text)'; END IF;
 d:=replace(d,a,b);
 a:=$old$v_norm:=upper(regexp_replace(v_code,'[ -]+','','g'));$old$;
 b:=$new$v_norm:=public.wms_sku_search_key_v1(v_code);$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_cycle_scan_resolve_v1(uuid,uuid,text)'; END IF;
 d:=replace(d,a,b);
 a:=$old$upper(btrim(v.sku))=upper(v_code) OR upper(btrim(v.barcode))=upper(v_code)
 OR (v_norm~'[A-Z]' AND v_norm~'[0-9]' AND (upper(regexp_replace(v.sku,'[ -]+','','g'))=v_norm OR upper(regexp_replace(v.barcode,'[ -]+','','g'))=v_norm))$old$;
 b:=$new$public.wms_sku_code_eq_v1(v.sku,v_code) OR public.wms_sku_code_eq_v1(v.barcode,v_code)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_cycle_scan_resolve_v1(uuid,uuid,text)'; END IF;
 d:=replace(d,a,b);
 IF d=old_def THEN RAISE EXCEPTION 'Tidak ada perubahan pencarian'; END IF;
 EXECUTE d;
END
$patch$;

DO $patch$
DECLARE d text; old_def text; a text; b text;
BEGIN
 SELECT replace(pg_get_functiondef('public.wms_online_return_lookup(uuid,text)'::regprocedure),chr(13),'') INTO STRICT d;
 old_def:=d;
 a:=$old$v.sku=trim(p_search)$old$;
 b:=$new$public.wms_sku_code_eq_v1(v.sku,p_search) OR public.wms_sku_code_eq_v1(v.barcode,p_search)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_online_return_lookup(uuid,text)'; END IF;
 d:=replace(d,a,b);
 IF d=old_def THEN RAISE EXCEPTION 'Tidak ada perubahan pencarian'; END IF;
 EXECUTE d;
END
$patch$;

DO $patch$
DECLARE d text; old_def text; a text; b text;
BEGIN
 SELECT replace(pg_get_functiondef('public.get_stock_opname_lines_by_rack(uuid,uuid,text,integer,integer)'::regprocedure),chr(13),'') INTO STRICT d;
 old_def:=d;
 a:=$old$or pv.sku
          ilike
          '%' ||
          trim(p_search) ||
          '%'$old$;
 b:=$new$or public.wms_sku_code_contains_v1(pv.sku,p_search)
        or public.wms_sku_code_contains_v1(pv.barcode,p_search)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: get_stock_opname_lines_by_rack(uuid,uuid,text,integer,integer)'; END IF;
 d:=replace(d,a,b);
 a:=$old$or p.product_code
          ilike
          '%' ||
          trim(p_search) ||
          '%'$old$;
 b:=$new$or public.wms_sku_code_contains_v1(p.product_code,p_search)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: get_stock_opname_lines_by_rack(uuid,uuid,text,integer,integer)'; END IF;
 d:=replace(d,a,b);
 IF d=old_def THEN RAISE EXCEPTION 'Tidak ada perubahan pencarian'; END IF;
 EXECUTE d;
END
$patch$;

DO $patch$
DECLARE d text; old_def text; a text; b text;
BEGIN
 SELECT replace(pg_get_functiondef('public.wms_stock_movements_scoped(uuid,text,text,integer,integer)'::regprocedure),chr(13),'') INTO STRICT d;
 old_def:=d;
 a:=$old$OR concat_ws(' ',
            pv.sku,p.product_code,p.name,$old$;
 b:=$new$OR public.wms_sku_code_contains_v1(pv.sku,p_search)
        OR public.wms_sku_code_contains_v1(pv.barcode,p_search)
        OR public.wms_sku_code_contains_v1(p.product_code,p_search)
        OR concat_ws(' ',
            pv.sku,p.product_code,p.name,$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_stock_movements_scoped(uuid,text,text,integer,integer)'; END IF;
 d:=replace(d,a,b);
 IF d=old_def THEN RAISE EXCEPTION 'Tidak ada perubahan pencarian'; END IF;
 EXECUTE d;
END
$patch$;

DO $patch$
DECLARE d text; old_def text; a text; b text;
BEGIN
 SELECT replace(pg_get_functiondef('public.wms_v675_planning_supply_read(text,integer,integer)'::regprocedure),chr(13),'') INTO STRICT d;
 old_def:=d;
 a:=$old$strpos(lower(s.sku),lower(p_search))>0$old$;
 b:=$new$public.wms_sku_code_contains_v1(s.sku,p_search) OR public.wms_sku_code_contains_v1(v.barcode,p_search) OR public.wms_sku_code_contains_v1(p.product_code,p_search)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: wms_v675_planning_supply_read(text,integer,integer)'; END IF;
 d:=replace(d,a,b);
 IF d=old_def THEN RAISE EXCEPTION 'Tidak ada perubahan pencarian'; END IF;
 EXECUTE d;
END
$patch$;

DO $patch$
DECLARE d text; old_def text; a text; b text;
BEGIN
 SELECT replace(pg_get_functiondef('public.search_outbound_skus(text,integer)'::regprocedure),chr(13),'') INTO STRICT d;
 old_def:=d;
 a:=$old$pv.sku ilike '%' || trim(p_search) || '%'$old$;
 b:=$new$public.wms_sku_code_contains_v1(pv.sku,p_search) OR public.wms_sku_code_contains_v1(pv.barcode,p_search)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: search_outbound_skus(text,integer)'; END IF;
 d:=replace(d,a,b);
 a:=$old$p.product_code ilike '%' || trim(p_search) || '%'$old$;
 b:=$new$public.wms_sku_code_contains_v1(p.product_code,p_search)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: search_outbound_skus(text,integer)'; END IF;
 d:=replace(d,a,b);
 a:=$old$lower(pv.sku) = lower(trim(p_search))$old$;
 b:=$new$public.wms_sku_code_eq_v1(pv.sku,p_search) OR public.wms_sku_code_eq_v1(pv.barcode,p_search)$new$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda: search_outbound_skus(text,integer)'; END IF;
 d:=replace(d,a,b);
 IF d=old_def THEN RAISE EXCEPTION 'Tidak ada perubahan pencarian'; END IF;
 EXECUTE d;
END
$patch$;
COMMIT;
