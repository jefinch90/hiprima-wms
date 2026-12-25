BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
-- New manual-search RPC clones the exact scan's authorization and inventory/price/hold checks.
-- Existing scan RPC, checkout and all inventory data are untouched.
DO $patch$
DECLARE d text; orig text; a text; b text; 
BEGIN
 IF to_regprocedure('public.wms_clearance_manual_search_v1(jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Manual search already exists'; END IF;
 orig:=pg_get_functiondef('public.wms_clearance_original_v1(jsonb)'::regprocedure);d:=orig;
 IF strpos(d,'public.wms_barcode_alias_resolve_v1(p->>''q'')')=0 OR strpos(d,'public.wms_sku_code_eq_v1(x.sku,q)')=0 OR strpos(d,'public.ce_r3_cashier_eligible(a,w)')=0 OR strpos(d,'public.ce_r3_attempt')=0 THEN RAISE EXCEPTION 'Unexpected scanner baseline'; END IF;
 a:='FUNCTION public.wms_clearance_original_v1(p jsonb)';b:='FUNCTION public.wms_clearance_manual_search_v1(p jsonb)';
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Signature mismatch';END IF;d:=replace(d,a,b);
 a:='ids uuid[]; hits jsonb;';b:='ids uuid[]; hits jsonb; partial_match boolean:=false;';
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Declaration mismatch';END IF;d:=replace(d,a,b);
 a:=$a$IF coalesce(cardinality(ids),0)=0 THEN RETURN '{"status":"unknown","rows":[]}'; END IF;
 IF cardinality(ids)<>1 THEN RETURN '{"status":"ambiguous","rows":[]}'; END IF;$a$;
 b:=$b$IF coalesce(cardinality(ids),0)>1 THEN RETURN '{"status":"ambiguous","rows":[]}'; END IF;
 IF coalesce(cardinality(ids),0)=0 THEN
  IF length(public.wms_sku_search_key_v1(q))<2 THEN RETURN '{"status":"too_short","rows":[]}'; END IF;
  -- Search only labeled SKU variants in this approved Event; never use Reguler stock.
  WITH candidates AS MATERIALIZED (
    SELECT DISTINCT pv.id,pv.sku,
      CASE
       WHEN public.wms_sku_code_eq_v1(b.product_code,q) THEN 1
       WHEN public.wms_sku_code_eq_v1(b.name,q) THEN 2
       WHEN strpos(public.wms_sku_search_key_v1(pv.sku),public.wms_sku_search_key_v1(q))=1
         OR strpos(public.wms_sku_search_key_v1(pv.barcode),public.wms_sku_search_key_v1(q))=1
         OR strpos(public.wms_sku_search_key_v1(b.product_code),public.wms_sku_search_key_v1(q))=1 THEN 3
       WHEN public.wms_sku_code_contains_v1(pv.sku,q) OR public.wms_sku_code_contains_v1(pv.barcode,q)
         OR public.wms_sku_code_contains_v1(b.product_code,q) THEN 4
       WHEN public.wms_sku_code_contains_v1(b.name,q) THEN 5
       WHEN public.wms_sku_code_contains_v1(pv.color,q) THEN 6 ELSE 99 END relevance
    FROM public.pos_event_p0 e CROSS JOIN LATERAL jsonb_to_recordset(e.lines) AS x(id uuid,sku text,qc text)
    JOIN public.product_variants pv ON pv.id=x.id AND pv.sku=x.sku JOIN public.products b ON b.id=pv.product_id
    JOIN public.ce_r3_label l ON l.event=e.id AND l.variant=x.id AND l.qc=x.qc
    WHERE e.id=eid
  ), ranked AS (
    SELECT c.*,min(c.relevance) OVER() best FROM candidates c WHERE c.relevance<99
  )
  SELECT array_agg(v.id ORDER BY v.relevance,v.sku,v.id) INTO ids FROM (
    SELECT id,sku,relevance FROM ranked WHERE best>2 OR relevance=best ORDER BY relevance,sku,id LIMIT 31
  ) v;
  IF coalesce(cardinality(ids),0)=0 THEN RETURN '{"status":"unknown","rows":[]}'; END IF;
  IF cardinality(ids)>30 THEN RETURN '{"status":"too_many","rows":[]}'; END IF;
  partial_match:=true;
 END IF;$b$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Exact match contract differs';END IF;d:=replace(d,a,b);
 a:='WHERE e.id=eid AND x.id=ids[1];';b:='WHERE e.id=eid AND x.id=ANY(ids);';
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Event record contract differs';END IF;d:=replace(d,a,b);
 a:='ORDER BY x.qc DESC';b:='ORDER BY array_position(ids,x.id),x.qc DESC';
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Event sort contract differs';END IF;d:=replace(d,a,b);
 a:=$a$CASE WHEN jsonb_array_length(hits)>0 THEN 'match' ELSE 'not_ready' END$a$;
 b:=$b$CASE WHEN jsonb_array_length(hits)>0 THEN CASE WHEN partial_match THEN 'partial' ELSE 'match' END ELSE 'not_ready' END$b$;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Event result contract differs';END IF;d:=replace(d,a,b);
 EXECUTE d;
 IF pg_get_functiondef('public.wms_clearance_original_v1(jsonb)'::regprocedure) IS DISTINCT FROM orig THEN RAISE EXCEPTION 'Scan function changed';END IF;
END $patch$;
REVOKE ALL ON FUNCTION public.wms_clearance_manual_search_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_manual_search_v1(jsonb) TO authenticated;
COMMIT;
