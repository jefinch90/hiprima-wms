BEGIN;
-- Read-only STORE merchandising snapshot, independent of POS posting.
CREATE FUNCTION public.wms_display_control_v1(p_scope_only boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE actor uuid:=auth.uid(); role_name text; store_id uuid; main_id uuid; store_access boolean:=false; main_access boolean:=false;
 can_store boolean:=false; can_main boolean:=false; scope jsonb; result jsonb; today date:=(statement_timestamp() AT TIME ZONE 'Asia/Jakarta')::date;
BEGIN
 SELECT role::text INTO role_name FROM public.profiles WHERE id=actor AND is_active;
 SELECT w.id INTO store_id FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id WHERE c.warehouse_key='STORE' AND w.is_active;
 SELECT w.id INTO main_id FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id WHERE c.warehouse_key='UTAMA' AND w.is_active;
 IF actor IS NOT NULL AND role_name IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager','sales_coordinator') AND store_id IS NOT NULL AND main_id IS NOT NULL AND main_id<>store_id THEN
   SELECT EXISTS(SELECT FROM public.wms_list_warehouses() WHERE warehouse_id=store_id AND is_active),
          EXISTS(SELECT FROM public.wms_list_warehouses() WHERE warehouse_id=main_id AND is_active) INTO store_access,main_access;
   IF NOT main_access AND role_name IN ('warehouse_manager','warehouse_staff') THEN
     main_access:=coalesce((public.wms_quick_stock_utama_v1(NULL,1)->>'warehouse_id')=main_id::text,false);
   END IF;
   IF store_access THEN
     can_store:=CASE WHEN role_name IN ('operational_manager','sales_coordinator') THEN coalesce(public.wms_sc_my_store(),false) ELSE coalesce(public.wms_can_operate(store_id),false) END;
   END IF;
   can_main:=role_name NOT IN ('operational_manager','sales_coordinator') AND coalesce(public.wms_can_operate(main_id),false);
 END IF;
 scope:=jsonb_build_object('allowed',coalesce(store_access AND main_access,false),'can_store',can_store,'can_main',can_main);
 IF p_scope_only IS TRUE THEN RETURN scope; END IF;
 IF NOT (store_access AND main_access) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses Kontrol Display ditolak atau data kedua gudang tidak tersedia'; END IF;

 WITH focus AS (
  SELECT DISTINCT pr.value::uuid AS product_id
  FROM public.wms_pos_focus_config c CROSS JOIN LATERAL jsonb_array_elements(c.groups) g
  CROSS JOIN LATERAL jsonb_array_elements_text(g->'products') pr(value)
  WHERE c.warehouse_id=store_id AND g->'active'='true'::jsonb
  AND (coalesce(g->>'start','')='' OR (g->>'start')::date<=today)
  AND (coalesce(g->>'end','')='' OR (g->>'end')::date>=today)
 ), variants AS (
  SELECT v.id variant_id,v.product_id,v.sku::text sku,v.barcode::text barcode,v.color::text color,v.size::text size,
   CASE WHEN nullif(btrim(v.color::text),'') IS NULL THEN 'variant:'||v.id::text ELSE 'color:'||lower(btrim(v.color::text)) END AS color_group,
   b.product_code::text code,b.name::text name,b.image_path::text image,b.color_image_paths,
   (v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price) IS TRUE AS valid_price,
   EXISTS(SELECT FROM focus f WHERE f.product_id=b.id) AS focus
  FROM public.product_variants v JOIN public.products b ON b.id=v.product_id
  WHERE v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
 ), raw_stock AS (
  SELECT v.variant_id,v.valid_price,l.id location_id,l.code::text rack,l.name::text location_name,i.qty_on_hand::bigint qty,
  CASE WHEN NOT(l.is_active AND a.is_active) OR NOT v.valid_price OR i.qty_on_hand<0 THEN 'unknown'
       WHEN a.warehouse_id=main_id THEN 'main'
       WHEN upper(btrim(l.code::text))~'^D1-(T(0[1-9]|1[0-8])|DINDING|RAK-HITAM|P0[1-5])$'
          OR upper(btrim(l.code::text))~'^LEMARI HIJAB [A-E]$' OR upper(btrim(l.name::text))~'^LEMARI HIJAB [A-E]$' THEN 'display'
       WHEN upper(btrim(l.code::text))~'^(S2-R[0-9]{2}-[A-Z]|[0-9]{1,2}[A-Z])$'
          OR upper(btrim(split_part(l.name::text,' / ',1)))~'^S2-R[0-9]{2}-[A-Z]$' THEN 'store'
       ELSE 'unknown' END AS bucket,
  CASE WHEN NOT(l.is_active AND a.is_active) THEN 'Rak atau area nonaktif' WHEN i.qty_on_hand<0 THEN 'Saldo negatif' WHEN NOT v.valid_price THEN 'Harga jual belum valid' ELSE 'Lokasi belum dikenali' END AS issue_reason
  FROM public.inventory i JOIN variants v ON v.variant_id=i.variant_id
  JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
  WHERE a.warehouse_id IN (store_id,main_id) AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL'
   AND i.qty_on_hand<>0 AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE l.id IN(cr.rack,cr.stage))
   AND upper(btrim(l.code::text)) NOT LIKE 'EVENT-%'
 ), balance AS (
  SELECT variant_id,
   coalesce(sum(qty) FILTER(WHERE bucket='display'),0) AS display,
   coalesce(sum(qty) FILTER(WHERE bucket='store'),0) AS store,
   coalesce(sum(qty) FILTER(WHERE bucket='main'),0) AS main,
   bool_or(bucket='unknown') AS issue,
   jsonb_agg(jsonb_build_object('id',location_id,'rack',rack,'name',location_name,'qty',qty,'bucket',bucket,'issue_reason',CASE WHEN bucket='unknown' THEN issue_reason END) ORDER BY bucket,rack,location_id) AS racks
  FROM raw_stock GROUP BY variant_id
 ), inbound AS (
  SELECT l.variant_id,sum(l.qty-l.partial_received_qty)::bigint AS qty,
   jsonb_agg(DISTINCT t.transfer_no) AS docs
  FROM public.wms_interwarehouse_transfer_lines l JOIN public.wms_interwarehouse_transfers t ON t.id=l.transfer_id
  WHERE t.status='IN_TRANSIT' AND t.source_warehouse_id=main_id AND t.destination_warehouse_id=store_id AND upper(l.qc::text)='NORMAL' AND l.qty>l.partial_received_qty
  GROUP BY l.variant_id
 ), grouped AS (
  SELECT v.product_id,v.color_group,min(v.color) color,min(v.code) code,min(v.name) name,min(v.image) image,
   (array_agg(v.color_image_paths))[1] color_images,bool_or(v.focus) focus,
   coalesce(sum(b.display),0)::bigint display,coalesce(sum(b.store),0)::bigint store,coalesce(sum(b.main),0)::bigint main,
   coalesce(bool_or(b.issue),false) issue,coalesce(sum(t.qty),0)::bigint incoming,
   jsonb_agg(jsonb_build_object('id',v.variant_id,'sku',v.sku,'barcode',v.barcode,'size',v.size,'racks',coalesce(b.racks,'[]'::jsonb),'incoming',coalesce(t.qty,0),'docs',coalesce(t.docs,'[]'::jsonb)) ORDER BY v.sku,v.variant_id) variants
  FROM variants v LEFT JOIN balance b ON b.variant_id=v.variant_id LEFT JOIN inbound t ON t.variant_id=v.variant_id
  WHERE b.variant_id IS NOT NULL OR t.variant_id IS NOT NULL
  GROUP BY v.product_id,v.color_group
 ), decisions AS (
  SELECT *, (display+store+main>0 OR issue) target,
   CASE WHEN issue THEN 'check' WHEN display>0 THEN 'ready' WHEN store>0 THEN 'fill' WHEN incoming>0 THEN 'transit' WHEN main>0 THEN 'main' ELSE 'check' END status
  FROM grouped
 )
 SELECT jsonb_build_object('as_of',statement_timestamp(),'scope',scope,
   'rows',coalesce(jsonb_agg(to_jsonb(d) ORDER BY (d.status='ready'),d.focus DESC,CASE d.status WHEN 'fill' THEN 0 WHEN 'main' THEN 1 WHEN 'transit' THEN 2 WHEN 'check' THEN 3 ELSE 4 END,d.code,d.color_group),'[]'::jsonb))
 INTO result FROM decisions d;
 RETURN result;
END
$fn$;
REVOKE ALL ON FUNCTION public.wms_display_control_v1(boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_display_control_v1(boolean) TO authenticated;
COMMIT;
