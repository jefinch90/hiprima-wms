-- V6.7.5 nonfinancial operational readiness. Does not mutate stock or bypass submit validation.
BEGIN;
CREATE FUNCTION public.wms_v675_operational_readiness(p_batch_id uuid)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 PERFORM public.wms_v43c_assert_role(ARRAY['owner','admin','warehouse_manager','operational_manager']);
 RETURN QUERY
 SELECT to_jsonb(p) || jsonb_build_object(
 'hpp_ready', EXISTS(SELECT 1 FROM public.product_variants v
 JOIN LATERAL (SELECT h.hpp FROM public.product_variant_price_history h WHERE h.variant_id=v.id ORDER BY h.created_at DESC LIMIT 1) h ON true
 WHERE v.id=p.variant_id AND v.hpp>0 AND v.hpp=v.cost_price AND v.hpp=h.hpp),
 'vendor_price_ready', EXISTS(SELECT 1 FROM public.wms_v43d_effective_price(p.batch_id,p.variant_id,p.vendor_id,p.parameter_id) e
 WHERE e.unit_price>0 AND e.currency='IDR' AND e.quote_id IS NOT DISTINCT FROM p.quote_id))
 FROM public.wms_v43c_preview_operational_batch(p_batch_id) p;
END $$;
REVOKE ALL ON FUNCTION public.wms_v675_operational_readiness(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_v675_operational_readiness(uuid) TO authenticated;
COMMIT;
