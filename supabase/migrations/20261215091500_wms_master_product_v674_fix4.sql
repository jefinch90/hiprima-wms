-- V6.7.4 FIX4 Identity-Aware Safe Delete; separate approval required for LIVE.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
CREATE OR REPLACE FUNCTION public.wms_mp674_delete_empty_product(p_id uuid,p_confirm_code text,p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='1500ms' AS $$
DECLARE r public.products%ROWTYPE; ref record; hit boolean; col record; is_json boolean;
 doc record; ln record; masked jsonb; matched_count integer; identity_ok boolean;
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
   -- FIX4: only the known inbound document result SKU leaf can be disambiguated.
   -- Never edit a stored snapshot. The mask is a local copy used for the residual scan.
   IF hit AND is_json AND ref.tbl=pg_catalog.to_regclass('public.wms_inbound_documents')
      AND col.attname='result' AND col.atttypid='jsonb'::regtype THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
     RAISE EXCEPTION 'Safe Delete identity check requires READ COMMITTED';
    END IF;
    -- The outer loop already holds SHARE on the document table. Stabilize proof rows.
    LOCK TABLE public.product_variants, public.wms_inbound_document_lines IN SHARE MODE NOWAIT;
    hit:=false;
    FOR doc IN SELECT d.request_id,d.result FROM public.wms_inbound_documents d
     WHERE position(lower(to_jsonb(p_id::text)::text) in lower(d.result::text))>0
        OR position(lower(to_jsonb(r.product_code)::text) in lower(d.result::text))>0 LOOP
     IF position(lower(p_id::text) in lower(doc.result::text))>0
        OR jsonb_typeof(doc.result) IS DISTINCT FROM 'object'
        OR jsonb_typeof(doc.result->'lines') IS DISTINCT FROM 'array'
        OR doc.result->>'request_id' IS DISTINCT FROM doc.request_id::text THEN
      hit:=true; EXIT;
     END IF;
     masked:=doc.result; matched_count:=0;
     FOR ln IN SELECT x.value AS item,x.ordinality-1 AS idx
       FROM jsonb_array_elements(doc.result->'lines') WITH ORDINALITY AS x(value,ordinality) LOOP
      IF jsonb_typeof(ln.item)='object' AND jsonb_typeof(ln.item->'sku')='string'
         AND lower(ln.item->>'sku')=lower(r.product_code) THEN
       matched_count:=matched_count+1;
       -- The known writer emits exactly one line for a variant in each document.
       SELECT EXISTS(SELECT 1 FROM public.product_variants v
        JOIN public.products parent ON parent.id=v.product_id
        JOIN public.wms_inbound_document_lines dl ON dl.variant_id=v.id AND dl.document_request_id=doc.request_id
        WHERE v.id::text=ln.item->>'variant_id'
          AND v.sku=ln.item->>'sku' AND v.product_id<>p_id
          AND to_jsonb(dl.total_qty)=ln.item->'total_qty'
          AND jsonb_typeof(ln.item->'items')='array' AND dl.result=ln.item->'items'
          AND (SELECT count(*) FROM jsonb_array_elements(doc.result->'lines') j(value)
               WHERE j.value->>'variant_id'=v.id::text)=1) INTO identity_ok;
       IF NOT identity_ok OR matched_count<>1 THEN hit:=true; EXIT; END IF;
       masked:=masked #- ARRAY['lines',ln.idx::text,'sku'];
      END IF;
     END LOOP;
     IF hit OR matched_count<>1
        OR position(lower(to_jsonb(p_id::text)::text) in lower(masked::text))>0
        OR position(lower(to_jsonb(r.product_code)::text) in lower(masked::text))>0 THEN
      hit:=true; EXIT;
     END IF;
    END LOOP;
   END IF;
   IF hit THEN RAISE EXCEPTION 'Produk memiliki referensi: %.%',ref.tbl,col.attname; END IF;
  END LOOP;
 END LOOP;
 INSERT INTO public.wms_mp674_audit(actor,action,entity_id,before_data,reason) VALUES(auth.uid(),'DELETE_EMPTY_PRODUCT',p_id,to_jsonb(r),btrim(p_reason));
 DELETE FROM public.products WHERE id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Produk tidak terhapus'; END IF;
 RETURN p_id;
END; $$;
COMMIT;
