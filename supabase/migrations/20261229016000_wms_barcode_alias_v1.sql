BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE public.wms_barcode_alias_v1(
 code_key text PRIMARY KEY, code text NOT NULL, variant uuid NOT NULL REFERENCES public.product_variants(id),
 active boolean NOT NULL DEFAULT true, created_by uuid NOT NULL REFERENCES public.profiles(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), changed_by uuid NOT NULL REFERENCES public.profiles(id), changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 reason text NOT NULL, CHECK(code_key=public.wms_sku_search_key_v1(code) AND length(code) BETWEEN 1 AND 80)
);
CREATE INDEX wms_barcode_alias_variant_idx ON public.wms_barcode_alias_v1(variant) WHERE active;
CREATE TABLE public.wms_barcode_alias_audit_v1(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, code_key text NOT NULL, variant uuid NOT NULL, actor uuid NOT NULL REFERENCES public.profiles(id),
 action text NOT NULL CHECK(action IN ('add','disable','enable')), reason text NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.wms_barcode_alias_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_barcode_alias_audit_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_barcode_alias_v1,public.wms_barcode_alias_audit_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_barcode_alias_resolve_v1(p_code text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
 SELECT coalesce((SELECT v.sku FROM public.wms_barcode_alias_v1 a JOIN public.product_variants v ON v.id=a.variant
 WHERE a.code_key=public.wms_sku_search_key_v1(p_code) AND a.active AND length(p_code) BETWEEN 1 AND 80
 AND EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active)),p_code)
$f$;
CREATE FUNCTION public.wms_barcode_alias_codes_v1(p_variant uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
 SELECT coalesce(jsonb_agg(code ORDER BY code_key),'[]') FROM public.wms_barcode_alias_v1 WHERE variant=p_variant AND active
$f$;
CREATE FUNCTION public.wms_barcode_alias_manage_v1(p_op text,p_variant uuid,p_code text DEFAULT NULL,p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE a uuid:=auth.uid(); k text:=public.wms_sku_search_key_v1(p_code); c text:=btrim(p_code); why text:=btrim(p_reason); old public.wms_barcode_alias_v1%ROWTYPE;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin']::public.app_user_role[]);
 IF a IS NULL OR p_variant IS NULL OR NOT EXISTS(SELECT 1 FROM public.product_variants WHERE id=p_variant) THEN RAISE EXCEPTION 'Varian tidak ditemukan';END IF;
 IF p_op<>'list' THEN
  IF p_op NOT IN ('add','disable','enable') OR coalesce(length(c),0) NOT BETWEEN 1 AND 80 OR k !~ '^[a-z0-9][a-z0-9._/-]{0,79}$' OR coalesce(length(why),0) NOT BETWEEN 3 AND 250 THEN RAISE EXCEPTION 'Barcode atau alasan tidak valid';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wms-barcode-alias:'||k,0));
  IF EXISTS(SELECT 1 FROM public.product_variants v WHERE public.wms_sku_search_key_v1(v.sku)=k OR public.wms_sku_search_key_v1(v.barcode)=k) THEN RAISE EXCEPTION 'Kode sudah menjadi SKU atau barcode master';END IF;
  SELECT * INTO old FROM public.wms_barcode_alias_v1 WHERE code_key=k FOR UPDATE;
  IF FOUND AND old.variant<>p_variant THEN RAISE EXCEPTION 'Barcode sudah dipakai varian lain';END IF;
  IF p_op='add' THEN
   IF FOUND THEN RAISE EXCEPTION 'Barcode sudah terdaftar; gunakan aktifkan kembali bila diperlukan';END IF;
   INSERT INTO public.wms_barcode_alias_v1(code_key,code,variant,created_by,changed_by,reason) VALUES(k,c,p_variant,a,a,why);
  ELSE
   IF NOT FOUND OR old.active=(p_op='enable') THEN RAISE EXCEPTION 'Status barcode sudah sesuai';END IF;
   UPDATE public.wms_barcode_alias_v1 SET active=(p_op='enable'),changed_by=a,changed_at=clock_timestamp(),reason=why WHERE code_key=k;
  END IF;
  INSERT INTO public.wms_barcode_alias_audit_v1(code_key,variant,actor,action,reason) VALUES(k,p_variant,a,p_op,why);
 END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('code',code,'active',active,'reason',reason) ORDER BY code_key),'[]') FROM public.wms_barcode_alias_v1 WHERE variant=p_variant);
END $f$;
CREATE FUNCTION public.wms_barcode_alias_guard_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE k text;
BEGIN
 IF TG_OP='UPDATE' AND NEW.sku IS NOT DISTINCT FROM OLD.sku AND NEW.barcode IS NOT DISTINCT FROM OLD.barcode THEN RETURN NEW;END IF;
 FOR k IN SELECT DISTINCT x FROM unnest(ARRAY[public.wms_sku_search_key_v1(NEW.sku),public.wms_sku_search_key_v1(NEW.barcode)]) AS f(x) WHERE x<>'' ORDER BY x LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('wms-barcode-alias:'||k,0));
  IF EXISTS(SELECT 1 FROM public.wms_barcode_alias_v1 WHERE code_key=k) THEN RAISE EXCEPTION 'SKU/barcode sudah dipakai sebagai barcode alternatif';END IF;
 END LOOP;
 RETURN NEW;
END $f$;
CREATE TRIGGER wms_barcode_alias_guard_v1 BEFORE INSERT OR UPDATE OF sku,barcode ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.wms_barcode_alias_guard_v1();
REVOKE ALL ON FUNCTION public.wms_barcode_alias_resolve_v1(text),public.wms_barcode_alias_codes_v1(uuid),public.wms_barcode_alias_manage_v1(text,uuid,text,text),public.wms_barcode_alias_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_barcode_alias_resolve_v1(text),public.wms_barcode_alias_manage_v1(text,uuid,text,text) TO authenticated;
-- Resolve a registered code one time before the existing ranked search. No fuzzy alias matching.
DO $patch$ DECLARE s text; a text; b text; BEGIN
 s:=pg_get_functiondef('public.wms_product_search_v1(text)'::regprocedure);
 a:=$a$WITH term AS MATERIALIZED (
  SELECT regexp_replace(lower(btrim(coalesce(p_search,''))),'[[:space:]]+',' ','g') q,
         public.wms_sku_search_key_v1(p_search) k
 )$a$;
 b:=$b$WITH input AS MATERIALIZED (SELECT public.wms_barcode_alias_resolve_v1(p_search) resolved), term AS MATERIALIZED (
  SELECT regexp_replace(lower(btrim(coalesce(resolved,''))),'[[:space:]]+',' ','g') q,
         public.wms_sku_search_key_v1(resolved) k FROM input
 )$b$;
 IF (length(s)-length(replace(s,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline search berbeda';END IF;EXECUTE replace(s,a,b);
END $patch$;
-- Preserve current authorization, QC/stock logic, idempotency and payloads. Only resolve lookup code.
DO $patch$ DECLARE s text; a text; b text; sig text; x record; BEGIN
 FOR x IN SELECT * FROM (VALUES
 ('public.wms_clearance_original_v1(jsonb)',$a$q:=btrim(p->>'q');$a$,$b$q:=btrim(public.wms_barcode_alias_resolve_v1(p->>'q'));$b$),
 ('public.wms_cycle_scan_resolve_v1(uuid,uuid,text)',$a$v_code text:=btrim(p_code)$a$,$b$v_code text:=btrim(public.wms_barcode_alias_resolve_v1(p_code))$b$),
 ('public.wms_combined_receive_action_v1(uuid,uuid[],text,jsonb)',$a$code:=p->>'code';$a$,$b$code:=public.wms_barcode_alias_resolve_v1(p->>'code');$b$),
 ('public.wms_online_return_lookup(uuid,text)',$a$public.wms_sku_code_eq_v1(v.sku,p_search) OR public.wms_sku_code_eq_v1(v.barcode,p_search)$a$,$b$public.wms_sku_code_eq_v1(v.sku,(SELECT public.wms_barcode_alias_resolve_v1(p_search))) OR public.wms_sku_code_eq_v1(v.barcode,(SELECT public.wms_barcode_alias_resolve_v1(p_search)))$b$),
 ('public.ce_refill_snapshot_v1(uuid,uuid,uuid)',$a$jsonb_agg(to_jsonb(r) ORDER BY r.sku,r.qc)$a$,$b$jsonb_agg(to_jsonb(r)||jsonb_build_object('aliases',public.wms_barcode_alias_codes_v1(r.variant)) ORDER BY r.sku,r.qc)$b$),
 ('public.wms_smart_receive_state_v1(uuid)',$a$'barcode',v.barcode,'qc'$a$,$b$'barcode',v.barcode,'aliases',public.wms_barcode_alias_codes_v1(v.id),'qc'$b$),
 ('public.get_stock_opname_lines_by_rack(uuid,uuid,text,integer,integer)',$a$public.wms_sku_code_contains_v1(pv.sku,p_search)$a$,$b$public.wms_sku_code_contains_v1(pv.sku,(SELECT public.wms_barcode_alias_resolve_v1(p_search)))$b$)
 ) z(sig,needle,replace_with) LOOP
  s:=pg_get_functiondef(x.sig::regprocedure);a:=x.needle;b:=x.replace_with;
  IF (length(s)-length(replace(s,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline barcode berbeda: %',x.sig;END IF;
  EXECUTE replace(s,a,b);
 END LOOP;
END $patch$;
COMMIT;
