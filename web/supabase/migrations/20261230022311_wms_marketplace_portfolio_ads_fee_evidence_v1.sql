-- Additive read-only strategy data. No marketplace prices, stock or payout records are changed.
CREATE OR REPLACE FUNCTION wms_pricing_private.marketplace_portfolio_v1(lo date,hi date,p_account text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' SET "TimeZone" TO 'Asia/Jakarta' AS $fn$
DECLARE uid uuid:=auth.uid(); role0 text; result jsonb;
BEGIN
 SELECT role::text INTO role0 FROM public.profiles WHERE id=uid AND is_active;
 IF uid IS NULL OR role0 IS NULL OR role0 NOT IN ('owner','admin','operational_manager','sales_coordinator')
  OR NOT coalesce(public.wms_v675_financial_read(),false) OR coalesce(public.wms_sales_performance_access_v1()->>'supervisor','false')<>'true'
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses strategi harga marketplace ditolak'; END IF;
 IF lo IS NULL OR hi IS NULL OR lo>hi OR lo<date '2020-01-01' OR hi>=current_date OR hi-lo>365
 OR p_account IS NULL OR length(p_account)>120
 THEN RAISE EXCEPTION 'Pilih periode maksimal 366 hari lampau'; END IF;
WITH latest AS MATERIALIZED(
  SELECT DISTINCT ON(order_day) id,order_day FROM public.wms_marketplace_payout_batch_v1
  WHERE order_day BETWEEN lo AND hi ORDER BY order_day,source_generated_at DESC
 ), all_lines AS MATERIALIZED(
  SELECT b.order_day AS order_date,l.* FROM latest b JOIN public.wms_marketplace_payout_line_v1 l ON l.batch_id=b.id
 ), accounts AS (SELECT DISTINCT account FROM all_lines),
 lines AS MATERIALIZED(
  SELECT * FROM all_lines WHERE p_account='' OR account=p_account
 ), sku_unique AS MATERIALIZED(
  SELECT lower(btrim(sku)) AS sku,(array_agg(id ORDER BY id))[1] id, (array_agg(product_id ORDER BY id))[1] product_id
  FROM public.product_variants GROUP BY 1 HAVING count(*)=1
 ), sku_dates AS MATERIALIZED(
  SELECT DISTINCT order_date,lower(btrim(sku)) AS sku FROM lines
 ), cost AS MATERIALIZED(
  SELECT sd.order_date,sd.sku,CASE WHEN h.active_values=1 AND h.hpp>0 AND h.all_values=1 AND h.missing=0 THEN h.hpp END AS unit_hpp
  FROM sku_dates sd LEFT JOIN sku_unique v ON v.sku=sd.sku
  LEFT JOIN LATERAL (
   SELECT count(DISTINCT coalesce(h.hpp,CASE WHEN h.price_type='hpp' THEN h.amount END)) FILTER(WHERE h.effective_to IS NULL OR h.effective_to>sd.order_date) active_values,
    max(coalesce(h.hpp,CASE WHEN h.price_type='hpp' THEN h.amount END)) FILTER(WHERE h.effective_to IS NULL OR h.effective_to>sd.order_date) hpp,
    count(DISTINCT coalesce(h.hpp,CASE WHEN h.price_type='hpp' THEN h.amount END)) all_values,
    count(*) FILTER(WHERE coalesce(h.hpp,CASE WHEN h.price_type='hpp' THEN h.amount END) IS NULL OR coalesce(h.hpp,CASE WHEN h.price_type='hpp' THEN h.amount END)<=0) missing
   FROM public.product_variant_price_history h
   WHERE h.variant_id=v.id AND h.effective_from<=sd.order_date AND (h.effective_to IS NULL OR h.effective_to>=sd.order_date)
    AND (h.price_type IS NULL OR h.price_type='hpp')
  ) h ON true
 ), enriched AS MATERIALIZED(
  SELECT l.*,c.unit_hpp,
   (l.status='complete' AND l.units>0 AND l.seller>0 AND c.unit_hpp IS NOT NULL) AS verified
  FROM lines l LEFT JOIN cost c ON c.order_date=l.order_date AND c.sku=lower(btrim(l.sku))
 ),
 summary AS (
  SELECT sum(seller) FILTER(WHERE verified) seller,sum(paid) FILTER(WHERE verified) paid,
   sum(unit_hpp*units) FILTER(WHERE verified) hpp,sum(paid-unit_hpp*units) FILTER(WHERE verified) profit,
   sum(units) FILTER(WHERE verified) matched_units,sum(units) FILTER(WHERE status='complete') settled_units,
   sum(seller) FILTER(WHERE status='complete') settled_seller,sum(seller) FILTER(WHERE status='pending') pending_seller,
   count(*) FILTER(WHERE verified) matched_rows,count(*) FILTER(WHERE status='complete') settled_rows
  FROM enriched
 ),
 physical AS MATERIALIZED (
  SELECT i.variant_id, sum(greatest(i.qty_on_hand,0))::integer normal_physical
  FROM public.inventory i JOIN public.locations l ON l.id=i.location_id AND l.is_active
  JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND a.area_type::text='normal'
  JOIN public.warehouses w ON w.id=a.warehouse_id AND w.is_active AND w.code='WH-01'
  GROUP BY i.variant_id
 ),
 grouped AS MATERIALIZED (
  SELECT e.account,lower(btrim(e.sku)) sku_key,min(e.sku) sku,max(e.product) product, 
   sum(e.units) FILTER(WHERE e.status='complete') units,sum(e.seller) FILTER(WHERE e.status='complete') seller,
   sum(e.paid) FILTER(WHERE e.status='complete') paid,sum(e.seller) FILTER(WHERE e.status='pending') pending,
   sum(e.unit_hpp*e.units) FILTER(WHERE e.verified) hpp,
   count(*) FILTER(WHERE e.status='complete') settled_rows,count(*) FILTER(WHERE e.verified) matched_rows,
   count(*) FILTER(WHERE e.status='complete' AND (e.paid IS NULL OR e.paid<0 OR e.paid>e.seller)) suspicious_fee
  FROM enriched e GROUP BY 1,2
 ),
 variant_groups AS MATERIALIZED (
  SELECT g.*,v.id variant_id,v.product_id,p.product_code code,p.name model_name,p.is_active AND pv.is_active AND NOT coalesce(pv.is_non_sale,false) active,
   coalesce(ph.normal_physical,0) normal_physical,
   coalesce(v.product_id::text,'unmapped:'||g.sku_key) model_key
  FROM grouped g LEFT JOIN sku_unique v ON g.sku_key=v.sku
  LEFT JOIN public.products p ON p.id=v.product_id
  LEFT JOIN public.product_variants pv ON pv.id=v.id
  LEFT JOIN physical ph ON ph.variant_id=v.id
 ),
 daily AS MATERIALIZED (
  SELECT lower(btrim(s.source_account)) account, lower(btrim(s.sku)) sku_key, s.sale_date,
   sum(coalesce(s.units_sold,0)-coalesce(s.units_returned,0)) net, sum(coalesce(s.units_sold,0)) sold, sum(coalesce(s.units_returned,0)) returned
  FROM public.v_iseller_sales_daily s
  WHERE s.sale_date BETWEEN hi-89 AND hi AND s.source_channel='marketplace'
   AND (p_account='' OR lower(btrim(s.source_account))=lower(btrim(p_account))) 
  GROUP BY 1,2,3
 ),
 daily_models AS MATERIALIZED (
  SELECT d.account,coalesce(v.product_id::text,'unmapped:'||d.sku_key) model_key,d.sale_date,sum(d.net) net,sum(d.sold) sold,sum(d.returned) returned
  FROM daily d LEFT JOIN sku_unique v ON d.sku_key=v.sku GROUP BY 1,2,3
 ),
 demand AS (
  SELECT account,model_key,
  sum(net) FILTER(WHERE sale_date BETWEEN hi-13 AND hi) last14,
  sum(net) FILTER(WHERE sale_date BETWEEN hi-27 AND hi-14) prev14,
  count(*) FILTER(WHERE sale_date BETWEEN hi-27 AND hi AND net>0) selling_days,
  sum(net) net90, sum(sold) sold90, sum(returned) returned90
  FROM daily_models GROUP BY 1,2
 ),
 coverage AS (
  SELECT count(DISTINCT sale_date) FILTER(WHERE sale_date BETWEEN hi-27 AND hi) history_days
  FROM public.v_iseller_sales_daily WHERE sale_date BETWEEN hi-27 AND hi
 ),
 models AS (
  SELECT g.account,g.model_key,max(g.code) code,max(coalesce(g.model_name,g.product)) product,
   sum(g.seller) seller,sum(g.paid) paid,sum(g.hpp) hpp,sum(g.pending) pending,sum(g.units) units,
   sum(g.settled_rows) settled_rows,sum(g.matched_rows) matched_rows,sum(g.suspicious_fee) suspicious_fee,
   count(*) FILTER(WHERE g.units>0) sold_skus,count(*) FILTER(WHERE g.units>0 AND g.normal_physical>0) in_stock_skus,
   bool_and(g.active IS TRUE) all_active,
   coalesce(d.last14,0) last14,coalesce(d.prev14,0) prev14,coalesce(d.selling_days,0) selling_days,
   coalesce(d.net90,0) net90,coalesce(d.sold90,0) sold90,coalesce(d.returned90,0) returned90
  FROM variant_groups g LEFT JOIN demand d ON lower(btrim(g.account))=d.account AND g.model_key=d.model_key
  GROUP BY g.account,g.model_key,d.last14,d.prev14,d.selling_days,d.net90,d.sold90,d.returned90
 ),
 result_groups AS (
  SELECT m.*,
   CASE WHEN m.settled_rows>0 AND m.settled_rows=m.matched_rows AND m.seller>0 THEN (m.paid-m.hpp)*100/nullif(m.seller,0) END margin,
   coalesce((SELECT jsonb_agg(jsonb_build_object('sku',g.sku,'sku_key',g.sku_key,'product',g.product,'active',g.active,'mapped',g.variant_id IS NOT NULL,
   'seller',g.seller,'paid',g.paid,'hpp',CASE WHEN g.settled_rows>0 AND g.settled_rows=g.matched_rows THEN g.hpp END,
   'units',g.units,'pending',g.pending,'normal_physical',g.normal_physical,'settled_rows',g.settled_rows,'matched_rows',g.matched_rows,'suspicious_fee',g.suspicious_fee) ORDER BY g.sku_key)
    FROM variant_groups g WHERE g.account=m.account AND g.model_key=m.model_key),'[]'::jsonb) variants
  FROM models m
 )
 SELECT jsonb_build_object('from',lo,'to',hi,'account',p_account,'summary',(SELECT to_jsonb(s) FROM summary s),
  'history_days',(SELECT history_days FROM coverage),'payout_days',(SELECT count(*) FROM latest),
  'groups',(SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY coalesce(g.seller,0)+coalesce(g.pending,0) DESC,g.account,g.model_key),'[]') FROM result_groups g))
 INTO result;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION wms_pricing_private.marketplace_portfolio_v1(date,date,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION wms_pricing_private.marketplace_portfolio_v1(date,date,text) TO authenticated;
CREATE OR REPLACE FUNCTION public.wms_marketplace_portfolio_v1(lo date,hi date,p_account text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO '' AS $fn$
 SELECT wms_pricing_private.marketplace_portfolio_v1(lo,hi,p_account)
$fn$;
REVOKE ALL ON FUNCTION public.wms_marketplace_portfolio_v1(date,date,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_marketplace_portfolio_v1(date,date,text) TO authenticated;
-- Additive Finance settlement evidence. Original Shopee raw evidence is unchanged.
CREATE TABLE IF NOT EXISTS wms_pricing_private.finance_tiktok_order_fees_v1(
 account text NOT NULL CHECK(account='tiktok - hi.prima'),order_ref text NOT NULL,order_date date NOT NULL,
 source_payment_date date, paid numeric NOT NULL CHECK(paid>0), seller numeric NOT NULL CHECK(seller>=paid),
 source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
 fees jsonb NOT NULL CHECK(jsonb_typeof(fees)='object'), PRIMARY KEY(account,order_ref)
);
ALTER TABLE wms_pricing_private.finance_tiktok_order_fees_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_pricing_private.finance_tiktok_order_fees_v1 FROM PUBLIC,anon,authenticated;
-- Internal view, never expose to users directly.
CREATE OR REPLACE VIEW wms_pricing_private.fee_evidence_v2 AS
 SELECT account,order_ref,order_date,release_date,NULL::date source_payment_date,paid,NULL::numeric seller,source_sha256,fees,'shopee_export'::text source_kind
 FROM wms_pricing_private.native_order_fees_v1
 UNION ALL
 SELECT account,order_ref,order_date,NULL::date release_date,source_payment_date,paid,seller,source_sha256,fees,'tiktok_finance_sheet'::text source_kind
 FROM wms_pricing_private.finance_tiktok_order_fees_v1;
REVOKE ALL ON wms_pricing_private.fee_evidence_v2 FROM PUBLIC,anon,authenticated;
-- Privileged one-time import, no API grant: verify all order totals against latest canonical payout.
CREATE OR REPLACE FUNCTION wms_pricing_private.import_finance_tiktok_fees_v1(p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO '' AS $fn$
DECLARE n integer;matched integer;inserted integer;conflicts integer;
BEGIN
 IF p_rows IS NULL OR jsonb_typeof(p_rows)<>'array' THEN RAISE EXCEPTION 'Invalid source array'; END IF;
 n:=jsonb_array_length(p_rows);
 IF n<1 OR n>1500 THEN RAISE EXCEPTION 'Invalid batch size';END IF;
 WITH incoming AS MATERIALIZED (
 SELECT * FROM jsonb_to_recordset(p_rows) AS r(account text,order_ref text,order_date date,source_payment_date date,paid numeric,seller numeric,source_sha256 text,fees jsonb)
 ),latest AS MATERIALIZED (
 SELECT DISTINCT ON(order_day) id,order_day FROM public.wms_marketplace_payout_batch_v1 WHERE order_day IN(SELECT order_date FROM incoming) ORDER BY order_day,source_generated_at DESC
 ), orders AS MATERIALIZED(
 SELECT l.account,b.order_day order_date,l.order_ref,sum(l.seller) seller,sum(l.paid) paid
 FROM latest b JOIN public.wms_marketplace_payout_line_v1 l ON l.batch_id=b.id JOIN incoming i ON i.account=l.account AND i.order_ref=l.order_ref AND i.order_date=b.order_day
 GROUP BY 1,2,3 HAVING bool_and(l.status='complete' AND l.paid IS NOT NULL)
 ), valid AS(
 SELECT i.* FROM incoming i JOIN orders o USING(account,order_date,order_ref)
 WHERE i.account='tiktok - hi.prima' AND nullif(btrim(i.order_ref),'') IS NOT NULL
 AND i.paid>0 AND i.seller>=i.paid AND i.source_sha256 ~ '^[a-f0-9]{64}$'
 AND abs(o.paid-i.paid)<=1 AND abs(o.seller-i.seller)<=0.0001
 AND jsonb_typeof(i.fees)='object' AND i.fees<>'{}'::jsonb
 AND NOT EXISTS(SELECT 1 FROM jsonb_each_text(i.fees) k WHERE k.key NOT IN ('Biaya komisi platform','Biaya layanan pre-order','Ongkir','Komisi Afiliasi','Komisi Iklan Toko afiliasi','Komisi dinamis','Biaya layanan Program Growth Xtra','Biaya pemrosesan pesanan','PPh Pasal 22 dipungut') OR k.value !~ '^-?[0-9]+(\.[0-9]+)?$')
 AND (SELECT sum(CASE WHEN k.value ~ '^-?[0-9]+(\.[0-9]+)?$' THEN k.value::numeric END) FROM jsonb_each_text(i.fees) k)=i.paid-i.seller
 )
 SELECT count(*) INTO matched FROM valid;
 IF matched<>n OR (SELECT count(DISTINCT e.value->>'order_ref') FROM jsonb_array_elements(p_rows) e)<>n THEN RAISE EXCEPTION 'Finance batch rejected: duplicate, unmatched or invalid order';END IF;
 SELECT count(*) INTO conflicts FROM jsonb_to_recordset(p_rows) r(account text,order_ref text,order_date date,source_payment_date date,paid numeric,seller numeric,source_sha256 text,fees jsonb)
 JOIN wms_pricing_private.finance_tiktok_order_fees_v1 t USING(account,order_ref)
 WHERE (r.order_date,r.source_payment_date,r.paid,r.seller,r.source_sha256,r.fees) IS DISTINCT FROM (t.order_date,t.source_payment_date,t.paid,t.seller,t.source_sha256,t.fees);
 IF conflicts<>0 THEN RAISE EXCEPTION 'Finance batch existing evidence differs';END IF;
 INSERT INTO wms_pricing_private.finance_tiktok_order_fees_v1 SELECT * FROM jsonb_to_recordset(p_rows) r(account text,order_ref text,order_date date,source_payment_date date,paid numeric,seller numeric,source_sha256 text,fees jsonb) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 RETURN jsonb_build_object('validated',matched,'inserted',inserted,'already_present',n-inserted);
END $fn$;
REVOKE ALL ON FUNCTION wms_pricing_private.import_finance_tiktok_fees_v1(jsonb) FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION wms_pricing_private.marketplace_pricing_v1(
 lo date, hi date, p_account text, p_view text, p_search text, p_status text, p_sort text, p_offset integer, p_limit integer
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' SET "TimeZone" TO 'Asia/Jakarta' AS $fn$
DECLARE uid uuid:=auth.uid(); role0 text; result jsonb;
BEGIN
 SELECT role::text INTO role0 FROM public.profiles WHERE id=uid AND is_active;
 IF uid IS NULL OR role0 IS NULL OR role0 NOT IN ('owner','admin','operational_manager','sales_coordinator')
  OR NOT coalesce(public.wms_v675_financial_read(),false) OR coalesce(public.wms_sales_performance_access_v1()->>'supervisor','false')<>'true'
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses pricing marketplace ditolak'; END IF;
 IF lo IS NULL OR hi IS NULL OR lo>hi OR lo<date '2020-01-01' OR hi>=current_date OR hi-lo>365
  OR p_account IS NULL OR length(p_account)>120 OR p_view NOT IN ('product','transaction') OR p_view IS NULL
  OR p_search IS NULL OR length(p_search)>100 OR p_status IS NULL OR p_status NOT IN ('all','complete','pending')
  OR p_sort IS NULL OR p_sort NOT IN ('seller','margin','fee') OR p_offset IS NULL OR p_offset<0 OR p_offset>1000000
  OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
 THEN RAISE EXCEPTION 'Filter pricing tidak valid; pilih maksimal 366 hari lampau';END IF;

 WITH latest AS MATERIALIZED(
  SELECT DISTINCT ON(order_day) id,order_day FROM public.wms_marketplace_payout_batch_v1
  WHERE order_day BETWEEN lo AND hi ORDER BY order_day,source_generated_at DESC
 ), all_lines AS MATERIALIZED(
  SELECT b.order_day AS order_date,l.* FROM latest b JOIN public.wms_marketplace_payout_line_v1 l ON l.batch_id=b.id
 ), accounts AS (SELECT DISTINCT account FROM all_lines),
 lines AS MATERIALIZED(
  SELECT * FROM all_lines WHERE p_account='' OR account=p_account
 ), sku_unique AS MATERIALIZED(
  SELECT lower(btrim(sku)) AS sku,(array_agg(id ORDER BY id))[1] id
  FROM public.product_variants GROUP BY 1 HAVING count(*)=1
 ), sku_dates AS MATERIALIZED(
  SELECT DISTINCT order_date,lower(btrim(sku)) AS sku FROM lines
 ), cost AS MATERIALIZED(
  SELECT sd.order_date,sd.sku,CASE WHEN h.active_values=1 AND h.hpp>0 AND h.all_values=1 AND h.missing=0 THEN h.hpp END AS unit_hpp
  FROM sku_dates sd LEFT JOIN sku_unique v ON v.sku=sd.sku
  LEFT JOIN LATERAL (
   SELECT count(DISTINCT coalesce(h.hpp,CASE WHEN h.price_type='hpp' THEN h.amount END)) FILTER(WHERE h.effective_to IS NULL OR h.effective_to>sd.order_date) active_values,
    max(coalesce(h.hpp,CASE WHEN h.price_type='hpp' THEN h.amount END)) FILTER(WHERE h.effective_to IS NULL OR h.effective_to>sd.order_date) hpp,
    count(DISTINCT coalesce(h.hpp,CASE WHEN h.price_type='hpp' THEN h.amount END)) all_values,
    count(*) FILTER(WHERE coalesce(h.hpp,CASE WHEN h.price_type='hpp' THEN h.amount END) IS NULL OR coalesce(h.hpp,CASE WHEN h.price_type='hpp' THEN h.amount END)<=0) missing
   FROM public.product_variant_price_history h
   WHERE h.variant_id=v.id AND h.effective_from<=sd.order_date AND (h.effective_to IS NULL OR h.effective_to>=sd.order_date)
    AND (h.price_type IS NULL OR h.price_type='hpp')
  ) h ON true
 ), enriched AS MATERIALIZED(
  SELECT l.*,c.unit_hpp,
   (l.status='complete' AND l.units>0 AND l.seller>0 AND c.unit_hpp IS NOT NULL) AS verified
  FROM lines l LEFT JOIN cost c ON c.order_date=l.order_date AND c.sku=lower(btrim(l.sku))
 ), summary AS (
  SELECT count(*) source_rows,
   sum(seller) seller_total,sum(seller) FILTER(WHERE status='complete') settled_seller,
   sum(paid) FILTER(WHERE status='complete') paid,sum(seller-paid) FILTER(WHERE status='complete') deductions,
   sum(seller) FILTER(WHERE status='pending') pending,
   sum(units) FILTER(WHERE status='complete') settled_units,
   count(*) FILTER(WHERE status='complete') settled_rows,
   sum(units) FILTER(WHERE verified) matched_units,count(*) FILTER(WHERE verified) matched_rows,
   sum(seller) FILTER(WHERE verified) matched_seller,sum(paid) FILTER(WHERE verified) matched_paid,
   sum(unit_hpp*units) FILTER(WHERE verified) matched_hpp,sum(paid-unit_hpp*units) FILTER(WHERE verified) matched_profit,
   sum(admin) FILTER(WHERE status='complete') admin,sum(commission) FILTER(WHERE status='complete') commission,
   sum(shipping_promo) FILTER(WHERE status='complete') shipping,sum(tax) FILTER(WHERE status='complete') tax,
   sum(seller-paid-admin-commission-shipping_promo-tax) FILTER(WHERE status='complete') residual,
   sum(discount) discount_reported,sum(promo) promo_reported
  FROM enriched
 ), search_lines AS MATERIALIZED(
  SELECT * FROM enriched WHERE p_search='' OR strpos(lower(sku),lower(p_search))>0 OR strpos(lower(product),lower(p_search))>0 OR (p_view='transaction' AND strpos(lower(order_ref),lower(p_search))>0)
 ), product_group AS (
  SELECT account,lower(btrim(sku)) sku_key,min(sku) sku,max(product) product,
   sum(units) FILTER(WHERE status='complete') units_settled,
   sum(seller) FILTER(WHERE status='complete') seller,sum(paid) FILTER(WHERE status='complete') paid,
   sum(seller-paid) FILTER(WHERE status='complete') fee,
   CASE WHEN sum(seller) FILTER(WHERE status='complete')>0 THEN 100*sum(seller-paid) FILTER(WHERE status='complete')/NULLIF(sum(seller) FILTER(WHERE status='complete'),0) END fee_pct,
   sum(seller) FILTER(WHERE status='pending') pending,
   count(*) FILTER(WHERE status='complete') settled_rows,count(*) FILTER(WHERE verified) matched_rows,
   sum(units) FILTER(WHERE verified) matched_units,
   CASE WHEN count(*) FILTER(WHERE status='complete')=count(*) FILTER(WHERE verified) THEN sum(unit_hpp*units) FILTER(WHERE verified) END hpp,
   CASE WHEN count(*) FILTER(WHERE status='complete')=count(*) FILTER(WHERE verified) THEN sum(paid-unit_hpp*units) FILTER(WHERE verified) END profit,
   CASE WHEN count(*) FILTER(WHERE status='complete')=count(*) FILTER(WHERE verified) THEN 100*sum(paid-unit_hpp*units) FILTER(WHERE verified)/NULLIF(sum(seller) FILTER(WHERE verified),0) END margin,
   sum(discount) discount_reported,sum(promo) promo_reported,
   sum(admin) FILTER(WHERE status='complete') admin,
   sum(commission) FILTER(WHERE status='complete') commission,
   sum(shipping_promo) FILTER(WHERE status='complete') shipping,
   sum(tax) FILTER(WHERE status='complete') tax,
   sum(seller-paid-admin-commission-shipping_promo-tax) FILTER(WHERE status='complete') residual
  FROM search_lines WHERE p_view='product' GROUP BY account,lower(btrim(sku))
 ), transaction_rows AS (
  SELECT account,order_date,order_ref,sku,product,variant,status,units,seller,discount,promo,
   CASE WHEN status='complete' THEN paid END paid,
   CASE WHEN status='complete' THEN seller-paid END fee,
   CASE WHEN status='complete' AND seller>0 THEN 100*(seller-paid)/seller END fee_pct,
   CASE WHEN status='complete' THEN admin END admin,CASE WHEN status='complete' THEN commission END commission,
   CASE WHEN status='complete' THEN shipping_promo END shipping,CASE WHEN status='complete' THEN tax END tax,
   CASE WHEN status='complete' THEN seller-paid-admin-commission-shipping_promo-tax END residual,
   unit_hpp,CASE WHEN unit_hpp IS NOT NULL AND units>0 THEN unit_hpp*units END hpp,
   CASE WHEN verified THEN paid-unit_hpp*units END profit,
   CASE WHEN verified THEN 100*(paid-unit_hpp*units)/seller END margin,
   verified
  FROM search_lines WHERE p_view='transaction' AND (p_status='all' OR status=p_status)
 ), product_page AS (
  SELECT * FROM product_group ORDER BY
   CASE WHEN p_sort='margin' THEN margin END ASC NULLS LAST,
   CASE WHEN p_sort='fee' THEN fee_pct END DESC NULLS LAST,
   CASE WHEN p_sort='seller' THEN coalesce(seller,0)+coalesce(pending,0) END DESC NULLS LAST,
   account,sku_key LIMIT p_limit OFFSET p_offset
 ), order_recon AS (
  SELECT account,order_date,order_ref, sum(paid) AS paid, sum(seller) AS seller
  FROM all_lines WHERE p_view='transaction' AND account IN ('shopee - hi.prima','tiktok - hi.prima')
  GROUP BY account,order_date,order_ref
  HAVING bool_and(status='complete' AND paid IS NOT NULL)
 ), transaction_page AS (
  SELECT t.*, CASE WHEN n.order_ref IS NOT NULL AND abs(n.paid-g.paid)<=1 AND (n.seller IS NULL OR abs(n.seller-g.seller)<=0.0001) THEN
   jsonb_build_object('paid',n.paid,'release_date',n.release_date,'fees',n.fees,'source_kind',n.source_kind,'source_payment_date',n.source_payment_date) END native_order
  FROM transaction_rows t
  LEFT JOIN order_recon g USING(account,order_date,order_ref)
  LEFT JOIN wms_pricing_private.fee_evidence_v2 n USING(account,order_date,order_ref)
  ORDER BY
   CASE WHEN p_sort='margin' THEN t.margin END ASC NULLS LAST,
   CASE WHEN p_sort='fee' THEN t.fee_pct END DESC NULLS LAST,
   CASE WHEN p_sort='seller' THEN t.seller END DESC NULLS LAST,
   t.order_date DESC,t.account,t.order_ref,t.sku LIMIT p_limit OFFSET p_offset
 )
 SELECT jsonb_build_object('from',lo,'to',hi,'view',p_view,'account',p_account,'summary',(SELECT to_jsonb(s) FROM summary s),
   'accounts',(SELECT coalesce(jsonb_agg(account ORDER BY account),'[]') FROM accounts),
    'native_audit',(SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.account),'[]') FROM (
    SELECT DISTINCT ON(account) account,checked_at,release_from,release_to,order_year,orders_total,matched_orders,pending_orders,missing_orders,pending_value,missing_value
    FROM wms_pricing_private.native_recon_audit_v1 ORDER BY account,checked_at DESC
   ) a),
   'payout_days',(SELECT count(*) FROM latest),'total',CASE WHEN p_view='product' THEN (SELECT count(*) FROM product_group) ELSE (SELECT count(*) FROM transaction_rows) END,
   'rows',CASE WHEN p_view='product' THEN (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY
    CASE WHEN p_sort='margin' THEN p.margin END ASC NULLS LAST,CASE WHEN p_sort='fee' THEN p.fee_pct END DESC NULLS LAST,
    CASE WHEN p_sort='seller' THEN coalesce(p.seller,0)+coalesce(p.pending,0) END DESC NULLS LAST,p.account,p.sku_key),'[]') FROM product_page p)
   ELSE (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY CASE WHEN p_sort='margin' THEN t.margin END ASC NULLS LAST,CASE WHEN p_sort='fee' THEN t.fee_pct END DESC NULLS LAST,CASE WHEN p_sort='seller' THEN t.seller END DESC NULLS LAST,t.order_date DESC,t.account,t.order_ref,t.sku),'[]') FROM transaction_page t) END
 ) INTO result;
 RETURN result;
END $fn$;
-- Read-only program breakdown, one order at a time. No changes to payout or stock.
CREATE OR REPLACE FUNCTION wms_pricing_private.marketplace_native_fee_summary_v1(lo date,hi date,p_account text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' SET "TimeZone" TO 'Asia/Jakarta' AS $fn$
DECLARE uid uuid:=auth.uid(); role0 text; result jsonb;
BEGIN
 SELECT role::text INTO role0 FROM public.profiles WHERE id=uid AND is_active;
 IF uid IS NULL OR role0 IS NULL OR role0 NOT IN ('owner','admin','operational_manager','sales_coordinator')
  OR NOT coalesce(public.wms_v675_financial_read(),false) OR coalesce(public.wms_sales_performance_access_v1()->>'supervisor','false')<>'true'
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses biaya marketplace ditolak'; END IF;
 IF lo IS NULL OR hi IS NULL OR lo>hi OR lo<date '2020-01-01' OR hi>=current_date OR hi-lo>365
 OR p_account IS NULL OR length(p_account)>120 THEN RAISE EXCEPTION 'Filter tidak valid'; END IF;
 WITH latest AS MATERIALIZED (
  SELECT DISTINCT ON(order_day) id,order_day FROM public.wms_marketplace_payout_batch_v1
  WHERE order_day BETWEEN lo AND hi ORDER BY order_day,source_generated_at DESC
 ), order_recon AS MATERIALIZED (
  SELECT l.account,b.order_day AS order_date,l.order_ref, sum(l.paid) paid, sum(l.seller) seller
  FROM latest b JOIN public.wms_marketplace_payout_line_v1 l ON l.batch_id=b.id
  WHERE (p_account='' OR l.account=p_account) AND nullif(btrim(l.order_ref),'') IS NOT NULL
  GROUP BY 1,2,3 HAVING bool_and(l.status='complete' AND l.paid IS NOT NULL)
 ), matched AS MATERIALIZED (
  SELECT r.*,n.fees,n.source_kind FROM order_recon r
  JOIN wms_pricing_private.fee_evidence_v2 n USING(account,order_date,order_ref)
  WHERE abs(n.paid-r.paid)<=1 AND (n.seller IS NULL OR abs(n.seller-r.seller)<=0.0001)
 ), counts AS (
  SELECT r.account,count(*) total_orders,count(m.order_ref) matched_orders,
    sum(m.seller) matched_seller,sum(m.paid) matched_paid,max(m.source_kind) source_kind
  FROM order_recon r LEFT JOIN matched m USING(account,order_date,order_ref) GROUP BY 1
 ), program AS (
  SELECT m.account,k.key program_name,count(*) FILTER(WHERE k.value ~ '^-?[0-9]+(\.[0-9]+)?$' AND CASE WHEN k.value ~ '^-?[0-9]+(\.[0-9]+)?$' THEN k.value::numeric<>0 ELSE false END) charged_orders,
   sum(CASE WHEN k.value ~ '^-?[0-9]+(\.[0-9]+)?$' THEN -k.value::numeric END) net_deduction
  FROM matched m CROSS JOIN LATERAL jsonb_each_text(m.fees) k GROUP BY 1,2
 )
 SELECT jsonb_build_object('from',lo,'to',hi,'account',p_account,
 'counts',(SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.account),'[]') FROM counts c),
 'programs',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.account,abs(p.net_deduction) DESC,p.program_name),'[]') FROM program p WHERE p.charged_orders>0)) INTO result;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION wms_pricing_private.marketplace_native_fee_summary_v1(date,date,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION wms_pricing_private.marketplace_native_fee_summary_v1(date,date,text) TO authenticated;
CREATE OR REPLACE FUNCTION public.wms_marketplace_native_fee_summary_v1(lo date,hi date,p_account text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO '' AS $fn$
 SELECT wms_pricing_private.marketplace_native_fee_summary_v1(lo,hi,p_account)
$fn$;
REVOKE ALL ON FUNCTION public.wms_marketplace_native_fee_summary_v1(date,date,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_marketplace_native_fee_summary_v1(date,date,text) TO authenticated;
-- Additive, read-only marketplace Ads snapshot. No operational source is changed.
CREATE SCHEMA IF NOT EXISTS wms_ads_private;
REVOKE ALL ON SCHEMA wms_ads_private FROM PUBLIC,anon;
GRANT USAGE ON SCHEMA wms_ads_private TO authenticated;
CREATE TABLE IF NOT EXISTS wms_ads_private.product_ads_monthly_v1(
 month_start date PRIMARY KEY, through_date date NOT NULL,
 attributed_sales bigint NOT NULL CHECK(attributed_sales>=0),
 spend bigint NOT NULL CHECK(spend>=0),
 source_checked_at timestamptz NOT NULL,
 source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
 native_csv_state text NOT NULL CHECK(native_csv_state IN ('prepared','not_confirmed')),
 CHECK(month_start=pg_catalog.date_trunc('month',month_start::timestamp)::date),
 CHECK(through_date>=month_start AND through_date<(month_start+interval '1 month')::date)
);
ALTER TABLE wms_ads_private.product_ads_monthly_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE wms_ads_private.product_ads_monthly_v1 FROM PUBLIC,anon,authenticated;
-- Separate source cohorts; not joined or added to attributed revenue.
CREATE TABLE IF NOT EXISTS wms_ads_private.shopee_campaign_archive_v1(
 report_date date NOT NULL,row_no integer NOT NULL CHECK(row_no>0),name text NOT NULL,ad_type text NOT NULL,product_id text,
 impressions bigint NOT NULL CHECK(impressions>=0),clicks bigint NOT NULL CHECK(clicks>=0 AND clicks<=impressions),
 attributed_sales bigint NOT NULL CHECK(attributed_sales>=0),direct_sales bigint NOT NULL CHECK(direct_sales>=0 AND direct_sales<=attributed_sales),
 spend bigint NOT NULL CHECK(spend>=0),source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
 PRIMARY KEY(report_date,row_no)
);
ALTER TABLE wms_ads_private.shopee_campaign_archive_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_ads_private.shopee_campaign_archive_v1 FROM PUBLIC,anon,authenticated;
CREATE TABLE IF NOT EXISTS wms_ads_private.finance_expense_notes_v1(
 month_start date PRIMARY KEY CHECK(month_start=pg_catalog.date_trunc('month',month_start::timestamp)::date),
 shopee_note bigint CHECK(shopee_note>=0),tiktok_note bigint CHECK(tiktok_note>=0),cpas_note bigint CHECK(cpas_note>=0),
 source_modified_at timestamptz NOT NULL,source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$')
);
ALTER TABLE wms_ads_private.finance_expense_notes_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_ads_private.finance_expense_notes_v1 FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION wms_ads_private.product_ads_snapshot_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE uid uuid:=auth.uid(); role0 text;
BEGIN
 SELECT role::text INTO role0 FROM public.profiles WHERE id=uid AND is_active;
 IF uid IS NULL OR role0 IS NULL OR role0 NOT IN ('owner','admin','operational_manager','sales_coordinator')
  OR NOT coalesce(public.wms_v675_financial_read(),false)
  OR coalesce(public.wms_sales_performance_access_v1()->>'supervisor','false')<>'true'
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses analisis Ads ditolak'; END IF;
 RETURN (WITH ads AS MATERIALIZED (SELECT * FROM wms_ads_private.product_ads_monthly_v1),
 latest AS MATERIALIZED (SELECT DISTINCT ON(order_day) id,order_day FROM public.wms_marketplace_payout_batch_v1
 WHERE order_day BETWEEN (SELECT min(month_start) FROM ads) AND (SELECT max(through_date) FROM ads)
 ORDER BY order_day,source_generated_at DESC),
 seller_by_day AS (SELECT b.order_day,sum(l.seller) seller FROM latest b LEFT JOIN public.wms_marketplace_payout_line_v1 l ON l.batch_id=b.id AND l.account='shopee - hi.prima' GROUP BY b.order_day),
 monthly AS (SELECT a.*,count(s.order_day) covered_days,
   CASE WHEN count(s.order_day)=a.through_date-a.month_start+1 THEN sum(s.seller) END seller_omzet
 FROM ads a LEFT JOIN seller_by_day s ON s.order_day BETWEEN a.month_start AND a.through_date
 GROUP BY a.month_start,a.through_date,a.attributed_sales,a.spend,a.source_checked_at,a.source_sha256,a.native_csv_state)
 SELECT jsonb_build_object('source','Shopee Seller Centre · Iklan Produk','shop','hi.prima','timezone','Asia/Jakarta','status','dashboard_transcription_only','campaign_archive',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.report_date,x.row_no),'[]'::jsonb) FROM (SELECT report_date,row_no,name,ad_type,product_id,impressions,clicks,attributed_sales,direct_sales,spend FROM wms_ads_private.shopee_campaign_archive_v1) x),'finance_notes',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.month_start),'[]'::jsonb) FROM (SELECT month_start,shopee_note,tiktok_note,cpas_note,source_modified_at FROM wms_ads_private.finance_expense_notes_v1) x),'rows',
 coalesce(jsonb_agg(jsonb_build_object('from',month_start,'to',through_date,'attributed_sales',attributed_sales,'spend',spend,'checked_at',source_checked_at,'native_csv_state',native_csv_state,'seller_omzet',seller_omzet,'payout_covered_days',covered_days) ORDER BY month_start),'[]'::jsonb)) FROM monthly);

END $fn$;
REVOKE ALL ON FUNCTION wms_ads_private.product_ads_snapshot_v1() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION wms_ads_private.product_ads_snapshot_v1() TO authenticated;
CREATE OR REPLACE FUNCTION public.wms_product_ads_snapshot_v1()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO '' AS $fn$
 SELECT wms_ads_private.product_ads_snapshot_v1()
$fn$;
REVOKE ALL ON FUNCTION public.wms_product_ads_snapshot_v1() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_product_ads_snapshot_v1() TO authenticated;
