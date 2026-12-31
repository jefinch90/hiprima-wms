ALTER TABLE wms_pricing_private.native_order_fees_v1 DROP CONSTRAINT IF EXISTS native_order_fees_v1_account_check;
ALTER TABLE wms_pricing_private.native_order_fees_v1 ADD CONSTRAINT native_order_fees_v1_account_check CHECK(account IN ('shopee - hi.prima','shopee - prima hijab outfit'));
CREATE OR REPLACE FUNCTION wms_native_import_private.try_settlement(x jsonb,p_sha text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE acct text:=x->>'account';ref text:=x->>'order_ref';od date:=(x->>'order_date')::date;rd date:=(x->>'release_date')::date;paid numeric:=(x->>'paid')::numeric;fees jsonb:=x->'fees';current_amount numeric;all_done boolean;has_prior boolean;prior record;diff boolean;
BEGIN
 IF (acct IS NULL OR acct NOT IN ('shopee - hi.prima','shopee - prima hijab outfit')) OR ref IS NULL OR ref!~'^[A-Za-z0-9_-]{4,100}$' OR od IS NULL OR rd IS NULL OR od>rd OR paid IS NULL OR abs(paid)>1e12 OR jsonb_typeof(fees)<>'object'
 OR EXISTS(SELECT 1 FROM jsonb_each_text(fees) f WHERE f.key !~ '^(Biaya |Layanan Produk|PPh |Premi|FBS Fee|Return to Seller Fee)' OR f.value !~ '^-?[0-9]+(\.[0-9]+)?$') THEN
 RETURN jsonb_build_object('status','conflict','reason','Baris settlement tidak valid');END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(acct||':'||ref,0));
 IF acct='shopee - prima hijab outfit' AND paid=0 THEN
  IF (x->>'price')::numeric>0 AND (x->>'refund')::numeric=-(x->>'price')::numeric AND fees='{}'::jsonb THEN
   IF EXISTS(SELECT 1 FROM wms_native_import_private.settlement_queue q WHERE q.status='posted' AND q.payload->>'account'=acct AND q.payload->>'order_ref'=ref AND (q.payload-'n')=(x-'n')) THEN RETURN jsonb_build_object('status','duplicate','reason','Bukti refund sama sudah tersimpan'); END IF;
   RETURN jsonb_build_object('status','posted','reason','Refund penuh terverifikasi; bukti disimpan, bukan dana cair'); END IF;
  RETURN jsonb_build_object('status','waiting','reason','Dana nol; perlu konfirmasi order');
 END IF;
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
 IF (acct IS NULL OR acct NOT IN ('shopee - hi.prima','shopee - prima hijab outfit')) OR p->>'report' IS DISTINCT FROM 'settlement' OR lo>hi OR hi-lo>90 OR hi>((now() AT TIME ZONE 'Asia/Jakarta')::date) OR p_sha!~'^[a-f0-9]{64}$' OR p_archive IS DISTINCT FROM ('shopee/'||CASE WHEN acct='shopee - hi.prima' THEN '418930528' ELSE 'primahijaboutfit' END||'/settlement/'||p_sha||'.xlsx') OR length(p_name)>240 OR jsonb_typeof(p->'rows')<>'array' OR jsonb_typeof(p->'errors')<>'array' THEN RAISE EXCEPTION 'Metadata settlement tidak valid';END IF;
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
-- Native finance extension. Existing sales/payout/stock ledgers remain unchanged.
ALTER TABLE wms_native_import_private.batch DROP CONSTRAINT IF EXISTS batch_report_check;
ALTER TABLE wms_native_import_private.batch ADD CONSTRAINT batch_report_check CHECK(report IN ('ads','settlement','tiktok_income','tiktok_onhold'));
ALTER TABLE wms_native_import_private.batch DROP CONSTRAINT IF EXISTS batch_period_type_check;
ALTER TABLE wms_native_import_private.batch ADD CONSTRAINT batch_period_type_check CHECK(period_type IN ('daily','weekly','monthly','custom','release','snapshot'));
CREATE TABLE IF NOT EXISTS wms_native_import_private.tiktok_bank_row (
 batch_id uuid NOT NULL REFERENCES wms_native_import_private.batch(id),
 row_no int NOT NULL, payload jsonb NOT NULL, PRIMARY KEY(batch_id,row_no)
);
ALTER TABLE wms_native_import_private.tiktok_bank_row ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_native_import_private.tiktok_bank_row FROM PUBLIC,anon,authenticated;
-- One canonical official release-day candidate. Overlapping export never adds again:
-- identical event multisets -> duplicate; different official complete day -> conflict review.
CREATE TABLE IF NOT EXISTS wms_native_import_private.tiktok_release_day (
 account text NOT NULL,release_day date NOT NULL,batch_id uuid NOT NULL REFERENCES wms_native_import_private.batch(id),
 event_hash text NOT NULL,total numeric NOT NULL, PRIMARY KEY(account,release_day)
);
ALTER TABLE wms_native_import_private.tiktok_release_day ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_native_import_private.tiktok_release_day FROM PUBLIC,anon,authenticated;
CREATE INDEX IF NOT EXISTS tiktok_release_batch_idx ON wms_native_import_private.tiktok_release_day(batch_id);
CREATE TABLE IF NOT EXISTS wms_native_import_private.tiktok_pending_active (
 account text PRIMARY KEY,batch_id uuid NOT NULL REFERENCES wms_native_import_private.batch(id),
 captured_at timestamptz NOT NULL,event_hash text NOT NULL
);
ALTER TABLE wms_native_import_private.tiktok_pending_active ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_native_import_private.tiktok_pending_active FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.wms_native_tiktok_post_v1(p_actor uuid,p_sha text,p_name text,p_archive text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor_role text; acct text:=p->>'account'; report0 text:=p->>'report'; lo date:=(p->>'from')::date;hi date:=(p->>'to')::date;gen timestamptz:=(p->>'generated')::timestamptz;
 n int:=(p->>'actual')::int; k int; e int; rid uuid; duplicate_rows int:=0; conflict_rows int:=0; accepted_rows int:=0; st text; full0 boolean; d0 date; prior record; dayhash text;total0 numeric;rowcount0 int;rowid int; bankerr int:=0; evt jsonb; err text; um bigint;
BEGIN
 SELECT role::text INTO actor_role FROM public.profiles WHERE id=p_actor AND is_active;
 IF actor_role IS NULL OR actor_role NOT IN ('owner','admin','finance') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses impor ditolak';END IF;
 IF acct IS DISTINCT FROM 'tiktok - hi.prima' OR report0 NOT IN ('tiktok_income','tiktok_onhold') OR lo IS NULL OR hi IS NULL OR lo>hi OR hi-lo>90 OR hi>(now() AT TIME ZONE 'Asia/Jakarta')::date OR gen IS NULL OR gen>now()+interval '5 minutes' OR p_sha !~ '^[a-f0-9]{64}$' OR p_archive IS DISTINCT FROM ('tiktok/hi.prima/'||report0||'/'||p_sha||'.xlsx') OR length(p_name) NOT BETWEEN 1 AND 240 OR jsonb_typeof(p->'rows')<>'array' OR jsonb_typeof(p->'errors')<>'array' THEN RAISE EXCEPTION 'Metadata TikTok tidak valid';END IF;
 IF report0='tiktok_onhold' AND (lo<>hi OR lo<>(gen AT TIME ZONE 'Asia/Jakarta')::date OR p->>'periodType'<>'snapshot') OR report0='tiktok_income' AND p->>'periodType'<>'release' THEN RAISE EXCEPTION 'Jenis periode TikTok tidak valid';END IF;
 k:=jsonb_array_length(p->'rows');e:=jsonb_array_length(p->'errors');IF n NOT BETWEEN 1 AND 10000 OR n<>k+e THEN RAISE EXCEPTION 'Jumlah baris tidak balance';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'errors') z(line int,reason text) WHERE line IS NULL OR line<1 OR reason IS NULL OR length(reason)>500) THEN RAISE EXCEPTION 'Pengecualian tidak valid';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'rows') z(n int,id text,kind text,order_date date,release_date date,source text,amount numeric,revenue numeric,fee numeric,adjustment numeric,subtotal numeric,refund numeric,zero_refund boolean,fees jsonb)
 WHERE z.n IS NULL OR z.n<1 OR z.id IS NULL OR z.id!~'^[0-9]{12,25}$' OR z.kind IS NULL OR length(z.kind) NOT BETWEEN 1 AND 200 OR z.order_date IS NULL OR (report0='tiktok_onhold' AND z.order_date>hi) OR z.amount IS NULL OR abs(z.amount)>1e12 OR z.revenue IS NULL OR z.fee IS NULL OR z.adjustment IS NULL OR z.amount<>z.revenue+z.fee+z.adjustment OR jsonb_typeof(z.fees)<>'object'
 OR (report0='tiktok_income' AND (z.release_date IS NULL OR z.release_date NOT BETWEEN lo AND hi OR z.source IS NULL OR z.source NOT IN ('TikTok Shop','Tokopedia') OR z.revenue<>z.subtotal+z.refund OR z.subtotal IS NULL OR z.refund IS NULL OR (z.order_date>z.release_date AND NOT(coalesce(z.zero_refund,false) AND z.amount=0 AND z.revenue=0 AND z.fee=0 AND z.adjustment=0 AND z.subtotal>0 AND z.refund= -z.subtotal)))) OR (report0='tiktok_onhold' AND z.source IS NOT NULL AND z.source NOT IN ('TikTok Shop','Tokopedia'))) THEN RAISE EXCEPTION 'Baris TikTok tidak valid di server';END IF;
 IF (SELECT count(DISTINCT (v->>'n')::int) FROM jsonb_array_elements(p->'rows') v)<>k THEN RAISE EXCEPTION 'Nomor baris berulang';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(acct||':'||report0,0));
 SELECT id INTO rid FROM wms_native_import_private.batch WHERE account=acct AND report=report0 AND source_sha256=p_sha;
 IF rid IS NOT NULL THEN RETURN jsonb_build_object('status','duplicate','batch_id',rid,'accepted',0,'duplicates',n,'exceptions',0);END IF;
 full0:=e=0;
 IF report0='tiktok_income' THEN
  IF jsonb_typeof(p->'bankRows')<>'array' OR jsonb_typeof(p->'bankErrors')<>'array' THEN RAISE EXCEPTION 'Riwayat penarikan tidak valid';END IF;
  bankerr:=jsonb_array_length(p->'bankErrors');
  IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'bankRows') z(n int,kind text,date date,amount numeric,status text,id text) WHERE z.n IS NULL OR z.n<1 OR z.date IS NULL OR z.date NOT BETWEEN lo AND hi OR z.amount IS NULL OR abs(z.amount)>1e12 OR z.id IS NULL OR z.id !~ '^[0-9]{12,25}$' OR z.kind NOT IN ('Penyelesaian pembayaran pesanan','Bayaran')) THEN RAISE EXCEPTION 'Riwayat penarikan tidak valid';END IF;
  full0:=full0 AND bankerr=0 AND (p->'summary'->>'expected')::numeric IS NOT NULL AND (SELECT coalesce(sum((v->>'amount')::numeric),0) FROM jsonb_array_elements(p->'rows')v)=(p->'summary'->>'expected')::numeric AND NOT EXISTS(
   WITH a AS (SELECT (v->>'release_date')::date dy,sum((v->>'amount')::numeric) total FROM jsonb_array_elements(p->'rows')v GROUP BY 1),
   b AS (SELECT (v->>'date')::date dy,sum((v->>'amount')::numeric) total FROM jsonb_array_elements(p->'bankRows')v WHERE v->>'kind'='Penyelesaian pembayaran pesanan' AND v->>'status'='Selesai' GROUP BY 1)
   SELECT 1 FROM a FULL JOIN b USING(dy) WHERE coalesce(a.total,0)<>coalesce(b.total,0));
 ELSE
  full0:=full0 AND (p->'summary'->>'expected')::int=n;
 END IF;
 INSERT INTO wms_native_import_private.batch(actor,account,report,period_type,period_from,period_to,generated_at,source_sha256,source_file,archive_path,source_count,accepted,duplicate_count,exception_count,status)
 VALUES(p_actor,acct,report0,p->>'periodType',lo,hi,gen,p_sha,p_name,p_archive,n,0,0,e,'partial') RETURNING id INTO rid;
 INSERT INTO wms_native_import_private.row_item(batch_id,row_no,row_key,payload) SELECT rid,(v->>'n')::int,v->>'n',v FROM jsonb_array_elements(p->'rows')v;
 INSERT INTO wms_native_import_private.issue(batch_id,line_no,reason) SELECT rid,line,reason FROM jsonb_to_recordset(p->'errors') z(line int,reason text);
 IF report0='tiktok_income' THEN
  INSERT INTO wms_native_import_private.tiktok_bank_row(batch_id,row_no,payload) SELECT rid,(v->>'n')::int,v FROM jsonb_array_elements(p->'bankRows')v;
  INSERT INTO wms_native_import_private.issue(batch_id,line_no,reason) SELECT rid,line,reason FROM jsonb_to_recordset(p->'bankErrors') z(line int,reason text) ON CONFLICT DO NOTHING;
  IF full0 THEN
   FOR d0 IN SELECT generate_series(lo,hi,interval '1 day')::date LOOP
    -- Preserve multiplicity even when two genuine ledger events have identical values.
    SELECT encode(sha256(convert_to(coalesce(jsonb_agg(payload-'n' ORDER BY (payload-'n')::text),'[]')::text,'UTF8')),'hex'),coalesce(sum((payload->>'amount')::numeric),0),count(*)::int INTO dayhash,total0,rowcount0 FROM wms_native_import_private.row_item WHERE batch_id=rid AND (payload->>'release_date')::date=d0;
    SELECT encode(sha256(convert_to(dayhash||coalesce(jsonb_agg(payload-'n' ORDER BY (payload-'n')::text),'[]')::text,'UTF8')),'hex') INTO dayhash FROM wms_native_import_private.tiktok_bank_row WHERE batch_id=rid AND (payload->>'date')::date=d0;
    SELECT * INTO prior FROM wms_native_import_private.tiktok_release_day WHERE account=acct AND release_day=d0;
    IF NOT FOUND THEN INSERT INTO wms_native_import_private.tiktok_release_day VALUES(acct,d0,rid,dayhash,total0);accepted_rows:=accepted_rows+rowcount0;
    ELSIF prior.event_hash=dayhash THEN duplicate_rows:=duplicate_rows+rowcount0;
    ELSE conflict_rows:=conflict_rows+rowcount0;INSERT INTO wms_native_import_private.issue VALUES(rid,200000+(d0-lo),('Versi pencairan berbeda untuk '||d0||'; data lama tidak ditimpa')); END IF;
   END LOOP;
  ELSE
   -- Store every structurally valid row, but don't publish a false "complete" release total.
   accepted_rows:=k; INSERT INTO wms_native_import_private.issue VALUES(rid,300000,'Validasi total/hari belum lengkap. Baris valid tersimpan dan belum menjadi rekap final.');
  END IF;
 ELSE
  SELECT encode(sha256(convert_to(coalesce(jsonb_agg(payload-'n' ORDER BY (payload-'n')::text),'[]')::text,'UTF8')),'hex') INTO dayhash FROM wms_native_import_private.row_item WHERE batch_id=rid;
  SELECT * INTO prior FROM wms_native_import_private.tiktok_pending_active WHERE account=acct;
  IF full0 THEN
   IF NOT FOUND OR gen>prior.captured_at THEN INSERT INTO wms_native_import_private.tiktok_pending_active VALUES(acct,rid,gen,dayhash) ON CONFLICT(account) DO UPDATE SET batch_id=excluded.batch_id,captured_at=excluded.captured_at,event_hash=excluded.event_hash;accepted_rows:=k;
   ELSIF prior.event_hash=dayhash THEN duplicate_rows:=k;
   ELSE conflict_rows:=k;INSERT INTO wms_native_import_private.issue VALUES(rid,200000,'Snapshot lebih lama / waktu sama dengan isi berbeda; snapshot aktif tidak ditimpa.'); END IF;
  ELSE accepted_rows:=k;INSERT INTO wms_native_import_private.issue VALUES(rid,300000,'Snapshot parsial tersimpan; snapshot lengkap sebelumnya tetap aktif.');END IF;
 END IF;
 st:=CASE WHEN NOT full0 OR conflict_rows>0 OR EXISTS(SELECT 1 FROM wms_native_import_private.issue WHERE batch_id=rid) THEN 'partial' WHEN accepted_rows=0 AND duplicate_rows>0 THEN 'unchanged' ELSE 'complete' END;
 UPDATE wms_native_import_private.batch SET accepted=accepted_rows,duplicate_count=duplicate_rows,exception_count=e+conflict_rows+bankerr,status=st WHERE id=rid;
 RETURN jsonb_build_object('status',st,'batch_id',rid,'accepted',accepted_rows,'duplicates',duplicate_rows,'exceptions',e+conflict_rows+bankerr,'from',lo,'to',hi,'summary',p->'summary');
END $$;
REVOKE ALL ON FUNCTION public.wms_native_tiktok_post_v1(uuid,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_native_tiktok_post_v1(uuid,text,text,text,jsonb) TO service_role;
-- Finance-facing official release dates and latest onhold snapshot, no raw account/order IDs.
-- Not additive to iSeller revenue, payout-by-order-date or ads.
CREATE OR REPLACE FUNCTION public.wms_native_tiktok_finance_summary_v1(lo date,hi date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF coalesce(public.wms_native_import_access_v1()->>'allowed','false')<>'true' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses ditolak';END IF;
 IF lo IS NULL OR hi IS NULL OR lo>hi OR hi-lo>366 THEN RAISE EXCEPTION 'Periode tidak valid'; END IF;
 WITH days AS (SELECT * FROM wms_native_import_private.tiktok_release_day WHERE release_day BETWEEN lo AND hi AND account='tiktok - hi.prima'),
 ledger AS (SELECT i.payload x FROM days d JOIN wms_native_import_private.row_item i ON i.batch_id=d.batch_id AND (i.payload->>'release_date')::date=d.release_day),
 wd AS (SELECT z.payload x FROM days d JOIN wms_native_import_private.tiktok_bank_row z ON z.batch_id=d.batch_id AND (z.payload->>'date')::date=d.release_day WHERE z.payload->>'kind'='Bayaran' AND z.payload->>'status'='Ditransfer'),
 pend AS (SELECT * FROM wms_native_import_private.tiktok_pending_active WHERE account='tiktok - hi.prima'),
 p_rows AS (SELECT i.payload x FROM pend p JOIN wms_native_import_private.row_item i ON i.batch_id=p.batch_id),
 native_orders AS (SELECT x->>'id' ref,(x->>'order_date')::date od,sum((x->>'amount')::numeric) amt FROM ledger WHERE x->>'source'='TikTok Shop' AND x->>'kind'='Pesanan' GROUP BY 1,2),
 latest_payout AS (SELECT DISTINCT ON(order_day) id,order_day FROM public.wms_marketplace_payout_batch_v1 WHERE order_day IN (SELECT od FROM native_orders) ORDER BY order_day,source_generated_at DESC,id DESC),
 iseller AS (SELECT l.order_ref ref,b.order_day od,sum(l.paid) paid,bool_and(l.status='complete') done,bool_or(l.status='pending') pending FROM latest_payout b JOIN public.wms_marketplace_payout_line_v1 l ON l.batch_id=b.id WHERE l.account='tiktok - hi.prima' GROUP BY 1,2),
 rec AS (SELECT CASE WHEN i.ref IS NULL THEN 'not_found' WHEN i.done AND abs(i.paid-n.amt)<=1 THEN 'matched' WHEN i.done THEN 'differs' WHEN i.pending THEN 'pending' ELSE 'other' END status,count(*) orders,sum(n.amt) amount FROM native_orders n LEFT JOIN iseller i USING(ref,od) GROUP BY 1),
 shopee_source AS (SELECT b.account,q.payload x,q.status FROM wms_native_import_private.settlement_queue q JOIN wms_native_import_private.batch b ON b.id=q.batch_id WHERE b.report='settlement' AND b.account IN ('shopee - hi.prima','shopee - prima hijab outfit')),
 shopee_group AS (SELECT account,x->>'order_ref' ref,min((x->>'release_date')::date) release_day,min((x->>'paid')::numeric) paid,count(DISTINCT jsonb_build_array(x->>'order_date',x->>'release_date',x->>'paid',x->'fees')) versions,bool_or(status IN ('posted','duplicate')) matched FROM shopee_source GROUP BY 1,2 HAVING bool_or((x->>'release_date')::date BETWEEN lo AND hi)),
 shopee_accounts AS (SELECT acct.account,(SELECT count(DISTINCT day::date) FROM wms_native_import_private.batch b CROSS JOIN LATERAL generate_series(greatest(b.period_from,lo),least(b.period_to,hi),'1 day') day WHERE b.account=acct.account AND b.report='settlement' AND NOT EXISTS(SELECT 1 FROM wms_native_import_private.issue i WHERE i.batch_id=b.id)) covered,
 (SELECT sum(paid) FROM shopee_group WHERE account=acct.account AND versions=1) released,
 (SELECT count(*) FROM shopee_group WHERE account=acct.account AND versions=1 AND NOT matched) unmatched,
 (SELECT count(*) FROM shopee_group WHERE account=acct.account AND versions>1) conflicts
 FROM (VALUES ('shopee - hi.prima'),('shopee - prima hijab outfit')) acct(account))
 SELECT jsonb_build_object('from',lo,'to',hi,'covered',(SELECT count(*) FROM days),'expected_days',hi-lo+1,'released',(SELECT sum(total) FROM days),
 'tiktok',(SELECT sum((x->>'amount')::numeric) FROM ledger WHERE x->>'source'='TikTok Shop'),'tokopedia',(SELECT sum((x->>'amount')::numeric) FROM ledger WHERE x->>'source'='Tokopedia'),
 'fee',(SELECT sum((x->>'fee')::numeric) FROM ledger),'refund',(SELECT sum((x->>'refund')::numeric) FROM ledger),'withdrawn',(SELECT -sum((x->>'amount')::numeric) FROM wd),
 'shopee',(SELECT jsonb_agg(to_jsonb(shopee_accounts)) FROM shopee_accounts),'reconciliation',(SELECT coalesce(jsonb_agg(to_jsonb(rec)),'[]') FROM rec),'pending_at',(SELECT captured_at FROM pend),'pending_estimate',(SELECT sum((x->>'amount')::numeric) FROM p_rows),'pending_orders',(SELECT count(DISTINCT x->>'id') FROM p_rows),'pending_lines',(SELECT count(*) FROM p_rows))
 INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wms_native_tiktok_finance_summary_v1(date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_native_tiktok_finance_summary_v1(date,date) TO authenticated;
CREATE OR REPLACE FUNCTION public.wms_native_archive_reserve_v1(p_path text, p_bytes bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE used bigint;
BEGIN
 IF p_bytes NOT BETWEEN 1 AND 5242880 OR p_path !~ '^(shopee/418930528/(ads/[0-9a-f]{64}[.]csv|settlement/[0-9a-f]{64}[.]xlsx)|shopee/primahijaboutfit/settlement/[0-9a-f]{64}[.]xlsx|tiktok/hi[.]prima/(tiktok_income|tiktok_onhold)/[0-9a-f]{64}[.]xlsx)$' THEN RAISE EXCEPTION 'Arsip tidak valid';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('marketplace-import-private-cap',0));
 IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='marketplace-import-private' AND name=p_path) THEN RETURN true;END IF;
 DELETE FROM wms_native_import_private.archive_reservation WHERE expires_at<now();
 IF EXISTS(SELECT 1 FROM wms_native_import_private.archive_reservation WHERE path=p_path AND bytes=p_bytes) THEN RETURN true;END IF;
 SELECT coalesce(sum(coalesce((metadata->>'size')::bigint,0)),0) INTO used FROM storage.objects WHERE bucket_id='marketplace-import-private';
 SELECT used+coalesce(sum(r.bytes),0) INTO used FROM wms_native_import_private.archive_reservation r WHERE NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='marketplace-import-private' AND o.name=r.path);
 IF used+p_bytes>104857600 THEN RETURN false;END IF;
 INSERT INTO wms_native_import_private.archive_reservation(path,bytes,expires_at) VALUES(p_path,p_bytes,now()+interval '15 minutes') ON CONFLICT(path) DO UPDATE SET bytes=excluded.bytes,expires_at=excluded.expires_at;
 RETURN true;
END $function$
;
REVOKE ALL ON FUNCTION public.wms_native_archive_reserve_v1(text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_native_archive_reserve_v1(text,bigint) TO service_role;
