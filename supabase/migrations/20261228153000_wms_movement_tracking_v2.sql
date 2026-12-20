BEGIN;
SET LOCAL lock_timeout='5s';
-- Keep paging and authorization in the existing reader. All joins here are read-only.
CREATE FUNCTION public.wms_stock_movements_tracking_v2(p_warehouse_id uuid,p_offset integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $fn$
 SELECT coalesce(jsonb_agg(to_jsonb(r) || jsonb_build_object('outbound_subtype',
   CASE WHEN r.movement_type='outbound' THEN m.transaction_type::text END)
   ORDER BY r.movement_no DESC),'[]'::jsonb)
 FROM public.wms_stock_movements_scoped(p_warehouse_id,NULL,NULL,500,p_offset) r
 LEFT JOIN public.stock_movements m ON m.id=r.movement_id
$fn$;

-- The existing STORE reader is the authorization and row source for SC.
-- Only the subtype is appended, never suppressed actor IDs or internal notes.
CREATE FUNCTION public.wms_scom_movement_tracking_v2(p_warehouse_id uuid,p_offset integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
 SELECT coalesce(jsonb_agg(r.v || jsonb_build_object('outbound_subtype',
   CASE WHEN r.v->>'movement_type'='outbound' THEN m.transaction_type::text END)
   ORDER BY r.ord),'[]'::jsonb)
 FROM jsonb_array_elements(public.wms_scom_read_v1('movement',p_warehouse_id,p_offset)) WITH ORDINALITY AS r(v,ord)
 LEFT JOIN public.stock_movements m ON m.id=(r.v->>'movement_id')::uuid
$fn$;

CREATE FUNCTION public.wms_print_vendor_from_movement_v2(p_movement_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE src_wh uuid;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 SELECT a.warehouse_id INTO src_wh
 FROM public.stock_movements m JOIN public.locations l ON l.id=m.from_location_id
 JOIN public.stock_areas a ON a.id=l.area_id
 WHERE m.id=p_movement_id AND m.movement_type::text='return_out';
 IF src_wh IS NULL OR NOT coalesce((public.wms_return_capability_v65(src_wh)->>'can_return')::boolean,false)
 THEN RAISE EXCEPTION 'Retur tidak ditemukan atau akses cetak tidak tersedia'; END IF;
 RETURN public.wms_print_posted_vendor_return(src_wh,p_movement_id);
END;
$fn$;
REVOKE ALL ON FUNCTION public.wms_stock_movements_tracking_v2(uuid,integer),public.wms_scom_movement_tracking_v2(uuid,integer),public.wms_print_vendor_from_movement_v2(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_stock_movements_tracking_v2(uuid,integer),public.wms_scom_movement_tracking_v2(uuid,integer),public.wms_print_vendor_from_movement_v2(uuid) TO authenticated;
COMMIT;
