-- Candidate advice only: no sale, no reservation, no adjustment, no transfer.
CREATE FUNCTION public.wms_clearance_candidates_v1()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path='' SET timezone='Asia/Jakarta' AS $fn$
DECLARE uid uuid:=auth.uid(); who text; store uuid; main_wh uuid;
 today date:= (statement_timestamp() AT TIME ZONE 'Asia/Jakarta')::date;
 result jsonb;
BEGIN
 SELECT p.role::text INTO who FROM public.profiles p WHERE p.id=uid AND p.is_active;
 IF who IS NULL OR who NOT IN ('owner','admin','operational_manager','sales_coordinator') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses kandidat ditolak'; END IF;
 -- Reuse the established promotion-scope authorization, including SC grant.
 store:=(public.wms_pos_promo_pilot('list','{}'::jsonb)->>'store')::uuid;
 IF store IS NULL THEN RAISE EXCEPTION 'Akses event tidak tersedia'; END IF;
 SELECT wc.warehouse_id INTO STRICT main_wh FROM public.wms_warehouse_config wc JOIN public.warehouses w ON w.id=wc.warehouse_id WHERE wc.warehouse_key='UTAMA' AND w.is_active;
 WITH stock AS MATERIALIZED (
  SELECT i.variant_id,upper(a.area_type::text) qc,l.code rack,sum(i.qty_on_hand)::bigint qty
  FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
  WHERE a.warehouse_id=main_wh AND a.is_active AND l.is_active AND i.qty_on_hand>0
  AND upper(a.area_type::text) IN ('NORMAL','DEFECT','REJECT')
  GROUP BY i.variant_id,upper(a.area_type::text),l.code
 ), products AS MATERIALIZED (
  SELECT v.id,v.sku,v.color,v.size,p.name,v.selling_price master,
   CASE WHEN who IN ('owner','admin') AND v.hpp>0 THEN v.hpp END hpp,
   v.first_stock_in_date::date first_in,v.last_stock_in_date::date last_in,
   CASE WHEN v.max_stock>0 THEN v.max_stock END max_stock
  FROM public.product_variants v JOIN public.products p ON p.id=v.product_id
  WHERE v.is_active AND p.is_active AND NOT coalesce(v.is_non_sale,false)
   AND nullif(trim(v.sku),'') IS NOT NULL AND v.selling_price BETWEEN 1 AND 1000000000 AND v.selling_price=trunc(v.selling_price)
 ), batches AS MATERIALIZED (
  SELECT b.id,b.period_start,b.period_end,b.expected_rows,
  least(b.period_end,(b.created_at AT TIME ZONE 'Asia/Jakarta')::date-1,today-1) final_day
  FROM public.iseller_import_batches b WHERE b.status='completed' AND b.period_end>=today-97 AND b.period_start<today
 ), batch_check AS MATERIALIZED (
  SELECT b.*,coalesce(x.actual,0) actual,coalesce(x.valid,false) valid
  FROM batches b LEFT JOIN LATERAL (
   SELECT count(*) actual,bool_and(d.sale_date BETWEEN b.period_start AND b.period_end AND d.units_sold IS NOT NULL AND d.units_sold>=0) valid
   FROM public.iseller_sales_daily d WHERE d.import_id=b.id
  ) x ON true
 ), valid_batches AS MATERIALIZED (
  SELECT * FROM batch_check WHERE actual=expected_rows AND expected_rows>0 AND valid AND final_day>=period_start
 ), anchor AS (
  SELECT coalesce(max(final_day),today-1) report_end,coalesce(max(final_day)>=today-7,false) fresh FROM valid_batches
 ), coverage AS (
  SELECT count(*) FILTER (WHERE a.fresh AND b.n=1 AND dte>=a.report_end-29) c30,
         count(*) FILTER (WHERE a.fresh AND b.n=1 AND dte>=a.report_end-59) c60,
         count(*) FILTER (WHERE a.fresh AND b.n=1) c90,a.report_end,a.fresh
  FROM anchor a CROSS JOIN LATERAL (SELECT (a.report_end-n+1)::date AS dte FROM generate_series(1,90) AS g(n)) days
  CROSS JOIN LATERAL (SELECT count(*) n FROM valid_batches b WHERE dte BETWEEN period_start AND final_day) b GROUP BY a.report_end,a.fresh
 ), alias AS MATERIALIZED (
  SELECT upper(trim(a.iseller_sku)) sku,count(*) n,min(a.variant_id::text)::uuid variant
  FROM public.iseller_sku_aliases a WHERE a.review_status='verified' AND a.category='fashion' AND a.variant_id IS NOT NULL AND nullif(trim(a.iseller_sku),'') IS NOT NULL GROUP BY upper(trim(a.iseller_sku))
 ), exact_sku AS MATERIALIZED (
  SELECT upper(trim(v.sku)) sku,count(*) n,min(v.id::text)::uuid variant
  FROM public.product_variants v WHERE nullif(trim(v.sku),'') IS NOT NULL GROUP BY upper(trim(v.sku))
 ), source_sales AS MATERIALIZED (
  SELECT d.sale_date,upper(trim(d.sku)) sku,sum(d.units_sold)::bigint qty
  FROM public.iseller_sales_daily d JOIN valid_batches b ON b.id=d.import_id CROSS JOIN anchor a
  WHERE a.fresh AND d.sale_date BETWEEN greatest(b.period_start,a.report_end-89) AND b.final_day
  GROUP BY d.sale_date,upper(trim(d.sku))
 ), mapped AS MATERIALIZED (
  SELECT CASE WHEN a.n=1 AND (e.n IS NULL OR (e.n=1 AND e.variant=a.variant)) THEN a.variant
              WHEN a.n IS NULL AND e.n=1 THEN e.variant END variant,s.sale_date,s.qty
  FROM source_sales s LEFT JOIN alias a ON a.sku=s.sku LEFT JOIN exact_sku e ON e.sku=s.sku
 ), sales AS MATERIALIZED (
  SELECT variant,sum(qty) FILTER(WHERE sale_date>=a.report_end-29) s30,sum(qty) FILTER(WHERE sale_date>=a.report_end-59) s60,sum(qty) s90
  FROM mapped CROSS JOIN anchor a WHERE variant IS NOT NULL GROUP BY variant
 ), reliable_alias AS (
  SELECT DISTINCT a.variant FROM alias a LEFT JOIN exact_sku e ON e.sku=a.sku
  WHERE a.n=1 AND (e.n IS NULL OR (e.n=1 AND e.variant=a.variant))
 ), inventory_pool AS MATERIALIZED (
  SELECT s.variant_id,s.qc,sum(s.qty)::bigint qty,jsonb_agg(jsonb_build_object('rack',s.rack,'qty',s.qty) ORDER BY s.rack) racks
  FROM stock s GROUP BY s.variant_id,s.qc
 ), eligible AS (
  SELECT p.*,s.qc,s.qty,s.racks,
   CASE WHEN c.c30=30 AND (t.variant IS NOT NULL OR ra.variant IS NOT NULL) THEN coalesce(t.s30,0) END sold30,
   CASE WHEN c.c60=60 AND (t.variant IS NOT NULL OR ra.variant IS NOT NULL) THEN coalesce(t.s60,0) END sold60,
   CASE WHEN c.c90=90 AND (t.variant IS NOT NULL OR ra.variant IS NOT NULL) THEN coalesce(t.s90,0) END sold90
  FROM inventory_pool s JOIN products p ON p.id=s.variant_id
  LEFT JOIN sales t ON t.variant=p.id LEFT JOIN reliable_alias ra ON ra.variant=p.id CROSS JOIN coverage c
  WHERE s.qc IN ('NORMAL','DEFECT') AND p.master>=2
    AND EXISTS(SELECT FROM exact_sku x WHERE x.sku=upper(trim(p.sku)) AND x.n=1 AND x.variant=p.id)
 ), fast AS (
  SELECT greatest(5,coalesce(percentile_disc(0.75) WITHIN GROUP (ORDER BY sold30) FILTER (WHERE qc='DEFECT' AND sold30>0),5)) threshold FROM eligible
 ), ranked AS (
  SELECT e.*,CASE WHEN e.qc='DEFECT' AND e.sold30 IS NOT NULL THEN least(e.qty,e.sold30) END potential_units,
   CASE WHEN e.qc='DEFECT' AND e.sold30>=f.threshold AND e.qty>=5 THEN 'D1'
    WHEN e.qc='DEFECT' AND (e.sold30>0 OR e.qty>=5) THEN 'D2'
    WHEN e.qc='DEFECT' THEN 'D3'
    WHEN e.first_in IS NULL OR e.first_in>today-30 OR e.last_in IS NULL OR e.last_in>today-30 THEN 'REVIEW'
    WHEN e.sold90=0 AND e.first_in<=today-90 AND e.last_in<=today-90 THEN 'P1'
    WHEN e.sold60=0 AND e.first_in<=today-60 AND e.last_in<=today-60 THEN 'P2'
    WHEN e.sold30 IS NOT NULL AND e.sold30<=e.qty/10 AND e.max_stock>0 AND e.qty>e.max_stock THEN 'P2'
    WHEN e.sold30=0 THEN 'P3' ELSE 'REVIEW' END priority,
   CASE WHEN e.qc='DEFECT' AND e.sold30>=f.threshold AND e.qty>=5 THEN 'Fast moving iSeller (25% teratas, minimal 5) dan stok defect ≥5; cek fisik'
    WHEN e.qc='DEFECT' AND e.sold30>0 THEN 'Ada penjualan iSeller; cek fisik'
    WHEN e.qc='DEFECT' AND e.qty>=5 THEN 'Stok defect ≥5; cek fisik'||CASE WHEN e.sold30 IS NULL THEN ' — data penjualan belum lengkap' ELSE '' END
    WHEN e.qc='DEFECT' THEN 'Stok sedikit; cek fisik'||CASE WHEN e.sold30 IS NULL THEN ' — data penjualan belum lengkap' ELSE '' END
    WHEN e.first_in IS NULL OR e.last_in IS NULL THEN 'Tanggal masuk master belum lengkap'
    WHEN e.first_in>today-30 OR e.last_in>today-30 THEN 'Stok masuk baru; tinjau manual'
    WHEN e.sold90=0 AND e.first_in<=today-90 AND e.last_in<=today-90 THEN '0 unit tercatat iSeller 90 hari; tanggal master lama'
    WHEN e.sold60=0 AND e.first_in<=today-60 AND e.last_in<=today-60 THEN '0 unit tercatat iSeller 60 hari; tanggal master lama'
    WHEN e.sold30 IS NOT NULL AND e.sold30<=e.qty/10 AND e.max_stock>0 AND e.qty>e.max_stock THEN 'Saldo melebihi max stock dan penjualan rendah'
    WHEN e.sold30=0 THEN '0 unit tercatat iSeller 30 hari'
    WHEN e.sold30 IS NULL THEN 'Histori iSeller belum cukup/terpetakan'
    ELSE 'Ada penjualan; tinjau manual' END reason
  FROM eligible e CROSS JOIN fast f
 )
 SELECT jsonb_build_object('as_of',statement_timestamp(),'warehouse','UTAMA',
  'coverage',jsonb_build_object('days30',c.c30,'days60',c.c60,'days90',c.c90,'end',c.report_end,'fresh',c.fresh,'unmapped_rows',(SELECT count(*) FROM mapped WHERE variant IS NULL)),
  'fast_threshold',(SELECT threshold FROM fast),'excluded_reject',(SELECT coalesce(sum(qty),0) FROM inventory_pool WHERE qc='REJECT'),
  'excluded_other',(SELECT coalesce(sum(s.qty),0) FROM inventory_pool s WHERE s.qc IN ('NORMAL','DEFECT') AND NOT EXISTS(SELECT FROM eligible e WHERE e.id=s.variant_id AND e.qc=s.qc)),
  'rows',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY CASE r.priority WHEN 'D1' THEN 1 WHEN 'D2' THEN 2 WHEN 'D3' THEN 3 WHEN 'P1' THEN 4 WHEN 'P2' THEN 5 WHEN 'P3' THEN 6 ELSE 7 END,r.potential_units DESC NULLS LAST,r.qty DESC,CASE WHEN r.qc='DEFECT' THEN r.sold30 END DESC NULLS LAST,r.sku,r.qc),'[]'::jsonb) FROM ranked r)) INTO result FROM coverage c;
 IF jsonb_array_length(result->'rows')>12000 THEN RAISE EXCEPTION 'Kandidat terlalu banyak; tidak ada data terpotong'; END IF;
 RETURN result;
END
$fn$;
REVOKE ALL ON FUNCTION public.wms_clearance_candidates_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_candidates_v1() TO authenticated;
