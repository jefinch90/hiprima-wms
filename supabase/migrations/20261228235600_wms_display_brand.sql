BEGIN;
SET LOCAL lock_timeout='3s';
-- Only attach master brand labels to the already-authorized display snapshot.
CREATE FUNCTION public.wms_display_brand_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE base jsonb; enriched jsonb;
BEGIN
 base:=public.wms_display_priority_v1();
 SELECT coalesce(jsonb_agg(x.r||jsonb_build_object('brand',nullif(btrim(p.brand::text),'')) ORDER BY x.ord),'[]'::jsonb)
 INTO enriched FROM jsonb_array_elements(base->'rows') WITH ORDINALITY x(r,ord)
 LEFT JOIN public.products p ON p.id=(x.r->>'product_id')::uuid;
 RETURN jsonb_set(base,'{rows}',enriched);
END;$f$;
REVOKE ALL ON FUNCTION public.wms_display_brand_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_display_brand_v1() TO authenticated;
COMMIT;
