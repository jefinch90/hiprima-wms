-- Separate valid stored Shopee evidence from unresolved reconciliation; preserve source validation and access.
CREATE OR REPLACE FUNCTION public.wms_native_import_history_v1()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
 IF coalesce(public.wms_native_import_access_v1()->>'allowed','false')<>'true' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses impor ditolak';END IF;
 RETURN (SELECT coalesce(jsonb_agg(x ORDER BY imported_at DESC),'[]') FROM
 (SELECT id,account,report,period_type,period_from,period_to,source_file,source_count,accepted,duplicate_count,exception_count,status,imported_at,
 (SELECT count(*)::int FROM wms_native_import_private.settlement_queue q WHERE q.batch_id=b.id AND q.status='waiting') waiting_count,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('line',i.line_no,'reason',i.reason) ORDER BY line_no),'[]') FROM (
 SELECT i.line_no,i.reason FROM wms_native_import_private.issue i WHERE i.batch_id=b.id
 UNION ALL SELECT q.line_no,q.reason FROM wms_native_import_private.settlement_queue q WHERE q.batch_id=b.id AND q.status IN ('waiting','conflict') ORDER BY line_no LIMIT 100) i) issues
 FROM wms_native_import_private.batch b ORDER BY imported_at DESC LIMIT 50) x);
END $function$
;
CREATE OR REPLACE FUNCTION public.wms_native_settlement_post_v1(p_actor uuid, p_sha text, p_name text, p_archive text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE actor_role text;id0 uuid;acct text:=p->>'account';lo date:=(p->>'from')::date;hi date:=(p->>'to')::date;n int:=(p->>'actual')::int;d int:=(p->>'exactDup')::int;k int;e int;st text;v jsonb;result jsonb;posted int:=0;dups int:=0;issues int:=0;waiting int:=0;
BEGIN
 SELECT role::text INTO actor_role FROM public.profiles WHERE id=p_actor AND is_active;
 IF actor_role IS NULL OR actor_role NOT IN ('owner','admin','finance') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses impor ditolak';END IF;
 IF (acct IS NULL OR acct NOT IN ('shopee - hi.prima','shopee - prima hijab outfit')) OR p->>'report' IS DISTINCT FROM 'settlement' OR lo>hi OR hi-lo>90 OR hi>((now() AT TIME ZONE 'Asia/Jakarta')::date) OR p_sha!~'^[a-f0-9]{64}$' OR p_archive IS DISTINCT FROM ('shopee/'||CASE WHEN acct='shopee - hi.prima' THEN '418930528' ELSE 'primahijaboutfit' END||'/settlement/'||p_sha||'.xlsx') OR length(p_name)>240 OR jsonb_typeof(p->'rows')<>'array' OR jsonb_typeof(p->'errors')<>'array' THEN RAISE EXCEPTION 'Metadata settlement tidak valid';END IF;
 k:=jsonb_array_length(p->'rows');e:=jsonb_array_length(p->'errors');
 IF n NOT BETWEEN 1 AND 25000 OR n<>d+k+e OR d<0 THEN RAISE EXCEPTION 'Jumlah baris tidak balance';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'rows') x(n int,order_ref text,release_date date) WHERE x.n IS NULL OR x.n<1 OR x.release_date NOT BETWEEN lo AND hi OR x.release_date IS NULL OR x.order_ref IS NULL) OR (SELECT count(*) FROM (SELECT DISTINCT j.value->>'order_ref' FROM jsonb_array_elements(p->'rows') j)x)<>k THEN RAISE EXCEPTION 'Identitas order konflik'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(acct||':settlement:'||p_sha,0));
 SELECT id INTO id0 FROM wms_native_import_private.batch WHERE account=acct AND report='settlement' AND source_sha256=p_sha;
 IF id0 IS NOT NULL THEN RETURN jsonb_build_object('status','duplicate','batch_id',id0,'accepted',0,'duplicates',n,'exceptions',0,'waiting',0);END IF;
 INSERT INTO wms_native_import_private.batch(actor,account,report,period_type,period_from,period_to,generated_at,source_sha256,source_file,archive_path,source_count,accepted,duplicate_count,exception_count,status)
 VALUES(p_actor,acct,'settlement','release',lo,hi,now(),p_sha,p_name,p_archive,n,0,d,e,'partial') RETURNING id INTO id0;
 INSERT INTO wms_native_import_private.issue(batch_id,line_no,reason) SELECT id0,line,reason FROM jsonb_to_recordset(p->'errors') x(line int,reason text);
 FOR v IN SELECT value FROM jsonb_array_elements(p->'rows') LOOP
  -- A malformed/unmatched row is isolated, including an unexpected conversion failure.
  BEGIN result:=wms_native_import_private.try_settlement(v,p_sha);
  EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN result:=jsonb_build_object('status','conflict','reason','Baris tidak valid; tidak diposting');END;
  INSERT INTO wms_native_import_private.settlement_queue(batch_id,line_no,payload,status,reason)
  VALUES(id0,(v->>'n')::int,v,result->>'status',result->>'reason');
  IF result->>'status'='posted' THEN posted:=posted+1;ELSIF result->>'status'='duplicate' THEN dups:=dups+1;ELSE issues:=issues+1;IF result->>'status'='waiting' THEN waiting:=waiting+1;END IF;END IF;
 END LOOP;
 st:=CASE WHEN e+issues=0 THEN 'complete' WHEN posted+dups=0 THEN 'rejected' ELSE 'partial' END;
 UPDATE wms_native_import_private.batch SET accepted=posted,duplicate_count=d+dups,exception_count=e+issues,status=st WHERE id=id0;
 RETURN jsonb_build_object('status',st,'batch_id',id0,'accepted',posted,'duplicates',d+dups,'exceptions',e+issues,'waiting',waiting,'from',lo,'to',hi);
END $function$
;
CREATE OR REPLACE FUNCTION public.wms_marketplace_payout_file_import_v1(op text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'Asia/Jakarta'
AS $function$
DECLARE role0 text;actor0 uuid:=auth.uid();from0 date;to0 date;sha text;generated timestamptz;name0 text;incoming jsonb;expected0 jsonb;summary0 jsonb;rec record;one jsonb;plan jsonb;plans jsonb:='[]';receipts jsonb:='[]';token0 text;old public.wms_marketplace_payout_file_v1%ROWTYPE;reconciliation jsonb;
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
 INSERT INTO public.wms_marketplace_payout_file_v1 VALUES(sha,name0,generated,from0,to0,expected0,receipts,actor0,now());
 -- A valid payout import must not be rolled back if a later matching retry fails.
 BEGIN reconciliation:=public.wms_native_settlement_retry_v1(100);
 EXCEPTION WHEN OTHERS THEN reconciliation:=jsonb_build_object('status','retry_pending');END;
 RETURN jsonb_build_object('status','posted','summary',summary0,'receipts',receipts,'reconciliation',reconciliation);
END $function$
;

