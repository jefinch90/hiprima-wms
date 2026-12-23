BEGIN;
-- Read-only: enrich existing authorized recommendation rows with the verified master brand.
CREATE FUNCTION public.wms_clearance_candidates_brand_v1()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE base jsonb; enriched jsonb;
BEGIN
 base:=public.wms_clearance_candidates_v1();
 SELECT coalesce(jsonb_agg(x.r||jsonb_build_object('brand',nullif(btrim(p.brand::text),'')) ORDER BY x.ord),'[]'::jsonb)
 INTO enriched FROM jsonb_array_elements(base->'rows') WITH ORDINALITY x(r,ord)
 LEFT JOIN public.product_variants v ON v.id=(x.r->>'id')::uuid
 LEFT JOIN public.products p ON p.id=v.product_id;
 RETURN jsonb_set(base,'{rows}',enriched);
END$f$;
REVOKE ALL ON FUNCTION public.wms_clearance_candidates_brand_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_candidates_brand_v1() TO authenticated;
COMMIT;
