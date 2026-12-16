-- V6.7.5 Stage B: STAGED ONLY, requires Stage A; DO NOT APPLY TO LIVE independently.
BEGIN;
CREATE VIEW public.wms_v675_variant_read WITH (security_barrier=true) AS
SELECT v."id",
 v."product_id",
 v."sku",
 v."color",
 v."size",
 v."barcode",
 CASE WHEN public.wms_v675_financial_read() THEN v."cost_price" ELSE NULL END AS "cost_price",
 CASE WHEN public.wms_v675_financial_read() THEN v."selling_price" ELSE NULL END AS "selling_price",
 v."is_active",
 v."created_at",
 v."updated_at",
 CASE WHEN public.wms_v675_financial_read() THEN v."hpp" ELSE NULL END AS "hpp",
 v."color_family",
 v."supplier_sku",
 CASE WHEN public.wms_v675_financial_read() THEN v."target_margin_pct" ELSE NULL END AS "target_margin_pct",
 CASE WHEN public.wms_v675_financial_read() THEN v."minimum_margin_pct" ELSE NULL END AS "minimum_margin_pct",
 v."min_stock",
 v."max_stock",
 v."safety_stock",
 v."reorder_point",
 v."target_stock_cover_weeks",
 v."lifecycle_status",
 v."development_date",
 v."launch_date",
 v."planned_discontinue_date",
 v."discontinue_date",
 v."discontinue_reason",
 v."first_stock_in_date",
 v."first_sale_date",
 v."last_stock_in_date",
 v."last_sale_date",
 v."last_review_date",
 v."next_review_date",
 v."review_status",
 v."review_notes",
 v."reviewed_by",
 v."decision_signal",
 v."owner_decision",
 v."owner_decision_at",
 v."owner_decision_by",
 v."owner_decision_note",
 v."is_non_sale"
FROM public.product_variants v
WHERE public.current_user_role() IS NOT NULL;
REVOKE ALL ON public.wms_v675_variant_read FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.wms_v675_variant_read TO authenticated;
-- PostgreSQL table-level SELECT overrides column revokes. Remove it first.
REVOKE SELECT ON public.product_variants FROM PUBLIC, anon, authenticated;
REVOKE SELECT ("cost_price", "hpp", "minimum_margin_pct", "selling_price", "target_margin_pct") ON public.product_variants FROM PUBLIC, anon, authenticated;
GRANT SELECT ("id", "product_id", "sku", "color", "size", "barcode", "is_active", "created_at", "updated_at", "color_family", "supplier_sku", "min_stock", "max_stock", "safety_stock", "reorder_point", "target_stock_cover_weeks", "lifecycle_status", "development_date", "launch_date", "planned_discontinue_date", "discontinue_date", "discontinue_reason", "first_stock_in_date", "first_sale_date", "last_stock_in_date", "last_sale_date", "last_review_date", "next_review_date", "review_status", "review_notes", "reviewed_by", "decision_signal", "owner_decision", "owner_decision_at", "owner_decision_by", "owner_decision_note", "is_non_sale") ON public.product_variants TO authenticated;
DO $guard$ DECLARE c text; BEGIN
 FOREACH c IN ARRAY ARRAY['cost_price','hpp','minimum_margin_pct','selling_price','target_margin_pct'] LOOP
  IF has_column_privilege('authenticated','public.product_variants',c,'SELECT') OR has_column_privilege('anon','public.product_variants',c,'SELECT') THEN
   RAISE EXCEPTION 'Unexpected inherited financial privilege: %',c;
  END IF;
 END LOOP;
END $guard$;
CREATE OR REPLACE FUNCTION public.get_product_variants(p_product_id uuid)
 RETURNS TABLE(variant_id uuid, sku text, color text, size text, barcode text, hpp numeric, selling_price numeric, normal_qty bigint, defect_qty bigint, reject_qty bigint, total_qty bigint, normal_locations text, defect_locations text, reject_locations text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH location_sums AS (
    SELECT
      i.variant_id,
      sa.code AS area_code,
      l.code AS location_code,
      SUM(i.qty_on_hand)::bigint AS qty
    FROM public.inventory i
    JOIN public.locations l
      ON l.id = i.location_id
    JOIN public.stock_areas sa
      ON sa.id = l.area_id
    GROUP BY
      i.variant_id,
      sa.code,
      l.code
  )

  SELECT
    pv.id AS variant_id,
    pv.sku,
    pv.color,
    pv.size,
    pv.barcode,

    CASE WHEN public.wms_v675_financial_read() THEN fin.hpp ELSE NULL::numeric END,
    CASE WHEN public.wms_v675_financial_read() THEN fin.selling_price ELSE NULL::numeric END,

    COALESCE(
      SUM(ls.qty) FILTER (WHERE ls.area_code = 'NORMAL'),
      0
    )::bigint AS normal_qty,

    COALESCE(
      SUM(ls.qty) FILTER (WHERE ls.area_code = 'DEFECT'),
      0
    )::bigint AS defect_qty,

    COALESCE(
      SUM(ls.qty) FILTER (WHERE ls.area_code = 'REJECT'),
      0
    )::bigint AS reject_qty,

    COALESCE(SUM(ls.qty), 0)::bigint AS total_qty,

    STRING_AGG(
      ls.location_code || ' — ' || ls.qty::text || ' pcs',
      ', ' ORDER BY ls.location_code
    ) FILTER (
      WHERE ls.area_code = 'NORMAL'
        AND ls.qty <> 0
    ) AS normal_locations,

    STRING_AGG(
      ls.location_code || ' — ' || ls.qty::text || ' pcs',
      ', ' ORDER BY ls.location_code
    ) FILTER (
      WHERE ls.area_code = 'DEFECT'
        AND ls.qty <> 0
    ) AS defect_locations,

    STRING_AGG(
      ls.location_code || ' — ' || ls.qty::text || ' pcs',
      ', ' ORDER BY ls.location_code
    ) FILTER (
      WHERE ls.area_code = 'REJECT'
        AND ls.qty <> 0
    ) AS reject_locations

  FROM public.product_variants pv
  LEFT JOIN public.wms_v675_variant_read fin ON fin.id=pv.id

  LEFT JOIN location_sums ls
    ON ls.variant_id = pv.id

  WHERE pv.product_id = p_product_id

  GROUP BY
    pv.id,
    pv.sku,
    pv.color,
    pv.size,
    pv.barcode,
    fin.hpp,
    fin.selling_price

  ORDER BY pv.sku;
$function$;
CREATE OR REPLACE FUNCTION public.wms_valuation_by_warehouse(p_warehouse_id uuid)
 RETURNS TABLE(normal_qty bigint, defect_qty bigint, reject_qty bigint, total_qty bigint, normal_inventory_value_hpp numeric, defect_inventory_value_hpp numeric, reject_inventory_value_hpp numeric, total_inventory_value_hpp numeric, potential_sales_value numeric, potential_gross_profit numeric, margin_pct numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$

    WITH stock AS (
        SELECT
            a.area_type::text AS qc,
            i.qty_on_hand AS qty,
            coalesce(fin.hpp,0) AS hpp,
            coalesce(fin.selling_price,0) AS price, pv.is_non_sale AS non_sale
        FROM public.inventory i
        JOIN public.locations l
            ON l.id=i.location_id
        JOIN public.stock_areas a
            ON a.id=l.area_id
        JOIN public.product_variants pv
            ON pv.id=i.variant_id
        LEFT JOIN public.wms_v675_variant_read fin ON fin.id=pv.id
        WHERE p_warehouse_id IS NULL
           OR a.warehouse_id=p_warehouse_id
    ),
    totals AS (
        SELECT
            coalesce(sum(qty) FILTER(
                WHERE qc='normal'),0)::bigint AS nq,
            coalesce(sum(qty) FILTER(
                WHERE qc='defect'),0)::bigint AS dq,
            coalesce(sum(qty) FILTER(
                WHERE qc='reject'),0)::bigint AS rq,
            coalesce(sum(qty),0)::bigint AS tq,
            coalesce(sum(qty*hpp) FILTER(
                WHERE qc='normal'),0)::numeric AS nv,
            coalesce(sum(qty*hpp) FILTER(
                WHERE qc='defect'),0)::numeric AS dv,
            coalesce(sum(qty*hpp) FILTER(
                WHERE qc='reject'),0)::numeric AS rv,
            coalesce(sum(qty*hpp),0)::numeric AS tv,
            coalesce(sum(qty*price) FILTER(
                WHERE qc='normal' AND NOT non_sale),0)::numeric AS ps,
            coalesce(sum(qty*(price-hpp)) FILTER(
                WHERE qc='normal' AND NOT non_sale),0)::numeric AS gp
        FROM stock
    )
    SELECT nq,dq,rq,tq,
        CASE WHEN public.wms_v675_financial_read() THEN nv END,
        CASE WHEN public.wms_v675_financial_read() THEN dv END,
        CASE WHEN public.wms_v675_financial_read() THEN rv END,
        CASE WHEN public.wms_v675_financial_read() THEN tv END,
        CASE WHEN public.wms_v675_financial_read() THEN ps END,
        CASE WHEN public.wms_v675_financial_read() THEN gp END,
        CASE WHEN public.wms_v675_financial_read() AND ps>0
            THEN round(gp/ps*100,2)
            ELSE NULL::numeric
        END
    FROM totals;

$function$;
COMMIT;
