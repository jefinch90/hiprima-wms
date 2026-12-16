BEGIN;
-- Same reference domain as wms_ev7_legacy_ref_unique, across all warehouses.
-- Only an availability bit leaves this function. Never reserve or post.
CREATE FUNCTION public.wms_bazar_reference_available(p_warehouse_id uuid,p_request_id uuid,p_delivery_note text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $check$
DECLARE ref text:=nullif(btrim(p_delivery_note),'');
BEGIN
 IF NOT EXISTS (SELECT FROM public.profiles WHERE id=auth.uid() AND is_active
    AND role::text IN ('owner','admin','warehouse_manager','operational_manager','warehouse_staff'))
 THEN RAISE EXCEPTION 'Akses ditolak' USING ERRCODE='42501'; END IF;
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF ref IS NULL OR length(ref)>120 OR p_request_id IS NULL THEN RAISE EXCEPTION 'Referensi tidak valid'; END IF;
 -- Same transaction lock as EV7. A busy request never implies rejection.
 IF NOT pg_try_advisory_xact_lock(hashtextextended(p_request_id::text,0)) THEN
   RAISE EXCEPTION 'Status masih diproses' USING ERRCODE='55P03';
 END IF;
 RETURN NOT EXISTS (
   SELECT FROM public.wms_inbound_documents d
   WHERE d.receipt_kind<>'PURCHASE'
     AND d.sj_key=upper(regexp_replace(ref,'\s+',' ','g'))
     AND d.request_id<>p_request_id
 );
END;$check$;
REVOKE ALL ON FUNCTION public.wms_bazar_reference_available(uuid,uuid,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_bazar_reference_available(uuid,uuid,text) TO authenticated;
DO $verify$
BEGIN
 IF has_function_privilege('anon','public.wms_bazar_reference_available(uuid,uuid,text)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.wms_bazar_reference_available(uuid,uuid,text)','EXECUTE')
 OR NOT EXISTS(SELECT FROM pg_index WHERE indexrelid='public.wms_ev7_legacy_ref_unique'::regclass
   AND indrelid='public.wms_inbound_documents'::regclass AND indisvalid AND indisunique)
 THEN RAISE EXCEPTION 'Kontrak EV7 tidak sesuai'; END IF;
END;$verify$;

-- Status only. Missing or busy is never authorization to replace a request.
CREATE FUNCTION public.wms_bazar_pending_status(p_warehouse_id uuid,p_request_id uuid,
 p_delivery_note text,p_received_date date,p_notes text,p_lines jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $status$
DECLARE
 actor uuid:=auth.uid();
 ref text:=nullif(btrim(p_delivery_note),'');
 key_sj text:=upper(regexp_replace(ref,'\s+',' ','g'));
 doc public.wms_inbound_documents%ROWTYPE;
 uncertain constant jsonb:='{"status":"unknown"}';
BEGIN
 IF NOT EXISTS(SELECT FROM public.profiles WHERE id=actor AND is_active
   AND role::text IN ('owner','admin','warehouse_manager','operational_manager','warehouse_staff'))
 THEN RAISE EXCEPTION 'Akses ditolak' USING ERRCODE='42501'; END IF;
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF p_request_id IS NULL OR ref IS NULL OR length(ref)>120 OR p_received_date IS NULL
   OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RETURN uncertain; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200
   OR NOT pg_try_advisory_xact_lock(hashtextextended(p_request_id::text,0))
 THEN RETURN uncertain; END IF;
 SELECT * INTO doc FROM public.wms_inbound_documents WHERE request_id=p_request_id;
 IF FOUND THEN
   IF doc.created_by=actor AND doc.warehouse_id=p_warehouse_id AND doc.receipt_kind='LEGACY_BAZAR'
     AND doc.vendor_id IS NULL AND doc.po_reference IS NULL AND doc.sj_key=key_sj
     AND doc.received_date=p_received_date AND doc.notes IS NOT DISTINCT FROM nullif(btrim(p_notes),'')
     AND doc.request_lines=p_lines AND doc.result->>'request_id'=p_request_id::text
     AND doc.result->>'receipt_kind'='LEGACY_BAZAR' AND doc.result->>'sj_number'=ref
     AND doc.result->>'receipt_no'=doc.receipt_no THEN
     RETURN jsonb_build_object('status','posted','receipt',doc.result);
   END IF;
   RETURN uncertain;
 END IF;
 IF EXISTS(SELECT FROM public.wms_inbound_documents WHERE sj_key=key_sj
   AND receipt_kind<>'PURCHASE' AND request_id<>p_request_id)
 THEN RETURN '{"status":"duplicate"}'::jsonb; END IF;
 RETURN uncertain;
END;$status$;
REVOKE ALL ON FUNCTION public.wms_bazar_pending_status(uuid,uuid,text,date,text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_bazar_pending_status(uuid,uuid,text,date,text,jsonb) TO authenticated;
DO $acl$
BEGIN
 IF has_function_privilege('anon','public.wms_bazar_pending_status(uuid,uuid,text,date,text,jsonb)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.wms_bazar_pending_status(uuid,uuid,text,date,text,jsonb)','EXECUTE')
 THEN RAISE EXCEPTION 'ACL status Bazar tidak sesuai'; END IF;
END;$acl$;
COMMIT;
