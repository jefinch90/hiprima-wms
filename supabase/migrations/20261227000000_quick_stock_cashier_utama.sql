BEGIN;
DO $guard$ BEGIN
 IF to_regprocedure('public.wms_quick_stock_utama_v1(text,integer)') IS NOT NULL THEN RAISE EXCEPTION 'Quick stock scope already exists'; END IF;
END $guard$;
CREATE FUNCTION public.wms_quick_stock_utama_v1(p_search text DEFAULT NULL,p_limit integer DEFAULT 41)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE actor uuid:=auth.uid(); store_id uuid; utama_id uuid; utama_name text; answer jsonb; permitted boolean:=false;
BEGIN
 SELECT c.warehouse_id INTO store_id FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active;
 SELECT c.warehouse_id,w.name INTO utama_id,utama_name FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='UTAMA' AND w.is_active;
 IF actor IS NOT NULL AND store_id IS NOT NULL AND utama_id IS NOT NULL AND store_id<>utama_id THEN
  SELECT EXISTS(SELECT 1 FROM public.profiles p JOIN public.wms_staff_warehouses sw ON sw.profile_id=p.id
    WHERE p.id=actor AND p.is_active AND p.role::text IN ('warehouse_staff','warehouse_manager') AND sw.warehouse_id=store_id)
    AND coalesce(public.wms_can_operate(store_id),false) INTO permitted;
 END IF;
 IF NOT permitted THEN
  IF p_search IS NULL THEN RETURN NULL; END IF;
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses Cek Stok Cepat Gudang Utama ditolak.';
 END IF;
 IF p_search IS NULL THEN
  RETURN jsonb_build_object('warehouse_id',utama_id,'warehouse_key','UTAMA','warehouse_name',utama_name,'is_active',true,'quick_only',true);
 END IF;
 IF length(btrim(p_search)) NOT BETWEEN 1 AND 80 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 150 THEN
  RAISE EXCEPTION 'Pencarian SKU tidak valid.';
 END IF;
 -- Target warehouse is derived only from server configuration. No caller-controlled warehouse,
 -- offset, financial fields, mutation operation, or arbitrary query is accepted.
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'variant_id',x.variant_id,'sku',x.sku,'product_code',x.product_code,'product_name',x.product_name,
   'color',x.color,'size',x.size,'barcode',x.barcode,
   'normal_qty',x.normal_qty,'defect_qty',x.defect_qty,'reject_qty',x.reject_qty,
   'normal_locations',x.normal_locations,'defect_locations',x.defect_locations,'reject_locations',x.reject_locations,
   'total_count',x.total_count) ORDER BY x.ordinality),'[]'::jsonb) INTO answer
 FROM public.wms_inventory_by_warehouse(utama_id,btrim(p_search),p_limit,0) WITH ORDINALITY x;
 RETURN answer;
END $fn$;
REVOKE ALL ON FUNCTION public.wms_quick_stock_utama_v1(text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_quick_stock_utama_v1(text,integer) TO authenticated;
COMMIT;
