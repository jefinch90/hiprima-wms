BEGIN;
SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='30s';
-- Reporting-only. Operational, stock, POS and historical iSeller tables are unchanged.
CREATE TABLE public.wms_marketplace_payout_batch_v1(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_day date NOT NULL, source_generated_at timestamptz NOT NULL,
 content_sha256 text NOT NULL CHECK(content_sha256~'^[0-9a-f]{64}$'), source_sha256 text NOT NULL CHECK(source_sha256~'^[0-9a-f]{64}$'),
 filename text NOT NULL CHECK(length(filename) BETWEEN 1 AND 200), rows_count int NOT NULL CHECK(rows_count BETWEEN 1 AND 2500), expected jsonb NOT NULL,
 actor uuid NOT NULL REFERENCES public.profiles(id), created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(order_day,source_generated_at), UNIQUE(order_day,source_sha256));
CREATE INDEX wms_marketplace_payout_batch_day_v1 ON public.wms_marketplace_payout_batch_v1(order_day,source_generated_at DESC);
CREATE TABLE public.wms_marketplace_payout_line_v1(
 batch_id uuid NOT NULL REFERENCES public.wms_marketplace_payout_batch_v1(id), account text NOT NULL, order_ref text NOT NULL, sku text NOT NULL, product text NOT NULL, variant text NOT NULL,
 payout_day date,status text NOT NULL CHECK(status IN ('pending','complete')),units integer NOT NULL CHECK(units>=0),seller numeric(28,12) NOT NULL,paid numeric(28,12) NOT NULL,
 admin numeric(28,12) NOT NULL,discount numeric(28,12) NOT NULL,promo numeric(28,12) NOT NULL,shipping_promo numeric(28,12) NOT NULL,tax numeric(28,12) NOT NULL,commission numeric(28,12) NOT NULL,
 PRIMARY KEY(batch_id,account,order_ref,sku), CHECK((status='pending' AND payout_day IS NULL AND paid=0) OR(status='complete' AND payout_day IS NOT NULL)));
CREATE TABLE public.wms_marketplace_payout_file_v1(source_sha256 text PRIMARY KEY CHECK(source_sha256~'^[0-9a-f]{64}$'),filename text NOT NULL,source_generated_at timestamptz NOT NULL,day_from date NOT NULL,day_to date NOT NULL,expected jsonb NOT NULL,results jsonb NOT NULL,actor uuid NOT NULL REFERENCES public.profiles(id),created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.wms_marketplace_payout_batch_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_marketplace_payout_line_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_marketplace_payout_file_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_marketplace_payout_batch_v1,public.wms_marketplace_payout_line_v1,public.wms_marketplace_payout_file_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_marketplace_payout_rows_v1(p jsonb) RETURNS TABLE(account text,order_ref text,sku text,product text,variant text,payout_day date,status text,units integer,seller numeric,paid numeric,admin numeric,discount numeric,promo numeric,shipping_promo numeric,tax numeric,commission numeric,order_day date)
LANGUAGE sql IMMUTABLE SET search_path='' AS $f$
 SELECT lower(btrim(j.account)),btrim(j.order_ref),btrim(j.sku),btrim(j.product),btrim(coalesce(j.variant,'')),j.payout_day,CASE WHEN j.status='completed' THEN 'complete' ELSE j.status END,j.units,j.seller,j.paid,j.admin,j.discount,j.promo,j.shipping_promo,j.tax,j.commission,j.order_day
 FROM jsonb_to_recordset(p) j(account text,order_ref text,sku text,product text,variant text,payout_day date,status text,units integer,seller numeric,paid numeric,admin numeric,discount numeric,promo numeric,shipping_promo numeric,tax numeric,commission numeric,order_day date)
$f$;
REVOKE ALL ON FUNCTION public.wms_marketplace_payout_rows_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_marketplace_payout_import_v1(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE actor_id uuid:=auth.uid();role0 text;day0 date;generated timestamptz;sha text;file0 text;incoming jsonb;expected0 jsonb;prev public.wms_marketplace_payout_batch_v1%ROWTYPE;same public.wms_marketplace_payout_batch_v1%ROWTYPE;t jsonb;token0 text;content0 text;batch uuid;n int;bad int;dups int;absent int;regress int;
BEGIN
 SELECT role::text INTO role0 FROM public.profiles WHERE id=actor_id AND is_active;
 IF role0 IS NULL OR role0 NOT IN ('owner','admin') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Impor settlement hanya Owner/Admin';END IF;
 IF op NOT IN ('preview','post') OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>1900000 THEN RAISE EXCEPTION 'Permintaan impor settlement tidak valid';END IF;
 day0:=(p->>'day')::date;generated:=(p->>'generated_at')::timestamptz;sha:=p->>'sha256';file0:=btrim(p->>'file');incoming:=p->'rows';expected0:=p->'expected';
 IF day0 IS NULL OR day0<date '2020-01-01' OR day0>=current_date OR generated IS NULL OR generated::date<=day0 OR generated>now()+interval '10 minutes' OR sha IS NULL OR sha!~'^[0-9a-f]{64}$' OR file0 IS NULL OR length(file0) NOT BETWEEN 1 AND 200 OR jsonb_typeof(incoming) IS DISTINCT FROM 'array' OR jsonb_array_length(incoming) NOT BETWEEN 1 AND 2500 OR jsonb_typeof(expected0) IS DISTINCT FROM 'object' OR p->'all_channels_statuses' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Pilih tanggal lampau, export semua akun/status dan konfirmasi total sumber';END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(incoming) j WHERE jsonb_typeof(j) IS DISTINCT FROM 'object' OR jsonb_typeof(j->'order_ref') IS DISTINCT FROM 'string' OR EXISTS(SELECT 1 FROM unnest(ARRAY['units','seller','paid','admin','discount','promo','shipping_promo','tax','commission']) k WHERE jsonb_typeof(j->k) IS DISTINCT FROM 'number' OR abs((j->>k)::numeric)>1000000000000 OR scale((j->>k)::numeric)>12) OR (j->>'units')!~'^\d+$') THEN RAISE EXCEPTION 'Tipe data/nomor pesanan atau nominal tidak valid';END IF;
 SELECT count(*),count(*) FILTER(WHERE r.account IS NULL OR length(r.account) NOT BETWEEN 1 AND 120 OR r.order_ref IS NULL OR r.order_ref!~'^[[:alnum:]_-]{3,100}$' OR r.sku IS NULL OR length(r.sku) NOT BETWEEN 1 AND 160 OR r.product IS NULL OR length(r.product) NOT BETWEEN 1 AND 500 OR length(r.variant)>300 OR r.order_day IS DISTINCT FROM day0 OR r.units IS NULL OR r.units NOT BETWEEN 0 AND 1000000 OR r.status IS NULL OR r.status NOT IN ('pending','complete') OR (r.status='pending' AND (r.paid<>0 OR r.payout_day IS NOT NULL)) OR (r.status='complete' AND (r.payout_day IS NULL OR r.payout_day<day0 OR r.payout_day>generated::date)) OR NOT(public.wms_sales_channel_v1('marketplace',r.account,'',r.product)?'key')),
 jsonb_build_object('rows',count(*),'units',sum(r.units),'seller',sum(r.seller),'paid',sum(r.paid) FILTER(WHERE r.status='complete'),'pending_seller',sum(r.seller) FILTER(WHERE r.status='pending'),'complete_rows',count(*) FILTER(WHERE r.status='complete'),'pending_rows',count(*) FILTER(WHERE r.status='pending')) INTO n,bad,t FROM public.wms_marketplace_payout_rows_v1(incoming) r;
 SELECT count(*) INTO dups FROM(SELECT account,order_ref,lower(sku) FROM public.wms_marketplace_payout_rows_v1(incoming) GROUP BY account,order_ref,lower(sku) HAVING count(*)>1) q;
 IF bad<>0 OR dups<>0 THEN RAISE EXCEPTION 'Ada % baris invalid dan % kunci duplikat. Tidak ada data ditulis.',bad,dups;END IF;
 IF (t->>'units')::numeric IS DISTINCT FROM (expected0->>'units')::numeric OR round((t->>'seller')::numeric) IS DISTINCT FROM (expected0->>'seller')::numeric OR round(coalesce((t->>'paid')::numeric,0)) IS DISTINCT FROM (expected0->>'paid')::numeric THEN RAISE EXCEPTION 'Total unit/omzet/setoran tidak cocok dengan footer iSeller';END IF;
 SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(r) ORDER BY r.account,r.order_ref,r.sku)::text,'UTF8')),'hex') INTO content0 FROM public.wms_marketplace_payout_rows_v1(incoming) r;
 IF op='post' THEN PERFORM pg_advisory_xact_lock(hashtextextended('wms_marketplace_payout:'||day0::text,0));END IF;
 SELECT * INTO same FROM public.wms_marketplace_payout_batch_v1 WHERE source_sha256=sha AND order_day=day0;
 SELECT * INTO prev FROM public.wms_marketplace_payout_batch_v1 WHERE order_day=day0 ORDER BY source_generated_at DESC LIMIT 1;
 IF same.id IS NOT NULL THEN RETURN jsonb_build_object('status','duplicate','batch',same.id,'summary',t);END IF;
 IF prev.id IS NOT NULL THEN
  IF generated<=prev.source_generated_at THEN RAISE EXCEPTION 'Snapshot lebih lama/sama; gunakan export terbaru';END IF;
  IF prev.content_sha256=content0 THEN RETURN jsonb_build_object('status','unchanged','batch',prev.id,'summary',t);END IF;
  SELECT count(*) INTO absent FROM public.wms_marketplace_payout_line_v1 a WHERE a.batch_id=prev.id AND NOT EXISTS(SELECT FROM public.wms_marketplace_payout_rows_v1(incoming) r WHERE(r.account,r.order_ref,r.sku)=(a.account,a.order_ref,a.sku));
  SELECT count(*) INTO regress FROM public.wms_marketplace_payout_line_v1 a JOIN public.wms_marketplace_payout_rows_v1(incoming) r ON(r.account,r.order_ref,r.sku)=(a.account,a.order_ref,a.sku) WHERE a.batch_id=prev.id AND a.status='complete' AND r.status='pending';
  IF absent>0 OR regress>0 THEN RAISE EXCEPTION 'Perlu review: % kunci lama hilang; % settlement mundur ke pending. Snapshot lama tetap utuh.',absent,regress;END IF;
 END IF;
 token0:=encode(sha256(convert_to(jsonb_build_object('day',day0,'generated',generated,'sha',sha,'file',file0,'expected',expected0,'rows',incoming,'previous',prev.id)::text,'UTF8')),'hex');
 IF op='preview' THEN RETURN jsonb_build_object('status','preview','token',token0,'previous',prev.id,'summary',t);END IF;
 IF token0 IS DISTINCT FROM p->>'token' THEN RAISE EXCEPTION 'Preview berubah. Pemeriksaan ulang diperlukan';END IF;
 INSERT INTO public.wms_marketplace_payout_batch_v1(order_day,source_generated_at,content_sha256,source_sha256,filename,rows_count,expected,actor) VALUES(day0,generated,content0,sha,file0,n,expected0,actor_id) RETURNING id INTO batch;
 INSERT INTO public.wms_marketplace_payout_line_v1(batch_id,account,order_ref,sku,product,variant,payout_day,status,units,seller,paid,admin,discount,promo,shipping_promo,tax,commission)
 SELECT batch,r.account,r.order_ref,r.sku,r.product,r.variant,r.payout_day,r.status,r.units,r.seller,r.paid,r.admin,r.discount,r.promo,r.shipping_promo,r.tax,r.commission FROM public.wms_marketplace_payout_rows_v1(incoming) r;
 RETURN jsonb_build_object('status','posted','batch',batch,'summary',t);
END $f$;
REVOKE ALL ON FUNCTION public.wms_marketplace_payout_import_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_marketplace_payout_file_import_v1(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE role0 text;actor0 uuid:=auth.uid();from0 date;to0 date;sha text;generated timestamptz;name0 text;incoming jsonb;expected0 jsonb;summary0 jsonb;rec record;one jsonb;plan jsonb;plans jsonb:='[]';receipts jsonb:='[]';token0 text;old public.wms_marketplace_payout_file_v1%ROWTYPE;
BEGIN
 SELECT role::text INTO role0 FROM public.profiles WHERE id=actor0 AND is_active;
 IF role0 IS NULL OR role0 NOT IN ('owner','admin') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Impor settlement hanya Owner/Admin';END IF;
 IF op NOT IN ('preview','post') OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>1900000 OR p->'all_channels_statuses' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Pilih semua akun/status dan payload valid';END IF;
 incoming:=p->'rows';expected0:=p->'expected';sha:=p->>'sha256';generated:=(p->>'generated_at')::timestamptz;name0:=p->>'file';
 IF jsonb_typeof(incoming) IS DISTINCT FROM 'array' OR jsonb_array_length(incoming) NOT BETWEEN 1 AND 2500 OR sha IS NULL OR sha!~'^[0-9a-f]{64}$' OR jsonb_typeof(expected0) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'File harus berisi 1–2.500 baris dan SHA-256 valid';END IF;
 SELECT min(r.order_day),max(r.order_day),jsonb_build_object('rows',count(*),'days',count(DISTINCT r.order_day),'units',sum(r.units),'seller',sum(r.seller),'paid',sum(r.paid) FILTER(WHERE r.status='complete'),'pending_rows',count(*) FILTER(WHERE r.status='pending'),'complete_rows',count(*) FILTER(WHERE r.status='complete')) INTO from0,to0,summary0 FROM public.wms_marketplace_payout_rows_v1(incoming) r;
 IF from0 IS NULL OR to0-from0 NOT BETWEEN 0 AND 30 OR from0 IS DISTINCT FROM(p->>'from')::date OR to0 IS DISTINCT FROM(p->>'to')::date OR to0>=current_date OR (summary0->>'units')::numeric IS DISTINCT FROM(expected0->>'units')::numeric OR round((summary0->>'seller')::numeric) IS DISTINCT FROM(expected0->>'seller')::numeric OR round(coalesce((summary0->>'paid')::numeric,0)) IS DISTINCT FROM(expected0->>'paid')::numeric THEN RAISE EXCEPTION 'Rentang maksimal 31 hari atau total footer sumber tidak cocok';END IF;
 IF op='post' THEN PERFORM pg_advisory_xact_lock(hashtextextended('wms_marketplace_file:'||sha,0));FOR rec IN SELECT DISTINCT r.order_day d FROM public.wms_marketplace_payout_rows_v1(incoming) r ORDER BY d LOOP PERFORM pg_advisory_xact_lock(hashtextextended('wms_marketplace_payout:'||rec.d::text,0));END LOOP;END IF;
 SELECT * INTO old FROM public.wms_marketplace_payout_file_v1 WHERE source_sha256=sha;IF old.source_sha256 IS NOT NULL THEN RETURN jsonb_build_object('status','duplicate','summary',summary0);END IF;
 FOR rec IN SELECT (j->>'order_day')::date d,jsonb_agg(j ORDER BY ord) rows0 FROM jsonb_array_elements(incoming) WITH ORDINALITY e(j,ord) GROUP BY 1 ORDER BY 1 LOOP
  IF rec.d IS NULL THEN RAISE EXCEPTION 'Tanggal pemesanan kosong';END IF;
  SELECT jsonb_build_object('units',sum(r.units),'seller',round(sum(r.seller)),'paid',round(coalesce(sum(r.paid) FILTER(WHERE r.status='complete'),0))) INTO one FROM public.wms_marketplace_payout_rows_v1(rec.rows0) r;
  one:=jsonb_build_object('day',rec.d,'generated_at',generated,'sha256',sha,'file',name0,'rows',rec.rows0,'expected',one,'all_channels_statuses',true);plan:=public.wms_marketplace_payout_import_v1('preview',one);plans:=plans||jsonb_build_array(jsonb_build_object('day',rec.d,'plan',plan,'payload',one));
 END LOOP;
 token0:=encode(sha256(convert_to(jsonb_build_object('plans',plans,'expected',expected0,'sha',sha)::text,'UTF8')),'hex');
 IF op='preview' THEN RETURN jsonb_build_object('status','preview','token',token0,'summary',summary0,'from',from0,'to',to0,'changed_days',(SELECT count(*) FROM jsonb_array_elements(plans) j WHERE j->'plan'->>'status'='preview'));END IF;
 IF p->>'token' IS DISTINCT FROM token0 THEN RAISE EXCEPTION 'Preview berubah; periksa ulang file';END IF;
 FOR rec IN SELECT j FROM jsonb_array_elements(plans) j LOOP plan:=rec.j->'plan';IF plan->>'status'='preview' THEN plan:=public.wms_marketplace_payout_import_v1('post',rec.j->'payload'||jsonb_build_object('token',plan->>'token'));END IF;receipts:=receipts||jsonb_build_array(jsonb_build_object('day',rec.j->>'day','batch',plan->>'batch','status',plan->>'status'));END LOOP;
 INSERT INTO public.wms_marketplace_payout_file_v1 VALUES(sha,name0,generated,from0,to0,expected0,receipts,actor0,now());RETURN jsonb_build_object('status','posted','summary',summary0,'receipts',receipts);
END $f$;
REVOKE ALL ON FUNCTION public.wms_marketplace_payout_file_import_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_marketplace_payout_file_import_v1(text,jsonb) TO authenticated;
CREATE FUNCTION public.wms_marketplace_payout_report_v1(lo date,hi date) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE ac jsonb:=public.wms_sales_performance_access_v1();role0 text;result jsonb;
BEGIN
 SELECT role::text INTO role0 FROM public.profiles WHERE id=auth.uid() AND is_active;
 IF coalesce(ac->>'supervisor','false')<>'true' OR role0 IS NULL OR role0 NOT IN ('owner','admin','operational_manager','sales_coordinator') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses laporan seller ditolak';END IF;
 IF lo IS NULL OR hi IS NULL OR lo<date '2020-01-01' OR hi-lo NOT BETWEEN 0 AND 365 OR hi>=current_date THEN RAISE EXCEPTION 'Pilih periode lampau maksimal 366 hari';END IF;
 WITH days AS(SELECT d::date AS day FROM generate_series(lo::timestamp,hi::timestamp,interval '1 day') d),
 latest AS MATERIALIZED(SELECT DISTINCT ON(order_day) * FROM public.wms_marketplace_payout_batch_v1 WHERE order_day BETWEEN lo AND hi ORDER BY order_day,source_generated_at DESC),
 payout AS MATERIALIZED(SELECT b.order_day AS day,b.source_generated_at,r.* FROM latest b JOIN public.wms_marketplace_payout_line_v1 r ON r.batch_id=b.id),
 legacy_meta AS MATERIALIZED(SELECT b.id,b.period_start,b.period_end FROM public.iseller_import_batches b WHERE b.status='completed' AND b.period_start<=hi AND b.period_end>=lo AND b.expected_rows>0 AND(SELECT count(*)=b.expected_rows AND count(DISTINCT source_row_no)=b.expected_rows FROM public.iseller_sales_daily s WHERE s.import_id=b.id)),
 legacy_days AS(SELECT d.day FROM days d JOIN legacy_meta b ON d.day BETWEEN b.period_start AND b.period_end GROUP BY d.day HAVING count(*)=1),
 legacy AS MATERIALIZED(SELECT d.sale_date AS day,lower(btrim(d.source_account)) account,lower(btrim(d.sku)) sku,sum(d.units_sold-d.units_returned)::bigint units,sum(d.net_sales)::numeric customer_net FROM public.iseller_sales_daily d JOIN legacy_meta b ON b.id=d.import_id JOIN legacy_days v ON v.day=d.sale_date WHERE d.source_channel='marketplace' GROUP BY 1,2,3),
 pgroups AS(SELECT day,account,lower(sku) sku,sum(units)::bigint units FROM payout GROUP BY 1,2,3),
 coverage AS(SELECT coalesce(p.day,l.day) AS day,coalesce(p.account,l.account) account,coalesce(p.sku,l.sku) sku,p.units payout_units,l.units old_units FROM pgroups p FULL JOIN legacy l USING(day,account,sku)),
 summary AS(SELECT account,sum(units) units,sum(seller) seller,sum(seller) FILTER(WHERE status='complete') complete_seller,sum(seller) FILTER(WHERE status='pending') pending_seller,sum(paid) FILTER(WHERE status='complete') paid,count(*) FILTER(WHERE status='pending') pending_rows,count(*) FILTER(WHERE status='complete') complete_rows,sum(admin) FILTER(WHERE status='complete') admin_reported,sum(commission) FILTER(WHERE status='complete') commission_reported,sum(tax) FILTER(WHERE status='complete') tax_reported,sum(shipping_promo) FILTER(WHERE status='complete') shipping_promo_reported FROM payout GROUP BY account),
 old_account AS(SELECT account,sum(units) legacy_units,sum(customer_net) customer_net FROM legacy GROUP BY account),cov_account AS(SELECT account,count(*) FILTER(WHERE payout_units IS DISTINCT FROM old_units) mismatch FROM coverage GROUP BY account),
 accounts AS(SELECT coalesce(s.account,o.account) account,s.units,s.seller,s.complete_seller,s.pending_seller,s.paid,s.pending_rows,s.complete_rows,s.admin_reported,s.commission_reported,s.tax_reported,s.shipping_promo_reported,o.legacy_units,o.customer_net,c.mismatch FROM summary s FULL JOIN old_account o USING(account) LEFT JOIN cov_account c ON c.account=coalesce(s.account,o.account)),
 pm AS(SELECT to_char(day,'YYYY-MM') AS month,account,sum(seller) seller,sum(paid) FILTER(WHERE status='complete') paid,sum(seller) FILTER(WHERE status='pending') pending_seller,sum(units) units,sum(seller) FILTER(WHERE status='complete') complete_seller,sum(admin) FILTER(WHERE status='complete') admin_reported,sum(commission) FILTER(WHERE status='complete') commission_reported,sum(tax) FILTER(WHERE status='complete') tax_reported,sum(shipping_promo) FILTER(WHERE status='complete') shipping_promo_reported FROM payout GROUP BY 1,2),
 lm AS(SELECT to_char(day,'YYYY-MM') AS month,account,sum(units) legacy_units,sum(customer_net) customer_net FROM legacy GROUP BY 1,2),
 monthly AS(SELECT coalesce(p.month,l.month) AS month,coalesce(p.account,l.account) account,p.seller,p.paid,p.pending_seller,p.units,p.complete_seller,p.admin_reported,p.commission_reported,p.tax_reported,p.shipping_promo_reported,l.legacy_units,l.customer_net FROM pm p FULL JOIN lm l USING(month,account))
 SELECT jsonb_build_object('from',lo,'to',hi,'as_of',now(),'can_import',role0 IN ('owner','admin'),'covered',(SELECT coalesce(jsonb_agg(order_day ORDER BY order_day),'[]') FROM latest),'legacy_covered',(SELECT coalesce(jsonb_agg(day ORDER BY day),'[]') FROM legacy_days),'last_source',(SELECT max(source_generated_at) FROM latest),'accounts',(SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.account),'[]') FROM accounts a),'gap_groups',(SELECT count(*) FROM coverage WHERE payout_units IS DISTINCT FROM old_units),'gaps',(SELECT coalesce(jsonb_agg(to_jsonb(g)),'[]') FROM (SELECT * FROM coverage WHERE payout_units IS DISTINCT FROM old_units ORDER BY day,account,sku LIMIT 100) g),'monthly',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.month,m.account),'[]') FROM monthly m),'products',(SELECT coalesce(jsonb_agg(to_jsonb(g)),'[]') FROM (SELECT account,sku,max(product) product,sum(units) units,sum(seller) seller,sum(paid) FILTER(WHERE status='complete') paid,sum(seller) FILTER(WHERE status='pending') pending_seller FROM payout GROUP BY account,sku ORDER BY sum(seller) DESC,account,sku LIMIT 200) g),'source_rows',(SELECT count(*) FROM payout),'pending_rows',(SELECT count(*) FROM payout WHERE status='pending')) INTO result;RETURN result;
END $f$;
REVOKE ALL ON FUNCTION public.wms_marketplace_payout_report_v1(date,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_marketplace_payout_report_v1(date,date) TO authenticated;
COMMIT;
