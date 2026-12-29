-- Monthly business-channel KPI targets. Uses existing target and audit tables;
-- kpi:* is a separate namespace from existing per-account and POS targets.
CREATE FUNCTION public.wms_sales_kpi_monthly_target_v1(p_month date,p_op text DEFAULT 'get',p_targets jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid(); role0 text; e date; before0 jsonb; result0 jsonb; k text; lab text; v bigint;
BEGIN
 SELECT role::text INTO role0 FROM public.profiles WHERE id=a AND is_active;
 IF role0 IS NULL OR role0 NOT IN ('owner','admin','operational_manager','sales_coordinator')
    OR coalesce(public.wms_sales_performance_access_v1()->>'supervisor','false')<>'true' THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Akses target KPI ditolak';
 END IF;
 IF p_month IS NULL OR p_month<date '2020-01-01' OR extract(day from p_month)<>1 OR p_month>date_trunc('month',current_date)::date+interval '1 year'
 THEN RAISE EXCEPTION 'Pilih bulan target yang sah'; END IF;
 e:=(p_month+interval '1 month' - interval '1 day')::date;
 IF p_op='set' THEN
  IF role0<>'owner' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Target KPI hanya dapat diubah Owner'; END IF;
  IF jsonb_typeof(p_targets) IS DISTINCT FROM 'object' OR octet_length(p_targets::text)>2500 OR
   (SELECT count(*) FROM jsonb_object_keys(p_targets))<>6 THEN RAISE EXCEPTION 'Isi keenam target channel'; END IF;
  FOR k,lab IN SELECT * FROM (VALUES('shopee','Shopee'),('tiktok','TikTok Shop'),('store','Offline Reguler'),('whatsapp','WhatsApp'),('website','Website'),('clearance','Clearance Offline')) q(k,lab) LOOP
   IF jsonb_typeof(p_targets->k) IS DISTINCT FROM 'number' OR coalesce(p_targets->>k,'') !~ '^[1-9][0-9]{0,14}$'
     OR (p_targets->>k)::numeric>100000000000000 THEN RAISE EXCEPTION 'Target % tidak sah',lab; END IF;
  END LOOP;
  PERFORM pg_advisory_xact_lock(hashtextextended('wms-sales-kpi:'||p_month::text,0));
  SELECT coalesce(jsonb_object_agg(channel,amount),'{}') INTO before0 FROM public.wms_sales_target_v1
    WHERE date_from=p_month AND date_to=e AND channel IN ('kpi:shopee','kpi:tiktok','kpi:store','kpi:whatsapp','kpi:website','kpi:clearance');
  FOR k,lab IN SELECT * FROM (VALUES('shopee','Shopee'),('tiktok','TikTok Shop'),('store','Offline Reguler'),('whatsapp','WhatsApp'),('website','Website'),('clearance','Clearance Offline')) q(k,lab) LOOP
   v:=(p_targets->>k)::bigint;
   INSERT INTO public.wms_sales_target_v1(channel,label,date_from,date_to,amount,changed_by)
   VALUES('kpi:'||k,lab,p_month,e,v,a)
   ON CONFLICT(channel,date_from,date_to) DO UPDATE SET label=excluded.label,amount=excluded.amount,changed_by=a,changed_at=clock_timestamp();
  END LOOP;
  INSERT INTO public.wms_sales_config_history_v1(actor,action,detail)
  VALUES(a,'kpi_monthly_target_set',jsonb_build_object('month',p_month,'previous',before0,'targets',p_targets));
 ELSIF p_op IS DISTINCT FROM 'get' THEN RAISE EXCEPTION 'Tindakan target KPI tidak sah';
 END IF;
 SELECT jsonb_object_agg(q.k,t.amount) INTO result0 FROM
  (VALUES('shopee'),('tiktok'),('store'),('whatsapp'),('website'),('clearance')) q(k)
 LEFT JOIN public.wms_sales_target_v1 t ON t.channel='kpi:'||q.k AND t.date_from=p_month AND t.date_to=e;
 RETURN jsonb_build_object('month',p_month,'end',e,'can_edit',role0='owner','targets',result0);
END $f$;
REVOKE ALL ON FUNCTION public.wms_sales_kpi_monthly_target_v1(date,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_sales_kpi_monthly_target_v1(date,text,jsonb) TO authenticated;
