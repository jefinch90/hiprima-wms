BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Reporting-only source. New settings tables do not write to operational ledgers.
CREATE TABLE public.wms_sales_target_v1(
 channel text NOT NULL CHECK(length(channel) BETWEEN 1 AND 200),
 label text NOT NULL CHECK(length(label) BETWEEN 1 AND 160),
 date_from date NOT NULL,date_to date NOT NULL CHECK(date_to>=date_from AND date_to-date_from<=30),
 amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 100000000000000),
 changed_by uuid NOT NULL REFERENCES public.profiles(id),changed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(channel,date_from,date_to)
);
CREATE TABLE public.wms_sales_channel_access_v1(
 profile_id uuid NOT NULL REFERENCES public.profiles(id),channel text NOT NULL CHECK(channel LIKE 'iseller:%' AND length(channel)<=200),
 enabled boolean NOT NULL,changed_by uuid NOT NULL REFERENCES public.profiles(id),changed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(profile_id,channel)
);
CREATE TABLE public.wms_sales_config_history_v1(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor uuid NOT NULL REFERENCES public.profiles(id),
 action text NOT NULL, detail jsonb NOT NULL, at_time timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wms_sales_target_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_sales_channel_access_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_sales_config_history_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_sales_target_v1,public.wms_sales_channel_access_v1,public.wms_sales_config_history_v1 FROM PUBLIC,anon,authenticated,service_role;
-- Match existing import classification; ambiguous POS/Bazar are not blended with WMS.
CREATE FUNCTION public.wms_sales_channel_v1(c text,a text,u text,title text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $f$
DECLARE raw text:=lower(btrim(coalesce(c,''))); acc text:=lower(btrim(coalesce(a,''))); usr text:=lower(btrim(coalesce(u,''))); platform text; n int;
BEGIN
 IF raw='pos' THEN
  IF btrim(coalesce(title,''))~*'^BAZAR([[:space:]]|$)' THEN RETURN jsonb_build_object('review','Bazar/kemungkinan tumpang tindih'); END IF;
  IF usr='kasir 1 store' THEN RETURN jsonb_build_object('review','Offline historis'); END IF;
  IF usr='admin online' THEN RETURN jsonb_build_object('key','iseller:whatsapp','label','WhatsApp');END IF;
  RETURN jsonb_build_object('review','POS perlu review');
 END IF;
 IF raw IN ('offline','offline store','store','event','clearance','bazar') THEN RETURN jsonb_build_object('review','Offline historis / Event');END IF;
 IF raw IN ('website','web','plugo') AND length(acc)<=120 THEN RETURN jsonb_build_object('key','iseller:website'||CASE WHEN acc<>'' THEN ':'||acc ELSE '' END,'label','Website'||CASE WHEN acc<>'' THEN ' · '||left(btrim(a),100) ELSE '' END);END IF;
 IF raw IN ('whatsapp','wa') THEN RETURN jsonb_build_object('key','iseller:whatsapp','label','WhatsApp');END IF;
 SELECT count(*),min(v.name) INTO n,platform FROM (VALUES('shopee','Shopee'),('tiktok','TikTok Shop'),('tokopedia','Tokopedia'),('lazada','Lazada')) v(pattern,name)
 WHERE strpos(CASE WHEN raw='marketplace' THEN acc ELSE raw END,v.pattern)>0;
 IF n=1 AND acc<>'' AND length(acc)<=120 THEN
  RETURN jsonb_build_object('key','iseller:'||lower(platform)||':'||acc,'label',platform||' · '||left(btrim(a),100));
 END IF;
 RETURN jsonb_build_object('review','Channel/akun perlu review');
END $f$;
REVOKE ALL ON FUNCTION public.wms_sales_channel_v1(text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_sales_performance_access_v1() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
DECLARE a uuid:=auth.uid(); who text; w uuid; supervisor boolean:=false; store boolean:=false; scopes jsonb:='[]';
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 SELECT c.warehouse_id INTO w FROM public.wms_warehouse_config c JOIN public.warehouses z ON z.id=c.warehouse_id AND z.is_active WHERE c.warehouse_key='STORE';
 supervisor:=coalesce(who IN ('owner','admin','operational_manager','sales_coordinator'),false);
 store:=supervisor OR (coalesce(who IN ('warehouse_staff','warehouse_manager'),false) AND coalesce(public.wms_can_operate(w),false));
 IF who IN ('warehouse_staff','warehouse_manager','viewer') THEN
  SELECT coalesce(jsonb_agg(channel ORDER BY channel),'[]') INTO scopes FROM public.wms_sales_channel_access_v1 WHERE profile_id=a AND enabled;
 END IF;
 RETURN jsonb_build_object('allowed',who IS NOT NULL AND (supervisor OR store OR jsonb_array_length(scopes)>0),
 'supervisor',supervisor,'owner',coalesce(who='owner',false),'store',store,'can_refill',store AND coalesce(public.wms_can_operate(w),false) AND who IN ('owner','admin','warehouse_staff','warehouse_manager','operational_manager'),'channels',scopes);
END $f$;
REVOKE ALL ON FUNCTION public.wms_sales_performance_access_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_sales_performance_access_v1() TO authenticated;

CREATE FUNCTION public.wms_sales_performance_v1(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE ac jsonb:=public.wms_sales_performance_access_v1(); w uuid; lo date; hi date; t0 timestamptz;t1 timestamptz; scope0 text; supervisor boolean; store boolean; online boolean;
 selected jsonb:='[]'; covered date[]:=ARRAY[]::date[]; batchids uuid[]:=ARRAY[]::uuid[]; import_last timestamptz; q record; last_end date; final_day date; known_batch uuid; elapsed_end date; actual_count bigint; row_unique bigint; bad_count bigint;
 import_error text;active_event uuid; event_goal jsonb; priorities jsonb; ans jsonb;
BEGIN
 IF ac->>'allowed'<>'true' OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>3000 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses Performa Penjualan ditolak';END IF;
 lo:=(p->>'from')::date; hi:=(p->>'to')::date; scope0:=coalesce(p->>'scope','all');
 supervisor:=(ac->>'supervisor')::boolean;store:=(ac->>'store')::boolean;online:=supervisor OR jsonb_array_length(ac->'channels')>0;
 IF lo IS NULL OR hi IS NULL OR lo<date '2020-01-01' OR hi-lo NOT BETWEEN 0 AND 30 OR lo>current_date OR hi>current_date+30 OR
 NOT (scope0='all' OR (scope0 IN ('offline','wms:regular','wms:event') AND store) OR (scope0='iseller' AND online) OR (scope0 LIKE 'iseller:%' AND (supervisor OR ac->'channels' ? scope0))) THEN RAISE EXCEPTION 'Pilih periode maksimal 31 hari dan channel sesuai akses';END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses z ON z.id=c.warehouse_id AND z.is_active WHERE c.warehouse_key='STORE';
 elapsed_end:=least(hi,current_date);t0:=lo::timestamp AT TIME ZONE 'Asia/Jakarta';t1:=(elapsed_end+1)::timestamp AT TIME ZONE 'Asia/Jakarta';
 IF online THEN
  SELECT id,created_at INTO known_batch,import_last FROM public.iseller_import_batches WHERE status='completed' ORDER BY period_end DESC,created_at DESC,id LIMIT 1;
  BEGIN
  FOR q IN SELECT id,period_start,period_end,expected_rows,created_at FROM public.iseller_import_batches WHERE status='completed' AND period_start<=hi AND period_end>=lo ORDER BY period_start,id LOOP
   IF q.period_start IS NULL OR q.period_end IS NULL OR q.period_end<q.period_start OR q.expected_rows IS NULL OR q.expected_rows<1 OR (last_end IS NOT NULL AND q.period_start<=last_end) THEN RAISE EXCEPTION 'Batch iSeller tumpang tindih atau metadata tidak sah; audit impor dahulu'; END IF;
   last_end:=q.period_end;
   SELECT count(*),count(DISTINCT source_row_no),count(*) FILTER(WHERE sale_date IS NULL OR sale_date<q.period_start OR sale_date>q.period_end OR net_sales IS NULL OR units_sold IS NULL OR units_returned IS NULL) INTO actual_count,row_unique,bad_count FROM public.iseller_sales_daily WHERE import_id=q.id;
   IF actual_count<>q.expected_rows OR row_unique<>actual_count OR bad_count>0 THEN RAISE EXCEPTION 'Batch iSeller tidak lengkap; audit impor dahulu';END IF;
   -- Existing Sales Intelligence treats only dates before import-day as complete.
   final_day:=least(q.period_end,(q.created_at AT TIME ZONE 'Asia/Jakarta')::date-1,hi,current_date-1);
   IF final_day>=greatest(q.period_start,lo) THEN
    covered:=covered||ARRAY(SELECT d::date FROM generate_series(greatest(q.period_start,lo)::timestamp,final_day::timestamp,interval '1 day') d);
    batchids:=array_append(batchids,q.id); import_last:=greatest(import_last,q.created_at);
   END IF;
  END LOOP;
  EXCEPTION WHEN OTHERS THEN
   import_error:='Impor iSeller perlu ditinjau di Impor & Audit; omzet non-offline tidak ditampilkan.';covered:=ARRAY[]::date[];batchids:=ARRAY[]::uuid[];
  END;
 END IF;
 IF store THEN
 SELECT coalesce(jsonb_agg(to_jsonb(z)),'[]') INTO selected FROM (
 SELECT DISTINCT 'regular'::text mode,l.shift_id sid FROM public.pos_till_log l JOIN public.pos_till_shifts s ON s.id=l.shift_id AND s.wh_id=w
  WHERE l.wh_id=w AND l.at_time>=t0 AND l.at_time<t1 AND l.action IN ('checkout','execute')
 UNION ALL SELECT DISTINCT 'event',l.shift_id FROM public.ce_log l JOIN public.ce_shift s ON s.id=l.shift_id AND s.event=l.event JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=w
  WHERE l.stamp>=t0 AND l.stamp<t1 AND (l.action='checkout' OR EXISTS(SELECT FROM public.ce_void v WHERE v.approved=l.req))
 ) z;
 IF jsonb_array_length(selected)>200 THEN RAISE EXCEPTION 'Persempit periode: lebih dari 200 shift';END IF;
 SELECT e.id INTO active_event FROM public.pos_event_p0 e JOIN public.ce_r3_mode m ON m.event=e.id WHERE e.wh=w AND e.state='approved' AND m.phase='active' ORDER BY e.starts DESC,e.id LIMIT 1;
 IF active_event IS NOT NULL THEN
  SELECT jsonb_build_object('id',e.id,'name',e.name,'starts',e.starts,'ends',e.ends,'goal',public.wms_event_sales_target_v1(e.id),'net',coalesce((SELECT sum(t.net) FROM public.ce_tender t JOIN public.ce_log l ON l.req=t.req WHERE l.event=e.id),0)) INTO event_goal FROM public.pos_event_p0 e WHERE e.id=active_event;
  WITH keys AS MATERIALIZED (SELECT DISTINCT (j->>'id')::uuid variant,j->>'qc' qc FROM public.pos_event_p0 e CROSS JOIN LATERAL jsonb_array_elements(e.lines) j WHERE e.id=active_event AND j->'eligible'='true'::jsonb AND j->>'qc' IN ('NORMAL','DEFECT')),
  racks AS MATERIALIZED (SELECT rack,qc,reserve FROM public.ce_rack WHERE event=active_event),
  seen AS MATERIALIZED (
   SELECT sm.variant_id variant,r.qc FROM racks r JOIN public.stock_movements sm ON sm.to_location_id=r.rack WHERE sm.quantity>0
   UNION SELECT dp.variant,dp.qc FROM public.ce_display_position_v1 dp WHERE dp.event=active_event
   UNION SELECT (j->>'variant')::uuid,j->>'qc' FROM public.ce_log l CROSS JOIN LATERAL jsonb_array_elements(l.result->'items') j WHERE l.event=active_event AND l.action='checkout'
  ), status0 AS (
   SELECT k.variant,k.qc,pv.sku,b.name product,b.image_path,coalesce(d.qty_on_hand,0) display,coalesce(c.qty_on_hand,0) reserve,
    CASE WHEN tl.is_active THEN tl.code::text END tiang,
    (s.variant IS NOT NULL OR coalesce(d.qty_on_hand,0)>0) ever,
    coalesce(public.ce_correction_held_v1(active_event,k.variant,k.qc,'sell'),0)+coalesce(public.ce_correction_held_v1(active_event,k.variant,k.qc,'reserve'),0) blocked
   FROM keys k JOIN public.product_variants pv ON pv.id=k.variant JOIN public.products b ON b.id=pv.product_id
   JOIN racks r ON r.qc=k.qc LEFT JOIN public.inventory d ON d.variant_id=k.variant AND d.location_id=r.rack
   LEFT JOIN public.inventory c ON c.variant_id=k.variant AND c.location_id=r.reserve
   LEFT JOIN seen s ON s.variant=k.variant AND s.qc=k.qc LEFT JOIN public.ce_display_position_v1 dp ON dp.event=active_event AND dp.variant=k.variant AND dp.qc=k.qc LEFT JOIN public.locations tl ON tl.id=dp.location
  ), actionable AS (SELECT *,CASE WHEN NOT ever AND display=0 THEN 'never' WHEN ever AND display<=1 THEN 'refill' END kind FROM status0 WHERE reserve>0 AND blocked=0)
  SELECT jsonb_build_object('event',active_event,'never',count(*) FILTER(WHERE kind='never'),'refill',count(*) FILTER(WHERE kind='refill'),
   'rows',coalesce(jsonb_agg(to_jsonb(actionable)-'blocked'-'ever'-'variant' ORDER BY kind,reserve DESC,sku,qc) FILTER(WHERE kind IS NOT NULL),'[]')) INTO priorities FROM actionable;
 END IF;
 END IF;
 WITH sources AS MATERIALIZED (
 SELECT x.mode,public.wms_finance_shift_source_v1(x.mode,x.sid,w) doc FROM jsonb_to_recordset(selected) x(mode text,sid uuid)
 ), docs AS MATERIALIZED (
 SELECT 'wms:'||s.mode channel,(r->>'at_time')::timestamptz stamp,r FROM sources s CROSS JOIN LATERAL jsonb_array_elements(s.doc->'receipts') r WHERE (r->>'at_time')::timestamptz>=t0 AND (r->>'at_time')::timestamptz<t1
 ), wms AS MATERIALIZED (
 SELECT channel,(stamp AT TIME ZONE 'Asia/Jakarta')::date sale_day,(r->>'ledger')::numeric net,
  CASE WHEN r->>'entry'='Penjualan' THEN 1 WHEN r->>'entry'='Void' THEN -1 ELSE 0 END notes,
  CASE WHEN r->>'entry'='Koreksi tidak terhubung' OR (r->>'recorded')::numeric IS DISTINCT FROM (r->>'ledger')::numeric OR jsonb_array_length(r->'items')=0 OR (SELECT coalesce(sum((v->>'net')::numeric),0) FROM jsonb_array_elements(r->'payments') v) IS DISTINCT FROM (r->>'ledger')::numeric THEN 1 ELSE 0 END issues,
  (SELECT CASE WHEN count(*)=0 OR count(*) FILTER(WHERE j->>'qty' IS NULL)>0 THEN NULL ELSE sum((j->>'qty')::numeric) END FROM jsonb_array_elements(r->'items') j) qty
 FROM docs
 ), imported AS MATERIALIZED (
 SELECT d.sale_date sale_day,d.sku,d.product_title title,d.net_sales::numeric net,(d.units_sold-d.units_returned)::numeric qty,
  public.wms_sales_channel_v1(d.source_channel,d.source_account,d.source_user,d.product_title) ch
 FROM public.iseller_sales_daily d WHERE online AND d.import_id=ANY(batchids) AND d.sale_date=ANY(covered)
 ), isell AS MATERIALIZED (
 SELECT ch->>'key' channel,ch->>'label' label,sale_day,net,qty,sku,title FROM imported
 WHERE ch ? 'key' AND (supervisor OR ac->'channels' ? (ch->>'key'))
 ), known_channels AS (
 SELECT ch->>'key' channel,min(ch->>'label') label FROM (
  SELECT public.wms_sales_channel_v1(d.source_channel,d.source_account,d.source_user,d.product_title) ch
  FROM public.iseller_sales_daily d WHERE online AND d.import_id=known_batch
 ) q0 WHERE ch ? 'key' AND (supervisor OR ac->'channels' ? (ch->>'key')) GROUP BY ch->>'key'
 ), channel_keys AS (
 SELECT 'wms:regular' channel,'Reguler WMS' label WHERE store UNION SELECT 'wms:event','Event WMS' WHERE store
 UNION SELECT channel,min(label) FROM isell GROUP BY channel
 UNION SELECT channel,label FROM known_channels
 UNION SELECT t.channel,t.label FROM public.wms_sales_target_v1 t WHERE t.date_from=lo AND t.date_to=hi AND ((store AND t.channel IN ('wms:regular','wms:event')) OR (online AND t.channel LIKE 'iseller:%' AND (supervisor OR ac->'channels' ? t.channel)))
 UNION SELECT a0.channel,a0.channel FROM public.wms_sales_channel_access_v1 a0 WHERE a0.profile_id=auth.uid() AND a0.enabled AND NOT supervisor AND online
 ), keys AS (
 SELECT channel,min(label) FILTER(WHERE label<>channel) label FROM channel_keys GROUP BY channel
 ), daily AS (
 SELECT channel,sale_day,sum(net) net,CASE WHEN bool_or(qty IS NULL) THEN NULL ELSE sum(qty) END qty,sum(notes) notes,sum(issues) issues FROM wms GROUP BY channel,sale_day
 UNION ALL SELECT channel,sale_day,sum(net),sum(qty),NULL::bigint,0::bigint FROM isell GROUP BY channel,sale_day
 ), ctot AS (
 SELECT k.channel,coalesce(k.label,k.channel) label,CASE WHEN k.channel LIKE 'wms:%' OR cardinality(covered)>0 THEN coalesce(sum(d.net),0) END net,
 CASE WHEN (k.channel LIKE 'wms:%' OR cardinality(covered)>0) AND NOT coalesce(bool_or(d.qty IS NULL AND d.sale_day IS NOT NULL),false) THEN coalesce(sum(d.qty),0) END qty,
 CASE WHEN k.channel LIKE 'wms:%' THEN coalesce(sum(d.notes),0) END notes,coalesce(sum(d.issues),0) issues,
 CASE WHEN k.channel LIKE 'wms:%' THEN true ELSE cardinality(covered)=elapsed_end-lo+1 AND NOT EXISTS(SELECT FROM imported WHERE NOT ch ? 'key' AND ch->>'review'<>'Offline historis') END complete,
 t.amount target
 FROM keys k LEFT JOIN daily d ON d.channel=k.channel LEFT JOIN public.wms_sales_target_v1 t ON t.channel=k.channel AND t.date_from=lo AND t.date_to=hi GROUP BY k.channel,k.label,t.amount
 ), plines AS (
 SELECT d.channel,j->>'sku' sku,j->>'product' title,(j->>'line_net')::numeric value,(j->>'qty')::numeric qty FROM docs d CROSS JOIN LATERAL jsonb_array_elements(d.r->'items') j WHERE d.r->>'entry'<>'Koreksi tidak terhubung'
 UNION ALL SELECT channel,sku,title,net,qty FROM isell
 ), product0 AS (
 SELECT CASE WHEN pv.id IS NOT NULL THEN pv.id::text ELSE pl.channel||':'||coalesce(nullif(pl.sku,''),'(tanpa SKU)')||':'||coalesce(pl.title,'') END key,
 coalesce(pv.sku,pl.sku,'Tanpa SKU') sku,coalesce(b.name,pl.title,'Produk tidak terpetakan') product,b.image_path,pl.value,pl.qty
 FROM plines pl LEFT JOIN public.product_variants pv ON pv.sku=pl.sku LEFT JOIN public.products b ON b.id=pv.product_id
 WHERE scope0='all' OR (scope0='offline' AND pl.channel LIKE 'wms:%') OR (scope0='iseller' AND pl.channel LIKE 'iseller:%') OR scope0=pl.channel
 ), pagg AS (
 SELECT key,min(sku) sku,min(product) product,min(image_path) image_path,sum(value) value,sum(qty) qty FROM product0 GROUP BY key HAVING count(*) FILTER(WHERE value IS NULL OR qty IS NULL)=0
 ), thresholds AS (
 SELECT percentile_cont(0.5) WITHIN GROUP(ORDER BY value) FILTER(WHERE value>0) mv,percentile_cont(0.5) WITHIN GROUP(ORDER BY qty) FILTER(WHERE qty>0) mq FROM pagg
 ), ranked AS (
 SELECT *,row_number() OVER(ORDER BY value DESC,key) vr,row_number() OVER(ORDER BY qty DESC,key) qr FROM pagg
 ), top0 AS (
 SELECT r.*,CASE WHEN value>=mv AND qty>=mq THEN 'andalan' WHEN value>=mv THEN 'gmv' WHEN qty>=mq THEN 'volume' ELSE 'review' END segment FROM ranked r CROSS JOIN thresholds WHERE vr<=30 OR qr<=30
 )
 SELECT jsonb_build_object('access',ac,'from',lo,'to',hi,'scope',scope0,'as_of',statement_timestamp(),'actual_to',elapsed_end,
 'channels',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY channel) FROM ctot c),'[]'),
 'daily',coalesce((SELECT jsonb_agg((to_jsonb(d)-'sale_day')||jsonb_build_object('day',sale_day) ORDER BY sale_day,channel) FROM daily d),'[]'),
 'hourly',coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY hr,channel) FROM (SELECT channel,extract(hour FROM stamp AT TIME ZONE 'Asia/Jakarta')::int hr,sum((r->>'ledger')::numeric) net FROM docs WHERE lo=hi GROUP BY channel,hr) h),'[]'),
 'products',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY vr) FROM top0 t),'[]'),
 'thresholds',(SELECT to_jsonb(t) FROM thresholds t),
 'import',CASE WHEN online THEN jsonb_build_object('last',import_last,'error',import_error,'covered',to_jsonb(covered),'complete',cardinality(covered)=elapsed_end-lo+1,'review_rows',CASE WHEN supervisor THEN (SELECT count(*) FROM imported WHERE NOT ch ? 'key' AND ch->>'review'<>'Offline historis') END,'excluded_old_offline',CASE WHEN supervisor THEN (SELECT count(*) FROM imported WHERE ch->>'review'='Offline historis') END) END,
 'event_goal',event_goal,'priorities',priorities) INTO ans;
 RETURN ans;
END $f$;
REVOKE ALL ON FUNCTION public.wms_sales_performance_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_sales_performance_v1(jsonb) TO authenticated;

-- Owner-only settings; no role changes or unscoped read grants. Settings have audit trail.
CREATE FUNCTION public.wms_sales_performance_config_v1(op text,p jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid(); ch text; lab text; lo date; hi date; amount0 bigint; target_id uuid; en boolean; old jsonb;
BEGIN
 IF NOT EXISTS(SELECT FROM public.profiles WHERE id=a AND is_active AND role::text='owner') OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>4000 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Pengaturan hanya untuk Owner'; END IF;
 IF op='list' THEN
  RETURN jsonb_build_object('profiles',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',full_name,'role',role::text) ORDER BY full_name,id) FROM public.profiles WHERE is_active AND role::text IN ('warehouse_staff','warehouse_manager','viewer')),'[]'),
   'grants',coalesce((SELECT jsonb_agg(jsonb_build_object('profile',profile_id,'channel',channel,'enabled',enabled) ORDER BY profile_id,channel) FROM public.wms_sales_channel_access_v1),'[]'));
 END IF;
 ch:=p->>'channel';lab:=left(btrim(coalesce(p->>'label','')),160);
 IF ch IS NULL OR length(ch)>200 OR NOT (ch IN ('wms:regular','wms:event') OR ch LIKE 'iseller:%') THEN RAISE EXCEPTION 'Channel tidak sah';END IF;
 IF ch LIKE 'iseller:%' AND NOT EXISTS(SELECT FROM public.iseller_sales_daily d JOIN public.iseller_import_batches b ON b.id=d.import_id AND b.status='completed' WHERE public.wms_sales_channel_v1(d.source_channel,d.source_account,d.source_user,d.product_title)->>'key'=ch) AND NOT EXISTS(SELECT FROM public.wms_sales_target_v1 WHERE channel=ch) AND NOT EXISTS(SELECT FROM public.wms_sales_channel_access_v1 WHERE channel=ch) THEN RAISE EXCEPTION 'Channel belum tercatat dalam impor sah';END IF;
 IF op='target_set' THEN
  lo:=(p->>'from')::date;hi:=(p->>'to')::date;amount0:=(p->>'amount')::bigint;
  IF lo IS NULL OR hi IS NULL OR hi-lo NOT BETWEEN 0 AND 30 OR lo<date '2020-01-01' OR lab='' OR amount0 IS NULL OR amount0 NOT BETWEEN 0 AND 100000000000000 THEN RAISE EXCEPTION 'Target tidak sah';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wms-sales-target:'||ch||':'||lo::text||':'||hi::text,0));
  SELECT to_jsonb(t) INTO old FROM public.wms_sales_target_v1 t WHERE t.channel=ch AND t.date_from=lo AND t.date_to=hi FOR UPDATE;
  IF amount0=0 THEN DELETE FROM public.wms_sales_target_v1 WHERE channel=ch AND date_from=lo AND date_to=hi;
  ELSE INSERT INTO public.wms_sales_target_v1(channel,label,date_from,date_to,amount,changed_by) VALUES(ch,lab,lo,hi,amount0,a)
   ON CONFLICT(channel,date_from,date_to) DO UPDATE SET label=excluded.label,amount=excluded.amount,changed_by=a,changed_at=clock_timestamp();END IF;
 ELSIF op='scope_set' THEN
  target_id:=(p->>'profile')::uuid;en:=(p->>'enabled')::boolean;
  IF ch NOT LIKE 'iseller:%' OR en IS NULL OR NOT EXISTS(SELECT FROM public.profiles x WHERE x.id=target_id AND x.is_active AND x.role::text IN ('warehouse_staff','warehouse_manager','viewer')) THEN RAISE EXCEPTION 'Akun/channel tidak sah';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wms-sales-channel:'||target_id::text||':'||ch,0));
  SELECT to_jsonb(t) INTO old FROM public.wms_sales_channel_access_v1 t WHERE t.profile_id=target_id AND t.channel=ch FOR UPDATE;
  INSERT INTO public.wms_sales_channel_access_v1(profile_id,channel,enabled,changed_by) VALUES(target_id,ch,en,a)
  ON CONFLICT(profile_id,channel) DO UPDATE SET enabled=excluded.enabled,changed_by=a,changed_at=clock_timestamp();
 ELSE RAISE EXCEPTION 'Tindakan tidak sah';END IF;
 INSERT INTO public.wms_sales_config_history_v1(actor,action,detail) VALUES(a,op,jsonb_build_object('previous',old,'request',p));
 RETURN jsonb_build_object('ok',true);
END $f$;
REVOKE ALL ON FUNCTION public.wms_sales_performance_config_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_sales_performance_config_v1(text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
