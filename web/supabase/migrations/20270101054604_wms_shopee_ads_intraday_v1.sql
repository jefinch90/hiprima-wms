-- Candidate only: separate intraday observations; existing H-1/period summaries unchanged.
CREATE TABLE IF NOT EXISTS wms_ads_private.shopee_ads_intraday_v1(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 account text NOT NULL CHECK(account='shopee - hi.prima'),
 report_day date NOT NULL,
 captured_at timestamptz NOT NULL,
 hour smallint NOT NULL CHECK(hour BETWEEN 0 AND 23),
 source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[0-9a-f]{64}$'),
 coverage text NOT NULL CHECK(coverage IN ('complete','partial')),
 rejected_rows integer NOT NULL DEFAULT 0 CHECK(rejected_rows>=0),
 data jsonb NOT NULL CHECK(jsonb_typeof(data)='object'),
 CHECK((captured_at AT TIME ZONE 'Asia/Jakarta')::date=report_day),
 CHECK(extract(hour from captured_at AT TIME ZONE 'Asia/Jakarta')=hour),
 UNIQUE(account,report_day,source_sha256)
);
ALTER TABLE wms_ads_private.shopee_ads_intraday_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_ads_private.shopee_ads_intraday_v1 FROM PUBLIC,anon,authenticated;
-- Native read on existing schema, no client insert/update/delete.
CREATE INDEX IF NOT EXISTS shopee_ads_intraday_day_hour_v1 ON wms_ads_private.shopee_ads_intraday_v1(account,report_day,hour,captured_at DESC);

CREATE OR REPLACE FUNCTION wms_ads_private.intraday_metrics_v1(m jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE k text; v jsonb; val numeric; out0 jsonb='{}';
BEGIN
 IF jsonb_typeof(m) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Metrics object required'; END IF;
 FOREACH k IN ARRAY ARRAY['spend','gmv','direct_gmv','conv','direct_conv','orders','units','impressions','clicks'] LOOP
  v:=m->k;
  IF v IS NULL OR v='null'::jsonb THEN out0:=out0||jsonb_build_object(k,NULL);CONTINUE; END IF;
  IF jsonb_typeof(v)<>'number' THEN RAISE EXCEPTION 'Invalid metric %',k;END IF;
  val:=(v#>>'{}')::numeric;
  IF val<0 OR val>9007199254740991 OR trunc(val)<>val THEN RAISE EXCEPTION 'Invalid metric %',k;END IF;
  out0:=out0||jsonb_build_object(k,val);
 END LOOP;
 IF (out0->>'direct_gmv')::numeric>(out0->>'gmv')::numeric+3 OR (out0->>'direct_conv')::numeric>(out0->>'conv')::numeric THEN RAISE EXCEPTION 'Invalid direct metric';END IF;
 RETURN out0;
END $$;
REVOKE ALL ON FUNCTION wms_ads_private.intraday_metrics_v1(jsonb) FROM PUBLIC,anon,authenticated;

-- Trusted collector only. Source timestamp is observed time, not a synthetic hour label.
-- Unusable campaign rows are rejected individually; good rows and valid aggregate survive.
CREATE OR REPLACE FUNCTION wms_ads_private.record_intraday_v1(p_day date,p_captured_at timestamptz,p_hash text,p_complete boolean,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE raw jsonb; clean jsonb='[]'; rejected int=0; seen text[]='{}'; c_id text; k text; val jsonb;
 total jsonb; normalized jsonb; campaign jsonb; v_hour smallint; state0 text; written bigint; wallet numeric; total_valid boolean=true; spend_sum numeric; gmv_sum numeric; full_rows int; round_tol int;
BEGIN
 IF p_day IS NULL OR p_captured_at IS NULL OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR (p_captured_at AT TIME ZONE 'Asia/Jakarta')::date<>p_day OR p_captured_at>now()+interval '5 minutes' THEN RAISE EXCEPTION 'Invalid source metadata';END IF;
 v_hour:=extract(hour from p_captured_at AT TIME ZONE 'Asia/Jakarta')::smallint;
 SELECT id INTO written FROM wms_ads_private.shopee_ads_intraday_v1 WHERE account='shopee - hi.prima' AND report_day=p_day AND source_sha256=p_hash;
 IF written IS NOT NULL THEN RETURN jsonb_build_object('status','duplicate','id',written); END IF;
 BEGIN total:=wms_ads_private.intraday_metrics_v1(p_data->'total'); EXCEPTION WHEN OTHERS THEN total:=wms_ads_private.intraday_metrics_v1('{}'::jsonb);total_valid:=false; END;
 IF jsonb_typeof(p_data->'campaigns') IS DISTINCT FROM 'array' OR jsonb_array_length(p_data->'campaigns')>1000 THEN RAISE EXCEPTION 'Invalid campaign array';END IF;
 FOR raw IN SELECT value FROM jsonb_array_elements(p_data->'campaigns') LOOP
  BEGIN
   IF jsonb_typeof(raw) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid campaign object'; END IF;
   c_id:=raw->>'id';
   IF c_id IS NULL OR c_id !~ '^[A-Za-z0-9_.:-]{1,100}$' OR c_id=ANY(seen) OR coalesce(length(raw->>'name'),0) NOT BETWEEN 1 AND 300 OR coalesce(raw->>'kind','') NOT IN ('individual','group','auto_total') OR coalesce(length(raw->>'status'),0) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Invalid campaign identity'; END IF;
   campaign:=jsonb_build_object('id',c_id,'name',raw->>'name','kind',raw->>'kind','status',raw->>'status','metrics',wms_ads_private.intraday_metrics_v1(raw->'metrics'));
   FOREACH k IN ARRAY ARRAY['target_roas','daily_budget','baseline_roas_7d','min_direct_roas','approved_budget_remaining','normal_budget'] LOOP
    val:=raw->k;
    IF val IS NOT NULL AND val<>'null'::jsonb THEN
      IF jsonb_typeof(val)<>'number' OR (val#>>'{}')::numeric<0 OR (val#>>'{}')::numeric>9007199254740991 THEN RAISE EXCEPTION 'Invalid setting %',k;END IF;
      IF k IN ('daily_budget','approved_budget_remaining','normal_budget') AND trunc((val#>>'{}')::numeric)<>(val#>>'{}')::numeric THEN RAISE EXCEPTION 'Invalid amount'; END IF;
    END IF;
    campaign:=campaign||jsonb_build_object(k,val);
   END LOOP;
   FOREACH k IN ARRAY ARRAY['budget_unlimited','learning','dynamic_budget','promo_automation','changed_today'] LOOP
     val:=raw->k;
     IF val IS NOT NULL AND val<>'null'::jsonb AND jsonb_typeof(val)<>'boolean' THEN RAISE EXCEPTION 'Invalid %',k;END IF;
     campaign:=campaign||jsonb_build_object(k,val);
   END LOOP;
   IF coalesce(raw->>'stock_gate','unknown') NOT IN ('ok','low','out','unknown') OR coalesce(raw->>'margin_gate','unknown') NOT IN ('ok','risk','unknown') THEN RAISE EXCEPTION 'Invalid gate';END IF;
   IF raw->>'normal_budget_at' IS NOT NULL THEN
     IF (raw->>'normal_budget_at')::timestamptz>=p_captured_at THEN RAISE EXCEPTION 'Invalid baseline timestamp'; END IF;
     campaign:=campaign||jsonb_build_object('normal_budget_at',(raw->>'normal_budget_at')::timestamptz);
   ELSE campaign:=campaign||jsonb_build_object('normal_budget_at',NULL);END IF;
   campaign:=campaign||jsonb_build_object('stock_gate',coalesce(raw->>'stock_gate','unknown'),'margin_gate',coalesce(raw->>'margin_gate','unknown'));
   seen:=array_append(seen,c_id);clean:=clean||jsonb_build_array(campaign);
  EXCEPTION WHEN OTHERS THEN rejected:=rejected+1;
  END;
 END LOOP;
 IF p_data->'wallet_balance' IS NOT NULL AND p_data->'wallet_balance'<>'null'::jsonb THEN
  IF jsonb_typeof(p_data->'wallet_balance')='number' THEN wallet:=(p_data->>'wallet_balance')::numeric; IF wallet<0 OR wallet>9007199254740991 OR trunc(wallet)<>wallet THEN wallet:=NULL; END IF;END IF;
 END IF;
 SELECT sum((v->'metrics'->>'spend')::numeric),sum((v->'metrics'->>'gmv')::numeric),count(*) FILTER(WHERE v->'metrics'->>'spend' IS NOT NULL AND v->'metrics'->>'gmv' IS NOT NULL)
 INTO spend_sum,gmv_sum,full_rows FROM jsonb_array_elements(clean) AS v;
 round_tol:=ceil((jsonb_array_length(clean)+1)/2.0)::integer;
 state0:=CASE WHEN p_complete AND total_valid AND rejected=0 AND full_rows=jsonb_array_length(clean)
 AND total->>'spend' IS NOT NULL AND total->>'gmv' IS NOT NULL AND abs(coalesce(spend_sum,0)-(total->>'spend')::numeric)<=round_tol AND abs(coalesce(gmv_sum,0)-(total->>'gmv')::numeric)<=round_tol
 THEN 'complete' ELSE 'partial' END;
 normalized:=jsonb_build_object('source','seller_center_snapshot','hour',v_hour,'captured_at',p_captured_at,'coverage',state0,'total',total,'campaigns',clean,'traffic_approx',CASE WHEN p_data->'traffic_approx'='false'::jsonb THEN false ELSE true END,'wallet_balance',wallet);
 INSERT INTO wms_ads_private.shopee_ads_intraday_v1(account,report_day,captured_at,hour,source_sha256,coverage,rejected_rows,data)
 VALUES('shopee - hi.prima',p_day,p_captured_at,v_hour,p_hash,state0,rejected,normalized)
 ON CONFLICT(account,report_day,source_sha256) DO NOTHING RETURNING id INTO written;
 RETURN jsonb_build_object('status',CASE WHEN written IS NULL THEN 'duplicate' ELSE 'stored' END,'id',written,'accepted_campaigns',jsonb_array_length(clean),'rejected_campaigns',rejected,'coverage',state0);
END $$;
REVOKE ALL ON FUNCTION wms_ads_private.record_intraday_v1(date,timestamptz,text,boolean,jsonb) FROM PUBLIC,anon,authenticated;
-- Same exact verified authorization gate as protected Ads snapshot. No exposure of the private table.
CREATE OR REPLACE FUNCTION public.wms_shopee_ads_intraday_v1(p_day date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE uid uuid:=auth.uid(); role0 text; compare_day date; days0 jsonb; obs jsonb; comp jsonb;
BEGIN
 SELECT role::text INTO role0 FROM public.profiles WHERE id=uid AND is_active;
 IF uid IS NULL OR role0 IS NULL OR role0 NOT IN ('owner','admin','operational_manager','sales_coordinator')
 OR NOT coalesce(public.wms_v675_financial_read(),false)
 OR coalesce(public.wms_sales_performance_access_v1()->>'supervisor','false')<>'true'
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses analisis Ads ditolak'; END IF;
 IF p_day IS NULL OR p_day>(now() AT TIME ZONE 'Asia/Jakarta')::date THEN RAISE EXCEPTION 'Tanggal tidak valid'; END IF;
 SELECT max(report_day) INTO compare_day FROM wms_ads_private.shopee_ads_intraday_v1
 WHERE account='shopee - hi.prima' AND report_day<p_day AND extract(day from report_day)=extract(month from report_day);
 SELECT coalesce(jsonb_agg(report_day ORDER BY report_day DESC),'[]') INTO days0 FROM
 (SELECT DISTINCT report_day FROM wms_ads_private.shopee_ads_intraday_v1 WHERE account='shopee - hi.prima' ORDER BY report_day DESC LIMIT 36) d;
 SELECT coalesce(jsonb_agg(data ORDER BY hour),'[]') INTO obs FROM
 (SELECT DISTINCT ON(hour) hour,data FROM wms_ads_private.shopee_ads_intraday_v1 WHERE account='shopee - hi.prima' AND report_day=p_day ORDER BY hour,(coverage='complete') DESC,captured_at DESC,id DESC) a;
 SELECT coalesce(jsonb_agg(data ORDER BY hour),'[]') INTO comp FROM
 (SELECT DISTINCT ON(hour) hour,data FROM wms_ads_private.shopee_ads_intraday_v1 WHERE account='shopee - hi.prima' AND report_day=compare_day ORDER BY hour,(coverage='complete') DESC,captured_at DESC,id DESC) a;
 RETURN jsonb_build_object('version',1,'account','shopee - hi.prima','scope','product_ads','timezone','Asia/Jakarta','report_day',p_day,'available_days',days0,'observations',obs,'comparison_day',compare_day,'comparison_observations',comp);
END $$;
REVOKE ALL ON FUNCTION public.wms_shopee_ads_intraday_v1(date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_shopee_ads_intraday_v1(date) TO authenticated;
