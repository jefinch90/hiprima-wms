BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';

-- Preserve function security/ACL and all existing prices, HPP, receipts, stock and promo records.
DO $patch$
DECLARE f regprocedure; body text; revised text;
BEGIN
 f:='public.wms_store_crm_v1(jsonb)'::regprocedure;
 body:=pg_get_functiondef(f);
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'daa483d2ebadc6ad0713b89b71a47c2f' THEN RAISE EXCEPTION 'Baseline wms_store_crm_v1(jsonb) berbeda'; END IF;
 revised:=replace(body,$old$coalesce((l->>'discount')::bigint,0)$old$,$new$CASE WHEN l->>'discount' IS NULL THEN 0 ELSE public.wms_pos_promo_integral_rupiah_v1(to_jsonb((l->>'discount')::numeric)) END$new$);
 IF revised=body THEN RAISE EXCEPTION 'Anchor rupiah tidak cocok'; END IF;
 body:=revised;
 EXECUTE body;
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'd8cb273820ae475329f4fd16dea27c92' THEN RAISE EXCEPTION 'Hasil patch wms_store_crm_v1(jsonb) berbeda'; END IF;
 f:='public.wms_mp674_save_variant(uuid,uuid,text,text,text,numeric,numeric,text,boolean)'::regprocedure;
 body:=pg_get_functiondef(f);
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'e5fdea5dc33cd2f71357043ad82e4c71' THEN RAISE EXCEPTION 'Baseline wms_mp674_save_variant(uuid,uuid,text,text,text,numeric,numeric,text,boolean) berbeda'; END IF;
 revised:=replace(body,$old$ IF p_variant_id IS NULL THEN
  IF p_lifecycle$old$,$new$ IF p_variant_id IS NULL THEN
  IF p_price<>trunc(p_price) THEN RAISE EXCEPTION 'Harga jual baru harus rupiah bulat'; END IF;
  IF p_lifecycle$new$);
 IF revised=body THEN RAISE EXCEPTION 'Anchor rupiah tidak cocok'; END IF;
 body:=revised;
 revised:=replace(body,$old$  IF NOT FOUND OR r.sku IS DISTINCT FROM v_sku THEN RAISE EXCEPTION 'SKU existing tidak dapat diubah'; END IF;$old$,$new$  IF NOT FOUND OR r.sku IS DISTINCT FROM v_sku THEN RAISE EXCEPTION 'SKU existing tidak dapat diubah'; END IF;
  IF p_price IS DISTINCT FROM r.selling_price AND p_price<>trunc(p_price) THEN RAISE EXCEPTION 'Harga jual baru harus rupiah bulat'; END IF;$new$);
 IF revised=body THEN RAISE EXCEPTION 'Anchor rupiah tidak cocok'; END IF;
 body:=revised;
 EXECUTE body;
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '267601c616a57dccea0d39bd51720fea' THEN RAISE EXCEPTION 'Hasil patch wms_mp674_save_variant(uuid,uuid,text,text,text,numeric,numeric,text,boolean) berbeda'; END IF;
 f:='public.wms_v675_submit_prices(jsonb,text)'::regprocedure;
 body:=pg_get_functiondef(f);
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'e035dfd95cc008fde80a2472ecb42749' THEN RAISE EXCEPTION 'Baseline wms_v675_submit_prices(jsonb,text) berbeda'; END IF;
 revised:=replace(body,$old$  IF NOT FOUND THEN RAISE EXCEPTION 'SKU tidak ditemukan'; END IF;$old$,$new$  IF NOT FOUND THEN RAISE EXCEPTION 'SKU tidak ditemukan'; END IF;
  IF pr IS NOT NULL AND pr IS DISTINCT FROM v.selling_price AND pr<>trunc(pr) THEN RAISE EXCEPTION 'Harga jual usulan harus rupiah bulat'; END IF;$new$);
 IF revised=body THEN RAISE EXCEPTION 'Anchor rupiah tidak cocok'; END IF;
 body:=revised;
 EXECUTE body;
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '9bae5f4f0ac1ce2314b9d0eb8d8334e7' THEN RAISE EXCEPTION 'Hasil patch wms_v675_submit_prices(jsonb,text) berbeda'; END IF;
 f:='public.wms_v675_decide_prices(uuid[],boolean,text)'::regprocedure;
 body:=pg_get_functiondef(f);
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '113bee9205146f2cd057853d547d5dbc' THEN RAISE EXCEPTION 'Baseline wms_v675_decide_prices(uuid[],boolean,text) berbeda'; END IF;
 revised:=replace(body,$old$   -- Existing production history trigger records the official update once; request retains original reason/actors.$old$,$new$   IF r.proposed_price IS NOT NULL AND r.proposed_price IS DISTINCT FROM v.selling_price AND r.proposed_price<>trunc(r.proposed_price) THEN RAISE EXCEPTION 'Harga jual usulan harus rupiah bulat; tolak dan ajukan ulang'; END IF;
   -- Existing production history trigger records the official update once; request retains original reason/actors.$new$);
 IF revised=body THEN RAISE EXCEPTION 'Anchor rupiah tidak cocok'; END IF;
 body:=revised;
 EXECUTE body;
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'af91c5eb270d8b01ed2da89995fbc82c' THEN RAISE EXCEPTION 'Hasil patch wms_v675_decide_prices(uuid[],boolean,text) berbeda'; END IF;
END;
$patch$;
COMMIT;
