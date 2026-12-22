-- Additive merchandising configuration only; existing POS/stock/promo functions unchanged.
BEGIN;
CREATE TABLE public.wms_pos_focus_config (
 warehouse_id uuid PRIMARY KEY REFERENCES public.warehouses(id),
 revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
 groups jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(groups)='array'),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_by uuid NOT NULL REFERENCES public.profiles(id)
);
CREATE TABLE public.wms_pos_focus_audit (
 warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
 revision bigint NOT NULL, groups jsonb NOT NULL,
 updated_at timestamptz NOT NULL, updated_by uuid NOT NULL REFERENCES public.profiles(id),
 PRIMARY KEY(warehouse_id,revision)
);
ALTER TABLE public.wms_pos_focus_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_pos_focus_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_pos_focus_config,public.wms_pos_focus_audit FROM PUBLIC,anon,authenticated,service_role;

-- Private source mirrors the existing regular POS sellable-stock predicate; no write access.
CREATE FUNCTION public.wms_pos_focus_rows_v1(w uuid, product_uuid uuid)
RETURNS TABLE(variant uuid,location uuid,sku text,barcode text,product text,color text,size text,rack text,source text,qty bigint,price numeric)
LANGUAGE sql STABLE SET search_path TO pg_catalog,pg_temp AS $$
 SELECT v.id,l.id,v.sku::text,v.barcode::text,b.name::text,v.color::text,v.size::text,l.code::text,l.name::text,i.qty_on_hand::bigint,v.selling_price::numeric
 FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id
 JOIN public.products b ON b.id=v.product_id JOIN public.locations l ON l.id=i.location_id
 JOIN public.stock_areas a ON a.id=l.area_id
 WHERE b.id=product_uuid AND a.warehouse_id=w
 AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL'
 AND NOT EXISTS (SELECT FROM public.ce_rack cr WHERE l.id IN (cr.rack,cr.stage))
 AND NOT EXISTS (SELECT FROM public.ce_gate cg JOIN public.pos_event_p0 pe ON pe.id=cg.event WHERE pe.wh=a.warehouse_id AND cg.enabled AND pe.state='approved' AND clock_timestamp()>=pe.starts AND clock_timestamp()<pe.ends)
 AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
 AND i.qty_on_hand>0 AND v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price
$$;
REVOKE ALL ON FUNCTION public.wms_pos_focus_rows_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_pos_focus_v1(op text,p jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); desk jsonb; w uuid; cfg public.wms_pos_focus_config%ROWTYPE;
 role_name text; g jsonb; ids jsonb; id_text text; item uuid; clean jsonb:='[]'; products jsonb;
 item_count int:=0; start_day date; end_day date; today date:=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date;
 result jsonb; wanted bigint; q text; updated timestamptz; chosen uuid;
BEGIN
 IF actor IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR op IS NULL OR op NOT IN ('list','search','save','display','browse') THEN RAISE EXCEPTION 'Akses Produk Fokus ditolak'; END IF;
 IF op IN ('list','search','save') THEN
  -- Reuse existing Promo Store authorization. No new grants to existing roles.
  desk:=public.wms_pos_promo_pilot('list','{}'::jsonb);
  SELECT role::text INTO role_name FROM public.profiles WHERE id=actor AND is_active;
  IF role_name IS NULL OR role_name NOT IN ('owner','admin','operational_manager','sales_coordinator') OR desk->>'store' IS NULL THEN RAISE EXCEPTION 'Akses Produk Fokus ditolak'; END IF;
 ELSE
  desk:=public.wms_pos_store_v1('access','{}'::jsonb);
  IF desk->>'store' IS NULL OR desk->'sales' IS DISTINCT FROM 'true'::jsonb OR desk->'correction_only'='true'::jsonb THEN RETURN '[]'::jsonb; END IF;
 END IF;
 w:=(desk->>'store')::uuid;
 IF p->>'store' IS DISTINCT FROM w::text THEN RAISE EXCEPTION 'Gudang berubah'; END IF;
 IF op='search' THEN
  q:=btrim(coalesce(p->>'q',''));
  IF length(q) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Cari minimal 2 karakter'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.rank,x.code,x.id),'[]') FROM (
   SELECT b.id,b.product_code::text code,b.name::text name,b.image_path::text image,min(sr.relevance) rank
   FROM public.wms_product_search_v1(q) sr JOIN public.product_variants v ON v.id=sr.variant_id
   JOIN public.products b ON b.id=v.product_id
   WHERE b.is_active AND v.is_active AND NOT coalesce(v.is_non_sale,false)
   GROUP BY b.id,b.product_code,b.name,b.image_path ORDER BY rank,b.product_code,b.id LIMIT 30
  ) x);
 END IF;
 SELECT * INTO cfg FROM public.wms_pos_focus_config WHERE warehouse_id=w;
 IF op='list' THEN
  RETURN jsonb_build_object('revision',coalesce(cfg.revision,0),'groups',coalesce(cfg.groups,'[]'),
   'catalog',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',b.id,'code',b.product_code,'name',b.name,'image',b.image_path,'active',b.is_active)),'[]')
    FROM public.products b WHERE b.id IN (SELECT (pr.v #>> '{}')::uuid FROM jsonb_array_elements(coalesce(cfg.groups,'[]')) grp(g) CROSS JOIN LATERAL jsonb_array_elements(grp.g->'products') pr(v))));
 END IF;
 IF op='save' THEN
  IF jsonb_typeof(p->'groups') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'groups')>6 OR (p->>'revision') IS NULL OR (p->>'revision') !~ '^[0-9]{1,15}$' THEN RAISE EXCEPTION 'Maksimal 6 grup; data tidak valid'; END IF;
  wanted:=(p->>'revision')::bigint;
  PERFORM pg_advisory_xact_lock(hashtextextended('wms-pos-focus:'||w::text,0));
  SELECT * INTO cfg FROM public.wms_pos_focus_config WHERE warehouse_id=w FOR UPDATE;
  IF wanted<>coalesce(cfg.revision,0) THEN RAISE EXCEPTION 'Pengaturan berubah oleh user lain. Muat ulang sebelum menyimpan.'; END IF;
  FOR g IN SELECT value FROM jsonb_array_elements(p->'groups') LOOP
   IF jsonb_typeof(g) IS DISTINCT FROM 'object' OR jsonb_typeof(g->'title') IS DISTINCT FROM 'string' OR length(btrim(g->>'title')) NOT BETWEEN 1 AND 60 OR g->>'title' ~ '[[:cntrl:]]' OR jsonb_typeof(g->'active') IS DISTINCT FROM 'boolean' OR jsonb_typeof(g->'products') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Judul, status atau daftar produk tidak valid'; END IF;
   IF jsonb_array_length(g->'products')>8 OR (g->'active'='true' AND jsonb_array_length(g->'products')=0) THEN RAISE EXCEPTION 'Grup aktif wajib berisi 1–8 produk'; END IF;
   IF EXISTS(SELECT FROM jsonb_array_elements(clean) x WHERE lower(x->>'title')=lower(btrim(g->>'title'))) THEN RAISE EXCEPTION 'Judul grup tidak boleh sama'; END IF;
   IF coalesce(g->>'start','')<>'' AND g->>'start' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR coalesce(g->>'end','')<>'' AND g->>'end' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'Periode tidak valid'; END IF;
   start_day:=nullif(g->>'start','')::date;end_day:=nullif(g->>'end','')::date;
   IF start_day>end_day THEN RAISE EXCEPTION 'Tanggal selesai mendahului tanggal mulai'; END IF;
   ids:='[]'::jsonb;
   FOR id_text IN SELECT value #>> '{}' FROM jsonb_array_elements(g->'products') LOOP
    item:=id_text::uuid;
    IF item IS NULL OR NOT EXISTS(SELECT FROM public.products b WHERE b.id=item) OR ids ? item::text THEN RAISE EXCEPTION 'Produk tidak valid atau ganda dalam satu grup'; END IF;
    ids:=ids||jsonb_build_array(item::text); item_count:=item_count+1;
   END LOOP;
   IF item_count>24 THEN RAISE EXCEPTION 'Maksimal 24 produk dalam semua grup'; END IF;
   clean:=clean||jsonb_build_array(jsonb_build_object('title',btrim(g->>'title'),'active',(g->>'active')::boolean,'start',coalesce(start_day::text,''),'end',coalesce(end_day::text,''),'products',ids));
  END LOOP;
  updated:=clock_timestamp();
  INSERT INTO public.wms_pos_focus_config(warehouse_id,revision,groups,updated_at,updated_by)
   VALUES(w,wanted+1,clean,updated,actor)
   ON CONFLICT(warehouse_id) DO UPDATE SET revision=excluded.revision,groups=excluded.groups,updated_at=excluded.updated_at,updated_by=excluded.updated_by;
  INSERT INTO public.wms_pos_focus_audit VALUES(w,wanted+1,clean,updated,actor);
  RETURN jsonb_build_object('revision',wanted+1,'groups',clean);
 END IF;
 IF op='browse' THEN
  chosen:=(p->>'product')::uuid;
  IF chosen IS NULL OR NOT EXISTS(SELECT FROM jsonb_array_elements(coalesce(cfg.groups,'[]')) x WHERE x->'active'='true' AND (coalesce(x->>'start','')='' OR (x->>'start')::date<=today) AND (coalesce(x->>'end','')='' OR (x->>'end')::date>=today) AND x->'products' ? chosen::text) THEN RETURN '[]'::jsonb; END IF;
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(y) ORDER BY y.sku,y.rack),'[]') FROM (SELECT * FROM public.wms_pos_focus_rows_v1(w,chosen) ORDER BY sku,rack LIMIT 60) y);
 END IF;
 result:='[]'::jsonb;
 FOR g IN SELECT value FROM jsonb_array_elements(coalesce(cfg.groups,'[]')) LOOP
  IF g->'active' IS DISTINCT FROM 'true'::jsonb OR (coalesce(g->>'start','')<>'' AND (g->>'start')::date>today) OR (coalesce(g->>'end','')<>'' AND (g->>'end')::date<today) THEN CONTINUE; END IF;
  products:='[]'::jsonb;
  FOR id_text IN SELECT value #>> '{}' FROM jsonb_array_elements(g->'products') LOOP
   item:=id_text::uuid;
   SELECT jsonb_build_object('id',b.id,'code',b.product_code,'name',b.name,'image',b.image_path,'qty',a.qty,'min_price',a.min_price,'max_price',a.max_price) INTO desk
   FROM public.products b CROSS JOIN LATERAL (SELECT sum(r.qty) qty,min(r.price) min_price,max(r.price) max_price FROM public.wms_pos_focus_rows_v1(w,b.id) r) a
   WHERE b.id=item AND a.qty>0;
   IF FOUND THEN products:=products||jsonb_build_array(desk); END IF;
  END LOOP;
  IF jsonb_array_length(products)>0 THEN result:=result||jsonb_build_array(jsonb_build_object('title',g->>'title','products',products)); END IF;
 END LOOP;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wms_pos_focus_v1(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_pos_focus_v1(text,jsonb) TO authenticated;
COMMIT;
