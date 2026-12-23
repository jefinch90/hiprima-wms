BEGIN;
SET LOCAL lock_timeout='3s';
-- Reuse existing display scope and inventory decisions unchanged; add demand signals only.
CREATE FUNCTION public.wms_display_priority_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE base jsonb; result jsonb; store_id uuid; today date:=(statement_timestamp() AT TIME ZONE 'Asia/Jakarta')::date;
BEGIN
 base:=public.wms_display_control_v1(false);
 SELECT c.warehouse_id INTO STRICT store_id FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id WHERE c.warehouse_key='STORE' AND w.is_active;
 WITH rows AS MATERIALIZED (
  SELECT r,ord,(r->>'product_id')||':'||(r->>'color_group') k FROM jsonb_array_elements(base->'rows') WITH ORDINALITY x(r,ord)
 ), members AS MATERIALIZED (
  SELECT x.k,(v->>'id')::uuid variant FROM rows x CROSS JOIN LATERAL jsonb_array_elements(x.r->'variants') v
 ), batches AS MATERIALIZED (
  SELECT b.id,b.period_start,b.period_end,b.expected_rows,least(b.period_end,(b.created_at AT TIME ZONE 'Asia/Jakarta')::date-1,today-1) final_day
  FROM public.iseller_import_batches b WHERE b.status='completed' AND b.period_end>=today-37 AND b.period_start<today
 ), valid_batches AS MATERIALIZED (
  SELECT b.* FROM batches b CROSS JOIN LATERAL (
    SELECT count(*) actual,bool_and(d.sale_date BETWEEN b.period_start AND b.period_end AND d.units_sold IS NOT NULL AND d.units_sold>=0) valid
    FROM public.iseller_sales_daily d WHERE d.import_id=b.id
  ) x WHERE x.actual=b.expected_rows AND b.expected_rows>0 AND x.valid AND b.final_day>=b.period_start
 ), anchor AS (
   SELECT max(final_day) last_day FROM valid_batches
 ), coverage AS (
   SELECT a.last_day,coalesce(a.last_day>=today-7 AND NOT EXISTS(
    SELECT FROM generate_series(0,29) n WHERE (SELECT count(*) FROM valid_batches b WHERE a.last_day-n BETWEEN b.period_start AND b.final_day)<>1
   ),false) usable FROM anchor a
 ), aliases AS MATERIALIZED (
   SELECT upper(trim(a.iseller_sku)) sku,count(*) n,min(a.variant_id::text)::uuid variant FROM public.iseller_sku_aliases a
   WHERE a.review_status='verified' AND a.category='fashion' AND a.variant_id IS NOT NULL AND nullif(trim(a.iseller_sku),'') IS NOT NULL GROUP BY upper(trim(a.iseller_sku))
 ), exact AS MATERIALIZED (
   SELECT upper(trim(v.sku)) sku,count(*) n,min(v.id::text)::uuid variant FROM public.product_variants v WHERE nullif(trim(v.sku),'') IS NOT NULL GROUP BY upper(trim(v.sku))
 ), hist_raw AS MATERIALIZED (
   SELECT upper(trim(d.sku)) sku,sum(d.units_sold)::bigint qty FROM public.iseller_sales_daily d JOIN valid_batches b ON b.id=d.import_id CROSS JOIN coverage c
   WHERE c.usable AND d.sale_date BETWEEN greatest(b.period_start,c.last_day-29) AND b.final_day GROUP BY upper(trim(d.sku))
 ), mapped AS (
   SELECT CASE WHEN a.n=1 AND (e.n IS NULL OR (e.n=1 AND e.variant=a.variant)) THEN a.variant WHEN a.n IS NULL AND e.n=1 THEN e.variant END variant,h.qty
   FROM hist_raw h LEFT JOIN aliases a USING(sku) LEFT JOIN exact e USING(sku)
 ), historical AS (
   SELECT m.k,sum(h.qty)::bigint qty FROM mapped h JOIN members m ON m.variant=h.variant GROUP BY m.k
 ), pos_lines AS MATERIALIZED (
   SELECT DISTINCT s.request_id,sm.id movement_id,sm.variant_id,sm.quantity FROM public.pos_store_sales s
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.receipt->'lines')='array' THEN s.receipt->'lines' ELSE '[]'::jsonb END) l
   JOIN public.stock_movements sm ON sm.movement_no=CASE WHEN l->>'movement' ~ '^[0-9]{1,18}$' THEN (l->>'movement')::bigint END
   AND sm.variant_id::text=l->>'variant'
   WHERE s.warehouse_id=store_id AND s.created_at >= ((today-29)::timestamp AT TIME ZONE 'Asia/Jakarta')
     AND s.created_at < ((today+1)::timestamp AT TIME ZONE 'Asia/Jakarta')
     AND CASE WHEN s.receipt->>'total' ~ '^[0-9]{1,18}$' THEN (s.receipt->>'total')::numeric>0 ELSE false END
 ), returned AS (
   SELECT t.original_id,sum(t.units)::bigint qty FROM public.pos_till_returns t JOIN pos_lines l ON l.movement_id=t.original_id
   JOIN public.pos_till_cases c ON c.id=t.case_id AND c.status='Selesai' GROUP BY t.original_id
 ), pos AS (
   SELECT m.k,sum(greatest(0,l.quantity-coalesce(t.qty,0)))::bigint qty FROM pos_lines l JOIN members m ON m.variant=l.variant_id LEFT JOIN returned t ON t.original_id=l.movement_id GROUP BY m.k
 ), thresholds AS (
   SELECT greatest(5,coalesce((SELECT percentile_disc(0.75) WITHIN GROUP(ORDER BY qty) FROM historical WHERE qty>0),5)) hist_cut,
          greatest(5,coalesce((SELECT percentile_disc(0.75) WITHIN GROUP(ORDER BY qty) FROM pos WHERE qty>0),5)) pos_cut
 ), signals AS (
   SELECT x.*,coalesce(h.qty>=t.hist_cut,false) hist_fast,coalesce(p.qty>=t.pos_cut,false) pos_fast,
     greatest(coalesce(h.qty,0),coalesce(p.qty,0)) metric
   FROM rows x LEFT JOIN historical h USING(k) LEFT JOIN pos p USING(k) CROSS JOIN thresholds t
 ), ranked AS (
   SELECT *,dense_rank() OVER (ORDER BY metric DESC) demand_order FROM signals
 )
 SELECT base||jsonb_build_object('priority_info',jsonb_build_object('history_end',c.last_day,'history_usable',c.usable,'pos_signal',true,'min_stock',5),
 'rows',(SELECT coalesce(jsonb_agg(r||jsonb_build_object(
   'fast',hist_fast OR pos_fast,'demand_order',CASE WHEN hist_fast OR pos_fast THEN demand_order END,
   'potential',((r->>'display')::bigint=0 AND (r->>'store')::bigint+(r->>'main')::bigint>=5 AND r->>'status' IN ('fill','main') AND NOT (r->>'focus')::boolean AND NOT (hist_fast OR pos_fast)),
   'demand_source',CASE WHEN hist_fast AND pos_fast THEN 'both' WHEN hist_fast THEN 'history' WHEN pos_fast THEN 'pos' END
 ) ORDER BY ord),'[]'::jsonb) FROM ranked)) INTO result FROM coverage c;
 RETURN result;
END;$f$;
REVOKE ALL ON FUNCTION public.wms_display_priority_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_display_priority_v1() TO authenticated;
COMMIT;
