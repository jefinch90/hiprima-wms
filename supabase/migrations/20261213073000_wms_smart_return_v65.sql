BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path TO public, pg_catalog;
DO $pre65$ BEGIN
 IF (SELECT phase FROM public.wms_runtime_state WHERE id=1) IS DISTINCT FROM 'PREPARATION' THEN RAISE EXCEPTION 'Expected PREPARATION'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.receive_return_stock(uuid,uuid,integer,text,text,text)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '92d47319b6b4517bfa46937813be8b8e' THEN RAISE EXCEPTION 'Contract drift: receive_return_stock(uuid,uuid,integer,text,text,text)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.return_stock_to_supplier(uuid,uuid,integer,text,text,text)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '1a2fd009f97b401bf341f66045fff153' THEN RAISE EXCEPTION 'Contract drift: return_stock_to_supplier(uuid,uuid,integer,text,text,text)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.assert_wms_role(app_user_role[])')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '84a5d7c6a973f53e4ab8c4b03d2d5c1d' THEN RAISE EXCEPTION 'Contract drift: assert_wms_role(app_user_role[])'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_assert_warehouse_active(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '59e5137fe574e2e81d14502fdeb6287e' THEN RAISE EXCEPTION 'Contract drift: wms_assert_warehouse_active(uuid)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_assert_warehouse_access(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '213d803ca761f95d32e3127f97430cd2' THEN RAISE EXCEPTION 'Contract drift: wms_assert_warehouse_access(uuid)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_can_operate(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'bb00e78076afd6f8b34c3dd1994e4278' THEN RAISE EXCEPTION 'Contract drift: wms_can_operate(uuid)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_require_live()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'ffa1a01acba7e4bf6785163d6b5dda91' THEN RAISE EXCEPTION 'Contract drift: wms_require_live()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_inventory_write()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '9429807b1a42d21eb493b8061bb767e9' THEN RAISE EXCEPTION 'Contract drift: wms_guard_inventory_write()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_movement_access()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '15e4be5f38795680f35c02d18d6e5f2f' THEN RAISE EXCEPTION 'Contract drift: wms_guard_movement_access()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_movement_location()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'ec934f9b3b10be501022d69096023ddd' THEN RAISE EXCEPTION 'Contract drift: wms_guard_movement_location()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_v472_guard_non_sale()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'f1cb5a1148d83e636a21e9e11205c089' THEN RAISE EXCEPTION 'Contract drift: wms_v472_guard_non_sale()'; END IF;
 IF to_regclass('public.wms_return_batches_v65') IS NOT NULL OR to_regprocedure('public.wms_post_return_v65(uuid,uuid,text,jsonb,text,text,text)') IS NOT NULL THEN RAISE EXCEPTION 'V6.5 already installed; do not rerun'; END IF;
END;$pre65$;
DO $triggercheck$ BEGIN
 IF (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('inventory','stock_movements') AND NOT t.tgisinternal) <> 4 THEN RAISE EXCEPTION 'Unexpected stock trigger set'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.inventory'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_inventory_write BEFORE INSERT OR DELETE OR UPDATE ON public.inventory FOR EACH ROW EXECUTE FUNCTION wms_guard_inventory_write()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_movement_access BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_guard_movement_access()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_movement_location BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_guard_movement_location()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_v472_non_sale_movement BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_v472_guard_non_sale()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
END; $triggercheck$;

CREATE TABLE public.wms_return_batches_v65(
 request_id uuid PRIMARY KEY, warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
 actor uuid NOT NULL REFERENCES auth.users(id), payload jsonb NOT NULL,
 result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wms_return_batches_v65 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wms_return_batches_v65 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_return_capability_v65(p_warehouse_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE r text; ph text; ok boolean;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff','viewer']::public.app_user_role[]);
 SELECT role::text INTO r FROM public.profiles WHERE id=auth.uid();
 SELECT phase INTO ph FROM public.wms_runtime_state WHERE id=1;
 ok:=r IN ('owner','admin','warehouse_manager','warehouse_staff') AND public.wms_can_operate(p_warehouse_id) AND EXISTS(SELECT 1 FROM public.warehouses w WHERE w.id=p_warehouse_id AND w.is_active);
 RETURN jsonb_build_object('version','V6.5','phase',ph,'can_return',coalesce(ok,false));
END;$fn$;
CREATE FUNCTION public.wms_return_racks_v65(p_warehouse_id uuid,p_variant_id uuid,p_positive_only boolean DEFAULT false)
RETURNS TABLE(location_id uuid,location_code text,area_code text,qc text,current_qty integer,stock_version text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF NOT EXISTS(SELECT 1 FROM public.product_variants v JOIN public.products p ON p.id=v.product_id WHERE v.id=p_variant_id AND v.is_active AND p.is_active) THEN RAISE EXCEPTION 'SKU tidak aktif'; END IF;
 RETURN QUERY SELECT l.id,l.code,a.code,upper(a.area_type::text),coalesce(i.qty_on_hand,0),i.updated_at::text
 FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id
 LEFT JOIN public.inventory i ON i.location_id=l.id AND i.variant_id=p_variant_id
 WHERE l.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id AND (NOT coalesce(p_positive_only,false) OR coalesce(i.qty_on_hand,0)>0)
 ORDER BY coalesce(i.qty_on_hand,0) DESC,a.code,l.code,l.id;
END;$fn$;
CREATE FUNCTION public.wms_search_return_skus_v65(p_warehouse_id uuid,p_search text,p_limit integer DEFAULT 30,p_positive_only boolean DEFAULT false)
RETURNS TABLE(variant_id uuid,sku text,product_code text,product_name text,brand text,color text,size text,total_qty bigint,rack_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE q text:=lower(btrim(coalesce(p_search,'')));
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF q='' OR length(q)>100 THEN RETURN; END IF;
 RETURN QUERY SELECT pv.id,pv.sku,p.product_code,p.name,p.brand,pv.color,pv.size,coalesce(z.qty,0)::bigint,coalesce(z.racks,0)::bigint
 FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id
 LEFT JOIN LATERAL (SELECT sum(i.qty_on_hand)::bigint qty,count(*)::bigint racks FROM public.inventory i JOIN public.locations l ON l.id=i.location_id AND l.is_active JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND a.warehouse_id=p_warehouse_id WHERE i.variant_id=pv.id AND i.qty_on_hand>0) z ON true
 WHERE pv.is_active AND p.is_active AND (NOT coalesce(p_positive_only,false) OR coalesce(z.qty,0)>0) AND (strpos(lower(pv.sku),q)>0 OR strpos(lower(p.product_code),q)>0 OR strpos(lower(p.name),q)>0 OR strpos(lower(coalesce(pv.color,'')),q)>0)
 ORDER BY CASE WHEN lower(pv.sku)=q THEN 0 WHEN strpos(lower(pv.sku),q)=1 THEN 1 WHEN strpos(lower(pv.sku),q)>0 THEN 2 ELSE 3 END,pv.sku,pv.id LIMIT least(greatest(coalesce(p_limit,30),1),50);
END;$fn$;
CREATE FUNCTION public.wms_post_return_v65(p_request_id uuid,p_warehouse_id uuid,p_direction text,p_lines jsonb,p_reference text,p_reason text,p_notes text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE j jsonb; old_batch public.wms_return_batches_v65%ROWTYPE; payload jsonb; result jsonb:='[]'::jsonb;
 v uuid; loc uuid; amount integer; expected integer; actual integer; after_qty integer; ver timestamptz; expected_ver timestamptz; inserted integer; movement bigint; qc text;
 ref text:=btrim(coalesce(p_reference,'')); why text:=btrim(coalesce(p_reason,'')); note text:=nullif(btrim(coalesce(p_notes,'')),'');
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF p_request_id IS NULL OR coalesce(p_direction,'') NOT IN ('IN','OUT') OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Request atau baris tidak valid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 OR length(ref) NOT BETWEEN 1 AND 100 OR length(coalesce(note,''))>500 OR (p_direction='IN' AND why NOT IN ('Return customer','Salah size / warna','Barang defect','Barang tidak sesuai','Gagal kirim / RTS','Komplain customer','Lainnya')) OR (p_direction='OUT' AND why NOT IN ('Return ke supplier','Barang defect','Barang reject','Salah produksi','Tidak sesuai PO','Kelebihan kirim','Lainnya')) OR (why='Lainnya' AND note IS NULL) THEN RAISE EXCEPTION 'Referensi, alasan, catatan atau baris tidak valid'; END IF;
 payload:=jsonb_build_object('warehouse',p_warehouse_id,'direction',p_direction,'lines',p_lines,'reference',ref,'reason',why,'notes',note);
 PERFORM pg_advisory_xact_lock(hashtextextended('wms_return_v65:'||p_request_id::text,0));
 SELECT * INTO old_batch FROM public.wms_return_batches_v65 b WHERE b.request_id=p_request_id;
 IF FOUND THEN
   IF old_batch.actor IS DISTINCT FROM auth.uid() OR old_batch.payload IS DISTINCT FROM payload THEN RAISE EXCEPTION 'Request ID sudah dipakai dengan data berbeda'; END IF;
   RETURN old_batch.result;
 END IF;
 PERFORM public.wms_require_live();
 FOR j IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
   IF jsonb_typeof(j) IS DISTINCT FROM 'object' OR jsonb_typeof(j->'quantity') IS DISTINCT FROM 'number' OR jsonb_typeof(j->'expected_qty') IS DISTINCT FROM 'number' OR coalesce(j->>'quantity','') !~ '^[1-9][0-9]{0,9}$' OR coalesce(j->>'expected_qty','') !~ '^(0|[1-9][0-9]{0,9})$' OR j->'confirmed' IS DISTINCT FROM 'true'::jsonb OR coalesce(j->>'qc','') NOT IN ('NORMAL','DEFECT','REJECT') OR NOT (j ? 'stock_version') OR coalesce(jsonb_typeof(j->'stock_version'),'') NOT IN ('string','null') THEN RAISE EXCEPTION 'Qty, QC atau konfirmasi fisik invalid'; END IF;
   v:=(j->>'variant_id')::uuid; loc:=(j->>'location_id')::uuid; amount:=(j->>'quantity')::integer; expected:=(j->>'expected_qty')::integer;
   IF v IS NULL OR loc IS NULL THEN RAISE EXCEPTION 'SKU dan rak wajib'; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_lines) e GROUP BY (e->>'variant_id')::uuid,(e->>'location_id')::uuid HAVING count(*)>1) THEN RAISE EXCEPTION 'Duplikat SKU dan rak'; END IF;
 FOR j IN SELECT value FROM jsonb_array_elements(p_lines) ORDER BY (value->>'variant_id')::uuid,(value->>'location_id')::uuid LOOP
   v:=(j->>'variant_id')::uuid; loc:=(j->>'location_id')::uuid; amount:=(j->>'quantity')::integer; expected:=(j->>'expected_qty')::integer; expected_ver:=(j->>'stock_version')::timestamptz;
   SELECT upper(a.area_type::text) INTO qc FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE l.id=loc AND l.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id FOR SHARE OF l,a;
   IF qc IS NULL OR qc IS DISTINCT FROM j->>'qc' THEN RAISE EXCEPTION 'Rak atau QC tidak sesuai gudang'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id WHERE pv.id=v AND pv.is_active AND p.is_active) THEN RAISE EXCEPTION 'SKU tidak aktif'; END IF;
   inserted:=0;
   IF p_direction='IN' THEN
     INSERT INTO public.inventory(variant_id,location_id,qty_on_hand) VALUES(v,loc,0) ON CONFLICT(variant_id,location_id) DO NOTHING;
     GET DIAGNOSTICS inserted=ROW_COUNT;
   END IF;
   SELECT i.qty_on_hand,i.updated_at INTO actual,ver FROM public.inventory i WHERE i.variant_id=v AND i.location_id=loc FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Stok tidak cukup'; END IF;
   IF actual<>expected OR (inserted=1 AND expected_ver IS NOT NULL) OR (inserted=0 AND ver IS DISTINCT FROM expected_ver) THEN RAISE EXCEPTION 'Stok berubah sejak diperiksa; muat ulang'; END IF;
   IF p_direction='OUT' AND amount>actual THEN RAISE EXCEPTION 'Stok tidak cukup'; END IF;
   IF p_direction='IN' AND actual::bigint+amount>2147483647 THEN RAISE EXCEPTION 'Qty melebihi batas'; END IF;
   after_qty:=CASE WHEN p_direction='IN' THEN actual+amount ELSE actual-amount END;
   UPDATE public.inventory SET qty_on_hand=after_qty,updated_at=clock_timestamp() WHERE variant_id=v AND location_id=loc;
   INSERT INTO public.stock_movements(movement_type,variant_id,from_location_id,to_location_id,quantity,reason,reference_no,notes,created_by)
   VALUES ((CASE WHEN p_direction='IN' THEN 'return_in' ELSE 'return_out' END)::public.stock_movement_type,v,CASE WHEN p_direction='OUT' THEN loc END,CASE WHEN p_direction='IN' THEN loc END,amount,why,ref,note,auth.uid()) RETURNING movement_no INTO movement;
   result:=result||jsonb_build_array(jsonb_build_object('variant_id',v,'location_id',loc,'qc',qc,'quantity',amount,'qty_after',after_qty,'new_movement_no',movement::text));
 END LOOP;
 result:=jsonb_build_object('request_id',p_request_id,'reference',ref,'direction',p_direction,'lines',result);
 INSERT INTO public.wms_return_batches_v65(request_id,warehouse_id,actor,payload,result) VALUES(p_request_id,p_warehouse_id,auth.uid(),payload,result);
 RETURN result;
END;$fn$;
REVOKE ALL ON FUNCTION public.wms_return_capability_v65(uuid),public.wms_return_racks_v65(uuid,uuid,boolean),public.wms_search_return_skus_v65(uuid,text,integer,boolean),public.wms_post_return_v65(uuid,uuid,text,jsonb,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_return_capability_v65(uuid),public.wms_return_racks_v65(uuid,uuid,boolean),public.wms_search_return_skus_v65(uuid,text,integer,boolean),public.wms_post_return_v65(uuid,uuid,text,jsonb,text,text,text) TO authenticated;
REVOKE ALL ON FUNCTION public.receive_return_stock(uuid,uuid,integer,text,text,text),public.return_stock_to_supplier(uuid,uuid,integer,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
