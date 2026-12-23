BEGIN;
SET LOCAL lock_timeout='3s';
CREATE FUNCTION public.wms_cycle_scan_resolve_v1(p_session_id uuid,p_location_id uuid,p_code text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE s public.stock_opname_sessions%ROWTYPE; v_ids uuid[]; v_norm text; v_code text:=btrim(p_code); l record;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_require_live();
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id;
 IF s.id IS NULL OR s.opname_type<>'cycle_count' OR s.status NOT IN ('draft','counting') THEN RAISE EXCEPTION 'Sesi Cycle Count tidak aktif'; END IF;
 PERFORM public.wms_assert_warehouse_active(s.warehouse_id);
 IF NOT EXISTS (SELECT 1 FROM public.stock_opname_locations ol JOIN public.locations loc ON loc.id=ol.location_id JOIN public.stock_areas a ON a.id=loc.area_id WHERE ol.session_id=s.id AND ol.location_id=p_location_id AND a.warehouse_id=s.warehouse_id) THEN RAISE EXCEPTION 'Rak tidak sesuai sesi'; END IF;
 IF v_code IS NULL OR length(v_code)>80 OR v_code !~ '^[A-Za-z0-9][A-Za-z0-9 ._-]*$' THEN RETURN '{"status":"unknown"}'::jsonb; END IF;
 v_norm:=upper(regexp_replace(v_code,'[ -]+','','g'));
 SELECT array_agg(x.id) INTO v_ids FROM (
 SELECT v.id FROM public.product_variants v WHERE upper(btrim(v.sku))=upper(v_code) OR upper(btrim(v.barcode))=upper(v_code)
 OR (v_norm~'[A-Z]' AND v_norm~'[0-9]' AND (upper(regexp_replace(v.sku,'[ -]+','','g'))=v_norm OR upper(regexp_replace(v.barcode,'[ -]+','','g'))=v_norm)) LIMIT 2
 ) x;
 IF coalesce(cardinality(v_ids),0)=0 THEN RETURN '{"status":"unknown"}'::jsonb; END IF;
 IF cardinality(v_ids)<>1 THEN RETURN '{"status":"ambiguous"}'::jsonb; END IF;
 SELECT ol.id line_id,ol.variant_id,v.sku,p.name product_name,v.color,v.size,ol.counted_qty,ol.counted_at,ol.recount_qty,ol.recounted_at,ol.variance_reason_category,ol.investigation_notes
 INTO l FROM public.stock_opname_lines ol JOIN public.product_variants v ON v.id=ol.variant_id JOIN public.products p ON p.id=v.product_id WHERE ol.session_id=s.id AND ol.location_id=p_location_id AND ol.variant_id=v_ids[1];
 IF NOT FOUND THEN RETURN jsonb_build_object('status','outside_rack','sku',(SELECT sku FROM public.product_variants WHERE id=v_ids[1])); END IF;
 RETURN jsonb_build_object('status','match','line',to_jsonb(l));
END;$f$;
REVOKE ALL ON FUNCTION public.wms_cycle_scan_resolve_v1(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_cycle_scan_resolve_v1(uuid,uuid,text) TO authenticated;

CREATE FUNCTION public.wms_cycle_count_cas_v1(p_session_id uuid,p_location_id uuid,p_variant_id uuid,p_expected_qty integer,p_expected_at timestamptz,p_expected_recount integer,p_expected_recount_at timestamptz,p_expected_reason text,p_expected_notes text,p_new_qty integer,p_undo boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE s public.stock_opname_sessions%ROWTYPE; l public.stock_opname_lines%ROWTYPE;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_require_live();
 -- Same session lock as existing save_stock_opname_count; compare-and-set inside that transaction.
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id FOR UPDATE;
 IF s.id IS NULL OR s.opname_type<>'cycle_count' OR s.status NOT IN ('draft','counting') THEN RAISE EXCEPTION 'Sesi Cycle Count tidak aktif'; END IF;
 PERFORM public.wms_assert_warehouse_active(s.warehouse_id);
 IF NOT EXISTS (SELECT 1 FROM public.stock_opname_locations ol JOIN public.locations loc ON loc.id=ol.location_id JOIN public.stock_areas a ON a.id=loc.area_id WHERE ol.session_id=s.id AND ol.location_id=p_location_id AND a.warehouse_id=s.warehouse_id) THEN RAISE EXCEPTION 'Rak tidak sesuai sesi'; END IF;
 SELECT * INTO l FROM public.stock_opname_lines WHERE session_id=s.id AND location_id=p_location_id AND variant_id=p_variant_id FOR UPDATE;
 IF l.id IS NULL THEN RAISE EXCEPTION 'SKU tidak ada di rak aktif'; END IF;
 IF l.counted_qty IS DISTINCT FROM p_expected_qty OR l.counted_at IS DISTINCT FROM p_expected_at
 OR l.recount_qty IS DISTINCT FROM p_expected_recount OR l.recounted_at IS DISTINCT FROM p_expected_recount_at
 OR l.variance_reason_category IS DISTINCT FROM p_expected_reason OR l.investigation_notes IS DISTINCT FROM p_expected_notes THEN
  RETURN jsonb_build_object('status','conflict'); END IF;
 IF p_undo IS TRUE AND (l.counted_by IS DISTINCT FROM auth.uid() OR l.recount_qty IS NOT NULL OR l.variance_reason_category IS NOT NULL OR l.investigation_notes IS NOT NULL) THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF p_new_qty IS NULL THEN
  IF p_undo IS DISTINCT FROM true OR l.counted_qty IS NULL THEN RAISE EXCEPTION 'Jumlah fisik wajib diisi'; END IF;
  UPDATE public.stock_opname_lines SET counted_qty=NULL,counted_by=NULL,counted_at=NULL,recount_qty=NULL,recounted_by=NULL,recounted_at=NULL,updated_at=now() WHERE id=l.id;
 ELSIF p_new_qty<0 THEN RAISE EXCEPTION 'Jumlah fisik tidak valid';
 ELSE
  IF l.counted_qty IS DISTINCT FROM p_new_qty THEN
   PERFORM public.save_stock_opname_count(s.id,p_variant_id,p_location_id,p_new_qty);
  END IF;
 END IF;
 SELECT * INTO STRICT l FROM public.stock_opname_lines WHERE id=l.id;
 RETURN jsonb_build_object('status','saved','counted_qty',l.counted_qty,'counted_at',l.counted_at);
END;$f$;
REVOKE ALL ON FUNCTION public.wms_cycle_count_cas_v1(uuid,uuid,uuid,integer,timestamptz,integer,timestamptz,text,text,integer,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_cycle_count_cas_v1(uuid,uuid,uuid,integer,timestamptz,integer,timestamptz,text,text,integer,boolean) TO authenticated;
COMMIT;
