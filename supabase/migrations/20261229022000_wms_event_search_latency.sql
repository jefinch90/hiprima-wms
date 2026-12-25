BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
-- Read-only scanner and manual lookup must not queue behind checkout/refill.
-- Checkout, quote, reservations, stock posting and permissions are not modified.
DO $patch$
DECLARE f regprocedure; d text; a text; b text; vd text;
BEGIN
 vd:=lower(pg_get_viewdef('public.ce_available'::regclass,true));
 IF strpos(vd,'ce_correction_held_v1')=0 OR strpos(vd,'i.location_id = l.id')=0 OR strpos(vd,'i.variant_id = v.id')=0 OR strpos(vd,'v.selling_price = x.master')=0 OR strpos(vd,'a.warehouse_id = e.wh')=0 OR strpos(vd,'v.is_active and b.is_active')=0 OR strpos(vd,'l.is_active and a.is_active')=0 THEN RAISE EXCEPTION 'Unexpected available view baseline'; END IF;
 FOREACH f IN ARRAY ARRAY['public.wms_clearance_original_v1(jsonb)'::regprocedure,'public.wms_clearance_manual_search_v1(jsonb)'::regprocedure] LOOP
  d:=pg_get_functiondef(f);
  IF strpos(d,'public.ce_r3_cashier_eligible(a,w)')=0 OR strpos(d,'public.ce_r3_attempt')=0 OR strpos(d,'public.wms_barcode_alias_resolve_v1')=0 THEN RAISE EXCEPTION 'Unexpected lookup baseline %',f;END IF;
  a:=$a$PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));$a$;
  IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Lookup lock baseline %',f;END IF;
  d:=replace(d,a,'-- Search is informational; checkout and reservation retain their lock.');
  a:=$a$LEFT JOIN public.ce_available av ON av.event=e.id AND av.location=r.rack AND av.variant=x.id AND av.qc=x.qc$a$;
  b:=$b$LEFT JOIN LATERAL (
   SELECT greatest(0::bigint,i.qty_on_hand-public.ce_correction_held_v1(e.id,v.id,r.qc,'sell'))::integer qty
   FROM public.inventory i JOIN public.stock_areas ar ON ar.id=loc.area_id
   WHERE i.location_id=r.rack AND i.variant_id=x.id
    AND upper(ar.area_type::text)=r.qc AND ar.warehouse_id=e.wh
    AND v.selling_price=x.master AND v.is_active AND b.is_active
    AND NOT coalesce(v.is_non_sale,false) AND loc.is_active AND ar.is_active
   OFFSET 0
 ) av ON true$b$;
  IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Availability baseline %',f;END IF;
  d:=replace(d,a,b);
  EXECUTE d;
 END LOOP;
END $patch$;
-- Small interactive queries should not pay compilation overhead.
ALTER FUNCTION public.wms_clearance_original_v1(jsonb) SET jit TO off;
ALTER FUNCTION public.wms_clearance_manual_search_v1(jsonb) SET jit TO off;
COMMIT;
