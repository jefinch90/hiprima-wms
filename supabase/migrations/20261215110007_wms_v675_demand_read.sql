-- V6.7.5 Stage D candidate. Read-only demand view, no stock mutations.
BEGIN;
CREATE FUNCTION public.wms_v675_demand_read(p_lead integer DEFAULT 30,p_review integer DEFAULT 7,p_limit integer DEFAULT 50,p_offset integer DEFAULT 0)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF coalesce(public.current_user_role()::text,'') NOT IN ('owner','admin','operational_manager','sales_coordinator') THEN RAISE EXCEPTION 'Demand planning read denied' USING ERRCODE='42501'; END IF;
 IF p_lead IS NULL OR p_lead NOT BETWEEN 1 AND 180 OR p_review IS NULL OR p_review NOT BETWEEN 1 AND 60 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 THEN RAISE EXCEPTION 'Invalid demand pagination' USING ERRCODE='22023'; END IF;
 RETURN QUERY SELECT jsonb_build_object('variant_id',j->'variant_id','sku',j->'sku_master','product_name',j->'product_name','sold_7',j->'sold_7','sold_30',j->'sold_30','sold_90',j->'sold_90','forecast_daily',j->'forecast_daily','target_stock',j->'target_stock_position_units','stock_normal',j->'v4_stock_normal_units','incoming_final',j->'v4_incoming_po_final_units','net_need',j->'v4_net_need_before_moq','status',j->'v4_status') FROM public.get_fashion_production_preview_v4(p_lead,p_review,p_limit,p_offset) j;
END; $$;
REVOKE ALL ON FUNCTION public.wms_v675_demand_read(integer,integer,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_v675_demand_read(integer,integer,integer,integer) TO authenticated;
COMMIT;
