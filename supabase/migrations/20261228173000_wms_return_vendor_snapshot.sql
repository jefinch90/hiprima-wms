BEGIN;
SET LOCAL lock_timeout='5s';
-- Names are frozen at posting. Existing returns remain unchanged.
ALTER TABLE public.wms_return_out_documents
 ADD COLUMN vendor_id uuid,
 ADD COLUMN vendor_name_at_post text,
 ADD CONSTRAINT wms_return_out_vendor_pair CHECK (
   (vendor_id IS NULL AND vendor_name_at_post IS NULL)
   OR (vendor_id IS NOT NULL AND vendor_name_at_post IS NOT NULL AND length(vendor_name_at_post) BETWEEN 1 AND 200)
 );
CREATE FUNCTION public.wms_post_return_out_with_vendor(p_request_id uuid,p_warehouse_id uuid,p_lines jsonb,
 p_reason text,p_notes text,p_vendor_doc text,p_vendor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE d public.wms_return_out_documents%ROWTYPE; vendor_name text; posted jsonb;
BEGIN
 IF p_request_id IS NULL OR p_vendor_id IS NULL OR NOT coalesce((public.wms_return_capability_v65(p_warehouse_id)->>'can_return')::boolean,false)
 THEN RAISE EXCEPTION 'Vendor atau akses retur tidak valid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('wms_return_auto:'||p_request_id::text,0));
 SELECT * INTO d FROM public.wms_return_out_documents r WHERE r.request_id=p_request_id;
 IF FOUND THEN
  IF d.actor IS DISTINCT FROM auth.uid() OR d.warehouse_id IS DISTINCT FROM p_warehouse_id OR d.vendor_id IS DISTINCT FROM p_vendor_id
  THEN RAISE EXCEPTION 'Request retur sudah dipakai dengan vendor atau gudang berbeda'; END IF;
  RETURN public.wms_post_return_out_auto(p_request_id,p_warehouse_id,p_lines,p_reason,p_notes,p_vendor_doc);
 END IF;
 SELECT v.name INTO vendor_name FROM public.wms_inbound_multi_vendors() v WHERE v.id=p_vendor_id;
 IF vendor_name IS NULL OR vendor_name=p_vendor_id::text OR length(vendor_name)>200 THEN RAISE EXCEPTION 'Vendor tidak aktif atau belum memiliki nama yang valid'; END IF;
 posted:=public.wms_post_return_out_auto(p_request_id,p_warehouse_id,p_lines,p_reason,p_notes,p_vendor_doc);
 UPDATE public.wms_return_out_documents r
 SET vendor_id=p_vendor_id,vendor_name_at_post=vendor_name
 WHERE r.request_id=p_request_id AND r.actor=auth.uid() AND r.warehouse_id=p_warehouse_id AND r.vendor_id IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Nama vendor belum tersimpan; posting dibatalkan'; END IF;
 RETURN posted;
END;
$fn$;

CREATE FUNCTION public.wms_print_vendor_from_movement_v3(p_movement_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE receipt jsonb; name_at_post text;
BEGIN
 receipt:=public.wms_print_vendor_from_movement_v2(p_movement_id);
 SELECT d.vendor_name_at_post INTO name_at_post
 FROM public.wms_return_out_documents d JOIN public.wms_return_batches_v65 b ON b.request_id=d.request_id
 JOIN public.stock_movements m ON m.id=p_movement_id
 WHERE d.wms_reference=receipt->>'reference' AND m.created_by=d.actor
   AND EXISTS(SELECT FROM jsonb_array_elements(b.result->'lines') j WHERE j->>'new_movement_no'=m.movement_no::text);
 RETURN receipt || jsonb_build_object('vendor_name',name_at_post);
END;
$fn$;
REVOKE ALL ON FUNCTION public.wms_post_return_out_with_vendor(uuid,uuid,jsonb,text,text,text,uuid),public.wms_print_vendor_from_movement_v3(uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_post_return_out_with_vendor(uuid,uuid,jsonb,text,text,text,uuid),public.wms_print_vendor_from_movement_v3(uuid) TO authenticated;
COMMIT;
