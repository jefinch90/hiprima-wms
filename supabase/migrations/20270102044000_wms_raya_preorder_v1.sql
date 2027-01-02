-- Separate Website order drilldown. Never posts sales, stock, reservations, PO or CRM messages.
BEGIN;
CREATE SCHEMA IF NOT EXISTS wms_raya_private;
REVOKE ALL ON SCHEMA wms_raya_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE wms_raya_private.snapshot (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 captured_at timestamptz NOT NULL UNIQUE,
 imported_at timestamptz NOT NULL DEFAULT now(),
 source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[0-9a-f]{64}$'),
 from_date date NOT NULL CHECK(from_date=date '2026-12-27'),
 through_date date NOT NULL CHECK(through_date>=from_date),
 source_row_count integer NOT NULL CHECK(source_row_count>=0),
 detail_count integer NOT NULL CHECK(detail_count>=0)
);
CREATE TABLE wms_raya_private.order_item (
 order_number text NOT NULL CHECK(length(order_number) BETWEEN 1 AND 100),
 sku text NOT NULL CHECK(sku ~ '^(TN67|R68)[A-Z0-9_-]+$'),
 model text NOT NULL CHECK(model IN ('TN67','R68') AND sku LIKE model||'%'),
 ordered_at timestamptz NOT NULL,
 buyer_name text CHECK(length(buyer_name)<=200),
 product text NOT NULL CHECK(length(product) BETWEEN 1 AND 200),
 variant text NOT NULL CHECK(length(variant) BETWEEN 1 AND 200),
 qty integer NOT NULL CHECK(qty BETWEEN 1 AND 1000000),
 subtotal_rp bigint NOT NULL CHECK(subtotal_rp BETWEEN 0 AND 1000000000000),
 payment text NOT NULL CHECK(payment IN ('paid','pending','refunded','cancelled')),
 fulfillment text NOT NULL CHECK(length(fulfillment) BETWEEN 1 AND 200),
 source_lines integer NOT NULL CHECK(source_lines>0),
 snapshot_id bigint NOT NULL REFERENCES wms_raya_private.snapshot(id),
 PRIMARY KEY(order_number,sku)
);
CREATE TABLE wms_raya_private.sync_issue (
 attempted_at timestamptz PRIMARY KEY,
 reason text NOT NULL CHECK(reason IN ('source_unavailable','coverage_incomplete','schema_invalid','access_required','other'))
);
ALTER TABLE wms_raya_private.sync_issue ENABLE ROW LEVEL SECURITY;
ALTER TABLE wms_raya_private.snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE wms_raya_private.order_item ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA wms_raya_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA wms_raya_private FROM PUBLIC, anon, authenticated, service_role;

-- Fixed source and cumulative coverage. Stale/partial files never erase previously observed orders.
-- Intended for an explicitly authorized privileged collector, never callable by browser roles.
CREATE FUNCTION wms_raya_private.record_snapshot(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $f$
DECLARE latest wms_raya_private.snapshot%ROWTYPE; sid bigint; cap timestamptz; d1 date; d2 date;
 sha text; n integer; items jsonb; raw_n integer; payload_n bigint; missing_n integer;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('wms_raya_preorder_v1',0));
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p->>'source' IS DISTINCT FROM 'iseller:web:main-outlet'
    OR octet_length(p::text)>10000000 OR jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'Invalid source or payload';
 END IF;
 cap:=(p->>'captured_at')::timestamptz; d1:=(p->>'from')::date; d2:=(p->>'through')::date;
 sha:=p->>'sha256'; raw_n:=(p->>'source_row_count')::integer; items:=p->'lines'; n:=jsonb_array_length(items);
 IF cap IS NULL OR d1 IS DISTINCT FROM date '2026-12-27' OR d2 IS DISTINCT FROM (cap AT TIME ZONE 'Asia/Jakarta')::date
 OR d2<d1 OR cap>clock_timestamp()+interval '5 minutes' OR sha IS NULL OR sha !~ '^[0-9a-f]{64}$'
 OR raw_n IS NULL OR raw_n<0 OR n>raw_n OR n>20000 THEN RAISE EXCEPTION 'Invalid capture/coverage'; END IF;
 SELECT * INTO latest FROM wms_raya_private.snapshot ORDER BY captured_at DESC LIMIT 1;
 IF latest.id IS NOT NULL THEN
  IF cap=latest.captured_at AND sha=latest.source_sha256 THEN
   RETURN jsonb_build_object('status','unchanged','snapshot_id',latest.id,'detail_count',latest.detail_count);
  END IF;
  IF cap<=latest.captured_at OR d2<latest.through_date THEN RAISE EXCEPTION 'Stale or conflicting snapshot'; END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(items) AS x(order_number text,sku text,model text,ordered_at timestamptz,buyer_name text,product text,variant text,qty integer,subtotal_rp bigint,payment text,fulfillment text,source_lines integer)
   WHERE order_number IS NULL OR length(order_number) NOT BETWEEN 1 AND 100 OR sku IS NULL OR sku !~ '^(TN67|R68)[A-Z0-9_-]+$'
   OR model IS NULL OR model NOT IN ('TN67','R68') OR sku NOT LIKE model||'%'
   OR ordered_at IS NULL OR (ordered_at AT TIME ZONE 'Asia/Jakarta')::date NOT BETWEEN d1 AND d2 OR ordered_at>cap
   OR length(buyer_name)>200 OR product IS NULL OR length(product) NOT BETWEEN 1 AND 200 OR variant IS NULL OR length(variant) NOT BETWEEN 1 AND 200
   OR qty IS NULL OR qty NOT BETWEEN 1 AND 1000000 OR subtotal_rp IS NULL OR subtotal_rp NOT BETWEEN 0 AND 1000000000000
   OR payment IS NULL OR payment NOT IN ('paid','pending','refunded','cancelled') OR fulfillment IS NULL OR length(fulfillment) NOT BETWEEN 1 AND 200
   OR source_lines IS NULL OR source_lines<1) THEN RAISE EXCEPTION 'Invalid order item'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(items) AS x(order_number text,sku text) GROUP BY order_number,sku HAVING count(*)>1)
 OR EXISTS(SELECT 1 FROM jsonb_to_recordset(items) AS x(order_number text,ordered_at timestamptz,buyer_name text,payment text)
   GROUP BY order_number HAVING count(DISTINCT ordered_at)>1 OR count(DISTINCT payment)>1 OR count(DISTINCT buyer_name)>1
    OR (count(buyer_name)>0 AND count(buyer_name)<>count(*))) THEN RAISE EXCEPTION 'Duplicate key or inconsistent header'; END IF;
 SELECT coalesce(sum(source_lines),0) INTO payload_n FROM jsonb_to_recordset(items) AS x(source_lines integer);
 IF payload_n>raw_n THEN RAISE EXCEPTION 'Invalid source row count'; END IF;
 SELECT count(*) INTO missing_n FROM wms_raya_private.order_item o
 WHERE NOT EXISTS(SELECT 1 FROM jsonb_to_recordset(items) x(order_number text,sku text) WHERE x.order_number=o.order_number AND x.sku=o.sku);
 IF missing_n>0 THEN RAISE EXCEPTION 'Coverage incomplete: prior order item absent'; END IF;
 IF EXISTS(SELECT 1 FROM wms_raya_private.order_item o JOIN jsonb_to_recordset(items) x(order_number text,sku text,ordered_at timestamptz)
  ON x.order_number=o.order_number AND x.sku=o.sku WHERE o.ordered_at<>x.ordered_at) THEN RAISE EXCEPTION 'Order identity changed'; END IF;
 INSERT INTO wms_raya_private.snapshot(captured_at,source_sha256,from_date,through_date,source_row_count,detail_count)
 VALUES(cap,sha,d1,d2,raw_n,n) RETURNING id INTO sid;
 INSERT INTO wms_raya_private.order_item(order_number,sku,model,ordered_at,buyer_name,product,variant,qty,subtotal_rp,payment,fulfillment,source_lines,snapshot_id)
 SELECT order_number,sku,model,ordered_at,buyer_name,product,variant,qty,subtotal_rp,payment,fulfillment,source_lines,sid
 FROM jsonb_to_recordset(items) AS x(order_number text,sku text,model text,ordered_at timestamptz,buyer_name text,product text,variant text,qty integer,subtotal_rp bigint,payment text,fulfillment text,source_lines integer)
 ON CONFLICT(order_number,sku) DO UPDATE SET buyer_name=excluded.buyer_name,product=excluded.product,variant=excluded.variant,
 qty=excluded.qty,subtotal_rp=excluded.subtotal_rp,payment=excluded.payment,fulfillment=excluded.fulfillment,source_lines=excluded.source_lines,snapshot_id=excluded.snapshot_id;
 RETURN jsonb_build_object('status','accepted','snapshot_id',sid,'detail_count',n);
END $f$;
REVOKE ALL ON FUNCTION wms_raya_private.record_snapshot(jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Record only a sanitized operational reason after an unsuccessful collector attempt.
CREATE FUNCTION wms_raya_private.record_sync_issue(p_at timestamptz,p_reason text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $f$
BEGIN
 IF p_at IS NULL OR p_at>clock_timestamp()+interval '5 minutes' OR p_reason IS NULL THEN RAISE EXCEPTION 'Invalid attempt'; END IF;
 INSERT INTO wms_raya_private.sync_issue(attempted_at,reason) VALUES(p_at,p_reason) ON CONFLICT(attempted_at) DO NOTHING;
END $f$;
REVOKE ALL ON FUNCTION wms_raya_private.record_sync_issue(timestamptz,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_raya_preorder_report_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
DECLARE who text; can_buyer boolean; s wms_raya_private.snapshot%ROWTYPE; h1 date; out jsonb; issue wms_raya_private.sync_issue%ROWTYPE;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=auth.uid() AND is_active;
 IF who IS NULL OR who NOT IN ('owner','admin','operational_manager','sales_coordinator') THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses Pre-Order Website ditolak';
 END IF;
 can_buyer:=who IN ('owner','admin');
 SELECT * INTO s FROM wms_raya_private.snapshot ORDER BY captured_at DESC LIMIT 1;
 SELECT * INTO issue FROM wms_raya_private.sync_issue WHERE s.id IS NULL OR attempted_at>s.captured_at ORDER BY attempted_at DESC LIMIT 1;
 IF s.id IS NULL THEN RETURN jsonb_build_object('state','unavailable','buyer_access',can_buyer,'sync_issue',CASE WHEN issue.attempted_at IS NOT NULL THEN to_jsonb(issue) ELSE NULL END); END IF;
 h1:=least(s.through_date,(s.captured_at AT TIME ZONE 'Asia/Jakarta')::date-1);
 WITH lines AS MATERIALIZED (SELECT * FROM wms_raya_private.order_item WHERE snapshot_id=s.id),
 paid AS MATERIALIZED (SELECT * FROM lines WHERE payment='paid'),
 by_sku AS (
  SELECT p.sku,p.model,max(p.product) product,max(p.variant) variant,sum(p.qty) qty,sum(p.subtotal_rp) amount,
   count(DISTINCT p.order_number) orders,
   CASE WHEN (SELECT count(*) FROM public.product_variants v WHERE v.is_active AND upper(v.sku)=p.sku)=1 THEN 'mapped' ELSE 'unmapped' END mapping
  FROM paid p GROUP BY p.sku,p.model
 ), by_model AS (
  SELECT model,sum(qty) qty,sum(subtotal_rp) amount,count(DISTINCT order_number) orders FROM paid GROUP BY model
 ), detail_daily AS (
  SELECT (ordered_at AT TIME ZONE 'Asia/Jakarta')::date d,sku,sum(qty) qty,sum(subtotal_rp) amount FROM paid
  WHERE (ordered_at AT TIME ZONE 'Asia/Jakarta')::date<=h1 GROUP BY 1,2
 ), sales_daily AS (
  SELECT sale_date d,upper(sku) sku,sum(units_sold-coalesce(units_returned,0)) qty,sum(net_sales) amount
  FROM public.v_iseller_sales_daily WHERE sale_date BETWEEN s.from_date AND h1
   AND source_channel='web' AND coalesce(source_account,'')='' AND sales_channel='Website'
   AND upper(sku) ~ '^(TN67|R68)[A-Z0-9_-]+$' GROUP BY 1,2
 ), compare AS (
  SELECT coalesce(d.d,w.d) sale_date,coalesce(d.sku,w.sku) sku,d.qty detail_qty,d.amount detail_amount,w.qty sales_qty,w.amount sales_amount,
   d.qty IS NOT DISTINCT FROM w.qty AND d.amount IS NOT DISTINCT FROM w.amount matched
  FROM detail_daily d FULL JOIN sales_daily w USING(d,sku)
 )
 SELECT jsonb_build_object(
 'state','available','buyer_access',can_buyer,'captured_at',s.captured_at,'from',s.from_date,'through',s.through_date,'compare_through',h1,
 'is_stale',s.captured_at<now()-interval '30 hours','sync_issue',CASE WHEN issue.attempted_at IS NOT NULL THEN to_jsonb(issue) ELSE NULL END,
 'paid_orders',(SELECT count(DISTINCT order_number) FROM paid),'paid_units',(SELECT coalesce(sum(qty),0) FROM paid),'paid_amount',(SELECT coalesce(sum(subtotal_rp),0) FROM paid),
 'pending_orders',(SELECT count(DISTINCT order_number) FROM lines WHERE payment='pending'),
 'excluded_orders',(SELECT count(DISTINCT order_number) FROM lines WHERE payment IN ('cancelled','refunded')),
 'excluded_units',(SELECT coalesce(sum(qty),0) FROM lines WHERE payment IN ('cancelled','refunded')),
 'unfulfilled_units',(SELECT coalesce(sum(qty),0) FROM paid WHERE fulfillment='none'),
 'skus',(SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY sku),'[]'::jsonb) FROM by_sku a),
 'products',(SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY model),'[]'::jsonb) FROM by_model a),
 'reconciliation',jsonb_build_object('groups',(SELECT count(*) FROM compare),'mismatches',(SELECT count(*) FROM compare WHERE NOT matched),
 'detail_units',(SELECT coalesce(sum(qty),0) FROM detail_daily),'detail_amount',(SELECT coalesce(sum(amount),0) FROM detail_daily),
 'sales_units',(SELECT coalesce(sum(qty),0) FROM sales_daily),'sales_amount',(SELECT coalesce(sum(amount),0) FROM sales_daily)),
 'orders',CASE WHEN can_buyer THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('order_number',order_number,'buyer_name',buyer_name,'ordered_at',ordered_at,'sku',sku,'model',model,'variant',variant,'qty',qty,'subtotal_rp',subtotal_rp,'payment',payment,'fulfillment',fulfillment) ORDER BY ordered_at DESC,order_number,sku),'[]'::jsonb) FROM lines) ELSE '[]'::jsonb END
 ) INTO out;
 RETURN out;
END $f$;
REVOKE ALL ON FUNCTION public.wms_raya_preorder_report_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_raya_preorder_report_v1() TO authenticated;
COMMIT;
