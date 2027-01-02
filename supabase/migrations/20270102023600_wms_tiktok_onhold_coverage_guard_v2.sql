-- Preserve historical TikTok Onhold evidence when a structurally valid export has incomplete coverage.
-- A missing reference is not proof of release. Only unique, positive normal-order native release totals resolve missing references.
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('tiktok - hi.prima:tiktok_onhold',0));

CREATE TABLE IF NOT EXISTS wms_native_import_private.tiktok_onhold_guard_v2 (
 batch_id uuid PRIMARY KEY REFERENCES wms_native_import_private.batch(id),
 reference_batch_id uuid REFERENCES wms_native_import_private.batch(id),
 decision text NOT NULL CHECK(decision IN ('accepted','coverage_partial','structural_partial','stale_or_conflict','unchanged')),
 coverage jsonb NOT NULL DEFAULT '{}'::jsonb,
 checked_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE wms_native_import_private.tiktok_onhold_guard_v2 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_native_import_private.tiktok_onhold_guard_v2 FROM PUBLIC,anon,authenticated;

-- Compare with the most recent observation of each previously seen reference/date:
-- the last defensible reference plus valid rows archived in intervening partial files.
-- No sums across snapshots are added. All comparisons use the canonical complete native release-day ledger.
CREATE OR REPLACE FUNCTION wms_native_import_private.tiktok_onhold_compare_v2(acct text, ref_id uuid, candidate_id uuid, evidence_to date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO '' AS $$
 WITH bounds AS (
  SELECT c.generated_at candidate_at,c.imported_at candidate_imported_at,r.generated_at reference_at,
   coalesce(evidence_to,(c.generated_at AT TIME ZONE 'Asia/Jakarta')::date) evidence_day
  FROM wms_native_import_private.batch c LEFT JOIN wms_native_import_private.batch r ON r.id=ref_id AND r.account=acct AND r.report='tiktok_onhold'
  WHERE c.id=candidate_id AND c.account=acct AND c.report='tiktok_onhold'
 ), prior_rows AS MATERIALIZED (
  SELECT b.id,b.generated_at,b.imported_at,i.payload x
  FROM bounds z JOIN wms_native_import_private.batch b ON b.account=acct AND b.report='tiktok_onhold'
   AND b.generated_at<z.candidate_at AND b.imported_at<=z.candidate_imported_at AND (z.reference_at IS NULL OR b.generated_at>=z.reference_at)
  JOIN wms_native_import_private.row_item i ON i.batch_id=b.id
 ), observed_groups AS (
  SELECT id,generated_at,imported_at,x->>'id' ref,(x->>'order_date')::date od,sum((x->>'amount')::numeric) amt,
   min(x->>'source') src,
   count(DISTINCT x->>'source')<=1 AND (count(x->>'source')=0 OR count(x->>'source')=count(*)) source_ok,
   bool_and(x->>'kind'='Pesanan' AND coalesce((x->>'refund')::numeric,0)=0 AND NOT coalesce((x->>'zero_refund')::boolean,false) AND (x->>'amount')::numeric>=0) normal_only
  FROM prior_rows GROUP BY 1,2,3,4,5
 ), observed_source AS (
  SELECT x->>'id' ref,(x->>'order_date')::date od,min(x->>'source') known_source,count(DISTINCT x->>'source')<=1 source_ok
  FROM prior_rows GROUP BY 1,2
 ), last_observed AS (
  SELECT DISTINCT ON(ref,od) * FROM observed_groups ORDER BY ref,od,generated_at DESC,imported_at DESC,id DESC
 ), prior AS (
  SELECT l.*,s.known_source,l.source_ok AND s.source_ok unique_source,count(*) OVER(PARTITION BY l.ref) ref_dates
  FROM last_observed l JOIN observed_source s USING(ref,od)
 ), candidate_groups AS (
  SELECT i.payload->>'id' ref,(i.payload->>'order_date')::date od,min(i.payload->>'source') src,
   count(DISTINCT i.payload->>'source')<=1 AND (count(i.payload->>'source')=0 OR count(i.payload->>'source')=count(*)) source_ok
  FROM wms_native_import_private.row_item i WHERE i.batch_id=candidate_id GROUP BY 1,2
 ), candidate AS (
  SELECT c.*,count(*) OVER(PARTITION BY c.ref) ref_dates FROM candidate_groups c
 ), missing AS MATERIALIZED (
  SELECT p.*,EXISTS(SELECT 1 FROM candidate c WHERE c.ref=p.ref) candidate_conflict
  FROM prior p LEFT JOIN candidate c USING(ref,od)
  WHERE NOT coalesce(p.ref_dates=1 AND p.unique_source AND c.ref_dates=1 AND c.source_ok
   AND (p.known_source IS NULL OR c.src IS NULL OR p.known_source=c.src),false)
 ), missing_ids AS (
  SELECT ref,min((generated_at AT TIME ZONE 'Asia/Jakarta')::date) first_day FROM missing GROUP BY ref
 ), ledger_groups AS (
  SELECT i.payload->>'id' ref,(i.payload->>'order_date')::date od,sum((i.payload->>'amount')::numeric) amt,
   min(i.payload->>'source') src,count(DISTINCT i.payload->>'source') sources,
   bool_and(i.payload->>'source' IN ('TikTok Shop','Tokopedia') AND i.payload->>'kind'='Pesanan'
    AND coalesce((i.payload->>'refund')::numeric,0)=0 AND NOT coalesce((i.payload->>'zero_refund')::boolean,false)
    AND (i.payload->>'amount')::numeric>=0) normal_only,
   bool_and(i.payload->>'source' IN ('TikTok Shop','Tokopedia')) valid_source
  FROM bounds z JOIN wms_native_import_private.tiktok_release_day d ON d.account=acct AND d.release_day<=z.evidence_day
   AND d.release_day>=(SELECT min(first_day) FROM missing_ids)
  JOIN wms_native_import_private.row_item i ON i.batch_id=d.batch_id AND (i.payload->>'release_date')::date=d.release_day
  JOIN missing_ids k ON k.ref=i.payload->>'id' AND d.release_day>=k.first_day
  GROUP BY 1,2
 ), ledger AS (
  SELECT l.*,count(*) OVER(PARTITION BY l.ref) ref_dates FROM ledger_groups l
 ), matched AS (
  SELECT m.*,coalesce(NOT m.candidate_conflict AND m.ref_dates=1 AND m.unique_source AND l.ref_dates=1
    AND l.sources=1 AND l.valid_source AND (m.known_source IS NULL OR m.known_source=l.src) AND m.amt=l.amt,false) exact_match,
   coalesce(NOT m.candidate_conflict AND m.ref_dates=1 AND m.unique_source AND l.ref_dates=1
    AND l.sources=1 AND l.valid_source AND (m.known_source IS NULL OR m.known_source=l.src) AND m.amt=l.amt
    AND m.amt>0 AND m.normal_only AND l.normal_only,false) safely_released
  FROM missing m LEFT JOIN ledger l USING(ref,od)
 )
 SELECT jsonb_build_object(
  'prior_refs',(SELECT count(*) FROM prior),
  'missing_refs',count(*),'missing_amount',coalesce(sum(amt),0),
  'exact_match_refs',count(*) FILTER(WHERE exact_match),'exact_match_amount',coalesce(sum(amt) FILTER(WHERE exact_match),0),
  'safe_released_refs',count(*) FILTER(WHERE safely_released),'safe_released_amount',coalesce(sum(amt) FILTER(WHERE safely_released),0),
  'unresolved_refs',count(*) FILTER(WHERE NOT safely_released),'unresolved_amount',coalesce(sum(amt) FILTER(WHERE NOT safely_released),0),
  'evidence_through',(SELECT evidence_day FROM bounds)
 ) FROM matched
$$;

-- Legacy snapshots are classified read-only: older releases were accepted by row count alone.
-- Once this guard posts a new reference, that decision is stored; only pre-guard history needs replay.
CREATE OR REPLACE FUNCTION wms_native_import_private.tiktok_onhold_legacy_v2(acct text)
RETURNS TABLE(batch_id uuid,reference_batch_id uuid,decision text,coverage jsonb)
LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
DECLARE x record; r_id uuid; r_gen timestamptz; m jsonb;
BEGIN
 FOR x IN SELECT b.id,b.generated_at FROM wms_native_import_private.batch b
  WHERE b.account=acct AND b.report='tiktok_onhold' AND b.status IN ('complete','unchanged') AND b.exception_count=0 AND b.source_count>0
   AND NOT EXISTS(SELECT 1 FROM wms_native_import_private.tiktok_onhold_guard_v2 g WHERE g.batch_id=b.id)
   AND NOT EXISTS(SELECT 1 FROM wms_native_import_private.issue i WHERE i.batch_id=b.id)
   AND (SELECT count(*) FROM wms_native_import_private.row_item i WHERE i.batch_id=b.id)=b.source_count
  ORDER BY b.generated_at,b.imported_at,b.id
 LOOP
  batch_id:=x.id;reference_batch_id:=r_id;
  IF r_gen IS NOT NULL AND x.generated_at<=r_gen THEN
   decision:='unchanged';coverage:='{}'::jsonb;
  ELSE
   m:=wms_native_import_private.tiktok_onhold_compare_v2(acct,r_id,x.id,(x.generated_at AT TIME ZONE 'Asia/Jakarta')::date);
   coverage:=m;
   IF (m->>'unresolved_refs')::bigint=0 THEN decision:='accepted';r_id:=x.id;r_gen:=x.generated_at;
   ELSE decision:='coverage_partial';END IF;
  END IF;
  RETURN NEXT;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION wms_native_import_private.tiktok_onhold_reference_v2(acct text)
RETURNS uuid LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
DECLARE ref_id uuid;
BEGIN
 SELECT g.batch_id INTO ref_id FROM wms_native_import_private.tiktok_onhold_guard_v2 g
 JOIN wms_native_import_private.batch b ON b.id=g.batch_id
 WHERE b.account=acct AND b.report='tiktok_onhold' AND g.decision='accepted'
 ORDER BY b.generated_at DESC,b.imported_at DESC,b.id DESC LIMIT 1;
 IF ref_id IS NOT NULL THEN RETURN ref_id;END IF;
 SELECT l.batch_id INTO ref_id FROM wms_native_import_private.tiktok_onhold_legacy_v2(acct) l
 JOIN wms_native_import_private.batch b ON b.id=l.batch_id WHERE l.decision='accepted'
 ORDER BY b.generated_at DESC,b.imported_at DESC,b.id DESC LIMIT 1;
 RETURN ref_id;
END $$;

-- Keep the latest observed file and the defensible reference separate; never add historical unresolved amounts to current pending.
CREATE OR REPLACE FUNCTION wms_native_import_private.tiktok_onhold_summary_v2(acct text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
DECLARE ref_id uuid; latest record; reference0 record; latest_amt numeric; latest_rows bigint;latest_refs bigint;ref_amt numeric;ref_rows bigint;ref_refs bigint;metrics jsonb:='{}'::jsonb;state0 text;
BEGIN
 ref_id:=wms_native_import_private.tiktok_onhold_reference_v2(acct);
 SELECT b.id,b.generated_at INTO latest FROM wms_native_import_private.batch b
 WHERE b.account=acct AND b.report='tiktok_onhold'
 ORDER BY b.generated_at DESC,(b.id IS NOT DISTINCT FROM ref_id) DESC,b.imported_at DESC,b.id DESC LIMIT 1;
 IF NOT FOUND THEN RETURN jsonb_build_object('state','unavailable');END IF;
 SELECT b.id,b.generated_at INTO reference0 FROM wms_native_import_private.batch b WHERE b.id=ref_id;
 SELECT sum((i.payload->>'amount')::numeric),count(*),count(DISTINCT i.payload->>'id') INTO latest_amt,latest_rows,latest_refs
 FROM wms_native_import_private.row_item i WHERE i.batch_id=latest.id;
 IF ref_id IS NOT NULL THEN
  SELECT sum((i.payload->>'amount')::numeric),count(*),count(DISTINCT i.payload->>'id') INTO ref_amt,ref_rows,ref_refs
  FROM wms_native_import_private.row_item i WHERE i.batch_id=ref_id;
 END IF;
 state0:=CASE WHEN latest.id=ref_id THEN 'complete' ELSE 'partial' END;
 IF state0='partial' THEN
  metrics:=wms_native_import_private.tiktok_onhold_compare_v2(acct,ref_id,latest.id,greatest((now() AT TIME ZONE 'Asia/Jakarta')::date,(latest.generated_at AT TIME ZONE 'Asia/Jakarta')::date));
 END IF;
 RETURN jsonb_build_object('state',state0,'latest_batch_id',latest.id,'latest_at',latest.generated_at,'latest_amount',latest_amt,'latest_rows',latest_rows,'latest_refs',latest_refs,
  'reference_batch_id',ref_id,'reference_at',reference0.generated_at,'reference_amount',ref_amt,'reference_rows',ref_rows,'reference_refs',ref_refs)||metrics;
END $$;

REVOKE ALL ON FUNCTION wms_native_import_private.tiktok_onhold_compare_v2(text,uuid,uuid,date),wms_native_import_private.tiktok_onhold_legacy_v2(text),wms_native_import_private.tiktok_onhold_reference_v2(text),wms_native_import_private.tiktok_onhold_summary_v2(text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.wms_native_tiktok_post_v1(p_actor uuid, p_sha text, p_name text, p_archive text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE actor_role text; acct text:=p->>'account'; report0 text:=p->>'report'; lo date:=(p->>'from')::date;hi date:=(p->>'to')::date;gen timestamptz:=(p->>'generated')::timestamptz;
 n int:=(p->>'actual')::int; k int; e int; rid uuid; duplicate_rows int:=0; conflict_rows int:=0; accepted_rows int:=0; st text; full0 boolean; d0 date; prior record; dayhash text;total0 numeric;rowcount0 int;rowid int; bankerr int:=0; evt jsonb; err text; um bigint; guard_reference uuid; guard_reference_gen timestamptz; guard_metrics jsonb:='{}'::jsonb; guard_decision text; has_prior boolean;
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
 IF rid IS NOT NULL THEN
  -- An exact replay never writes again; retain the actionable coverage warning for an already archived partial Onhold.
  IF report0='tiktok_onhold' THEN
   SELECT g.decision,g.coverage INTO guard_decision,guard_metrics FROM wms_native_import_private.tiktok_onhold_guard_v2 g WHERE g.batch_id=rid;
   IF NOT FOUND THEN SELECT l.decision,l.coverage INTO guard_decision,guard_metrics FROM wms_native_import_private.tiktok_onhold_legacy_v2(acct) l WHERE l.batch_id=rid;END IF;
   IF guard_decision IN ('coverage_partial','structural_partial') THEN RETURN jsonb_build_object('status','duplicate','batch_id',rid,'accepted',0,'duplicates',n,'exceptions',0,'coverage',jsonb_build_object('state',guard_decision)||guard_metrics);END IF;
  END IF;
  RETURN jsonb_build_object('status','duplicate','batch_id',rid,'accepted',0,'duplicates',n,'exceptions',0);
 END IF;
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
  has_prior:=FOUND;
  guard_reference:=wms_native_import_private.tiktok_onhold_reference_v2(acct);
  SELECT b.generated_at INTO guard_reference_gen FROM wms_native_import_private.batch b WHERE b.id=guard_reference;
  IF full0 THEN
   IF (NOT has_prior OR gen>prior.captured_at) AND (guard_reference_gen IS NULL OR gen>guard_reference_gen) THEN
    guard_metrics:=wms_native_import_private.tiktok_onhold_compare_v2(acct,guard_reference,rid,(gen AT TIME ZONE 'Asia/Jakarta')::date);
    IF (guard_metrics->>'unresolved_refs')::bigint=0 THEN
     INSERT INTO wms_native_import_private.tiktok_pending_active VALUES(acct,rid,gen,dayhash) ON CONFLICT(account) DO UPDATE SET batch_id=excluded.batch_id,captured_at=excluded.captured_at,event_hash=excluded.event_hash;
     accepted_rows:=k;guard_decision:='accepted';
    ELSE
     accepted_rows:=k;guard_decision:='coverage_partial';
     INSERT INTO wms_native_import_private.issue VALUES(rid,300100,'Cakupan Onhold belum lengkap: '||(guard_metrics->>'unresolved_refs')||' referensi/tanggal lama belum terjelaskan. Baris valid tersimpan; acuan tidak ditimpa. Unggah hanya Onhold lengkap semua pesanan.');
    END IF;
   ELSIF has_prior AND prior.event_hash=dayhash THEN duplicate_rows:=k;guard_decision:='unchanged';
   ELSE conflict_rows:=k;guard_decision:='stale_or_conflict';INSERT INTO wms_native_import_private.issue VALUES(rid,200000,'Snapshot lebih lama / waktu sama dengan isi berbeda; snapshot aktif tidak ditimpa.'); END IF;
  ELSE accepted_rows:=k;guard_decision:='structural_partial';INSERT INTO wms_native_import_private.issue VALUES(rid,300000,'Snapshot parsial tersimpan; snapshot acuan sebelumnya tidak ditimpa.');END IF;
  INSERT INTO wms_native_import_private.tiktok_onhold_guard_v2(batch_id,reference_batch_id,decision,coverage)
   VALUES(rid,guard_reference,guard_decision,guard_metrics);
 END IF;
 st:=CASE WHEN NOT full0 OR conflict_rows>0 OR EXISTS(SELECT 1 FROM wms_native_import_private.issue WHERE batch_id=rid) THEN 'partial' WHEN accepted_rows=0 AND duplicate_rows>0 THEN 'unchanged' ELSE 'complete' END;
 UPDATE wms_native_import_private.batch SET accepted=accepted_rows,duplicate_count=duplicate_rows,exception_count=e+conflict_rows+bankerr,status=st WHERE id=rid;
 RETURN jsonb_build_object('status',st,'batch_id',rid,'accepted',accepted_rows,'duplicates',duplicate_rows,'exceptions',e+conflict_rows+bankerr,'from',lo,'to',hi,'summary',p->'summary') || CASE WHEN report0='tiktok_onhold' THEN jsonb_build_object('coverage',jsonb_build_object('state',guard_decision)||guard_metrics) ELSE '{}'::jsonb END;
END $function$;

CREATE OR REPLACE FUNCTION public.wms_native_tiktok_finance_summary_v1(lo date, hi date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE result jsonb; pending0 jsonb;
BEGIN
 IF coalesce(public.wms_native_import_access_v1()->>'allowed','false')<>'true' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses ditolak';END IF;
 IF lo IS NULL OR hi IS NULL OR lo>hi OR hi-lo>366 THEN RAISE EXCEPTION 'Periode tidak valid'; END IF;
 pending0:=wms_native_import_private.tiktok_onhold_summary_v2('tiktok - hi.prima');
 WITH days AS (SELECT * FROM wms_native_import_private.tiktok_release_day WHERE release_day BETWEEN lo AND hi AND account='tiktok - hi.prima'),
 ledger AS (SELECT i.payload x FROM days d JOIN wms_native_import_private.row_item i ON i.batch_id=d.batch_id AND (i.payload->>'release_date')::date=d.release_day),
 wd AS (SELECT z.payload x FROM days d JOIN wms_native_import_private.tiktok_bank_row z ON z.batch_id=d.batch_id AND (z.payload->>'date')::date=d.release_day WHERE z.payload->>'kind'='Bayaran' AND z.payload->>'status'='Ditransfer'),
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
 'shopee',(SELECT jsonb_agg(to_jsonb(shopee_accounts)) FROM shopee_accounts),'reconciliation',(SELECT coalesce(jsonb_agg(to_jsonb(rec)),'[]') FROM rec),'pending_at',CASE WHEN pending0->>'state'='complete' THEN pending0->'latest_at' ELSE NULL END,'pending_estimate',CASE WHEN pending0->>'state'='complete' THEN pending0->'latest_amount' ELSE NULL END,'pending_orders',CASE WHEN pending0->>'state'='complete' THEN pending0->'latest_refs' ELSE NULL END,'pending_lines',CASE WHEN pending0->>'state'='complete' THEN pending0->'latest_rows' ELSE NULL END,'pending_coverage',pending0)
 INTO result;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.wms_native_import_history_v1()
 RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
BEGIN
 IF coalesce(public.wms_native_import_access_v1()->>'allowed','false')<>'true' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses impor ditolak';END IF;
 RETURN (
 WITH legacy AS MATERIALIZED (SELECT * FROM wms_native_import_private.tiktok_onhold_legacy_v2('tiktok - hi.prima')),
 coverage AS (
  SELECT g.batch_id,g.decision,g.coverage,false legacy FROM wms_native_import_private.tiktok_onhold_guard_v2 g
  UNION ALL SELECT l.batch_id,l.decision,l.coverage,true legacy FROM legacy l
 )
 SELECT coalesce(jsonb_agg(x ORDER BY imported_at DESC),'[]') FROM
 (SELECT b.id,b.account,b.report,b.period_type,b.period_from,b.period_to,b.source_file,b.source_count,b.accepted,b.duplicate_count,b.exception_count,
 CASE WHEN c.decision='coverage_partial' THEN 'partial' ELSE b.status END status,b.imported_at,
 CASE WHEN c.decision IS NOT NULL THEN jsonb_build_object('state',c.decision)||c.coverage ELSE NULL END coverage,
 (SELECT count(*)::int FROM wms_native_import_private.settlement_queue q WHERE q.batch_id=b.id AND q.status='waiting') waiting_count,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('line',i.line_no,'reason',i.reason) ORDER BY line_no),'[]') FROM (
 SELECT i.line_no,i.reason FROM wms_native_import_private.issue i WHERE i.batch_id=b.id
 UNION ALL SELECT q.line_no,q.reason FROM wms_native_import_private.settlement_queue q WHERE q.batch_id=b.id AND q.status IN ('waiting','conflict')
 UNION ALL SELECT 300100,'Cakupan Onhold belum lengkap: '||(c.coverage->>'unresolved_refs')||' referensi/tanggal lama belum terjelaskan. Baris valid tersimpan; acuan tidak ditimpa. Unggah hanya Onhold lengkap semua pesanan.'
 WHERE c.decision='coverage_partial' AND c.legacy ORDER BY line_no LIMIT 100) i) issues
 FROM wms_native_import_private.batch b LEFT JOIN coverage c ON c.batch_id=b.id ORDER BY b.imported_at DESC LIMIT 50) x);
END $function$;

COMMIT;

