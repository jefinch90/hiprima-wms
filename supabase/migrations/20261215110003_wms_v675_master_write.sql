-- STAGED ONLY: requires enum and Stage A/B; not independently releasable.
BEGIN;
CREATE OR REPLACE FUNCTION public.wms_mp674_save_product(p_id uuid, p_create boolean, p_code text, p_name text, p_brand text, p_category uuid, p_lifecycle text, p_active boolean, p_photo_action text, p_photo_path text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r public.products%ROWTYPE; n public.products%ROWTYPE; manager boolean; code text:=btrim(p_code); nm text:=btrim(p_name); path text;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager']::public.app_user_role[]);
 manager:=public.current_user_role() IN ('warehouse_manager','operational_manager');
 IF p_id IS NULL OR p_create IS NULL OR p_active IS NULL OR coalesce(length(code),0) NOT BETWEEN 1 AND 100 OR coalesce(length(nm),0) NOT BETWEEN 1 AND 250 OR p_brand IS NULL OR p_brand NOT IN ('Hi.PRIMA','PRIMAHIJAB') OR p_photo_action IS NULL OR p_photo_action NOT IN ('keep','replace','remove') THEN RAISE EXCEPTION 'Data produk tidak valid'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mp674-product:'||lower(code),0));
 SELECT * INTO r FROM public.products WHERE id=p_id FOR UPDATE;
 IF p_create AND FOUND THEN
  IF EXISTS(SELECT 1 FROM public.wms_mp674_audit a WHERE a.entity_id=p_id AND a.actor=auth.uid() AND a.action='CREATE_PRODUCT') AND r.product_code=code AND r.name=nm AND r.brand=p_brand AND r.category_id IS NOT DISTINCT FROM p_category AND r.lifecycle_status::text=p_lifecycle AND r.is_active=p_active AND (p_photo_action='keep' AND r.image_path IS NULL OR p_photo_action='replace' AND r.image_path=p_photo_path) THEN RETURN p_id; END IF;
  RAISE EXCEPTION 'ID produk sudah ada; buka detail produk sebelum mencoba lagi';
 END IF;
 IF NOT p_create AND r.id IS NULL THEN RAISE EXCEPTION 'Produk tidak ditemukan'; END IF;
 IF manager AND NOT p_create AND (code IS DISTINCT FROM r.product_code OR p_lifecycle IS DISTINCT FROM r.lifecycle_status::text OR p_active IS DISTINCT FROM r.is_active) THEN RAISE EXCEPTION 'Manager tidak boleh mengubah kode, lifecycle atau status aktif produk' USING ERRCODE='42501'; END IF;
 IF (p_create OR p_lifecycle IS DISTINCT FROM r.lifecycle_status::text) AND (p_lifecycle IS NULL OR p_lifecycle NOT IN ('draft','active','discontinued')) THEN RAISE EXCEPTION 'Lifecycle tidak valid'; END IF;
 IF manager AND p_create AND (NOT p_active OR p_lifecycle='discontinued') THEN RAISE EXCEPTION 'Manager hanya dapat membuat produk aktif atau draft' USING ERRCODE='42501'; END IF;
 IF (p_create OR code IS DISTINCT FROM r.product_code) AND EXISTS(SELECT 1 FROM public.products x WHERE lower(btrim(x.product_code))=lower(code) AND x.id<>p_id) THEN RAISE EXCEPTION 'Kode produk sudah digunakan' USING ERRCODE='23505'; END IF;
 path:=r.image_path;
 IF p_photo_action='replace' THEN
  IF p_photo_path IS NULL OR split_part(p_photo_path,'/',1)<>auth.uid()::text OR split_part(p_photo_path,'/',2)<>p_id::text OR p_photo_path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$' OR NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='product-images' AND o.name=p_photo_path AND o.owner_id=auth.uid()::text AND o.archived_at IS NULL AND NOT o.is_delete_marker) THEN RAISE EXCEPTION 'Foto belum terunggah atau bukan milik pengguna'; END IF;
  path:=p_photo_path;
 ELSIF p_photo_action='remove' THEN path:=NULL; END IF;
 IF p_create THEN
  INSERT INTO public.products(id,product_code,name,brand,category_id,lifecycle_status,is_active,image_path) VALUES(p_id,code,nm,p_brand,p_category,p_lifecycle::public.product_lifecycle_status,p_active AND p_lifecycle<>'discontinued',path) RETURNING * INTO n;
 ELSE
  UPDATE public.products SET product_code=code,name=nm,brand=p_brand,category_id=p_category,lifecycle_status=p_lifecycle::public.product_lifecycle_status,is_active=p_active AND p_lifecycle<>'discontinued',image_path=path WHERE id=p_id RETURNING * INTO n;
 END IF;
 INSERT INTO public.wms_mp674_audit(actor,action,entity_id,before_data,after_data) VALUES(auth.uid(),CASE WHEN p_create THEN 'CREATE_PRODUCT' ELSE 'EDIT_PRODUCT' END,p_id,CASE WHEN p_create THEN NULL ELSE to_jsonb(r) END,to_jsonb(n));
 RETURN p_id;
END; $function$;
CREATE OR REPLACE FUNCTION public.wms_mp674_save_variant(p_product_id uuid, p_variant_id uuid, p_sku text, p_color text, p_size text, p_hpp numeric, p_price numeric, p_lifecycle text, p_active boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r public.product_variants%ROWTYPE; n public.product_variants%ROWTYPE; manager boolean; v_sku text:=btrim(p_sku); c text:=btrim(p_color); s text:=btrim(p_size);
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager']::public.app_user_role[]);
 manager:=public.current_user_role() IN ('warehouse_manager','operational_manager');
 IF p_product_id IS NULL OR coalesce(length(v_sku),0) NOT BETWEEN 1 AND 150 OR coalesce(length(c),0) NOT BETWEEN 1 AND 100 OR coalesce(length(s),0) NOT BETWEEN 1 AND 50 OR p_active IS NULL OR p_hpp IS NULL OR p_price IS NULL OR NOT (p_hpp BETWEEN 0 AND 999999999999 AND p_price BETWEEN 0 AND 999999999999) THEN RAISE EXCEPTION 'Data SKU tidak valid'; END IF;
 IF manager AND (p_variant_id IS NOT NULL OR p_hpp<>0 OR p_price<>0 OR NOT p_active OR p_lifecycle IS NULL OR p_lifecycle NOT IN ('draft','active')) THEN RAISE EXCEPTION 'Manager hanya boleh menambah SKU tanpa harga' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.products WHERE id=p_product_id FOR KEY SHARE; IF NOT FOUND THEN RAISE EXCEPTION 'Produk tidak ditemukan'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mp674-sku:'||lower(v_sku),0));
 IF p_variant_id IS NULL THEN
  IF p_lifecycle IS NULL OR p_lifecycle NOT IN ('draft','active','discontinued') THEN RAISE EXCEPTION 'Lifecycle tidak valid'; END IF;
  IF EXISTS(SELECT 1 FROM public.product_variants x WHERE lower(btrim(x.sku))=lower(v_sku) OR lower(btrim(x.barcode))=lower(v_sku)) THEN RAISE EXCEPTION 'SKU atau barcode sudah digunakan' USING ERRCODE='23505'; END IF;
  INSERT INTO public.product_variants(product_id,sku,color,size,barcode,hpp,cost_price,selling_price,lifecycle_status,is_active) VALUES(p_product_id,v_sku,c,s,v_sku,p_hpp,p_hpp,p_price,p_lifecycle,p_active AND p_lifecycle<>'discontinued') RETURNING * INTO n;
  INSERT INTO public.product_variant_price_history(variant_id,hpp,selling_price,effective_from,change_type,change_reason,changed_by) VALUES(n.id,p_hpp,p_price,current_date,'initial','Harga awal saat SKU dibuat',auth.uid());
 ELSE
  SELECT * INTO r FROM public.product_variants WHERE id=p_variant_id AND product_id=p_product_id FOR UPDATE;
  IF NOT FOUND OR r.sku IS DISTINCT FROM v_sku THEN RAISE EXCEPTION 'SKU existing tidak dapat diubah'; END IF;
  IF p_lifecycle IS DISTINCT FROM r.lifecycle_status AND (p_lifecycle IS NULL OR p_lifecycle NOT IN ('draft','active','discontinued')) THEN RAISE EXCEPTION 'Lifecycle tidak valid'; END IF;
  UPDATE public.product_variants SET color=c,size=s,hpp=p_hpp,cost_price=p_hpp,selling_price=p_price,lifecycle_status=p_lifecycle,is_active=p_active AND p_lifecycle<>'discontinued' WHERE id=p_variant_id RETURNING * INTO n;
 END IF;
 INSERT INTO public.wms_mp674_audit(actor,action,entity_id,before_data,after_data) VALUES(auth.uid(),CASE WHEN p_variant_id IS NULL THEN 'CREATE_VARIANT' ELSE 'EDIT_VARIANT' END,n.id,CASE WHEN p_variant_id IS NULL THEN NULL ELSE to_jsonb(r) END,to_jsonb(n));
 RETURN n.id;
END; $function$;
ALTER POLICY mp674_manager_image_insert ON storage.objects WITH CHECK (((bucket_id = 'product-images'::text) AND (public.current_user_role() IN ('warehouse_manager'::public.app_user_role,'operational_manager'::public.app_user_role)) AND (split_part(name, '/'::text, 1) = (auth.uid())::text) AND (name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'::text) AND (owner_id = (auth.uid())::text)));
COMMIT;
