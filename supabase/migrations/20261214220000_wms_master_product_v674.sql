-- Candidate migration: run only after separate production approval.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
CREATE TABLE public.wms_mp674_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor uuid NOT NULL,
 action text NOT NULL, entity_id uuid NOT NULL, before_data jsonb, after_data jsonb,
 reason text, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wms_mp674_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_mp674_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.wms_mp674_audit TO authenticated;
CREATE POLICY mp674_audit_admin_read ON public.wms_mp674_audit FOR SELECT TO authenticated
 USING (public.current_user_role() IN ('owner','admin'));
-- Manager may only create a new image object in their own upload namespace.
CREATE POLICY mp674_manager_image_insert ON storage.objects FOR INSERT TO authenticated
 WITH CHECK (bucket_id='product-images' AND public.current_user_role()='warehouse_manager'
 AND split_part(name,'/',1)=auth.uid()::text
 AND name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
 AND owner_id=auth.uid()::text);
-- Never grant manager direct INSERT/UPDATE on master tables.
CREATE FUNCTION public.wms_mp674_save_product(p_id uuid,p_create boolean,p_code text,p_name text,p_brand text,p_category uuid,p_lifecycle text,p_active boolean,p_photo_action text,p_photo_path text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.products%ROWTYPE; n public.products%ROWTYPE; manager boolean; code text:=btrim(p_code); nm text:=btrim(p_name); path text;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 manager:=public.current_user_role()='warehouse_manager';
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
END; $$;
CREATE FUNCTION public.wms_mp674_save_variant(p_product_id uuid,p_variant_id uuid,p_sku text,p_color text,p_size text,p_hpp numeric,p_price numeric,p_lifecycle text,p_active boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.product_variants%ROWTYPE; n public.product_variants%ROWTYPE; manager boolean; v_sku text:=btrim(p_sku); c text:=btrim(p_color); s text:=btrim(p_size);
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 manager:=public.current_user_role()='warehouse_manager';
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
END; $$;
-- Non-financial read projection for this page; preserves original quantity/scope logic.
CREATE FUNCTION public.wms_mp674_stock(p_product_id uuid)
RETURNS TABLE(variant_id uuid,sku text,color text,size text,barcode text,normal_qty bigint,defect_qty bigint,reject_qty bigint,total_qty bigint,normal_locations text,defect_locations text,reject_locations text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$ BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff','viewer']::public.app_user_role[]);
 RETURN QUERY SELECT v.variant_id,v.sku,v.color,v.size,v.barcode,v.normal_qty,v.defect_qty,v.reject_qty,v.total_qty,v.normal_locations,v.defect_locations,v.reject_locations FROM public.get_product_variants(p_product_id) v;
END; $$;
-- No direct application DELETE; all product deletes must pass the guarded RPC.
REVOKE DELETE ON public.products, public.product_variants FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.wms_mp674_delete_empty_product(p_id uuid,p_confirm_code text,p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='1500ms' AS $$
DECLARE r public.products%ROWTYPE; ref record; hit boolean; col record; is_json boolean;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin']::public.app_user_role[]);
 IF p_id IS NULL OR coalesce(length(btrim(p_reason)),0) NOT BETWEEN 3 AND 300 THEN RAISE EXCEPTION 'Alasan hapus wajib diisi'; END IF;
 SELECT * INTO r FROM public.products WHERE id=p_id FOR UPDATE NOWAIT;
 IF NOT FOUND OR p_confirm_code IS DISTINCT FROM r.product_code THEN RAISE EXCEPTION 'Kode konfirmasi tidak cocok atau produk tidak ditemukan'; END IF;
 IF r.first_stock_in_date IS NOT NULL OR r.last_stock_in_date IS NOT NULL OR r.first_sale_date IS NOT NULL OR r.last_sale_date IS NOT NULL THEN RAISE EXCEPTION 'Produk memiliki histori; hapus diblokir'; END IF;
 IF EXISTS(SELECT 1 FROM public.product_variants v WHERE v.product_id=p_id) THEN RAISE EXCEPTION 'Produk memiliki SKU; hapus diblokir. Nonaktifkan jika diperlukan.'; END IF;
 -- All actual inbound FK references, even cascade/set-null. Product row lock blocks concurrent FK creation.
 FOR ref IN SELECT c.conrelid::regclass AS tbl,a.attname AS col,c.conname,cardinality(c.conkey) AS n, b.attname AS target_col FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1] JOIN pg_catalog.pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=c.confkey[1] WHERE c.contype='f' AND c.confrelid='public.products'::regclass ORDER BY c.conrelid,c.conname LOOP
  IF ref.n<>1 OR ref.target_col<>'id' THEN RAISE EXCEPTION 'Referensi FK baru perlu ditinjau: %',ref.conname; END IF;
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s WHERE %I=$1)',ref.tbl,ref.col) INTO hit USING p_id;
  IF hit THEN RAISE EXCEPTION 'Produk memiliki referensi: %',ref.conname; END IF;
 END LOOP;
 -- Non-FK identifiers and JSON snapshots: fail closed on concurrent writer rather than wait.
 FOR ref IN SELECT c.oid::regclass AS tbl FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname='public' AND c.relkind IN ('r','p') AND c.relname NOT IN ('wms_mp674_audit','products','product_variants') AND EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND (a.attname IN ('product_id','candidate_master_id','successor_product_id','product_code','product_code_snapshot','sku','sku_snapshot','iseller_sku','source_sku','sku_raw','channel_sku','canonical_sku') OR a.atttypid IN ('json'::regtype,'jsonb'::regtype))) ORDER BY c.oid LOOP
  EXECUTE format('LOCK TABLE %s IN SHARE MODE NOWAIT',ref.tbl);
  FOR col IN SELECT a.attname,a.atttypid FROM pg_catalog.pg_attribute a WHERE a.attrelid=ref.tbl AND a.attnum>0 AND NOT a.attisdropped AND (a.attname IN ('product_id','candidate_master_id','successor_product_id','product_code','product_code_snapshot','sku','sku_snapshot','iseller_sku','source_sku','sku_raw','channel_sku','canonical_sku') OR a.atttypid IN ('json'::regtype,'jsonb'::regtype)) LOOP
   is_json:=col.atttypid IN ('json'::regtype,'jsonb'::regtype);
   IF is_json THEN EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s WHERE position(lower($1) in lower(%I::text))>0 OR position(lower($2) in lower(%I::text))>0)',ref.tbl,col.attname,col.attname) INTO hit USING to_jsonb(p_id::text)::text,to_jsonb(r.product_code)::text;
   ELSE EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s WHERE lower(btrim(%I::text)) IN (lower($1),lower($2)))',ref.tbl,col.attname) INTO hit USING p_id::text,r.product_code; END IF;
   IF hit THEN RAISE EXCEPTION 'Produk memiliki referensi: %.%',ref.tbl,col.attname; END IF;
  END LOOP;
 END LOOP;
 INSERT INTO public.wms_mp674_audit(actor,action,entity_id,before_data,reason) VALUES(auth.uid(),'DELETE_EMPTY_PRODUCT',p_id,to_jsonb(r),btrim(p_reason));
 DELETE FROM public.products WHERE id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Produk tidak terhapus'; END IF;
 RETURN p_id;
END; $$;
REVOKE ALL ON FUNCTION public.wms_mp674_save_product(uuid,boolean,text,text,text,uuid,text,boolean,text,text), public.wms_mp674_save_variant(uuid,uuid,text,text,text,numeric,numeric,text,boolean), public.wms_mp674_stock(uuid), public.wms_mp674_delete_empty_product(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wms_mp674_save_product(uuid,boolean,text,text,text,uuid,text,boolean,text,text), public.wms_mp674_save_variant(uuid,uuid,text,text,text,numeric,numeric,text,boolean), public.wms_mp674_stock(uuid), public.wms_mp674_delete_empty_product(uuid,text,text) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
