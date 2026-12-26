BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='45s';
-- Independent Finance entitlement: no broadening POS, inventory, HPP master or existing roles.
CREATE TABLE public.wms_finance_access_v1(
 profile_id uuid PRIMARY KEY REFERENCES public.profiles(id),
 enabled boolean NOT NULL, changed_by uuid NOT NULL, changed_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE public.wms_finance_audit_v1(
 mode text NOT NULL CHECK(mode IN ('event','regular')),shift_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0), snapshot text NOT NULL,
 evidence jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(evidence)='object'),
 note text NOT NULL DEFAULT '', state text NOT NULL CHECK(state IN ('draft','finding','resolved','verified')),
 resolution text, resolved_by uuid, resolved_at timestamptz, changed_by uuid NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(mode,shift_id));
CREATE TABLE public.wms_finance_history_v1(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,mode text NOT NULL,shift_id uuid,
 actor uuid NOT NULL,action text NOT NULL, detail jsonb NOT NULL,at_time timestamptz NOT NULL DEFAULT clock_timestamp());
ALTER TABLE public.wms_finance_access_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_finance_audit_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_finance_history_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_finance_access_v1,public.wms_finance_audit_v1,public.wms_finance_history_v1 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE public.wms_finance_history_v1_id_seq FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_finance_can_access_v1() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active
 AND (p.role::text IN ('owner','admin') OR EXISTS(SELECT FROM public.wms_finance_access_v1 f WHERE f.profile_id=p.id AND f.enabled)))
 AND EXISTS(SELECT FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE c.warehouse_key='STORE')
$$;
REVOKE ALL ON FUNCTION public.wms_finance_can_access_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_finance_can_access_v1() TO authenticated;

-- Evidence is private, immutable from client; access and real shift are checked per request.
CREATE FUNCTION public.wms_finance_can_upload_v1(path text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE w uuid; sid uuid; m text;
BEGIN
 IF public.wms_finance_can_access_v1() IS NOT TRUE OR coalesce(path,'') !~ '^(event|regular)/[0-9a-f-]{36}/[0-9a-f-]{36}\.(pdf|jpg|png|webp)$' THEN RETURN false; END IF;
 SELECT warehouse_id INTO STRICT w FROM public.wms_warehouse_config WHERE warehouse_key='STORE';
 sid:=split_part(path,'/',2)::uuid;m:=split_part(path,'/',1);
 IF m='event' THEN RETURN EXISTS(SELECT FROM public.ce_shift s JOIN public.pos_event_p0 e ON e.id=s.event WHERE s.id=sid AND e.wh=w); END IF;
 RETURN EXISTS(SELECT FROM public.pos_till_shifts s WHERE s.id=sid AND s.wh_id=w);
EXCEPTION WHEN invalid_text_representation THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.wms_finance_can_upload_v1(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_finance_can_upload_v1(text) TO authenticated;
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 VALUES('wms-finance-evidence','wms-finance-evidence',false,5242880,ARRAY['application/pdf','image/jpeg','image/png','image/webp']);
CREATE POLICY wms_finance_evidence_read_v1 ON storage.objects FOR SELECT TO authenticated
 USING(bucket_id='wms-finance-evidence' AND public.wms_finance_can_access_v1());
CREATE POLICY wms_finance_evidence_insert_v1 ON storage.objects FOR INSERT TO authenticated
 WITH CHECK(bucket_id='wms-finance-evidence' AND public.wms_finance_can_upload_v1(name));
-- Restrictive guards prevent any pre-existing permissive global storage policy
-- from accidentally granting access to this bucket; other bucket behavior unchanged.
CREATE POLICY wms_finance_evidence_guard_read_v1 ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
 USING(bucket_id<>'wms-finance-evidence' OR public.wms_finance_can_access_v1());
CREATE POLICY wms_finance_evidence_guard_insert_v1 ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK(bucket_id<>'wms-finance-evidence' OR public.wms_finance_can_upload_v1(name));
CREATE POLICY wms_finance_evidence_guard_update_v1 ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
 USING(bucket_id<>'wms-finance-evidence') WITH CHECK(bucket_id<>'wms-finance-evidence');
CREATE POLICY wms_finance_evidence_guard_delete_v1 ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING(bucket_id<>'wms-finance-evidence');
CREATE POLICY wms_finance_evidence_guard_anon_v1 ON storage.objects AS RESTRICTIVE FOR ALL TO anon
 USING(bucket_id<>'wms-finance-evidence') WITH CHECK(bucket_id<>'wms-finance-evidence');
-- Historical unit cost is optional in older WMS ledgers. If absent return NULL; never backfill from master.
CREATE FUNCTION public.wms_finance_hpp_v1(mno text, mid text, variant text, q numeric) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v numeric;
BEGIN
 IF to_regclass('public.sales_transactions') IS NULL OR variant IS NULL OR q IS NULL THEN RETURN NULL; END IF;
 IF mid IS NOT NULL THEN
  EXECUTE 'SELECT CASE WHEN count(*)=1 THEN min(t.hpp_snapshot) END FROM public.stock_movements sm JOIN public.sales_transactions t ON t.stock_movement_id=sm.id WHERE sm.id=$1::uuid AND t.variant_id=$2::uuid AND t.quantity=sm.quantity AND t.quantity>=abs($3) AND t.hpp_snapshot>=0'
  INTO v USING mid,variant,q;
 ELSIF coalesce(mno,'') ~ '^[0-9]{1,18}$' THEN
  EXECUTE 'SELECT CASE WHEN count(*)=1 THEN min(t.hpp_snapshot) END FROM public.stock_movements sm JOIN public.sales_transactions t ON t.stock_movement_id=sm.id WHERE sm.movement_no=$1::bigint AND t.variant_id=$2::uuid AND t.quantity=sm.quantity AND t.quantity>=abs($3) AND t.hpp_snapshot>=0'
  INTO v USING mno,variant,q;
 END IF;
 RETURN v;
EXCEPTION WHEN undefined_table OR undefined_column OR undefined_function OR invalid_text_representation THEN RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.wms_finance_hpp_v1(text,text,text,numeric) FROM PUBLIC,anon,authenticated,service_role;
-- All business source reads use immutable historical documents and signed ledger entries.
-- Report uses complete shifts (grouped by closing WIB day, opening day for open shifts).
CREATE FUNCTION public.wms_finance_shift_source_v1(m text, sid uuid, w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE s jsonb; logs jsonb; meth jsonb; pend int:=0; gr numeric; disc numeric; corr numeric; net numeric;
 rc int; unk int; dif numeric; hpp numeric; fp text; j jsonb;
BEGIN
 IF m='event' THEN
  SELECT jsonb_build_object('id',x.id,'mode',m,'event',x.event,'event_name',e.name,'cashier',coalesce(p.full_name,'Kasir tidak dikenal'),
   'cashier_id',x.actor,'opened',x.opened,'closed',x.closed,'float_cash',x.cash,'counted',x.counted)
  INTO s FROM public.ce_shift x JOIN public.pos_event_p0 e ON e.id=x.event AND e.wh=w LEFT JOIN public.profiles p ON p.id=x.actor WHERE x.id=sid;
  IF s IS NULL THEN RAISE EXCEPTION 'Shift tidak tersedia'; END IF;
  WITH entries AS (
   SELECT l.req id,l.stamp at_time,l.actor,CASE WHEN v.approved=l.req THEN 'Void' ELSE 'Penjualan' END entry,
    CASE WHEN v.approved=l.req THEN src.result ELSE l.result END doc,coalesce((SELECT sum(t.net) FROM public.ce_tender t WHERE t.req=l.req),0) ledger
   FROM public.ce_log l LEFT JOIN public.ce_void v ON v.approved=l.req
   LEFT JOIN public.ce_log src ON src.req=v.sale AND src.event=l.event AND src.shift_id=sid
   WHERE l.shift_id=sid AND l.event=(s->>'event')::uuid AND (l.action='checkout' OR v.approved IS NOT NULL)
  ), e AS (
   SELECT *,CASE WHEN entry='Penjualan' THEN 1 ELSE -1 END direction,
    CASE WHEN doc->>'total' IS NOT NULL THEN (doc->>'total')::numeric END total
   FROM entries
  ), docs AS (
   SELECT e.id,e.at_time,e.entry,coalesce(e.doc->>'receipt_no',e.id::text) receipt,
    coalesce(p.full_name,'Kasir tidak dikenal') operator,
    e.ledger,e.total*e.direction recorded,
    CASE WHEN e.direction=1 THEN (SELECT sum(coalesce((i->>'master')::numeric,(i->>'price')::numeric)*(i->>'qty')::numeric)
      FROM jsonb_array_elements(coalesce(e.doc->'items','[]')) i) ELSE 0 END gross,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('sku',i->>'sku','product',i->>'product','qc',i->>'qc',
       'qty',(i->>'qty')::numeric*e.direction,'unit_price',(i->>'price')::numeric,'master_price',(i->>'master')::numeric,
       'line_net',(i->>'price')::numeric*(i->>'qty')::numeric*e.direction,
       'hpp',public.wms_finance_hpp_v1(NULL,e.doc->'moves'->>((ord-1)::int),i->>'variant',(i->>'qty')::numeric)) ORDER BY ord),'[]')
      FROM jsonb_array_elements(coalesce(e.doc->'items','[]')) WITH ORDINALITY z(i,ord)) items,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('method',kind,'net',t.net) ORDER BY kind),'[]') FROM public.ce_tender t WHERE t.req=e.id) payments
   FROM e LEFT JOIN public.profiles p ON p.id=e.actor
  ) SELECT coalesce(jsonb_agg(to_jsonb(docs) ORDER BY at_time,id),'[]') INTO logs FROM docs;
  -- Pending payment/void of this exact shift; no unrelated event blocks verification.
  SELECT (SELECT count(*) FROM public.ce_r3_attempt a WHERE a.shift=sid AND a.state IN ('prepared','paid_pending'))
       +(SELECT count(*) FROM public.ce_void v JOIN public.ce_log l ON l.req=v.sale WHERE l.shift_id=sid AND v.approved IS NULL) INTO pend;
 ELSIF m='regular' THEN
  SELECT jsonb_build_object('id',x.id,'mode',m,'cashier',coalesce(p.full_name,'Kasir tidak dikenal'),'cashier_id',x.cashier,
   'opened',x.opened,'closed',x.closed,'float_cash',x.float_cash,'counted',x.reconciliation->'counted')
  INTO s FROM public.pos_till_shifts x LEFT JOIN public.profiles p ON p.id=x.cashier WHERE x.id=sid AND x.wh_id=w;
  IF s IS NULL THEN RAISE EXCEPTION 'Shift tidak tersedia'; END IF;
  WITH e AS (
   SELECT l.id,l.at_time,l.actor_id,l.action,l.net ledger,l.outcome doc,
     CASE WHEN l.action='checkout' THEN 'Penjualan' ELSE coalesce(c.kind,'Koreksi tidak terhubung') END entry,
     coalesce(o.receipt->>'receipt_no',l.outcome->>'receipt_no',l.id::text) receipt,
     CASE WHEN l.action='checkout' AND o.request_id IS NOT NULL THEN (l.outcome->>'total')::numeric
          WHEN l.action='execute' AND c.status='Selesai' THEN c.delta::numeric END recorded,
     CASE WHEN l.action='checkout' THEN (l.outcome->>'gross')::numeric ELSE 0 END gross,
     CASE WHEN coalesce(l.outcome->>'method',l.tender)='Debit'
      THEN CASE WHEN coalesce(l.outcome->>'edc_bank',o.receipt->>'edc_bank') IN ('BCA','BNI') THEN 'Debit '||coalesce(l.outcome->>'edc_bank',o.receipt->>'edc_bank') ELSE 'Debit - bank tidak tercatat' END
      ELSE coalesce(l.outcome->>'method',l.tender,'Tidak tercatat') END method
   FROM public.pos_till_log l
   LEFT JOIN public.pos_store_sales o ON o.request_id=CASE WHEN l.action='checkout' THEN l.id ELSE nullif(l.outcome->>'sale','')::uuid END AND o.warehouse_id=w
   LEFT JOIN public.pos_till_cases c ON c.completion=l.id AND c.sale_id=o.request_id AND c.status='Selesai'
   WHERE l.wh_id=w AND l.shift_id=sid AND l.action IN ('checkout','execute')
  ), docs AS (
   SELECT e.id,e.at_time,e.entry,e.receipt,coalesce(p.full_name,'Kasir tidak dikenal') operator,e.ledger,e.recorded,e.gross,
   CASE WHEN e.action='checkout' THEN e.doc->'promo'->>'title' END promo,
   (SELECT coalesce(jsonb_agg(jsonb_build_object('sku',part->>'sku','product',part->>'product','qc',part->>'qc',
    'qty',(part->>'qty')::numeric*direction,'unit_price',(part->>'price')::numeric,
    'line_net',coalesce((part->>'net')::numeric,(part->>'price')::numeric*(part->>'qty')::numeric-coalesce((part->>'discount')::numeric,0))*direction,
    'hpp',public.wms_finance_hpp_v1(part->>'movement',NULL,part->>'variant',(part->>'qty')::numeric)
    ) ORDER BY ord),'[]') FROM (
     SELECT z.part,z.ord,CASE WHEN e.action='checkout' THEN 1 ELSE -1 END direction
     FROM jsonb_array_elements(coalesce(e.doc->'lines','[]')) WITH ORDINALITY z(part,ord)
     UNION ALL SELECT e.doc->'replacement',0,1 WHERE e.entry='Tukar' AND jsonb_typeof(e.doc->'replacement')='object'
    ) a) items,
    jsonb_build_array(jsonb_build_object('method',e.method,'net',e.ledger)) payments
   FROM e LEFT JOIN public.profiles p ON p.id=e.actor_id
  ) SELECT coalesce(jsonb_agg(to_jsonb(docs) ORDER BY at_time,id),'[]') INTO logs FROM docs;
  SELECT (SELECT count(*) FROM public.pos_payment_attempts_v1 a WHERE a.warehouse_id=w AND a.draft->>'shift'=sid::text AND a.state IN ('prepared','paid_pending'))
       +(SELECT count(*) FROM public.pos_till_cases c JOIN public.pos_till_log l ON l.id=c.sale_id WHERE l.shift_id=sid AND c.status IN ('Menunggu','Disetujui'))
       +(SELECT count(*) FROM public.pos_checkout_cancel_requests c WHERE c.warehouse_id=w AND c.shift_id=sid AND c.state='pending') INTO pend;
 ELSE RAISE EXCEPTION 'Mode tidak sah'; END IF;
 -- Keep cash even for zero sales so receipts include verified opening float.
 SELECT coalesce(jsonb_object_agg(method,amount),'{}') INTO meth FROM (
  SELECT method,sum(amount) amount FROM (
    SELECT p->>'method' method,(p->>'net')::numeric amount FROM jsonb_array_elements(logs) l CROSS JOIN LATERAL jsonb_array_elements(l->'payments') p
    UNION ALL SELECT 'Tunai',0
  ) a GROUP BY method HAVING sum(amount)<>0 OR method='Tunai' OR method NOT IN ('Gratis')
 ) g;
 SELECT coalesce(sum((l->>'gross')::numeric) FILTER(WHERE l->>'entry'='Penjualan'),0),
  coalesce(sum((l->>'gross')::numeric-(l->>'recorded')::numeric) FILTER(WHERE l->>'entry'='Penjualan'),0),
  coalesce(sum((l->>'ledger')::numeric) FILTER(WHERE l->>'entry'<>'Penjualan'),0),
  coalesce(sum((l->>'ledger')::numeric),0),count(*) FILTER(WHERE l->>'entry'='Penjualan'),
  count(*) FILTER(WHERE l->>'recorded' IS NULL OR l->>'gross' IS NULL OR l->>'entry'='Koreksi tidak terhubung'
   OR jsonb_array_length(l->'items')=0 OR (l->>'recorded')::numeric IS DISTINCT FROM (l->>'ledger')::numeric
   OR (SELECT coalesce(sum((v->>'net')::numeric),0) FROM jsonb_array_elements(l->'payments') v) IS DISTINCT FROM (l->>'ledger')::numeric)
 INTO gr,disc,corr,net,rc,unk FROM jsonb_array_elements(logs) l;
 SELECT count(*) FILTER(WHERE i->>'hpp' IS NULL),coalesce(sum((i->>'qty')::numeric*(i->>'hpp')::numeric),0) INTO dif,hpp
 FROM jsonb_array_elements(logs) l CROSS JOIN LATERAL jsonb_array_elements(l->'items') i;
 -- Never infer missing historical HPP from today's master.
 IF dif<>0 OR (rc>0 AND NOT EXISTS(SELECT FROM jsonb_array_elements(logs) l WHERE jsonb_array_length(l->'items')>0)) THEN hpp:=NULL; END IF;
 j:=s||jsonb_build_object('methods',meth,'gross',gr,'discount',disc,'correction',corr,'net',net,'receipt_count',rc,
  'ledger_issues',unk,'pending',pend,'hpp',hpp,'hpp_missing_lines',dif,
  'expected_cash',(s->>'float_cash')::numeric+coalesce((meth->>'Tunai')::numeric,0),'receipts',logs);
 fp:=encode(sha256(convert_to(j::text,'UTF8')),'hex');
 RETURN j||jsonb_build_object('fingerprint',fp);
END $f$;
REVOKE ALL ON FUNCTION public.wms_finance_shift_source_v1(text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_finance_audit_rpc_v1(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid(); who text; w uuid; m text; sid uuid; lo date; hi date; src jsonb; rowj jsonb;
 old public.wms_finance_audit_v1%ROWTYPE; ev jsonb; note0 text; res text; st text; rev int; complete boolean; diff boolean;
 ans jsonb:='[]'; item record; entry0 record; amt numeric; ref text; path text; n int:=0; target uuid; enabled boolean;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>120000 THEN RAISE EXCEPTION 'Permintaan tidak sah'; END IF;
 IF op='access' THEN RETURN jsonb_build_object('allowed',public.wms_finance_can_access_v1(),'owner',who='owner','reviewer',who IN ('owner','admin')); END IF;
 IF public.wms_finance_can_access_v1() IS NOT TRUE OR who IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses Audit Finance ditolak';END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses z ON z.id=c.warehouse_id AND z.is_active WHERE c.warehouse_key='STORE';
 IF op IN ('access_list','access_set') THEN
  IF who<>'owner' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hanya Owner mengelola akses Finance';END IF;
  IF op='access_list' THEN RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'name',x.full_name,'role',x.role::text,'enabled',coalesce(f.enabled,false)) ORDER BY x.full_name,x.id) FROM public.profiles x LEFT JOIN public.wms_finance_access_v1 f ON f.profile_id=x.id WHERE x.is_active AND x.role::text NOT IN ('owner','admin')),'[]'); END IF;
  target:=(p->>'profile')::uuid;enabled:=(p->>'enabled')::boolean;
  IF enabled IS NULL OR NOT EXISTS(SELECT FROM public.profiles x WHERE x.id=target AND x.is_active AND x.role::text NOT IN ('owner','admin')) THEN RAISE EXCEPTION 'Akun tidak tersedia';END IF;
  INSERT INTO public.wms_finance_access_v1(profile_id,enabled,changed_by) VALUES(target,enabled,a)
  ON CONFLICT(profile_id) DO UPDATE SET enabled=excluded.enabled,changed_by=a,changed_at=clock_timestamp();
  INSERT INTO public.wms_finance_history_v1(mode,actor,action,detail) VALUES('access',a,'access_set',jsonb_build_object('profile',target,'enabled',enabled));
  RETURN jsonb_build_object('ok',true);
 END IF;
 IF op='events' THEN RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'name',e.name,'starts',e.starts,'ends',e.ends) ORDER BY e.starts DESC) FROM public.pos_event_p0 e WHERE e.wh=w AND e.state IN ('approved','inactive')),'[]'); END IF;
 m:=p->>'mode';
 IF m IS NULL OR m NOT IN ('event','regular') THEN RAISE EXCEPTION 'Pilih mode penjualan';END IF;
 IF op='list' THEN
  lo:=(p->>'from')::date;hi:=(p->>'to')::date;
  IF lo IS NULL OR hi IS NULL OR lo<date '2020-01-01' OR hi-lo NOT BETWEEN 0 AND 30 OR hi>current_date THEN RAISE EXCEPTION 'Periode maksimal 31 hari WIB'; END IF;
  IF m='event' AND NOT EXISTS(SELECT FROM public.pos_event_p0 e WHERE e.id=(p->>'event')::uuid AND e.wh=w) THEN RAISE EXCEPTION 'Pilih Event'; END IF;
  FOR item IN
   SELECT q.id FROM (
    SELECT x.id,coalesce(x.closed,x.opened) stamp FROM public.ce_shift x JOIN public.pos_event_p0 e ON e.id=x.event AND e.wh=w WHERE m='event' AND x.event=(p->>'event')::uuid
    UNION ALL SELECT x.id,coalesce(x.closed,x.opened) FROM public.pos_till_shifts x WHERE m='regular' AND x.wh_id=w
   ) q WHERE q.stamp>=lo::timestamp AT TIME ZONE 'Asia/Jakarta' AND q.stamp<(hi+1)::timestamp AT TIME ZONE 'Asia/Jakarta'
   ORDER BY q.stamp DESC,q.id LIMIT 101
  LOOP
   n:=n+1;IF n>100 THEN RAISE EXCEPTION 'Persempit periode: lebih dari 100 shift';END IF;
   src:=public.wms_finance_shift_source_v1(m,item.id,w);
   SELECT * INTO old FROM public.wms_finance_audit_v1 f WHERE f.mode=m AND f.shift_id=item.id;
   ans:=ans||jsonb_build_array((src-'receipts')||jsonb_build_object('audit',to_jsonb(old),'stale',old.snapshot IS NOT NULL AND old.snapshot<>src->>'fingerprint'));
  END LOOP;
  RETURN ans;
 END IF;
 sid:=(p->>'shift')::uuid;
 IF sid IS NULL THEN RAISE EXCEPTION 'Pilih shift';END IF;
 -- Serializes Finance writes only; does not take POS or inventory locks.
 IF op IN ('save','resolve','verify','settlement') THEN PERFORM pg_advisory_xact_lock(hashtextextended('finance-audit-v1:'||m||':'||sid,0)); END IF;
 src:=public.wms_finance_shift_source_v1(m,sid,w);
 SELECT * INTO old FROM public.wms_finance_audit_v1 f WHERE f.mode=m AND f.shift_id=sid;
 IF op='detail' THEN RETURN src||jsonb_build_object('audit',to_jsonb(old),'stale',old.snapshot IS NOT NULL AND old.snapshot<>src->>'fingerprint',
 'history',(SELECT coalesce(jsonb_agg(jsonb_build_object('action',h.action,'at',h.at_time,'actor',coalesce(pr.full_name,'Akun tidak dikenal'),'detail',h.detail) ORDER BY h.id DESC),'[]') FROM public.wms_finance_history_v1 h LEFT JOIN public.profiles pr ON pr.id=h.actor WHERE h.mode=m AND h.shift_id=sid));END IF;
 IF op NOT IN ('save','resolve','verify','settlement') THEN RAISE EXCEPTION 'Operasi tidak sah'; END IF;
 IF (p->>'revision')::integer IS DISTINCT FROM coalesce(old.revision,0) OR p->>'snapshot' IS DISTINCT FROM src->>'fingerprint' THEN RAISE EXCEPTION 'Data berubah; muat ulang sebelum menyimpan';END IF;
 IF old.state='verified' AND old.snapshot=src->>'fingerprint' AND op<>'settlement' THEN RAISE EXCEPTION 'Audit sudah terverifikasi';END IF;
 IF old.snapshot IS DISTINCT FROM src->>'fingerprint' AND op<>'save' THEN RAISE EXCEPTION 'Simpan bukti terbaru terlebih dahulu'; END IF;
 ev:=CASE WHEN op IN ('save','settlement') THEN p->'evidence' ELSE old.evidence END;
 note0:=CASE WHEN op='save' THEN btrim(coalesce(p->>'note','')) ELSE old.note END;
 IF jsonb_typeof(ev) IS DISTINCT FROM 'object' OR length(note0)>1500 THEN RAISE EXCEPTION 'Bukti atau catatan tidak sah';END IF;
 complete:=true;diff:=false;
 FOR entry0 IN SELECT key,value FROM jsonb_each(ev) LOOP
  IF NOT (src->'methods' ? entry0.key) OR jsonb_typeof(entry0.value) IS DISTINCT FROM 'object' OR entry0.value-ARRAY['amount','reference','file','settled','fee','settlement_ref']<>'{}' THEN RAISE EXCEPTION 'Metode bukti tidak sah';END IF;
  IF coalesce(entry0.value->>'amount','') !~ '^-?[0-9]{1,13}$' OR length(btrim(coalesce(entry0.value->>'reference',''))) NOT BETWEEN 3 AND 120 THEN RAISE EXCEPTION 'Nominal bulat dan nomor bukti wajib';END IF;
  amt:=(entry0.value->>'amount')::numeric;
  ev:=jsonb_set(jsonb_set(ev,ARRAY[entry0.key,'amount'],to_jsonb(amt)),ARRAY[entry0.key,'reference'],to_jsonb(btrim(entry0.value->>'reference')));
  IF entry0.key='Tunai' AND amt<0 THEN RAISE EXCEPTION 'Kas fisik tidak boleh negatif';END IF;
  -- Settlement after bank fees is a separate check, not revenue or POS proof.
  IF entry0.value ?| ARRAY['settled','fee','settlement_ref'] THEN
   IF entry0.key IN ('Tunai','Gratis') OR coalesce(entry0.value->>'settled','') !~ '^-?[0-9]{1,13}$'
    OR coalesce(entry0.value->>'fee','') !~ '^[0-9]{1,13}$'
    OR length(btrim(coalesce(entry0.value->>'settlement_ref',''))) NOT BETWEEN 3 AND 120 THEN RAISE EXCEPTION 'Bukti settlement, biaya dan referensi wajib lengkap';END IF;
   ev:=jsonb_set(jsonb_set(jsonb_set(ev,ARRAY[entry0.key,'settled'],to_jsonb((entry0.value->>'settled')::numeric)),ARRAY[entry0.key,'fee'],to_jsonb((entry0.value->>'fee')::numeric)),ARRAY[entry0.key,'settlement_ref'],to_jsonb(btrim(entry0.value->>'settlement_ref')));
  END IF;
  path:=nullif(entry0.value->>'file','');
  IF path IS NOT NULL AND (path NOT LIKE m||'/'||sid::text||'/%' OR NOT EXISTS(SELECT FROM storage.objects b WHERE b.bucket_id='wms-finance-evidence' AND b.name=path)) THEN RAISE EXCEPTION 'Lampiran bukti tidak tersedia';END IF;
 END LOOP;
 FOR entry0 IN SELECT key,value FROM jsonb_each(src->'methods') WHERE key<>'Gratis' LOOP
  IF NOT ev ? entry0.key THEN complete:=false;CONTINUE;END IF;
  amt:=(ev->entry0.key->>'amount')::numeric;
  IF amt IS DISTINCT FROM (CASE WHEN entry0.key='Tunai' THEN (src->>'expected_cash')::numeric ELSE (entry0.value::text)::numeric END) THEN diff:=true;END IF;
 END LOOP;
 IF op='settlement' THEN
  IF old.state<>'verified' OR old.revision IS NULL OR NOT complete THEN RAISE EXCEPTION 'Audit shift harus terverifikasi sebelum pembaruan settlement';END IF;
  IF (SELECT jsonb_object_agg(key,value-ARRAY['settled','fee','settlement_ref']) FROM jsonb_each(ev))
     IS DISTINCT FROM (SELECT jsonb_object_agg(key,value-ARRAY['settled','fee','settlement_ref']) FROM jsonb_each(old.evidence))
  THEN RAISE EXCEPTION 'Bukti bruto dan referensi awal tidak boleh diubah setelah verifikasi';END IF;
  st:=old.state;res:=old.resolution;
 ELSIF op='save' THEN
  st:=CASE WHEN diff OR (src->>'ledger_issues')::int>0 OR (src->>'pending')::int>0 THEN 'finding' ELSE 'draft' END;
  IF (st='finding' OR (ev ? 'Tunai' AND src->>'counted' IS NOT NULL AND (ev->'Tunai'->>'amount')::numeric IS DISTINCT FROM (src->>'counted')::numeric)) AND length(note0)<5 THEN RAISE EXCEPTION 'Catatan temuan wajib';END IF;
  res:=NULL;
 ELSIF op='resolve' THEN
  IF who NOT IN ('owner','admin') OR (who<>'owner' AND old.changed_by=a) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Penyelesai harus Owner/Admin lain'; END IF;
  res:=btrim(coalesce(p->>'resolution',''));
  IF old.state<>'finding' OR NOT complete OR NOT diff OR length(res) NOT BETWEEN 10 AND 1500 OR src->>'closed' IS NULL OR (src->>'ledger_issues')::int<>0 OR (src->>'pending')::int<>0 THEN RAISE EXCEPTION 'Selisih belum siap untuk keputusan; koreksi transaksi resmi lebih dahulu'; END IF;
  st:='resolved';
 ELSE
  IF NOT complete OR src->>'closed' IS NULL OR (src->>'pending')::int<>0 OR (src->>'ledger_issues')::int<>0
   OR (diff AND (old.state<>'resolved' OR old.resolved_by IS NULL OR length(coalesce(old.resolution,''))<10))
   OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Belum siap verifikasi: bukti, shift, ledger atau penyelesaian selisih'; END IF;
  st:='verified';res:=old.resolution;
 END IF;
 rev:=coalesce(old.revision,0)+1;
 INSERT INTO public.wms_finance_audit_v1(mode,shift_id,revision,snapshot,evidence,note,state,resolution,resolved_by,resolved_at,changed_by)
 VALUES(m,sid,rev,src->>'fingerprint',ev,note0,st,res,CASE WHEN op='resolve' THEN a WHEN op IN ('verify','settlement') THEN old.resolved_by END,
 CASE WHEN op='resolve' THEN clock_timestamp() WHEN op IN ('verify','settlement') THEN old.resolved_at END,a)
 ON CONFLICT(mode,shift_id) DO UPDATE SET revision=excluded.revision,snapshot=excluded.snapshot,evidence=excluded.evidence,note=excluded.note,state=excluded.state,
 resolution=excluded.resolution,resolved_by=excluded.resolved_by,resolved_at=excluded.resolved_at,changed_by=excluded.changed_by,changed_at=clock_timestamp();
 INSERT INTO public.wms_finance_history_v1(mode,shift_id,actor,action,detail) VALUES(m,sid,a,op,jsonb_build_object('revision',rev,'snapshot',src->>'fingerprint','evidence',ev,'note',note0,'state',st,'resolution',res));
 RETURN jsonb_build_object('ok',true,'revision',rev,'state',st);
END $f$;
REVOKE ALL ON FUNCTION public.wms_finance_audit_rpc_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_finance_audit_rpc_v1(text,jsonb) TO authenticated;

CREATE FUNCTION public.wms_finance_alerts_v1() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE w uuid; ans jsonb;
BEGIN
 IF public.wms_finance_can_access_v1() IS NOT TRUE THEN RETURN '[]'::jsonb;END IF;
 SELECT warehouse_id INTO STRICT w FROM public.wms_warehouse_config WHERE warehouse_key='STORE';
 WITH findings AS (
 SELECT f.mode,f.shift_id,f.changed_at stamp,
   CASE WHEN f.state='resolved' THEN 'Penyelesaian audit perlu diverifikasi' ELSE 'Selisih pembayaran perlu ditindaklanjuti' END title,
   CASE WHEN f.state='resolved' THEN 'Menunggu' ELSE 'Segera' END priority
 FROM public.wms_finance_audit_v1 f WHERE f.state IN ('finding','resolved')
 UNION ALL
 SELECT f.mode,f.shift_id,f.changed_at,
 CASE WHEN EXISTS(SELECT FROM jsonb_each(f.evidence) z WHERE z.key NOT IN ('Tunai','Gratis') AND z.value ? 'settled'
   AND (z.value->>'settled')::numeric+(z.value->>'fee')::numeric<>(z.value->>'amount')::numeric)
 THEN 'Selisih settlement bank' ELSE 'Settlement bank belum dicocokkan' END,'Menunggu'
 FROM public.wms_finance_audit_v1 f WHERE f.state='verified' AND EXISTS(SELECT FROM jsonb_each(f.evidence) z WHERE z.key NOT IN ('Tunai','Gratis') AND (z.value->>'amount')::numeric<>0
  AND (NOT z.value ? 'settled' OR (z.value->>'settled')::numeric+(z.value->>'fee')::numeric<>(z.value->>'amount')::numeric))
 ), closed_cash AS (
 SELECT 'regular' mode,s.id shift_id,s.closed stamp
 FROM public.pos_till_shifts s WHERE s.wh_id=w AND s.closed>statement_timestamp()-interval '7 days'
 AND s.reconciliation->>'counted' IS NOT NULL AND s.reconciliation->>'expected' IS NOT NULL
 AND (s.reconciliation->>'counted')::numeric<>(s.reconciliation->>'expected')::numeric
 UNION ALL
 SELECT 'event',s.id,s.closed FROM public.ce_shift s JOIN public.pos_event_p0 e ON e.id=s.event AND e.wh=w
 WHERE s.closed>statement_timestamp()-interval '7 days' AND s.counted IS NOT NULL AND s.counted<>s.cash+
 (SELECT coalesce(sum(t.net),0) FROM public.ce_log l JOIN public.ce_tender t ON t.req=l.req WHERE l.shift_id=s.id AND t.kind='Tunai')
 ), long_open AS (
 SELECT 'regular' mode,s.id shift_id,s.opened stamp FROM public.pos_till_shifts s WHERE s.wh_id=w AND s.closed IS NULL AND s.opened<statement_timestamp()-interval '24 hours'
 UNION ALL SELECT 'event',s.id,s.opened FROM public.ce_shift s JOIN public.pos_event_p0 e ON e.id=s.event AND e.wh=w WHERE s.closed IS NULL AND s.opened<statement_timestamp()-interval '24 hours'
 ), queue AS (
 SELECT * FROM findings UNION ALL
 SELECT c.mode,c.shift_id,c.stamp,'Selisih kas saat tutup shift belum diperiksa','Segera' FROM closed_cash c
 WHERE NOT EXISTS(SELECT FROM public.wms_finance_audit_v1 f WHERE f.mode=c.mode AND f.shift_id=c.shift_id)
 UNION ALL SELECT o.mode,o.shift_id,o.stamp,'Shift belum ditutup lebih dari 24 jam','Terlambat' FROM long_open o
 WHERE NOT EXISTS(SELECT FROM findings f WHERE f.mode=o.mode AND f.shift_id=o.shift_id)
 ), limited AS (SELECT * FROM queue ORDER BY CASE priority WHEN 'Segera' THEN 0 WHEN 'Terlambat' THEN 1 ELSE 2 END,stamp LIMIT 100)
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','finance:'||q.mode||':'||q.shift_id,'module','Audit Finance','title',q.title,
 'detail',CASE q.mode WHEN 'event' THEN 'Event · ' ELSE 'Reguler · ' END||'Cek bukti dan penyelesaian audit shift.','scope','Offline Store','state',q.priority,'at',q.stamp,
 'pic','Finance / Owner / Admin','mine',true,'action','Buka audit','href','/finance-audit/?mode='||q.mode||'&shift='||q.shift_id,'kind','finance-audit') ORDER BY q.stamp),'[]') INTO ans FROM limited q;
 RETURN ans;
END $$;
REVOKE ALL ON FUNCTION public.wms_finance_alerts_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_finance_alerts_v1() TO authenticated;
COMMIT;
