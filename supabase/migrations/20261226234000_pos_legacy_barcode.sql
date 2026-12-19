BEGIN;
SET LOCAL lock_timeout='2s';
CREATE FUNCTION public.wms_pos_legacy_barcode_v1(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog','pg_temp'
AS $function$
DECLARE
  q text; norm text; wh uuid; desk jsonb; variants uuid[]; target record; result jsonb; hits jsonb;
BEGIN
  IF auth.uid() IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object'
     OR p-ARRAY['store','q'] <> '{}'::jsonb OR jsonb_typeof(p->'q') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Akses barcode ditolak';
  END IF;
  desk:=public.wms_pos_store_v1('access','{}'::jsonb);
  wh:=(desk->>'store')::uuid;
  IF wh IS NULL OR (p->>'store')::uuid IS DISTINCT FROM wh THEN RAISE EXCEPTION 'Gudang berubah'; END IF;
  q:=btrim(p->>'q');
  IF length(q) NOT BETWEEN 3 AND 80 OR q !~ '^[A-Za-z0-9][A-Za-z0-9 ._-]*$' THEN
    RETURN '{"status":"unknown"}'::jsonb;
  END IF;
  norm:=upper(regexp_replace(q,'[ -]+','','g'));
  IF norm !~ '[A-Z]' OR norm !~ '[0-9]' THEN RETURN '{"status":"unknown"}'::jsonb; END IF;
  -- Check the complete master, even inactive or out-of-stock variants, before allowing an alias.
  SELECT array_agg(t.id) INTO variants FROM (
    SELECT v.id FROM public.product_variants v
    WHERE upper(regexp_replace(v.sku,'[ -]+','','g'))=norm
       OR v.barcode=q
       OR upper(regexp_replace(v.barcode,'[ -]+','','g'))=norm
    LIMIT 2
  ) t;
  IF coalesce(cardinality(variants),0)=0 THEN RETURN '{"status":"unknown"}'::jsonb; END IF;
  IF cardinality(variants)<>1 THEN RETURN '{"status":"ambiguous"}'::jsonb; END IF;
  SELECT v.id,v.sku INTO STRICT target FROM public.product_variants v WHERE v.id=variants[1];
  -- Reuse the existing authorised STORE search (normal, saleable, active, valid price, available qty).
  result:=public.wms_pos_store_v1('search',jsonb_build_object('store',wh,'q',target.sku));
  IF jsonb_typeof(result) IS DISTINCT FROM 'array' OR jsonb_array_length(result)>=60 THEN
    RETURN '{"status":"ambiguous"}'::jsonb;
  END IF;
  SELECT coalesce(jsonb_agg(x),'[]'::jsonb) INTO hits FROM jsonb_array_elements(result) x
    WHERE x->>'variant'=target.id::text AND x->>'sku'=target.sku;
  IF jsonb_array_length(hits)=0 THEN RETURN '{"status":"not_ready"}'::jsonb; END IF;
  RETURN jsonb_build_object('status','match','rows',hits);
END
$function$;
REVOKE ALL ON FUNCTION public.wms_pos_legacy_barcode_v1(jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.wms_pos_legacy_barcode_v1(jsonb) TO authenticated;
COMMIT;
