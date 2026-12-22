BEGIN;
-- Read-only status for selected master products. Reuses existing Promo Store
-- and warehouse permission scope; no existing function/table is altered.
CREATE FUNCTION public.wms_pos_focus_readiness_v1(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $$
DECLARE desk jsonb; w uuid; main_w uuid; actor uuid:=auth.uid(); role_name text;
 item uuid; ids uuid[]; normal_store bigint; sellable_store bigint; normal_main bigint; active_product boolean; result jsonb:='[]';
BEGIN
 IF actor IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-ARRAY['store','products']<>'{}'::jsonb OR jsonb_typeof(p->'products') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Akses atau data Produk Fokus tidak valid'; END IF;
 IF jsonb_array_length(p->'products')>8 THEN RAISE EXCEPTION 'Maksimal 8 produk per grup'; END IF;
 desk:=public.wms_pos_promo_pilot('list','{}'::jsonb);
 SELECT role::text INTO role_name FROM public.profiles WHERE id=actor AND is_active;
 IF role_name IS NULL OR role_name NOT IN ('owner','admin','operational_manager','sales_coordinator') OR desk->>'store' IS NULL THEN RAISE EXCEPTION 'Akses Produk Fokus ditolak'; END IF;
 w:=(desk->>'store')::uuid;
 IF p->>'store' IS DISTINCT FROM w::text THEN RAISE EXCEPTION 'Gudang berubah'; END IF;
 -- Only show UTAMA if existing read scope permits that active warehouse.
 SELECT warehouse_id INTO main_w FROM public.wms_list_warehouses() WHERE warehouse_key='UTAMA' AND is_active;
 SELECT array_agg(DISTINCT (x.v #>> '{}')::uuid) INTO ids FROM jsonb_array_elements(p->'products') x(v);
 FOREACH item IN ARRAY coalesce(ids,ARRAY[]::uuid[]) LOOP
  IF item IS NULL THEN CONTINUE; END IF;
  SELECT b.is_active INTO active_product FROM public.products b WHERE b.id=item;
  IF NOT FOUND THEN CONTINUE; END IF;
  SELECT coalesce(sum(r.qty),0) INTO sellable_store FROM public.wms_pos_focus_rows_v1(w,item) r;
  SELECT coalesce(sum(i.qty_on_hand),0) INTO normal_store
  FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
  WHERE v.product_id=item AND a.warehouse_id=w AND upper(a.area_type::text)='NORMAL' AND a.is_active AND l.is_active AND i.qty_on_hand>0;
  normal_main:=NULL;
  IF main_w IS NOT NULL THEN
   SELECT coalesce(sum(i.qty_on_hand),0) INTO normal_main FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id
   JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
   WHERE v.product_id=item AND a.warehouse_id=main_w AND upper(a.area_type::text)='NORMAL' AND a.is_active AND l.is_active AND i.qty_on_hand>0;
  END IF;
  result:=result||jsonb_build_array(jsonb_build_object('id',item,'active',active_product,'store_ready',sellable_store,'store_normal',normal_store,'main_normal',normal_main));
 END LOOP;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wms_pos_focus_readiness_v1(jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_pos_focus_readiness_v1(jsonb) TO authenticated;
COMMIT;
