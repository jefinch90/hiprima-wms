BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path TO public, pg_catalog;
DO $pre64$ BEGIN
 IF (SELECT phase FROM public.wms_runtime_state WHERE id=1) IS DISTINCT FROM 'PREPARATION' THEN RAISE EXCEPTION 'Expected PREPARATION'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.adjust_stock_to_physical(uuid,uuid,integer,text,text,text)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '32bf8154ba4587e85d1ec1cd48c19412' THEN RAISE EXCEPTION 'Contract drift: adjust_stock_to_physical(uuid,uuid,integer,text,text,text)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.assert_wms_role(app_user_role[])')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '84a5d7c6a973f53e4ab8c4b03d2d5c1d' THEN RAISE EXCEPTION 'Contract drift: assert_wms_role(app_user_role[])'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_assert_warehouse_active(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '59e5137fe574e2e81d14502fdeb6287e' THEN RAISE EXCEPTION 'Contract drift: wms_assert_warehouse_active(uuid)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_can_operate(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'bb00e78076afd6f8b34c3dd1994e4278' THEN RAISE EXCEPTION 'Contract drift: wms_can_operate(uuid)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_require_live()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'ffa1a01acba7e4bf6785163d6b5dda91' THEN RAISE EXCEPTION 'Contract drift: wms_require_live()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_scoped_racks(uuid,uuid,text,boolean)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'a2f8db540dc8221139a01fedc7e10ed1' THEN RAISE EXCEPTION 'Contract drift: wms_scoped_racks(uuid,uuid,text,boolean)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_movement_location()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'ec934f9b3b10be501022d69096023ddd' THEN RAISE EXCEPTION 'Contract drift: public.wms_guard_movement_location()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_assert_warehouse_access(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '213d803ca761f95d32e3127f97430cd2' THEN RAISE EXCEPTION 'Contract drift: public.wms_assert_warehouse_access(uuid)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_inventory_write()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '9429807b1a42d21eb493b8061bb767e9' THEN RAISE EXCEPTION 'Contract drift: public.wms_guard_inventory_write()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_movement_access()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '15e4be5f38795680f35c02d18d6e5f2f' THEN RAISE EXCEPTION 'Contract drift: public.wms_guard_movement_access()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_v472_guard_non_sale()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'f1cb5a1148d83e636a21e9e11205c089' THEN RAISE EXCEPTION 'Non-sale guard changed'; END IF;
 IF to_regclass('public.wms_adjustment_batches_v64') IS NOT NULL OR to_regprocedure('public.wms_post_adjustment_v64(uuid,uuid,jsonb,text,text,text)') IS NOT NULL THEN RAISE EXCEPTION 'V6.4 already installed; do not rerun'; END IF;
 IF to_regprocedure('public.wms_search_transfer_skus_v63(uuid,text,integer,boolean)') IS NULL THEN RAISE EXCEPTION 'Scoped search missing'; END IF;
END;$pre64$;
DO $triggercheck$ BEGIN
 IF (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('inventory','stock_movements') AND NOT t.tgisinternal) <> 4 THEN RAISE EXCEPTION 'Unexpected stock trigger set'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.inventory'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_inventory_write BEFORE INSERT OR DELETE OR UPDATE ON public.inventory FOR EACH ROW EXECUTE FUNCTION wms_guard_inventory_write()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_movement_access BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_guard_movement_access()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_movement_location BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_guard_movement_location()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_v472_non_sale_movement BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_v472_guard_non_sale()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
END; $triggercheck$;

CREATE TABLE public.wms_adjustment_batches_v64(
 request_id uuid PRIMARY KEY, warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
 actor uuid NOT NULL REFERENCES auth.users(id), payload jsonb NOT NULL,
 result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wms_adjustment_batches_v64 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wms_adjustment_batches_v64 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_adjustment_capability_v64(p_warehouse_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE r text; ph text; ok boolean;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff','viewer']::public.app_user_role[]);
 SELECT role::text INTO r FROM public.profiles WHERE id=auth.uid();
 SELECT phase INTO ph FROM public.wms_runtime_state WHERE id=1;
 ok:=r IN ('owner','admin','warehouse_manager') AND public.wms_can_operate(p_warehouse_id) AND EXISTS(SELECT 1 FROM public.warehouses w WHERE w.id=p_warehouse_id AND w.is_active);
 RETURN jsonb_build_object('version','V6.4','phase',ph,'can_adjust',coalesce(ok,false));
END;$fn$;
CREATE FUNCTION public.wms_adjustment_racks_v64(p_warehouse_id uuid,p_variant_id uuid)
RETURNS TABLE(location_id uuid,location_code text,area_code text,qc text,current_qty integer,stock_version text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF NOT EXISTS(SELECT 1 FROM public.product_variants v WHERE v.id=p_variant_id) THEN RAISE EXCEPTION 'SKU tidak ditemukan'; END IF;
 RETURN QUERY SELECT l.id,l.code,a.code,upper(a.area_type::text),coalesce(i.qty_on_hand,0),i.updated_at::text
 FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id
 LEFT JOIN public.inventory i ON i.location_id=l.id AND i.variant_id=p_variant_id
 WHERE l.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id
 ORDER BY coalesce(i.qty_on_hand,0) DESC,a.code,l.code,l.id;
END;$fn$;
CREATE FUNCTION public.wms_post_adjustment_v64(p_request_id uuid,p_warehouse_id uuid,p_lines jsonb,p_reference text,p_reason text,p_notes text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE j jsonb; old_batch public.wms_adjustment_batches_v64%ROWTYPE; payload jsonb; result jsonb:='[]'::jsonb;
 v uuid; loc uuid; expected integer; physical integer; actual integer; ver timestamptz; expected_ver timestamptz; inserted integer; m record; ref text:=btrim(coalesce(p_reference,'')); why text:=btrim(coalesce(p_reason,'')); note text:=nullif(btrim(coalesce(p_notes,'')),'');
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF p_request_id IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Request atau baris tidak valid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 OR length(ref) NOT BETWEEN 1 AND 100 OR why NOT IN ('Stock opname','Selisih fisik','Kesalahan pencatatan','Barang ditemukan','Koreksi inventory') OR length(coalesce(note,''))>500 THEN RAISE EXCEPTION 'Referensi, alasan, atau baris tidak valid'; END IF;
 payload:=jsonb_build_object('warehouse',p_warehouse_id,'lines',p_lines,'reference',ref,'reason',why,'notes',note);
 PERFORM pg_advisory_xact_lock(hashtextextended('wms_adjustment_v64:'||p_request_id::text,0));
 SELECT * INTO old_batch FROM public.wms_adjustment_batches_v64 b WHERE b.request_id=p_request_id;
 IF FOUND THEN
   IF old_batch.actor IS DISTINCT FROM auth.uid() OR old_batch.payload IS DISTINCT FROM payload THEN RAISE EXCEPTION 'Request ID sudah dipakai dengan data berbeda'; END IF;
   RETURN old_batch.result;
 END IF;
 PERFORM public.wms_require_live();
 FOR j IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
   IF jsonb_typeof(j) IS DISTINCT FROM 'object' OR jsonb_typeof(j->'expected_qty') IS DISTINCT FROM 'number' OR jsonb_typeof(j->'physical_qty') IS DISTINCT FROM 'number' OR coalesce(j->>'expected_qty','') !~ '^(0|[1-9][0-9]{0,9})$' OR coalesce(j->>'physical_qty','') !~ '^(0|[1-9][0-9]{0,9})$' OR j->'confirmed' IS DISTINCT FROM 'true'::jsonb OR NOT (j ? 'stock_version') OR coalesce(jsonb_typeof(j->'stock_version'),'') NOT IN ('string','null') THEN RAISE EXCEPTION 'Qty atau konfirmasi fisik invalid'; END IF;
   v:=(j->>'variant_id')::uuid; loc:=(j->>'location_id')::uuid;
   expected:=(j->>'expected_qty')::integer; physical:=(j->>'physical_qty')::integer;
   IF v IS NULL OR loc IS NULL OR expected=physical THEN RAISE EXCEPTION 'SKU/rak invalid atau tidak ada selisih'; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_lines) a GROUP BY (a->>'variant_id')::uuid,(a->>'location_id')::uuid HAVING count(*)>1) THEN RAISE EXCEPTION 'Duplikat SKU dan rak'; END IF;
 FOR j IN SELECT value FROM jsonb_array_elements(p_lines) ORDER BY (value->>'variant_id')::uuid,(value->>'location_id')::uuid LOOP
   v:=(j->>'variant_id')::uuid; loc:=(j->>'location_id')::uuid; expected:=(j->>'expected_qty')::integer; physical:=(j->>'physical_qty')::integer; expected_ver:=(j->>'stock_version')::timestamptz;
   IF NOT EXISTS(SELECT 1 FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE l.id=loc AND l.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id) THEN RAISE EXCEPTION 'Rak salah gudang atau tidak aktif'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.product_variants pv WHERE pv.id=v) THEN RAISE EXCEPTION 'SKU tidak ditemukan'; END IF;
   INSERT INTO public.inventory(variant_id,location_id,qty_on_hand) VALUES(v,loc,0) ON CONFLICT(variant_id,location_id) DO NOTHING;
   GET DIAGNOSTICS inserted=ROW_COUNT;
   SELECT i.qty_on_hand,i.updated_at INTO STRICT actual,ver FROM public.inventory i WHERE i.variant_id=v AND i.location_id=loc FOR UPDATE;
   IF actual<>expected OR (inserted=1 AND expected_ver IS NOT NULL) OR (inserted=0 AND ver IS DISTINCT FROM expected_ver) THEN RAISE EXCEPTION 'Stok berubah sejak diperiksa; hitung ulang'; END IF;
   SELECT * INTO STRICT m FROM public.adjust_stock_to_physical(v,loc,physical,ref,why,note);
   result:=result||jsonb_build_array(to_jsonb(m)||jsonb_build_object('variant_id',v,'location_id',loc));
 END LOOP;
 result:=jsonb_build_object('request_id',p_request_id,'reference',ref,'lines',result);
 INSERT INTO public.wms_adjustment_batches_v64(request_id,warehouse_id,actor,payload,result) VALUES(p_request_id,p_warehouse_id,auth.uid(),payload,result);
 RETURN result;
END;$fn$;
REVOKE ALL ON FUNCTION public.wms_adjustment_capability_v64(uuid),public.wms_adjustment_racks_v64(uuid,uuid),public.wms_post_adjustment_v64(uuid,uuid,jsonb,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_adjustment_capability_v64(uuid),public.wms_adjustment_racks_v64(uuid,uuid),public.wms_post_adjustment_v64(uuid,uuid,jsonb,text,text,text) TO authenticated;
-- Existing stock opname search is intentionally unchanged. Only legacy write RPC is internalized.
REVOKE ALL ON FUNCTION public.adjust_stock_to_physical(uuid,uuid,integer,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
