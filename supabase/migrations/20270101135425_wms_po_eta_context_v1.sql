-- Read-only ETA context for authorized PO tracking. No stock, PO, ETA or vendor writes.
BEGIN;
CREATE OR REPLACE FUNCTION public.wms_po_eta_context_v1(p_line_ids uuid[])
RETURNS TABLE (
 line_id uuid, product_code text, verified_lead_days integer, vendor_median_days integer,
 vendor_min_days integer, vendor_max_days integer, vendor_sample_count integer,
 planned_ship_hint text, wait_material boolean, auto_eta_origin boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
 PERFORM public.wms_po_require_role(false);
 IF p_line_ids IS NULL OR cardinality(p_line_ids)>2500 THEN
   RAISE EXCEPTION 'Jumlah item ETA tidak valid';
 END IF;
 RETURN QUERY
 WITH requested AS (
   SELECT l.id,l.notes,l.progress,o.id po_id,o.vendor_id,p.product_code
   FROM public.wms_po_lines l
   JOIN public.wms_po_orders o ON o.id=l.po_id
   LEFT JOIN public.product_variants pv ON pv.id=l.variant_id
   LEFT JOIN public.products p ON p.id=pv.product_id
   WHERE l.id=ANY(p_line_ids)
 ), valid_parameters AS (
   SELECT vp.vendor_id,upper(btrim(c.product_code)) code,min(c.lead_time_days)::integer days
   FROM public.wms_vendor_product_candidates c
   JOIN public.wms_vendor_product_parameters vp ON vp.id=c.parameter_id
   WHERE c.review_status='VERIFIED' AND c.master_match_count=1
     AND c.lead_time_days BETWEEN 1 AND 365
     AND vp.vendor_id IN (SELECT DISTINCT r.vendor_id FROM requested r)
   GROUP BY vp.vendor_id,upper(btrim(c.product_code))
   HAVING count(*)=1
 ), vendor_stats AS (
   SELECT a.vendor_id,ceil(percentile_cont(0.5) WITHIN GROUP (ORDER BY a.days))::integer median_days,
     min(a.days)::integer min_days,max(a.days)::integer max_days,count(*)::integer sample_count
   FROM valid_parameters a GROUP BY a.vendor_id
 )
 SELECT r.id,r.product_code,p.days,
   v.median_days,v.min_days,v.max_days,v.sample_count,
   CASE WHEN s.n=1 AND coalesce(r.notes !~* '(batal|undur|tunda|tidak|jangan)[^.!?]{0,40}kirim|kirim[^.!?]{0,40}(batal|undur|tunda)',true) THEN s.hint ELSE NULL END,
   coalesce(r.notes ~* 'tunggu[[:space:]]+bahan[[:space:]]+masuk',false)
      AND coalesce(r.progress,'')='UNCONFIRMED',
   EXISTS(SELECT 1 FROM public.wms_production_po_conversion_orders c WHERE c.po_id=r.po_id)
 FROM requested r
 LEFT JOIN valid_parameters p ON p.vendor_id=r.vendor_id AND p.code=upper(btrim(r.product_code))
 LEFT JOIN vendor_stats v ON v.vendor_id=r.vendor_id
 LEFT JOIN LATERAL (
   SELECT count(*) n,min(m.match[1]) hint
   FROM regexp_matches(coalesce(r.notes,''), '(kirim[[:space:]]+(?:(?:tgl|tanggal)[[:space:]]+)?[0-9]{1,2}[[:space:]]+(?:januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember)(?:[[:space:]]+20[0-9]{2})?)', 'gi') AS m(match)
 ) s ON true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.wms_po_eta_context_v1(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_po_eta_context_v1(uuid[]) TO authenticated;
COMMIT;
