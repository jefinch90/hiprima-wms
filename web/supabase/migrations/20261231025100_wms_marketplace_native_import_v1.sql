-- Import Marketplace, additive migration. Private ledger; no writes to established sales/stock tables.
CREATE SCHEMA IF NOT EXISTS wms_native_import_private;
REVOKE ALL ON SCHEMA wms_native_import_private FROM PUBLIC,anon,authenticated;
CREATE TABLE IF NOT EXISTS wms_native_import_private.batch (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor uuid NOT NULL, account text NOT NULL, report text NOT NULL CHECK(report IN ('ads','settlement')),
 period_type text NOT NULL CHECK(period_type IN ('daily','weekly','monthly','custom','release')),
 period_from date NOT NULL,period_to date NOT NULL CHECK(period_to>=period_from AND period_to-period_from<91),
 generated_at timestamptz NOT NULL, source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'), source_file text NOT NULL CHECK(length(source_file) BETWEEN 1 AND 240), archive_path text NOT NULL,
 source_count integer NOT NULL CHECK(source_count BETWEEN 1 AND 25000), accepted integer NOT NULL DEFAULT 0,
 duplicate_count integer NOT NULL DEFAULT 0, exception_count integer NOT NULL DEFAULT 0,
 status text NOT NULL CHECK(status IN ('complete','partial','rejected','superseded','unchanged')),
 imported_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(account,report,source_sha256)
);
CREATE TABLE IF NOT EXISTS wms_native_import_private.row_item(
 batch_id uuid NOT NULL REFERENCES wms_native_import_private.batch(id), row_no int NOT NULL CHECK(row_no>0),
 row_key text NOT NULL CHECK(length(row_key)<1000), payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
 PRIMARY KEY(batch_id,row_key)
);
CREATE TABLE IF NOT EXISTS wms_native_import_private.issue(
 batch_id uuid NOT NULL REFERENCES wms_native_import_private.batch(id), line_no int NOT NULL CHECK(line_no>0),
 reason text NOT NULL CHECK(length(reason)<=500), PRIMARY KEY(batch_id,line_no)
);
ALTER TABLE wms_native_import_private.batch ENABLE ROW LEVEL SECURITY;
ALTER TABLE wms_native_import_private.row_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE wms_native_import_private.issue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA wms_native_import_private FROM PUBLIC,anon,authenticated;
CREATE INDEX IF NOT EXISTS native_import_batch_period_idx ON wms_native_import_private.batch(account,report,period_type,period_from,period_to,generated_at DESC);
CREATE OR REPLACE FUNCTION public.wms_native_import_access_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE r text;
BEGIN
 SELECT role::text INTO r FROM public.profiles WHERE id=auth.uid() AND is_active;
 RETURN jsonb_build_object('allowed',coalesce(r IN ('owner','admin','finance'),false),'role',r);
END $$;
REVOKE ALL ON FUNCTION public.wms_native_import_access_v1() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_native_import_access_v1() TO authenticated;
-- Service-role only. Actor is independently verified by Edge Auth and DB role gate.
CREATE OR REPLACE FUNCTION public.wms_native_import_post_v1(p_actor uuid,p_sha text,p_name text,p_archive text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE rid uuid; r text; acct text:=p->>'account'; report0 text:=p->>'report'; kind0 text:=p->>'periodType'; lo date:=(p->>'from')::date; hi date:=(p->>'to')::date; generated timestamptz:=(p->>'generated')::timestamptz;
 n int:=(p->>'actual')::int; d int:=(p->>'exactDup')::int; k int; e int; state text; prev uuid; prev_at timestamptz; out0 jsonb;
BEGIN
 SELECT role::text INTO r FROM public.profiles WHERE id=p_actor AND is_active;
 IF r IS NULL OR r NOT IN ('owner','admin','finance') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses impor ditolak';END IF;
 IF acct IS DISTINCT FROM 'shopee - hi.prima' OR report0 IS DISTINCT FROM 'ads' OR kind0 NOT IN ('daily','weekly','monthly','custom') OR lo>hi OR (hi-lo)>30 OR hi>=((now() AT TIME ZONE 'Asia/Jakarta')::date) OR (generated AT TIME ZONE 'Asia/Jakarta')::date<=hi OR generated>now()+interval '5 minutes' OR p_sha !~ '^[a-f0-9]{64}$' OR p_archive IS DISTINCT FROM ('shopee/418930528/ads/'||p_sha||'.csv') OR length(p_name)>240 OR jsonb_typeof(p->'rows')<>'array' OR jsonb_typeof(p->'errors')<>'array' THEN RAISE EXCEPTION 'Metadata impor tidak valid';END IF;
 IF (kind0='daily' AND lo<>hi) OR (kind0='weekly' AND hi<>lo+6) OR (kind0='monthly' AND (lo<>date_trunc('month',lo::timestamp)::date OR hi>=lo+interval '1 month')) THEN RAISE EXCEPTION 'Jenis periode salah'; END IF;
 k:=jsonb_array_length(p->'rows');e:=jsonb_array_length(p->'errors');
 IF n NOT BETWEEN 1 AND 25000 OR d<0 OR n<>d+k+e THEN RAISE EXCEPTION 'Jumlah baris tidak balance';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'rows') AS x(n int,name text,kind text,product_id text,status text,spend numeric,gmv numeric,direct_gmv numeric,impressions bigint,clicks bigint,conv bigint,direct_conv bigint,units bigint,direct_units bigint)
 WHERE x.n IS NULL OR x.n<1 OR x.name IS NULL OR length(x.name) NOT BETWEEN 1 AND 500 OR x.kind IS NULL OR x.kind NOT IN ('individual','group','auto_total') OR (x.kind='individual' AND (x.product_id IS NULL OR x.product_id!~'^[0-9]{4,30}$')) OR x.spend IS NULL OR x.spend<0 OR x.spend>1e12 OR x.gmv IS NULL OR x.gmv<0 OR x.gmv>1e12 OR x.direct_gmv IS NULL OR x.direct_gmv<0 OR x.direct_gmv>x.gmv OR x.impressions IS NULL OR x.clicks IS NULL OR x.impressions<0 OR x.clicks<0 OR x.clicks>x.impressions OR x.conv IS NULL OR x.direct_conv IS NULL OR x.conv<0 OR x.direct_conv<0 OR x.direct_conv>x.conv OR x.units IS NULL OR x.direct_units IS NULL OR x.units<0 OR x.direct_units<0 OR x.direct_units>x.units) THEN RAISE EXCEPTION 'Baris yang diterima server tidak valid'; END IF;
 IF (SELECT count(*) FROM jsonb_array_elements(p->'rows') v WHERE v->>'kind'='auto_total')>1 THEN RAISE EXCEPTION 'Agregat iklan otomatis berulang';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'errors') AS x(line integer,reason text) WHERE line IS NULL OR line<1 OR reason IS NULL OR length(reason)>500) THEN RAISE EXCEPTION 'Exception tidak valid';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(acct||':'||report0||':'||kind0||':'||lo||':'||hi,0));
 SELECT id INTO rid FROM wms_native_import_private.batch WHERE account=acct AND report=report0 AND source_sha256=p_sha;
 IF rid IS NOT NULL THEN RETURN jsonb_build_object('status','duplicate','batch_id',rid,'accepted',0,'duplicates',n,'exceptions',0);END IF;
 -- Only complete snapshots replace the complete view; partial rows stay available separately.
 SELECT id, generated_at INTO prev,prev_at FROM wms_native_import_private.batch WHERE account=acct AND report=report0 AND period_type=kind0 AND period_from=lo AND period_to=hi AND status='complete' ORDER BY generated_at DESC LIMIT 1;
 state:=CASE WHEN k=0 THEN 'rejected' WHEN e>0 THEN 'partial' WHEN prev IS NOT NULL AND prev_at>=generated THEN 'superseded' ELSE 'complete' END;
 IF state='complete' AND prev IS NOT NULL AND NOT EXISTS(
  (SELECT (payload-'n') FROM wms_native_import_private.row_item WHERE batch_id=prev EXCEPT SELECT value-'n' FROM jsonb_array_elements(p->'rows'))
  UNION ALL (SELECT value-'n' FROM jsonb_array_elements(p->'rows') EXCEPT SELECT payload-'n' FROM wms_native_import_private.row_item WHERE batch_id=prev)
 ) THEN state:='unchanged'; END IF;
 INSERT INTO wms_native_import_private.batch(actor,account,report,period_type,period_from,period_to,generated_at,source_sha256,source_file,archive_path,source_count,accepted,duplicate_count,exception_count,status)
 VALUES(p_actor,acct,report0,kind0,lo,hi,generated,p_sha,p_name,p_archive,n,k,d,e,state) RETURNING id INTO rid;
 INSERT INTO wms_native_import_private.row_item(batch_id,row_no,row_key,payload)
 SELECT rid,(v->>'n')::int,jsonb_build_array(v->>'kind',v->>'product_id',v->>'name')::text,v FROM jsonb_array_elements(p->'rows') v;
 INSERT INTO wms_native_import_private.issue(batch_id,line_no,reason)
 SELECT rid,line,reason FROM jsonb_to_recordset(p->'errors') x(line integer,reason text);
 RETURN jsonb_build_object('status',state,'batch_id',rid,'accepted',CASE WHEN state IN ('superseded','unchanged') THEN 0 ELSE k END,'duplicates',d,'exceptions',e,'from',lo,'to',hi,
 'summary',(SELECT jsonb_build_object('spend',sum((payload->>'spend')::numeric),'gmv',sum((payload->>'gmv')::numeric),'direct',sum((payload->>'direct_gmv')::numeric)) FROM wms_native_import_private.row_item WHERE batch_id=rid));
END $$;
REVOKE ALL ON FUNCTION public.wms_native_import_post_v1(uuid,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_native_import_post_v1(uuid,text,text,text,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.wms_native_import_history_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF coalesce(public.wms_native_import_access_v1()->>'allowed','false')<>'true' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses impor ditolak';END IF;
 RETURN (SELECT coalesce(jsonb_agg(x ORDER BY imported_at DESC),'[]') FROM
 (SELECT id,account,report,period_type,period_from,period_to,source_file,source_count,accepted,duplicate_count,exception_count,status,imported_at,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('line',i.line_no,'reason',i.reason) ORDER BY line_no),'[]') FROM (SELECT line_no,reason FROM wms_native_import_private.issue WHERE batch_id=b.id ORDER BY line_no LIMIT 100) i) issues
 FROM wms_native_import_private.batch b ORDER BY imported_at DESC LIMIT 50) x);
END $$;
REVOKE ALL ON FUNCTION public.wms_native_import_history_v1() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_native_import_history_v1() TO authenticated;
CREATE OR REPLACE FUNCTION public.wms_native_ads_daily_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 -- Preserve existing Ads access gate; no expanded read access.
 PERFORM wms_ads_private.product_ads_snapshot_v1();
 RETURN (WITH latest AS (
 SELECT DISTINCT ON(account,period_from) b.* FROM wms_native_import_private.batch b WHERE report='ads' AND period_type='daily' AND status IN ('complete','partial')
 ORDER BY account,period_from,(status='complete') DESC,generated_at DESC
 ) SELECT coalesce(jsonb_agg(jsonb_build_object('from',b.period_from,'to',b.period_to,'status',b.status,'accepted',b.accepted,'exceptions',b.exception_count,'checked_at',b.imported_at,
 'spend',s.spend,'gmv',s.gmv,'direct',s.direct) ORDER BY b.period_from DESC),'[]')
 FROM (SELECT * FROM latest ORDER BY period_from DESC LIMIT 31)b CROSS JOIN LATERAL
 (SELECT sum((payload->>'spend')::numeric) spend,sum((payload->>'gmv')::numeric) gmv,sum((payload->>'direct_gmv')::numeric) direct FROM wms_native_import_private.row_item WHERE batch_id=b.id)s);
END $$;
REVOKE ALL ON FUNCTION public.wms_native_ads_daily_v1() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_native_ads_daily_v1() TO authenticated;
CREATE TABLE IF NOT EXISTS wms_native_import_private.settlement_queue (
 batch_id uuid NOT NULL REFERENCES wms_native_import_private.batch(id), line_no int NOT NULL,
 payload jsonb NOT NULL, status text NOT NULL CHECK(status IN ('waiting','posted','duplicate','conflict')),
 reason text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(batch_id,line_no)
);
ALTER TABLE wms_native_import_private.settlement_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_native_import_private.settlement_queue FROM PUBLIC,anon,authenticated;
CREATE INDEX IF NOT EXISTS import_queue_wait_idx ON wms_native_import_private.settlement_queue(status,updated_at);
-- Reconcile independently, on exact account+order date+order ID. Never guess fees, replace old evidence, or alter sales/stock.
CREATE OR REPLACE FUNCTION wms_native_import_private.try_settlement(x jsonb,p_sha text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE acct text:=x->>'account';ref text:=x->>'order_ref';od date:=(x->>'order_date')::date;rd date:=(x->>'release_date')::date;paid numeric:=(x->>'paid')::numeric;fees jsonb:=x->'fees';current_amount numeric;all_done boolean;has_prior boolean;prior record;diff boolean;
BEGIN
 IF acct IS DISTINCT FROM 'shopee - hi.prima' OR ref IS NULL OR ref!~'^[A-Za-z0-9_-]{4,100}$' OR od IS NULL OR rd IS NULL OR od>rd OR paid IS NULL OR abs(paid)>1e12 OR jsonb_typeof(fees)<>'object'
 OR EXISTS(SELECT 1 FROM jsonb_each_text(fees) f WHERE f.key !~ '^(Biaya |Layanan Produk|PPh |Premi|FBS Fee|Return to Seller Fee)' OR f.value !~ '^-?[0-9]+(\.[0-9]+)?$') THEN
 RETURN jsonb_build_object('status','conflict','reason','Baris settlement tidak valid');END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(acct||':'||ref,0));
 SELECT * INTO prior FROM wms_pricing_private.native_order_fees_v1 WHERE account=acct AND order_ref=ref;has_prior:=FOUND;
 IF has_prior THEN
 SELECT EXISTS(SELECT 1 FROM (SELECT key,value::numeric AS amount FROM jsonb_each_text(fees) WHERE value::numeric<>0) a FULL JOIN (SELECT key,value::numeric AS amount FROM jsonb_each_text(prior.fees) WHERE value::numeric<>0) b USING(key) WHERE a.amount IS DISTINCT FROM b.amount) INTO diff;
 IF (prior.order_date,prior.release_date,prior.paid) IS NOT DISTINCT FROM (od,rd,paid) AND NOT diff THEN RETURN jsonb_build_object('status','duplicate','reason','Bukti sama sudah tersedia');END IF;
 RETURN jsonb_build_object('status','conflict','reason','Bukti lama berbeda; perlu review, tidak ditimpa');
 END IF;
 WITH latest AS (SELECT id FROM public.wms_marketplace_payout_batch_v1 WHERE order_day=od ORDER BY source_generated_at DESC,id DESC LIMIT 1)
 SELECT sum(l.paid),bool_and(l.status='complete' AND l.paid IS NOT NULL) INTO current_amount,all_done FROM latest b JOIN public.wms_marketplace_payout_line_v1 l ON l.batch_id=b.id WHERE l.account=acct AND l.order_ref=ref;
 IF all_done IS DISTINCT FROM true OR current_amount IS NULL THEN RETURN jsonb_build_object('status','waiting','reason','Payout iSeller belum cocok/selesai; otomatis dicoba lagi');END IF;
 IF abs(paid-current_amount)>1 THEN RETURN jsonb_build_object('status','waiting','reason','Nominal belum cocok; tunggu sumber terbaru untuk rekonsiliasi');END IF;
 INSERT INTO wms_pricing_private.native_order_fees_v1(account,order_ref,order_date,release_date,paid,source_sha256,fees)
 VALUES(acct,ref,od,rd,paid,p_sha,fees) ON CONFLICT(account,order_ref) DO NOTHING;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','waiting','reason','Perubahan paralel; coba lagi');END IF;
 RETURN jsonb_build_object('status','posted','reason','Terverifikasi dengan payout');
END $$;
REVOKE ALL ON FUNCTION wms_native_import_private.try_settlement(jsonb,text) FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.wms_native_settlement_post_v1(p_actor uuid,p_sha text,p_name text,p_archive text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor_role text;id0 uuid;acct text:=p->>'account';lo date:=(p->>'from')::date;hi date:=(p->>'to')::date;n int:=(p->>'actual')::int;d int:=(p->>'exactDup')::int;k int;e int;st text;v jsonb;result jsonb;posted int:=0;dups int:=0;issues int:=0;
BEGIN
 SELECT role::text INTO actor_role FROM public.profiles WHERE id=p_actor AND is_active;
 IF actor_role IS NULL OR actor_role NOT IN ('owner','admin','finance') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses impor ditolak';END IF;
 IF acct IS DISTINCT FROM 'shopee - hi.prima' OR p->>'report' IS DISTINCT FROM 'settlement' OR lo>hi OR hi-lo>90 OR hi>((now() AT TIME ZONE 'Asia/Jakarta')::date) OR p_sha!~'^[a-f0-9]{64}$' OR p_archive IS DISTINCT FROM ('shopee/418930528/settlement/'||p_sha||'.xlsx') OR length(p_name)>240 OR jsonb_typeof(p->'rows')<>'array' OR jsonb_typeof(p->'errors')<>'array' THEN RAISE EXCEPTION 'Metadata settlement tidak valid';END IF;
 k:=jsonb_array_length(p->'rows');e:=jsonb_array_length(p->'errors');
 IF n NOT BETWEEN 1 AND 25000 OR n<>d+k+e OR d<0 THEN RAISE EXCEPTION 'Jumlah baris tidak balance';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'rows') x(n int,order_ref text,release_date date) WHERE x.n IS NULL OR x.n<1 OR x.release_date NOT BETWEEN lo AND hi OR x.release_date IS NULL OR x.order_ref IS NULL) OR (SELECT count(*) FROM (SELECT DISTINCT j.value->>'order_ref' FROM jsonb_array_elements(p->'rows') j)x)<>k THEN RAISE EXCEPTION 'Identitas order konflik'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(acct||':settlement:'||p_sha,0));
 SELECT id INTO id0 FROM wms_native_import_private.batch WHERE account=acct AND report='settlement' AND source_sha256=p_sha;
 IF id0 IS NOT NULL THEN RETURN jsonb_build_object('status','duplicate','batch_id',id0,'accepted',0,'duplicates',n,'exceptions',0);END IF;
 INSERT INTO wms_native_import_private.batch(actor,account,report,period_type,period_from,period_to,generated_at,source_sha256,source_file,archive_path,source_count,accepted,duplicate_count,exception_count,status)
 VALUES(p_actor,acct,'settlement','release',lo,hi,now(),p_sha,p_name,p_archive,n,0,d,e,'partial') RETURNING id INTO id0;
 INSERT INTO wms_native_import_private.issue(batch_id,line_no,reason) SELECT id0,line,reason FROM jsonb_to_recordset(p->'errors') x(line int,reason text);
 FOR v IN SELECT value FROM jsonb_array_elements(p->'rows') LOOP
  -- A malformed/unmatched row is isolated, including an unexpected conversion failure.
  BEGIN result:=wms_native_import_private.try_settlement(v,p_sha);
  EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN result:=jsonb_build_object('status','conflict','reason','Baris tidak valid; tidak diposting');END;
  INSERT INTO wms_native_import_private.settlement_queue(batch_id,line_no,payload,status,reason)
  VALUES(id0,(v->>'n')::int,v,result->>'status',result->>'reason');
  IF result->>'status'='posted' THEN posted:=posted+1;ELSIF result->>'status'='duplicate' THEN dups:=dups+1;ELSE issues:=issues+1;END IF;
 END LOOP;
 st:=CASE WHEN e+issues=0 THEN 'complete' WHEN posted+dups=0 THEN 'rejected' ELSE 'partial' END;
 UPDATE wms_native_import_private.batch SET accepted=posted,duplicate_count=d+dups,exception_count=e+issues,status=st WHERE id=id0;
 RETURN jsonb_build_object('status',st,'batch_id',id0,'accepted',posted,'duplicates',d+dups,'exceptions',e+issues,'from',lo,'to',hi);
END $$;
REVOKE ALL ON FUNCTION public.wms_native_settlement_post_v1(uuid,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_native_settlement_post_v1(uuid,text,text,text,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.wms_native_settlement_retry_v1(p_limit int DEFAULT 1000)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q record;result jsonb;processed int:=0;posted int:=0;dups int:=0;affected uuid[]:='{}';
BEGIN
 IF p_limit NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Maksimum retry 1000';END IF;
 FOR q IN SELECT q0.*,b.source_sha256 FROM wms_native_import_private.settlement_queue q0 JOIN wms_native_import_private.batch b ON b.id=q0.batch_id WHERE q0.status='waiting' ORDER BY q0.updated_at LIMIT p_limit FOR UPDATE OF q0 SKIP LOCKED LOOP
  BEGIN result:=wms_native_import_private.try_settlement(q.payload,q.source_sha256);
  EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN result:=jsonb_build_object('status','conflict','reason','Baris tidak valid; tidak diposting');END;
  UPDATE wms_native_import_private.settlement_queue SET status=result->>'status',reason=result->>'reason',updated_at=now() WHERE batch_id=q.batch_id AND line_no=q.line_no;
  processed:=processed+1;
  IF result->>'status'='posted' THEN posted:=posted+1;ELSIF result->>'status'='duplicate' THEN dups:=dups+1;END IF;
  IF result->>'status'<>'waiting' THEN affected:=array_append(affected,q.batch_id);END IF;
 END LOOP;
 UPDATE wms_native_import_private.batch b SET
 accepted=x.posts,duplicate_count=b.source_count-x.posts-x.pending-x.parse_issues,exception_count=x.pending+x.parse_issues,
 status=CASE WHEN x.pending+x.parse_issues=0 THEN 'complete' WHEN x.posts+x.dups=0 THEN 'rejected' ELSE 'partial' END
 FROM (SELECT z.id,count(qr.line_no) FILTER(WHERE qr.status='posted')::int posts,count(qr.line_no) FILTER(WHERE qr.status='duplicate')::int dups,count(qr.line_no) FILTER(WHERE qr.status IN ('waiting','conflict'))::int pending,(SELECT count(*)::int FROM wms_native_import_private.issue i WHERE i.batch_id=z.id) parse_issues FROM (SELECT DISTINCT unnest(affected) id)z LEFT JOIN wms_native_import_private.settlement_queue qr ON qr.batch_id=z.id GROUP BY z.id)x WHERE b.id=x.id;
 RETURN jsonb_build_object('checked',processed,'posted',posted,'duplicates',dups);
END $$;
REVOKE ALL ON FUNCTION public.wms_native_settlement_retry_v1(int) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_native_settlement_retry_v1(int) TO service_role;
-- Include live retry state in the existing import history without exposing order IDs or buyer data.
CREATE OR REPLACE FUNCTION public.wms_native_import_history_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF coalesce(public.wms_native_import_access_v1()->>'allowed','false')<>'true' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses impor ditolak';END IF;
 RETURN (SELECT coalesce(jsonb_agg(x ORDER BY imported_at DESC),'[]') FROM
 (SELECT id,account,report,period_type,period_from,period_to,source_file,source_count,accepted,duplicate_count,exception_count,status,imported_at,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('line',i.line_no,'reason',i.reason) ORDER BY line_no),'[]') FROM (
 SELECT i.line_no,i.reason FROM wms_native_import_private.issue i WHERE i.batch_id=b.id
 UNION ALL SELECT q.line_no,q.reason FROM wms_native_import_private.settlement_queue q WHERE q.batch_id=b.id AND q.status IN ('waiting','conflict') ORDER BY line_no LIMIT 100) i) issues
 FROM wms_native_import_private.batch b ORDER BY imported_at DESC LIMIT 50) x);
END $$;
REVOKE ALL ON FUNCTION public.wms_native_import_history_v1() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_native_import_history_v1() TO authenticated;

-- Only bounded complete native periods appear as canonical data; valid partial rows stay in the import ledger.
CREATE OR REPLACE FUNCTION public.wms_product_ads_snapshot_import_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE base jsonb; native jsonb;
BEGIN
 base:=public.wms_product_ads_snapshot_ranges_v1(); -- exact existing role gate and all prior ranges/settings
 WITH latest AS MATERIALIZED (
 SELECT DISTINCT ON(period_from,period_to) id,period_from,period_to,generated_at,source_file,imported_at
 FROM wms_native_import_private.batch WHERE report='ads' AND account='shopee - hi.prima' AND status='complete'
 ORDER BY period_from,period_to,generated_at DESC,id DESC
 ), pick AS(
 (SELECT * FROM latest WHERE period_from=period_to ORDER BY period_to DESC LIMIT 60)
 UNION (SELECT * FROM latest WHERE period_to-period_from=6 ORDER BY period_to DESC LIMIT 60)
 UNION (SELECT * FROM latest WHERE period_to-period_from=29 ORDER BY period_to DESC LIMIT 60)
 UNION (SELECT DISTINCT ON(period_from) * FROM latest WHERE period_from=date_trunc('month',period_to)::date ORDER BY period_from DESC,period_to DESC LIMIT 48)
 ), payout_latest AS MATERIALIZED(
 SELECT DISTINCT ON(order_day) id,order_day FROM public.wms_marketplace_payout_batch_v1
 WHERE order_day BETWEEN (SELECT min(period_from) FROM pick) AND (SELECT max(period_to) FROM pick)
 ORDER BY order_day,source_generated_at DESC,id DESC
 ), seller_day AS(
 SELECT l.order_day,coalesce(sum(x.seller),0) seller FROM payout_latest l LEFT JOIN public.wms_marketplace_payout_line_v1 x ON x.batch_id=l.id AND x.account='shopee - hi.prima' GROUP BY l.order_day
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('from',b.period_from,'to',b.period_to,'checked_at',b.imported_at,'source_file',b.source_file,'native_csv_state','verified',
 'spend',s.spend,'attributed_sales',s.gmv,'direct_sales',s.direct,'impressions',s.impressions,'clicks',s.clicks,'conv',s.conv,'direct_conv',s.direct_conv,'units',s.units,'direct_units',s.direct_units,
 'seller_omzet',CASE WHEN pd.days=b.period_to-b.period_from+1 THEN pd.seller END,'payout_covered_days',pd.days,'campaigns',s.campaigns,'auto_details','[]'::jsonb) ORDER BY b.period_to),'[]') INTO native
 FROM pick b CROSS JOIN LATERAL(
 SELECT sum((payload->>'spend')::numeric) spend,sum((payload->>'gmv')::numeric) gmv,sum((payload->>'direct_gmv')::numeric) direct,
 sum((payload->>'impressions')::numeric) impressions,sum((payload->>'clicks')::numeric) clicks,sum((payload->>'conv')::numeric) conv,sum((payload->>'direct_conv')::numeric) direct_conv,sum((payload->>'units')::numeric) units,sum((payload->>'direct_units')::numeric) direct_units,jsonb_agg(payload ORDER BY row_no) campaigns
 FROM wms_native_import_private.row_item WHERE batch_id=b.id)s
 CROSS JOIN LATERAL(SELECT count(*) days,sum(seller) seller FROM seller_day WHERE order_day BETWEEN b.period_from AND b.period_to) pd;
 RETURN base||jsonb_build_object('native_rows',native);
END $$;
REVOKE ALL ON FUNCTION public.wms_product_ads_snapshot_import_v1() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_product_ads_snapshot_import_v1() TO authenticated;

CREATE TABLE IF NOT EXISTS wms_native_import_private.archive_reservation (
 path text PRIMARY KEY, bytes bigint NOT NULL CHECK(bytes BETWEEN 1 AND 5242880), expires_at timestamptz NOT NULL
);
ALTER TABLE wms_native_import_private.archive_reservation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_native_import_private.archive_reservation FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.wms_native_archive_reserve_v1(p_path text,p_bytes bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE used bigint;
BEGIN
 IF p_bytes NOT BETWEEN 1 AND 5242880 OR p_path !~ '^shopee/418930528/(ads/[0-9a-f]{64}[.]csv|settlement/[0-9a-f]{64}[.]xlsx)$' THEN RAISE EXCEPTION 'Arsip tidak valid';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('marketplace-import-private-cap',0));
 IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='marketplace-import-private' AND name=p_path) THEN RETURN true;END IF;
 DELETE FROM wms_native_import_private.archive_reservation WHERE expires_at<now();
 IF EXISTS(SELECT 1 FROM wms_native_import_private.archive_reservation WHERE path=p_path AND bytes=p_bytes) THEN RETURN true;END IF;
 SELECT coalesce(sum(coalesce((metadata->>'size')::bigint,0)),0) INTO used FROM storage.objects WHERE bucket_id='marketplace-import-private';
 SELECT used+coalesce(sum(r.bytes),0) INTO used FROM wms_native_import_private.archive_reservation r WHERE NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='marketplace-import-private' AND o.name=r.path);
 IF used+p_bytes>104857600 THEN RETURN false;END IF;
 INSERT INTO wms_native_import_private.archive_reservation(path,bytes,expires_at) VALUES(p_path,p_bytes,now()+interval '15 minutes') ON CONFLICT(path) DO UPDATE SET bytes=excluded.bytes,expires_at=excluded.expires_at;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.wms_native_archive_reserve_v1(text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_native_archive_reserve_v1(text,bigint) TO service_role;
-- Provision private bucket on approved production deployment, no public or authenticated policies.
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('marketplace-import-private','marketplace-import-private',false,5242880,ARRAY['text/csv','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
ON CONFLICT (id) DO NOTHING;
-- Existing storage policies must be audited before production. Only service role may write/read the raw archive.
-- Explicit restrictive guard even if unrelated pre-existing policies grant access to other buckets.
CREATE POLICY marketplace_import_private_deny_client ON storage.objects AS RESTRICTIVE FOR ALL TO anon,authenticated
USING (bucket_id <> 'marketplace-import-private')
WITH CHECK (bucket_id <> 'marketplace-import-private');
