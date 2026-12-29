CREATE OR REPLACE FUNCTION public.wms_combined_sales_report_v3(lo date, hi date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'Asia/Jakarta'
AS $function$
DECLARE ac jsonb:=public.wms_sales_performance_access_v1(); role0 text; store_id uuid; t0 timestamptz;t1 timestamptz;
  seller_report jsonb; ans jsonb; q record; last_end date; final_day date; actual_count bigint; row_unique bigint; bad_count bigint;
  covered date[]:=ARRAY[]::date[]; batches uuid[]:=ARRAY[]::uuid[]; import_error text; regular_start date; event_start date;
BEGIN
 SELECT role::text INTO role0 FROM public.profiles WHERE id=auth.uid() AND is_active;
 IF coalesce(ac->>'supervisor','false')<>'true' OR role0 IS NULL OR role0 NOT IN ('owner','admin','operational_manager','sales_coordinator') THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses Omzet Gabungan ditolak';
 END IF;
 IF lo IS NULL OR hi IS NULL OR lo<date '2020-01-01' OR hi-lo NOT BETWEEN 0 AND 365 OR hi>=current_date THEN
  RAISE EXCEPTION 'Pilih periode lampau maksimal 366 hari';
 END IF;
 SELECT c.warehouse_id INTO STRICT store_id FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE c.warehouse_key='STORE';
 t0:=lo::timestamp AT TIME ZONE 'Asia/Jakarta';t1:=(hi+1)::timestamp AT TIME ZONE 'Asia/Jakarta';
 seller_report:=public.wms_marketplace_payout_report_v1(lo,hi);
 -- Same validated ProductSales source policy as the existing Performa Penjualan.
 BEGIN
  FOR q IN SELECT id,period_start,period_end,expected_rows,created_at FROM public.iseller_import_batches
    WHERE status='completed' AND period_start<=hi AND period_end>=lo ORDER BY period_start,id LOOP
   IF q.period_start IS NULL OR q.period_end IS NULL OR q.period_end<q.period_start OR q.expected_rows IS NULL OR q.expected_rows<1
    OR (last_end IS NOT NULL AND q.period_start<=last_end) THEN RAISE EXCEPTION 'Batch iSeller tumpang tindih atau metadata tidak sah'; END IF;
   last_end:=q.period_end;
   SELECT count(*),count(DISTINCT source_row_no),count(*) FILTER(WHERE sale_date IS NULL OR sale_date<q.period_start OR sale_date>q.period_end OR net_sales IS NULL OR units_sold IS NULL OR units_returned IS NULL)
    INTO actual_count,row_unique,bad_count FROM public.iseller_sales_daily WHERE import_id=q.id;
   IF actual_count<>q.expected_rows OR row_unique<>actual_count OR bad_count>0 THEN RAISE EXCEPTION 'Batch iSeller tidak lengkap'; END IF;
   final_day:=least(q.period_end,(q.created_at AT TIME ZONE 'Asia/Jakarta')::date-1,hi,current_date-1);
   IF final_day>=greatest(q.period_start,lo) THEN
    covered:=covered||ARRAY(SELECT d::date FROM generate_series(greatest(q.period_start,lo)::timestamp,final_day::timestamp,interval '1 day') d);
    batches:=array_append(batches,q.id);
   END IF;
  END LOOP;
 EXCEPTION WHEN OTHERS THEN
  import_error:='Impor produk perlu ditinjau di Impor & Audit; Website, WhatsApp, Bazar dan histori Store tidak ditampilkan.';
  covered:=ARRAY[]::date[];batches:=ARRAY[]::uuid[];
 END;
 -- First observed POS postings, not an assumed historical cutover or a guarantee of completeness.
 SELECT min((l.at_time AT TIME ZONE 'Asia/Jakarta')::date) INTO regular_start
 FROM public.pos_till_log l JOIN public.pos_till_shifts s ON s.id=l.shift_id AND s.wh_id=store_id WHERE l.wh_id=store_id AND l.action IN ('checkout','execute');
 SELECT min((l.stamp AT TIME ZONE 'Asia/Jakarta')::date) INTO event_start
 FROM public.ce_log l JOIN public.ce_shift s ON s.id=l.shift_id AND s.event=l.event JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=store_id
 WHERE l.action='checkout' OR EXISTS(SELECT FROM public.ce_void v WHERE v.approved=l.req);

 WITH latest AS MATERIALIZED(SELECT DISTINCT ON(order_day) id,order_day FROM public.wms_marketplace_payout_batch_v1 WHERE order_day BETWEEN lo AND hi ORDER BY order_day,source_generated_at DESC),
 marketplace AS MATERIALIZED(
  SELECT b.order_day dt,'marketplace'::text kind,sum(l.seller)::numeric amount FROM latest b JOIN public.wms_marketplace_payout_line_v1 l ON l.batch_id=b.id GROUP BY 1
 ), pos AS MATERIALIZED(
  -- Identical ledger values and posting dates to wms_finance_shift_source_v1.
  SELECT (l.at_time AT TIME ZONE 'Asia/Jakarta')::date dt,'regular'::text kind,l.net::numeric amount
   FROM public.pos_till_log l JOIN public.pos_till_shifts s ON s.id=l.shift_id AND s.wh_id=store_id
   WHERE l.wh_id=store_id AND l.at_time>=greatest(t0,timestamptz '2026-12-20 00:00:00+07') AND l.at_time<t1 AND l.action IN ('checkout','execute')
  UNION ALL
  SELECT (l.stamp AT TIME ZONE 'Asia/Jakarta')::date,'event',coalesce((SELECT sum(t.net) FROM public.ce_tender t WHERE t.req=l.req),0)
   FROM public.ce_log l JOIN public.ce_shift s ON s.id=l.shift_id AND s.event=l.event JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=store_id
   WHERE l.stamp>=greatest(t0,timestamptz '2026-12-20 00:00:00+07') AND l.stamp<t1 AND (l.action='checkout' OR EXISTS(SELECT FROM public.ce_void v WHERE v.approved=l.req))
 ), imported AS MATERIALIZED(
  SELECT d.sale_date dt,d.net_sales::numeric amount,
    (lower(btrim(coalesce(d.source_channel,'')))='pos' AND coalesce(btrim(d.source_account),'')=''
      AND regexp_replace(lower(btrim(coalesce(d.source_user,''))),'[[:space:]]+',' ','g')='kasir 1 store') is_store_cashier,
    (lower(btrim(coalesce(d.source_channel,'')))='pos' AND coalesce(btrim(d.source_account),'')=''
     AND (btrim(coalesce(d.product_title,''))~*'^BAZAR([[:space:]]|$)'
          OR regexp_replace(lower(btrim(coalesce(d.source_user,''))),'[[:space:]]+',' ','g')='yogi bazar'
          OR (d.sale_date BETWEEN date '2026-01-01' AND date '2026-12-31' AND regexp_replace(lower(btrim(coalesce(d.source_user,''))),'[[:space:]]+',' ','g')='zulfikar sales manager'))) is_bazar,
    (d.sale_date BETWEEN date '2026-01-01' AND date '2026-12-19'
      AND lower(btrim(coalesce(d.source_channel,'')))='pos' AND coalesce(btrim(d.source_account),'')=''
      AND regexp_replace(lower(btrim(coalesce(d.source_user,''))),'[[:space:]]+',' ','g')='kasir 1 store'
      AND NOT (btrim(coalesce(d.product_title,''))~*'^BAZAR([[:space:]]|$)')) is_store_history,
    public.wms_sales_channel_v1(d.source_channel,d.source_account,d.source_user,d.product_title) ch
  FROM public.iseller_sales_daily d WHERE d.import_id=ANY(batches) AND d.sale_date=ANY(covered)
 ), owned AS MATERIALIZED(
  SELECT dt,CASE WHEN is_bazar THEN 'bazar' WHEN is_store_history THEN 'store_history' WHEN ch->>'key'='iseller:whatsapp' THEN 'whatsapp' ELSE 'website' END kind,amount
  FROM imported WHERE is_bazar OR is_store_history OR ch->>'key'='iseller:whatsapp' OR ch->>'key'='iseller:website' OR ch->>'key' LIKE 'iseller:website:%'
 ), excluded AS(
  SELECT CASE WHEN is_store_cashier AND dt>=date '2026-12-20' THEN 'POS iSeller Store setelah cutoff' ELSE ch->>'review' END reason,count(*) AS rows,sum(amount) amount FROM imported WHERE NOT is_bazar AND NOT coalesce(is_store_history,false) AND ch ? 'review' GROUP BY 1
  UNION ALL
  SELECT 'POS Reguler WMS sebelum cutoff',count(*) AS rows,sum(l.net)::numeric amount FROM public.pos_till_log l JOIN public.pos_till_shifts s ON s.id=l.shift_id AND s.wh_id=store_id WHERE l.wh_id=store_id AND l.at_time>=t0 AND l.at_time<least(t1,timestamptz '2026-12-20 00:00:00+07') AND l.action IN ('checkout','execute') HAVING count(*)>0
  UNION ALL
  SELECT 'POS Event WMS sebelum cutoff',count(*) AS rows,sum(coalesce((SELECT sum(t.net) FROM public.ce_tender t WHERE t.req=l.req),0))::numeric amount FROM public.ce_log l JOIN public.ce_shift s ON s.id=l.shift_id AND s.event=l.event JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=store_id WHERE l.stamp>=t0 AND l.stamp<least(t1,timestamptz '2026-12-20 00:00:00+07') AND (l.action='checkout' OR EXISTS(SELECT FROM public.ce_void v WHERE v.approved=l.req)) HAVING count(*)>0
 ), mp_accounts AS(
  SELECT 'marketplace'::text kind,account label,seller amount,NULL::bigint receipts,units,mismatch
  FROM jsonb_to_recordset(coalesce(seller_report->'accounts','[]')) AS x(account text,seller numeric,units numeric,mismatch bigint)
 ), pos_summary AS(
  SELECT k.kind,k.label,CASE WHEN count(p.dt)>0 THEN sum(p.amount) WHEN k.first_day<=hi OR hi<date '2026-12-20' AND lo>=date '2026-01-01' THEN 0::numeric END amount,
   count(p.dt) receipts,NULL::numeric units,NULL::bigint mismatch
  FROM (VALUES('regular','POS Reguler WMS',regular_start),('event','POS Event WMS',event_start)) k(kind,label,first_day)
  LEFT JOIN pos p ON p.kind=k.kind GROUP BY k.kind,k.label,k.first_day
 ), owned_summary AS(
  SELECT k.kind,k.label,CASE WHEN count(o.dt)>0 THEN sum(o.amount) WHEN cardinality(covered)=hi-lo+1 AND (k.kind<>'store_history' OR (lo>=date '2026-01-01' AND hi<=date '2026-12-19')) THEN 0::numeric END amount,
   count(o.dt) receipts,NULL::numeric units,NULL::bigint mismatch
  FROM (VALUES('website','Website'),('whatsapp','WhatsApp'),('bazar','Bazar iSeller'),('store_history','Offline Store iSeller')) k(kind,label)
  LEFT JOIN owned o ON o.kind=k.kind GROUP BY k.kind,k.label
 ), channels AS(
  SELECT * FROM mp_accounts UNION ALL SELECT * FROM pos_summary UNION ALL SELECT * FROM owned_summary
 ), by_day AS(
  SELECT dt,kind,amount FROM marketplace UNION ALL SELECT * FROM pos UNION ALL SELECT * FROM owned
 ), calendar AS(SELECT d::date dt FROM generate_series(lo::timestamp,hi::timestamp,interval '1 day') d),
 chart AS(
  SELECT CASE WHEN hi-lo<=30 THEN to_char(c.dt,'YYYY-MM-DD') ELSE to_char(c.dt,'YYYY-MM') END period,
   sum(v.amount) FILTER(WHERE v.kind='marketplace') marketplace,
   sum(v.amount) FILTER(WHERE v.kind IN ('regular','event')) pos,
   sum(v.amount) FILTER(WHERE v.kind IN ('website','whatsapp')) direct,
   sum(v.amount) FILTER(WHERE v.kind='bazar') bazar,
   sum(v.amount) FILTER(WHERE v.kind='store_history') store_history,
   count(DISTINCT c.dt) days,
   count(DISTINCT c.dt) FILTER(WHERE EXISTS(SELECT FROM latest m WHERE m.order_day=c.dt)) payout_days,
   count(DISTINCT c.dt) FILTER(WHERE c.dt=ANY(covered)) product_days
  FROM calendar c LEFT JOIN by_day v ON v.dt=c.dt GROUP BY 1
 )
 SELECT jsonb_build_object('from',lo,'to',hi,'as_of',now(),'total',(SELECT sum(amount) FROM channels),
  'channels',(SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY amount DESC NULLS LAST,label),'[]') FROM channels c),
  'chart',(SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY period),'[]') FROM chart c),
  'marketplace',jsonb_build_object('seller',(SELECT sum(seller) FROM jsonb_to_recordset(seller_report->'accounts') x(seller numeric)),
   'settled_seller',(SELECT sum(complete_seller) FROM jsonb_to_recordset(seller_report->'accounts') x(complete_seller numeric)),
   'paid',(SELECT sum(paid) FROM jsonb_to_recordset(seller_report->'accounts') x(paid numeric)),
   'pending_seller',(SELECT sum(pending_seller) FROM jsonb_to_recordset(seller_report->'accounts') x(pending_seller numeric)),
   'pending_rows',seller_report->'pending_rows','gap_groups',seller_report->'gap_groups','covered',seller_report->'covered','legacy_covered',seller_report->'legacy_covered','last_source',seller_report->'last_source'),
  'product_covered',to_jsonb(covered),'product_error',import_error,'regular_start',regular_start,'event_start',event_start,
  'excluded',(SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY reason),'[]') FROM excluded e)
 ) INTO ans;
 RETURN ans;
END $function$;
