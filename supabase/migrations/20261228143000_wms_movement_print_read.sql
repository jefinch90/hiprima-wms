BEGIN;
SET LOCAL lock_timeout='5s';
CREATE FUNCTION public.wms_movement_audit_actor_names(p_actor_ids uuid[])
RETURNS TABLE(actor_id uuid, actor_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
BEGIN
  PERFORM public.assert_wms_role(ARRAY['owner','admin']::public.app_user_role[]);
  IF coalesce(cardinality(p_actor_ids),0) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Jumlah pengguna tidak valid'; END IF;
  RETURN QUERY SELECT p.id, nullif(btrim(p.full_name),'') FROM public.profiles p WHERE p.id=ANY(p_actor_ids);
END;
$fn$;

CREATE FUNCTION public.wms_print_posted_vendor_return(p_warehouse_id uuid,p_movement_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE anchor record; result jsonb; n integer;
BEGIN
  IF p_warehouse_id IS NULL OR p_movement_id IS NULL OR NOT coalesce((public.wms_return_capability_v65(p_warehouse_id)->>'can_return')::boolean,false)
  THEN RAISE EXCEPTION 'Akses cetak retur ditolak'; END IF;
  SELECT m.movement_no::text AS no,m.reference_no,m.created_at,m.created_by INTO anchor
  FROM public.stock_movements m JOIN public.locations l ON l.id=m.from_location_id
  JOIN public.stock_areas a ON a.id=l.area_id
  WHERE m.id=p_movement_id AND a.warehouse_id=p_warehouse_id AND m.movement_type::text='return_out';
  IF NOT FOUND OR anchor.reference_no IS NULL THEN RAISE EXCEPTION 'Retur tidak ditemukan di gudang ini'; END IF;
  SELECT count(*) INTO n FROM public.wms_return_batches_v65 b
  WHERE b.warehouse_id=p_warehouse_id AND b.actor=anchor.created_by
    AND b.payload->>'direction'='OUT' AND b.payload->>'reference'=anchor.reference_no
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(b.result->'lines') j WHERE j->>'new_movement_no'=anchor.no);
  IF n<>1 THEN RAISE EXCEPTION 'Detail satu dokumen retur belum terverifikasi; cek riwayat bersama Admin'; END IF;
  WITH batch AS (
    SELECT b.* FROM public.wms_return_batches_v65 b
    WHERE b.warehouse_id=p_warehouse_id AND b.actor=anchor.created_by
      AND b.payload->>'direction'='OUT' AND b.payload->>'reference'=anchor.reference_no
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(b.result->'lines') j WHERE j->>'new_movement_no'=anchor.no)
  ), lines AS (
    SELECT j.ord, j.v->>'qc' qc, (j.v->>'quantity')::integer qty, pv.sku,p.name
    FROM batch b CROSS JOIN LATERAL jsonb_array_elements(b.result->'lines') WITH ORDINALITY j(v,ord)
    JOIN public.stock_movements m ON m.movement_no=(j.v->>'new_movement_no')::bigint AND m.movement_type::text='return_out'
      AND m.created_by=b.actor AND m.reference_no=anchor.reference_no AND m.quantity=(j.v->>'quantity')::integer
      AND m.variant_id=(j.v->>'variant_id')::uuid AND m.from_location_id=(j.v->>'location_id')::uuid
    JOIN public.locations l ON l.id=m.from_location_id JOIN public.stock_areas a ON a.id=l.area_id AND a.warehouse_id=b.warehouse_id
    JOIN public.product_variants pv ON pv.id=m.variant_id JOIN public.products p ON p.id=pv.product_id
    WHERE j.v->>'qc' IN ('NORMAL','DEFECT','REJECT')
  )
  SELECT jsonb_build_object('reference',anchor.reference_no,'posted_at',anchor.created_at,'vendor_doc',d.vendor_document,
    'lines', (SELECT jsonb_agg(jsonb_build_object('sku',x.sku,'product',x.name,'qc',x.qc,'quantity',x.qty) ORDER BY x.ord) FROM lines x))
  INTO result FROM batch b LEFT JOIN public.wms_return_out_documents d ON d.request_id=b.request_id AND d.warehouse_id=b.warehouse_id
  WHERE (SELECT count(*) FROM lines)=jsonb_array_length(b.result->'lines');
  IF result IS NULL OR result->'lines' IS NULL OR result->'lines'='null'::jsonb THEN RAISE EXCEPTION 'Daftar retur tidak lengkap; jangan dicetak'; END IF;
  RETURN result;
END;
$fn$;
REVOKE ALL ON FUNCTION public.wms_movement_audit_actor_names(uuid[]), public.wms_print_posted_vendor_return(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_movement_audit_actor_names(uuid[]), public.wms_print_posted_vendor_return(uuid,uuid) TO authenticated;
COMMIT;
