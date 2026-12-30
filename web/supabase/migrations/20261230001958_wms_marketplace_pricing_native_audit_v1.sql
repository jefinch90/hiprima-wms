-- Read-only pricing report; no source, stock, importer, or role changes.
CREATE SCHEMA IF NOT EXISTS wms_pricing_private;
REVOKE ALL ON SCHEMA wms_pricing_private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA wms_pricing_private TO authenticated;
-- Optional, separately approved native settlement evidence. No public grants.
CREATE TABLE IF NOT EXISTS wms_pricing_private.native_order_fees_v1 (
 account text NOT NULL, order_ref text NOT NULL, order_date date NOT NULL, release_date date NOT NULL,
 paid numeric NOT NULL, source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
 fees jsonb NOT NULL CHECK(jsonb_typeof(fees)='object'),
 PRIMARY KEY(account,order_ref),
 CHECK(account='shopee - hi.prima'), CHECK(release_date>=order_date)
);
ALTER TABLE wms_pricing_private.native_order_fees_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_pricing_private.native_order_fees_v1 FROM PUBLIC,anon,authenticated;
-- Immutable reconciliation snapshots, separate from company revenue.
CREATE TABLE IF NOT EXISTS wms_pricing_private.native_recon_audit_v1(
 account text NOT NULL, checked_at timestamptz NOT NULL,
 release_from date NOT NULL, release_to date NOT NULL, order_year integer NOT NULL,
 orders_total integer NOT NULL, matched_orders integer NOT NULL,
 pending_orders integer NOT NULL, missing_orders integer NOT NULL,
 pending_value numeric NOT NULL, missing_value numeric NOT NULL,
 manifest_sha256 text NOT NULL CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
 PRIMARY KEY(account, checked_at),
 CHECK(release_from<=release_to), CHECK(order_year BETWEEN 2020 AND 2100),
 CHECK(LEAST(orders_total,matched_orders,pending_orders,missing_orders)>=0),
 CHECK(orders_total=matched_orders+pending_orders+missing_orders)
);
ALTER TABLE wms_pricing_private.native_recon_audit_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_pricing_private.native_recon_audit_v1 FROM PUBLIC,anon,authenticated;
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
  SELECT account,order_date,order_ref, sum(paid) AS paid
  FROM all_lines WHERE p_view='transaction' AND account='shopee - hi.prima'
  GROUP BY account,order_date,order_ref
  HAVING bool_and(status='complete' AND paid IS NOT NULL)
 ), transaction_page AS (
  SELECT t.*, CASE WHEN n.order_ref IS NOT NULL AND abs(n.paid-g.paid)<=1 THEN
   jsonb_build_object('paid',n.paid,'release_date',n.release_date,'fees',n.fees) END native_order
  FROM transaction_rows t
  LEFT JOIN order_recon g USING(account,order_date,order_ref)
  LEFT JOIN wms_pricing_private.native_order_fees_v1 n USING(account,order_date,order_ref)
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
REVOKE ALL ON FUNCTION wms_pricing_private.marketplace_pricing_v1(date,date,text,text,text,text,text,integer,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION wms_pricing_private.marketplace_pricing_v1(date,date,text,text,text,text,text,integer,integer) TO authenticated;
CREATE OR REPLACE FUNCTION public.wms_marketplace_pricing_v1(lo date, hi date, p_account text, p_view text, p_search text, p_status text, p_sort text, p_offset integer, p_limit integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO '' AS $fn$
 SELECT wms_pricing_private.marketplace_pricing_v1(lo,hi,p_account,p_view,p_search,p_status,p_sort,p_offset,p_limit)
$fn$;
REVOKE ALL ON FUNCTION public.wms_marketplace_pricing_v1(date,date,text,text,text,text,text,integer,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_marketplace_pricing_v1(date,date,text,text,text,text,text,integer,integer) TO authenticated;
-- Candidate import function; deployment and data upload require explicit approval.
-- It is not exposed publicly and has no grants to ordinary authenticated users.
CREATE OR REPLACE FUNCTION wms_pricing_private.import_native_shopee_v1(p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO '' AS $fn$
DECLARE n integer; eligible integer; inserted integer; existing integer;
BEGIN
 IF jsonb_typeof(p_rows)<>'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Invalid native import batch';END IF;
 n:=jsonb_array_length(p_rows);
 WITH v AS MATERIALIZED(SELECT * FROM jsonb_to_recordset(p_rows) AS r(account text,order_ref text,order_date date,release_date date,paid numeric,source_sha256 text,fees jsonb)),
 latest AS MATERIALIZED(SELECT DISTINCT ON(b.order_day) b.id,b.order_day FROM public.wms_marketplace_payout_batch_v1 b WHERE b.order_day IN (SELECT order_date FROM v) ORDER BY b.order_day,b.source_generated_at DESC),
 reconciled AS (
   SELECT b.order_day,l.account,l.order_ref,sum(l.paid) paid
   FROM latest b JOIN public.wms_marketplace_payout_line_v1 l ON l.batch_id=b.id
   WHERE l.account='shopee - hi.prima' AND EXISTS(SELECT 1 FROM v WHERE v.order_date=b.order_day AND v.order_ref=l.order_ref AND v.account=l.account)
   GROUP BY b.order_day,l.account,l.order_ref HAVING bool_and(l.status='complete' AND l.paid IS NOT NULL)
 )
 SELECT count(*) INTO eligible FROM v JOIN reconciled r ON r.order_day=v.order_date AND r.account=v.account AND r.order_ref=v.order_ref
 WHERE abs(v.paid-r.paid)<=1 AND v.account='shopee - hi.prima' AND v.order_ref IS NOT NULL
 AND v.release_date>=v.order_date AND v.source_sha256 ~ '^[a-f0-9]{64}$' AND jsonb_typeof(v.fees)='object'
 AND NOT EXISTS(SELECT 1 FROM jsonb_each_text(v.fees) f WHERE f.key !~ '^(Biaya |Layanan Produk|PPh |Premi|FBS Fee|Return to Seller Fee)' OR f.value !~ '^-?[0-9]+(\.[0-9]+)?$')
 AND (SELECT count(*) FROM v v2 WHERE v2.account=v.account AND v2.order_ref=v.order_ref)=1;
 IF eligible<>n THEN RAISE EXCEPTION 'Native batch rejected: % of % matched',eligible,n; END IF;
 SELECT count(*) INTO existing FROM jsonb_to_recordset(p_rows) AS r(account text,order_ref text,order_date date,release_date date,paid numeric,source_sha256 text,fees jsonb)
 JOIN wms_pricing_private.native_order_fees_v1 x USING(account,order_ref)
 WHERE (x.order_date,x.release_date,x.paid,x.source_sha256,x.fees) IS DISTINCT FROM (r.order_date,r.release_date,r.paid,r.source_sha256,r.fees);
 IF existing<>0 THEN RAISE EXCEPTION 'Native evidence already exists with different values; review revision separately'; END IF;
 INSERT INTO wms_pricing_private.native_order_fees_v1(account,order_ref,order_date,release_date,paid,source_sha256,fees)
 SELECT * FROM jsonb_to_recordset(p_rows) AS r(account text,order_ref text,order_date date,release_date date,paid numeric,source_sha256 text,fees jsonb)
 ON CONFLICT(account,order_ref) DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 RETURN jsonb_build_object('validated',eligible,'inserted',inserted,'already_present',eligible-inserted);
END $fn$;
REVOKE ALL ON FUNCTION wms_pricing_private.import_native_shopee_v1(jsonb) FROM PUBLIC,anon,authenticated;
