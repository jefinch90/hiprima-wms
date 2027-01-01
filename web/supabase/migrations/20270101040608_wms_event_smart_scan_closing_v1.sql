
-- Shared Event closing count: append-only physical count, no stock mutation.
CREATE SCHEMA IF NOT EXISTS wms_event_closing_private;
REVOKE ALL ON SCHEMA wms_event_closing_private FROM PUBLIC,anon,authenticated;
CREATE TABLE wms_event_closing_private.session (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event uuid NOT NULL UNIQUE, store uuid NOT NULL,
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE wms_event_closing_private.source (
 session uuid NOT NULL REFERENCES wms_event_closing_private.session(id), source uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN('display','reserve','stage')), qc text NOT NULL CHECK(qc IN('NORMAL','DEFECT')),
 revision bigint NOT NULL DEFAULT 0, sealed_at timestamptz, sealed_by uuid,
 PRIMARY KEY(session,source)
);
CREATE TABLE wms_event_closing_private.zone (
 session uuid NOT NULL, source uuid NOT NULL, zone text NOT NULL CHECK(zone IN('A','B')),
 actor uuid, device uuid, claimed_at timestamptz, submitted_at timestamptz,
 PRIMARY KEY(session,source,zone), FOREIGN KEY(session,source) REFERENCES wms_event_closing_private.source(session,source),
 CHECK((actor IS NULL)=(device IS NULL)), CHECK(submitted_at IS NULL OR actor IS NOT NULL)
);
CREATE TABLE wms_event_closing_private.expected (
 session uuid NOT NULL, source uuid NOT NULL, variant uuid NOT NULL, qty int NOT NULL CHECK(qty>0), inventory_version timestamptz,
 PRIMARY KEY(session,source,variant), FOREIGN KEY(session,source) REFERENCES wms_event_closing_private.source(session,source)
);
CREATE TABLE wms_event_closing_private.entry (
 request uuid PRIMARY KEY, session uuid NOT NULL, source uuid NOT NULL, zone text NOT NULL,
 actor uuid NOT NULL, device uuid NOT NULL, op text NOT NULL CHECK(op IN('scan','manual','undo')),
 code text NOT NULL, variant uuid, kind text NOT NULL CHECK(kind IN('expected','unexpected','unknown','ambiguous','qc_mismatch')),
 delta int NOT NULL CHECK(delta BETWEEN -999999 AND 999999),
 target_request uuid UNIQUE REFERENCES wms_event_closing_private.entry(request),
 body jsonb NOT NULL, receipt jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(session,source,zone) REFERENCES wms_event_closing_private.zone(session,source,zone),
 CHECK((op='undo')=(target_request IS NOT NULL)), CHECK(op<>'scan' OR delta=1)
);
CREATE INDEX ce_close_entry_scope ON wms_event_closing_private.entry(session,source,zone,variant,kind);
CREATE INDEX ce_close_entry_actor ON wms_event_closing_private.entry(session,source,zone,actor,device,created_at DESC);
ALTER TABLE wms_event_closing_private.session ENABLE ROW LEVEL SECURITY;
ALTER TABLE wms_event_closing_private.source ENABLE ROW LEVEL SECURITY;
ALTER TABLE wms_event_closing_private.zone ENABLE ROW LEVEL SECURITY;
ALTER TABLE wms_event_closing_private.expected ENABLE ROW LEVEL SECURITY;
ALTER TABLE wms_event_closing_private.entry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA wms_event_closing_private FROM PUBLIC,anon,authenticated;

CREATE TABLE wms_event_closing_private.dispatched(
 session uuid NOT NULL, source uuid NOT NULL, variant uuid NOT NULL, qty int NOT NULL CHECK(qty>0),
 transfer uuid NOT NULL, dispatched_by uuid NOT NULL, dispatched_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(session,source,variant), FOREIGN KEY(session,source) REFERENCES wms_event_closing_private.source(session,source)
);
CREATE TABLE wms_event_closing_private.issue_review(
 session uuid NOT NULL, source uuid NOT NULL, zone text NOT NULL, kind text NOT NULL, code text NOT NULL,
 qty int NOT NULL, reviewer uuid NOT NULL, reason text NOT NULL, reference text NOT NULL, reviewed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(session,source,zone,kind,code), FOREIGN KEY(session,source) REFERENCES wms_event_closing_private.source(session,source)
);
ALTER TABLE wms_event_closing_private.dispatched ENABLE ROW LEVEL SECURITY;
ALTER TABLE wms_event_closing_private.issue_review ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA wms_event_closing_private FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.wms_event_closing_count_v1(op text,p jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET "TimeZone" TO 'Asia/Jakarta'
AS $f$
DECLARE v_actor uuid:=auth.uid();v_role text;v_store uuid;v_event uuid;v_name text;v_session uuid;v_device uuid;
 v_source uuid;v_zone text;v_request uuid;v_code text;v_variant uuid;v_sku text;v_kind text;v_label_qc text;v_ids uuid[];
 v_q int;v_current int;v_total int;v_delta int;v_result jsonb;v_groups jsonb;v_prior wms_event_closing_private.entry%ROWTYPE;
 v_group wms_event_closing_private.source%ROWTYPE;v_claim wms_event_closing_private.zone%ROWTYPE;
 v_last wms_event_closing_private.entry%ROWTYPE;v_owner boolean;
BEGIN
 IF v_actor IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>10000 THEN RAISE EXCEPTION 'Akses opname ditolak' USING ERRCODE='42501';END IF;
 SELECT role::text INTO v_role FROM public.profiles WHERE id=v_actor AND is_active;
 IF v_role IS NULL OR v_role NOT IN('owner','admin','warehouse_manager','warehouse_staff') THEN RAISE EXCEPTION 'Akses opname ditolak' USING ERRCODE='42501';END IF;
 SELECT c.warehouse_id INTO STRICT v_store FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE c.warehouse_key='STORE';
 IF public.wms_can_operate(v_store) IS NOT TRUE THEN RAISE EXCEPTION 'Akses STORE ditolak' USING ERRCODE='42501';END IF;
 PERFORM public.wms_require_live();
 v_owner:=v_role IN('owner','admin');v_device:=(p->>'device')::uuid;
 IF v_device IS NULL THEN RAISE EXCEPTION 'Perangkat wajib terdaftar';END IF;
 SELECT e.id,e.name INTO STRICT v_event,v_name FROM public.pos_event_p0 e JOIN public.ce_r3_mode m ON m.event=e.id
 WHERE e.wh=v_store AND e.state='approved' AND m.phase='closing';
 SELECT id INTO v_session FROM wms_event_closing_private.session WHERE event=v_event;
 IF op='start' THEN
  IF NOT v_owner OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Owner/Admin harus mengonfirmasi sesi' USING ERRCODE='42501';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||v_store,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||v_event,0));
  IF NOT EXISTS(SELECT FROM public.ce_r3_mode WHERE event=v_event AND phase='closing') OR
   EXISTS(SELECT FROM public.ce_shift WHERE event=v_event AND closed IS NULL) OR EXISTS(SELECT FROM public.ce_r3_attempt WHERE event=v_event AND state IN('prepared','paid_pending')) OR
   EXISTS(SELECT FROM public.ce_void c JOIN public.ce_log l ON l.req=c.sale WHERE l.event=v_event AND c.approved IS NULL)
  THEN RAISE EXCEPTION 'Selesaikan shift, pembayaran, dan void sebelum opname';END IF;
  SELECT id INTO v_session FROM wms_event_closing_private.session WHERE event=v_event;
  IF v_session IS NULL THEN
   INSERT INTO wms_event_closing_private.session(event,store,created_by) VALUES(v_event,v_store,v_actor) RETURNING id INTO v_session;
   INSERT INTO wms_event_closing_private.source(session,source,kind,qc)
   SELECT v_session,x.id,x.kind,r.qc FROM public.ce_rack r CROSS JOIN LATERAL (VALUES(r.rack,'display'),(r.reserve,'reserve'),(r.stage,'stage')) x(id,kind)
   JOIN public.locations l ON l.id=x.id AND l.is_active JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND a.warehouse_id=v_store AND upper(a.area_type::text)=r.qc
   WHERE r.event=v_event;
   INSERT INTO wms_event_closing_private.zone(session,source,zone) SELECT v_session,s.source,z.zone FROM wms_event_closing_private.source s CROSS JOIN (VALUES('A'),('B')) z(zone) WHERE s.session=v_session;
   INSERT INTO wms_event_closing_private.expected(session,source,variant,qty,inventory_version)
   SELECT v_session,s.source,i.variant_id,i.qty_on_hand,i.updated_at FROM wms_event_closing_private.source s JOIN public.inventory i ON i.location_id=s.source WHERE s.session=v_session AND i.qty_on_hand>0;
  END IF;
  RETURN jsonb_build_object('session',v_session,'message','Sesi bersama siap');
 ELSIF op='list' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object(
   'source',s.source,'kind',s.kind,'qc',s.qc,'label',CASE s.kind WHEN 'display' THEN 'Display Lt. 1' WHEN 'reserve' THEN 'Cadangan Lt. 3' ELSE 'Rak penerimaan Event' END,
   'revision',s.revision,'sealed',s.sealed_at IS NOT NULL,
   'zones',(SELECT jsonb_agg(jsonb_build_object('zone',z.zone,'actor',z.actor,'name',pr.full_name,'device',CASE WHEN z.actor=v_actor THEN z.device ELSE NULL END,
    'state',CASE WHEN z.submitted_at IS NOT NULL THEN 'submitted' WHEN z.actor IS NOT NULL THEN 'counting' ELSE 'open' END,
    'pieces',coalesce((SELECT sum(en.delta) FROM wms_event_closing_private.entry en WHERE en.session=z.session AND en.source=z.source AND en.zone=z.zone AND en.kind='expected'),0),
    'last',(SELECT CASE WHEN en.op='scan' THEN en.request ELSE NULL END FROM wms_event_closing_private.entry en WHERE en.session=z.session AND en.source=z.source AND en.zone=z.zone AND en.actor=v_actor AND en.device=v_device AND en.op IN('scan','manual')
         AND NOT EXISTS(SELECT FROM wms_event_closing_private.entry un WHERE un.target_request=en.request) ORDER BY en.created_at DESC,en.request DESC LIMIT 1)) ORDER BY z.zone)
    FROM wms_event_closing_private.zone z LEFT JOIN public.profiles pr ON pr.id=z.actor WHERE z.session=s.session AND z.source=s.source),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('variant',e.variant,'sku',pv.sku,'expected',e.qty,'current',coalesce(i.qty_on_hand,0),'countA',x.a,'countB',x.b,
     'status',CASE WHEN EXISTS(SELECT FROM wms_event_closing_private.dispatched d WHERE d.session=e.session AND d.source=e.source AND d.variant=e.variant) THEN 'sent' WHEN coalesce(i.qty_on_hand,0)<>e.qty OR i.updated_at IS DISTINCT FROM e.inventory_version THEN 'stale' WHEN x.a+x.b=e.qty THEN 'match' WHEN x.a+x.b>e.qty THEN 'excess'
      WHEN x.a+x.b=0 AND NOT (SELECT bool_and(z.submitted_at IS NOT NULL) FROM wms_event_closing_private.zone z WHERE z.session=s.session AND z.source=s.source) THEN 'uncounted' ELSE 'short' END) ORDER BY pv.sku)
     FROM wms_event_closing_private.expected e JOIN public.product_variants pv ON pv.id=e.variant LEFT JOIN public.inventory i ON i.variant_id=e.variant AND i.location_id=e.source
     CROSS JOIN LATERAL(SELECT coalesce(sum(en.delta) FILTER(WHERE en.zone='A'),0) a,coalesce(sum(en.delta) FILTER(WHERE en.zone='B'),0) b
      FROM wms_event_closing_private.entry en WHERE en.session=e.session AND en.source=e.source AND en.variant=e.variant AND en.kind='expected') x
     WHERE e.session=s.session AND e.source=s.source),'[]'::jsonb),
   'issues',coalesce((SELECT jsonb_agg(jsonb_build_object('code',q.code,'sku',q.sku,'kind',q.kind,'qty',q.qty,'zone',q.zone,'reviewed',EXISTS(SELECT FROM wms_event_closing_private.issue_review rv WHERE rv.session=s.session AND rv.source=s.source AND rv.zone=q.zone AND rv.kind=q.kind AND rv.code=q.code)))
    FROM (SELECT en.code,pv.sku,en.kind,en.zone,sum(en.delta) qty FROM wms_event_closing_private.entry en LEFT JOIN public.product_variants pv ON pv.id=en.variant
      WHERE en.session=s.session AND en.source=s.source AND en.kind<>'expected' GROUP BY en.code,pv.sku,en.kind,en.zone HAVING sum(en.delta)>0) q),'[]'::jsonb)
  ) ORDER BY CASE s.kind WHEN 'display' THEN 1 WHEN 'reserve' THEN 2 ELSE 3 END,s.qc DESC),'[]'::jsonb) INTO v_groups
  FROM wms_event_closing_private.source s WHERE s.session=v_session;
  RETURN jsonb_build_object('event',v_event,'store',v_store,'name',v_name,'actor',v_actor,'canReview',v_owner,'session',v_session,'phase','closing','updated',now(),'groups',v_groups);
 END IF;
 IF v_session IS NULL OR (p->>'session')::uuid IS DISTINCT FROM v_session THEN RAISE EXCEPTION 'Sesi opname berubah';END IF;
 v_source:=(p->>'source')::uuid;v_zone:=p->>'zone';
 -- Seal takes standard event locks before source lock, matching dispatch ordering.
 IF op='seal' THEN
  IF NOT v_owner THEN RAISE EXCEPTION 'Hanya Owner/Admin boleh mengunci' USING ERRCODE='42501';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||v_store,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||v_event,0));
 END IF;
 SELECT * INTO STRICT v_group FROM wms_event_closing_private.source WHERE session=v_session AND source=v_source FOR UPDATE;
 IF op='status' THEN
  v_request:=(p->>'request')::uuid;
  IF v_request IS NULL THEN RAISE EXCEPTION 'Permintaan wajib';END IF;
  SELECT * INTO v_prior FROM wms_event_closing_private.entry WHERE request=v_request;
  IF FOUND THEN
   IF v_prior.actor IS DISTINCT FROM v_actor OR v_prior.device IS DISTINCT FROM v_device OR v_prior.session IS DISTINCT FROM v_session OR v_prior.source IS DISTINCT FROM v_source OR v_prior.zone IS DISTINCT FROM v_zone THEN RAISE EXCEPTION 'Akses nomor scan ditolak' USING ERRCODE='42501';END IF;
   RETURN v_prior.receipt;
  END IF;
  RETURN jsonb_build_object('request',v_request,'kind','NOT_FOUND');
 END IF;
 IF op IN('scan','manual','undo') THEN
  v_request:=(p->>'request')::uuid;
  IF v_request IS NULL THEN RAISE EXCEPTION 'Permintaan wajib';END IF;
  SELECT * INTO v_prior FROM wms_event_closing_private.entry WHERE request=v_request;
  IF FOUND THEN
   IF v_prior.actor IS DISTINCT FROM v_actor OR v_prior.device IS DISTINCT FROM v_device OR v_prior.body IS DISTINCT FROM p OR v_prior.op IS DISTINCT FROM op THEN RAISE EXCEPTION 'Nomor scan sudah digunakan';END IF;
   RETURN v_prior.receipt;
  END IF;
 END IF;
 IF op='review_issue' THEN
  IF NOT v_owner OR v_group.sealed_at IS NULL OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Hanya Owner/Admin review hasil yang sudah terkunci' USING ERRCODE='42501';END IF;
  IF length(btrim(coalesce(p->>'reason',''))) NOT BETWEEN 5 AND 500 OR length(btrim(coalesce(p->>'reference',''))) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Catatan penyelesaian dan referensi wajib';END IF;
  v_code:=p->>'code';v_kind:=p->>'kind';
  IF v_zone NOT IN('A','B') OR v_kind NOT IN('unexpected','unknown','ambiguous','qc_mismatch') THEN RAISE EXCEPTION 'Pengecualian tidak sesuai';END IF;
  SELECT coalesce(sum(delta),0) INTO v_q FROM wms_event_closing_private.entry WHERE session=v_session AND source=v_source AND zone=v_zone AND kind=v_kind AND code=v_code;
  IF v_q<=0 THEN RAISE EXCEPTION 'Pengecualian tidak ditemukan';END IF;
  INSERT INTO wms_event_closing_private.issue_review(session,source,zone,kind,code,qty,reviewer,reason,reference)
   VALUES(v_session,v_source,v_zone,v_kind,v_code,v_q,v_actor,btrim(p->>'reason'),btrim(p->>'reference')) ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('status','reviewed','message','Catatan pemeriksaan tersimpan; stok tidak berubah');
 END IF;
 IF v_group.sealed_at IS NOT NULL THEN RAISE EXCEPTION 'Lokasi sudah dikunci; scan tidak diterima';END IF;
 IF op='seal' THEN
  IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR (p->>'revision')::bigint IS DISTINCT FROM v_group.revision OR
   EXISTS(SELECT FROM wms_event_closing_private.zone WHERE session=v_session AND source=v_source AND submitted_at IS NULL)
  THEN RAISE EXCEPTION 'Rekap berubah atau kedua zona belum selesai';END IF;
  UPDATE wms_event_closing_private.source SET sealed_at=now(),sealed_by=v_actor,revision=revision+1 WHERE session=v_session AND source=v_source RETURNING revision INTO v_q;
  RETURN jsonb_build_object('status','sealed','revision',v_q);
 END IF;
 IF v_zone NOT IN('A','B') OR v_zone IS NULL THEN RAISE EXCEPTION 'Pilih zona fisik';END IF;
 SELECT * INTO STRICT v_claim FROM wms_event_closing_private.zone WHERE session=v_session AND source=v_source AND zone=v_zone FOR UPDATE;
 IF op='claim' THEN
  IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Konfirmasi pemisahan barang fisik';END IF;
  IF v_claim.actor IS NOT NULL AND (v_claim.actor<>v_actor OR v_claim.device<>v_device OR v_claim.submitted_at IS NOT NULL) THEN RAISE EXCEPTION 'Zona sudah dimiliki petugas/perangkat lain';END IF;
  IF v_claim.actor IS NULL THEN
   IF EXISTS(SELECT FROM wms_event_closing_private.zone zz WHERE zz.session=v_session AND zz.source=v_source AND zz.zone<>v_zone AND (zz.actor=v_actor OR zz.device=v_device)) THEN RAISE EXCEPTION 'Satu petugas dan perangkat hanya boleh menangani satu zona di lokasi ini';END IF;
   UPDATE wms_event_closing_private.zone SET actor=v_actor,device=v_device,claimed_at=now() WHERE session=v_session AND source=v_source AND zone=v_zone;
   UPDATE wms_event_closing_private.source SET revision=revision+1 WHERE session=v_session AND source=v_source;
  END IF;
  RETURN jsonb_build_object('status','claimed');
 END IF;
 IF v_claim.actor IS DISTINCT FROM v_actor OR v_claim.device IS DISTINCT FROM v_device THEN RAISE EXCEPTION 'Zona milik petugas/perangkat lain' USING ERRCODE='42501';END IF;
 IF op='submit' THEN
  IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Konfirmasi fisik zona belum lengkap';END IF;
  IF v_claim.submitted_at IS NULL THEN
   UPDATE wms_event_closing_private.zone SET submitted_at=now() WHERE session=v_session AND source=v_source AND zone=v_zone;
   UPDATE wms_event_closing_private.source SET revision=revision+1 WHERE session=v_session AND source=v_source;
  END IF;
  RETURN jsonb_build_object('status','submitted');
 END IF;
 IF v_claim.submitted_at IS NOT NULL THEN RAISE EXCEPTION 'Zona sudah selesai';END IF;
 IF op='scan' THEN
  v_code:=btrim(p->>'code');
  IF length(v_code) NOT BETWEEN 1 AND 80 OR public.wms_sku_search_key_v1(v_code)='' OR public.wms_sku_search_key_v1(v_code)~'[[:cntrl:]]' THEN RAISE EXCEPTION 'Barcode tidak valid';END IF;
  SELECT array_agg(distinct id) INTO v_ids FROM (
    SELECT pv.id FROM public.product_variants pv WHERE public.wms_sku_code_eq_v1(pv.sku,v_code) OR public.wms_sku_code_eq_v1(pv.barcode,v_code)
    UNION SELECT al.variant FROM public.wms_barcode_alias_v1 al WHERE al.active AND al.code_key=public.wms_sku_search_key_v1(v_code)
    UNION SELECT l.variant FROM public.ce_r3_label l WHERE l.event=v_event AND public.wms_sku_code_eq_v1(l.barcode,v_code)
  ) ids;
  IF coalesce(cardinality(v_ids),0)=0 THEN v_kind:='unknown';
  ELSIF cardinality(v_ids)<>1 THEN v_kind:='ambiguous';
  ELSE
   v_variant:=v_ids[1];SELECT sku INTO v_sku FROM public.product_variants WHERE id=v_variant;
   IF EXISTS(SELECT FROM public.ce_r3_label l WHERE l.event=v_event AND l.variant=v_variant AND public.wms_sku_code_eq_v1(l.barcode,v_code) AND l.qc<>v_group.qc) THEN v_kind:='qc_mismatch';
   ELSIF EXISTS(SELECT FROM wms_event_closing_private.expected WHERE session=v_session AND source=v_source AND variant=v_variant) THEN v_kind:='expected';
   ELSE v_kind:='unexpected';END IF;
  END IF;
  v_delta:=1;
 ELSIF op='manual' THEN
  v_variant:=(p->>'variant')::uuid;
  IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR coalesce(p->>'qty','')!~'^[0-9]{1,6}$' OR length(btrim(coalesce(p->>'reason',''))) NOT BETWEEN 5 AND 250 THEN RAISE EXCEPTION 'Konfirmasi jumlah dan alasan hitung ulang wajib';END IF;
  IF NOT EXISTS(SELECT FROM wms_event_closing_private.expected WHERE session=v_session AND source=v_source AND variant=v_variant) THEN RAISE EXCEPTION 'SKU tidak ada di zona hitung';END IF;
  SELECT sku INTO STRICT v_sku FROM public.product_variants WHERE id=v_variant;
  SELECT coalesce(sum(delta),0) INTO v_current FROM wms_event_closing_private.entry WHERE session=v_session AND source=v_source AND zone=v_zone AND variant=v_variant AND kind='expected';
  IF (p->>'expected_count')::int IS DISTINCT FROM v_current THEN RAISE EXCEPTION 'Hitungan zona berubah; muat ulang dan hitung kembali';END IF;
  v_delta:=(p->>'qty')::int-v_current;v_code:=v_sku;v_kind:='expected';
 ELSIF op='undo' THEN
  SELECT * INTO v_last FROM wms_event_closing_private.entry en
   WHERE en.session=v_session AND en.source=v_source AND en.zone=v_zone AND en.actor=v_actor AND en.device=v_device AND en.op IN('scan','manual')
    AND NOT EXISTS(SELECT FROM wms_event_closing_private.entry un WHERE un.target_request=en.request)
   ORDER BY en.created_at DESC,en.request DESC LIMIT 1;
  IF v_last.request IS NULL OR v_last.request IS DISTINCT FROM (p->>'scan')::uuid OR v_last.op<>'scan' THEN RAISE EXCEPTION 'Hanya scan terakhir milik perangkat ini dapat dibatalkan';END IF;
  v_variant:=v_last.variant;v_code:=v_last.code;v_kind:=v_last.kind;v_delta:=-v_last.delta;
  SELECT sku INTO v_sku FROM public.product_variants WHERE id=v_variant;
 ELSE RAISE EXCEPTION 'Tindakan opname tidak dikenal';END IF;
 IF v_kind='expected' THEN
  SELECT qty INTO STRICT v_q FROM wms_event_closing_private.expected WHERE session=v_session AND source=v_source AND variant=v_variant;
  SELECT coalesce(sum(delta),0)+v_delta INTO v_total FROM wms_event_closing_private.entry WHERE session=v_session AND source=v_source AND variant=v_variant AND kind='expected';
  IF v_total<0 OR v_total>999999 THEN RAISE EXCEPTION 'Total fisik tidak valid';END IF;
 END IF;
 v_result:=jsonb_build_object('request',v_request,'sku',coalesce(v_sku,v_code),'kind',CASE WHEN v_kind='expected' THEN 'match' ELSE v_kind END,
 'qty',v_delta,'total',v_total,'undoable',op='scan','message',CASE WHEN op='undo' THEN 'Scan terakhir dibatalkan' WHEN op='manual' THEN 'Hitung ulang zona tersimpan'
  WHEN v_kind<>'expected' THEN 'Barang perlu diperiksa; tidak masuk hitungan SKU yang diharapkan'
  WHEN v_total>v_q THEN 'Fisik lebih dari saldo WMS; hitung ulang' ELSE 'Scan tercatat di server' END);
 INSERT INTO wms_event_closing_private.entry(request,session,source,zone,actor,device,op,code,variant,kind,delta,target_request,body,receipt)
 VALUES(v_request,v_session,v_source,v_zone,v_actor,v_device,op,v_code,v_variant,v_kind,v_delta,CASE WHEN op='undo' THEN v_last.request ELSE NULL END,p,v_result);
 UPDATE wms_event_closing_private.source SET revision=revision+1 WHERE session=v_session AND source=v_source;
 RETURN v_result;
END
$f$;
REVOKE ALL ON FUNCTION public.wms_event_closing_count_v1(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_event_closing_count_v1(text,jsonb) TO authenticated;

-- A closing session cannot be bypassed via an older single-row dispatch endpoint.
-- The new validated batch RPC installs one exact, transaction-local authority per dispatch line.
CREATE TABLE wms_event_closing_private.dispatch_authority(
 tx bigint NOT NULL, transfer uuid NOT NULL, variant uuid NOT NULL, location uuid NOT NULL, qty int NOT NULL CHECK(qty>0),
 PRIMARY KEY(tx,transfer,variant,location)
);
ALTER TABLE wms_event_closing_private.dispatch_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE wms_event_closing_private.dispatch_authority FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION wms_event_closing_private.require_dispatch_authority() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 IF EXISTS(SELECT FROM wms_event_closing_private.session s JOIN public.ce_r3_mode m ON m.event=s.event AND m.phase='closing'
  JOIN public.ce_rack r ON r.event=s.event WHERE NEW.from_location_id IN(r.stage,r.reserve)) THEN
  DELETE FROM wms_event_closing_private.dispatch_authority WHERE tx=txid_current() AND transfer=NEW.transfer_id AND variant=NEW.variant_id AND location=NEW.from_location_id AND qty=NEW.qty;
  IF NOT FOUND THEN RAISE EXCEPTION 'Gunakan hasil opname bersama yang sudah dikunci';END IF;
 END IF;
 RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION wms_event_closing_private.require_dispatch_authority() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER ce_closing_shared_dispatch_guard BEFORE INSERT ON public.wms_interwarehouse_transfer_lines FOR EACH ROW EXECUTE FUNCTION wms_event_closing_private.require_dispatch_authority();

-- Prevent stale legacy return_stage from moving the physical snapshot while shared opname is active.
-- Only display -> its own Event staging is guarded, and only in closing with a shared session.
CREATE TABLE wms_event_closing_private.staging_authority(
 tx bigint NOT NULL, variant uuid NOT NULL, source uuid NOT NULL, destination uuid NOT NULL, qty int NOT NULL CHECK(qty>0),
 PRIMARY KEY(tx,variant,source,destination)
);
ALTER TABLE wms_event_closing_private.staging_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE wms_event_closing_private.staging_authority FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION wms_event_closing_private.require_staging_authority() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 IF NEW.movement_type::text='transfer' AND EXISTS(
  SELECT FROM wms_event_closing_private.session s JOIN public.ce_r3_mode m ON m.event=s.event AND m.phase='closing'
   JOIN public.ce_rack r ON r.event=s.event WHERE NEW.from_location_id=r.rack AND NEW.to_location_id=r.stage
 ) THEN
  DELETE FROM wms_event_closing_private.staging_authority WHERE tx=txid_current() AND variant=NEW.variant_id AND source=NEW.from_location_id AND destination=NEW.to_location_id AND qty=NEW.quantity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Gunakan hasil opname bersama yang sudah dikunci sebelum memindahkan display';END IF;
 END IF;
 RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION wms_event_closing_private.require_staging_authority() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER ce_closing_shared_stage_guard BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_event_closing_private.require_staging_authority();


-- Additive, Owner/Admin-only checked batch return. Existing individual/finish paths untouched.
-- One homogeneous source group, at most 100 rows, each physically counted and exact.
-- A display batch first moves display -> staging and then dispatches all valid lines atomically.
CREATE OR REPLACE FUNCTION public.wms_event_return_batch_v1(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'Asia/Jakarta'
AS $function$
DECLARE
 a uuid:=auth.uid(); who text; w uuid; target uuid; eid uuid; v_request uuid;
 er public.pos_event_p0%ROWTYPE; mode_row public.ce_r3_mode%ROWTYPE;
 rr public.ce_rack%ROWTYPE; prior public.ce_log%ROWTYPE;
 source_id uuid; dispatch_id uuid; kind text; qc_code text; item record;
 src_qty int; stage_qty int; reason text; answer jsonb; dispatch_result jsonb;
 v_count_session uuid; v_count_group wms_event_closing_private.source%ROWTYPE;
 staged jsonb; send_lines jsonb:='[]'::jsonb; rack_lines jsonb:='[]'::jsonb;
 sent jsonb:='[]'::jsonb; skipped jsonb:='[]'::jsonb; n int;
BEGIN
 IF a IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>100000 THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses batch Event ditolak';
 END IF;
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF who IS NULL OR who NOT IN ('owner','admin') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owner/Admin STORE saja';END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses x ON x.id=c.warehouse_id AND x.is_active WHERE c.warehouse_key='STORE';
 IF (p->>'store')::uuid IS DISTINCT FROM w OR public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses STORE ditolak';END IF;
 eid:=(p->>'id')::uuid; v_request:=(p->>'request')::uuid;
 IF eid IS NULL OR v_request IS NULL THEN RAISE EXCEPTION 'Event dan permintaan wajib';END IF;
 PERFORM public.wms_require_live();
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-return-batch:'||v_request,0));
 SELECT * INTO STRICT er FROM public.pos_event_p0 WHERE id=eid AND wh=w FOR UPDATE;
 SELECT * INTO prior FROM public.ce_log WHERE ce_log.req=v_request;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM a OR prior.event IS DISTINCT FROM eid OR prior.action IS DISTINCT FROM 'return_batch' OR
     (p->'check_only' IS DISTINCT FROM 'true'::jsonb AND prior.body IS DISTINCT FROM p) THEN RAISE EXCEPTION 'Nomor permintaan sudah dipakai';END IF;
  RETURN prior.result;
 END IF;
 -- Status is serialized with submission; no inventory mutations.
 IF p->'check_only'='true'::jsonb THEN RETURN jsonb_build_object('request_id',v_request,'status','NOT_FOUND');END IF;
 SELECT * INTO STRICT mode_row FROM public.ce_r3_mode WHERE event=eid FOR UPDATE;
 IF mode_row.phase IS DISTINCT FROM 'closing' OR er.state IS DISTINCT FROM 'approved' OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
 OR EXISTS(SELECT FROM public.ce_shift WHERE event=eid AND closed IS NULL)
 OR EXISTS(SELECT FROM public.ce_r3_attempt WHERE event=eid AND state IN ('prepared','paid_pending'))
 OR EXISTS(SELECT FROM public.ce_void c JOIN public.ce_log l ON l.req=c.sale WHERE l.event=eid AND c.approved IS NULL)
 THEN RAISE EXCEPTION 'Event harus tahap penutupan, seluruh shift/pembayaran/void selesai, dan fisik terkonfirmasi';END IF;
 kind:=p->>'kind'; qc_code:=p->>'qc'; source_id:=(p->>'source')::uuid;
 IF kind IS NULL OR kind NOT IN ('display','reserve','stage') OR qc_code IS NULL OR qc_code NOT IN ('NORMAL','DEFECT') OR source_id IS NULL THEN RAISE EXCEPTION 'Pilih satu lokasi dan satu kondisi Event';END IF;
 SELECT * INTO STRICT rr FROM public.ce_rack WHERE event=eid AND qc=qc_code
  AND CASE kind WHEN 'display' THEN rack=source_id WHEN 'reserve' THEN reserve=source_id ELSE stage=source_id END FOR SHARE;
 dispatch_id:=CASE kind WHEN 'display' THEN rr.stage ELSE source_id END;
 SELECT id INTO v_count_session FROM wms_event_closing_private.session WHERE event=eid;
 IF v_count_session IS NOT NULL THEN
  IF (p->>'count_session')::uuid IS DISTINCT FROM v_count_session THEN RAISE EXCEPTION 'Gunakan sesi opname bersama yang aktif';END IF;
  SELECT * INTO STRICT v_count_group FROM wms_event_closing_private.source WHERE session=v_count_session AND source=source_id FOR UPDATE;
  IF v_count_group.sealed_at IS NULL OR v_count_group.revision IS DISTINCT FROM (p->>'count_revision')::bigint OR v_count_group.kind<>kind OR v_count_group.qc<>qc_code
   THEN RAISE EXCEPTION 'Hasil opname lokasi belum dikunci atau berubah';END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.locations l JOIN public.locations dl ON dl.area_id=l.area_id
  JOIN public.stock_areas sa ON sa.id=l.area_id WHERE l.id=source_id AND dl.id=dispatch_id AND l.is_active AND dl.is_active AND sa.is_active
   AND sa.warehouse_id=w AND upper(sa.area_type::text)=qc_code) THEN RAISE EXCEPTION 'Lokasi/QC Event tidak valid';END IF;
 SELECT c.warehouse_id INTO STRICT target FROM public.wms_warehouse_config c JOIN public.warehouses x ON x.id=c.warehouse_id AND x.is_active WHERE c.warehouse_key='UTAMA';
 IF target=w THEN RAISE EXCEPTION 'Gudang tujuan tidak valid';END IF;
 IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Pilih 1–100 baris yang telah dihitung';END IF;
 IF jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Pilih 1–100 baris yang telah dihitung';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p->'lines') j
  WHERE jsonb_typeof(j) IS DISTINCT FROM 'object' OR jsonb_typeof(j->'variant') IS DISTINCT FROM 'string'
   OR coalesce(j->>'variant','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR jsonb_typeof(j->'physical') IS DISTINCT FROM 'number'
   OR coalesce(j->>'qty','') !~ '^[1-9][0-9]{0,8}$' OR coalesce(j->>'physical','') !~ '^[1-9][0-9]{0,8}$'
   OR j->'qty' IS DISTINCT FROM j->'physical') THEN RAISE EXCEPTION 'Setiap qty fisik harus sama dengan qty WMS dan lebih dari nol';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p->'lines') x(variant uuid) GROUP BY x.variant HAVING count(*)>1) THEN RAISE EXCEPTION 'SKU ganda dalam batch';END IF;
 -- Deterministic locking; if a missing staging row is concurrently inserted, recheck after transfer.
 PERFORM i.id FROM public.inventory i JOIN jsonb_to_recordset(p->'lines') x(variant uuid) ON x.variant=i.variant_id
  WHERE i.location_id IN(source_id,dispatch_id) ORDER BY i.variant_id,i.location_id FOR UPDATE OF i;
 FOR item IN SELECT * FROM jsonb_to_recordset(p->'lines') x(variant uuid,qty int,physical int) ORDER BY variant LOOP
  reason:=NULL;
  SELECT qty_on_hand INTO src_qty FROM public.inventory WHERE location_id=source_id AND variant_id=item.variant;
  IF src_qty IS DISTINCT FROM item.qty THEN reason:='Saldo berubah; hitung ulang';
  ELSIF v_count_session IS NOT NULL AND (
    EXISTS(SELECT FROM wms_event_closing_private.dispatched d WHERE d.session=v_count_session AND d.source=source_id AND d.variant=item.variant) OR
    NOT EXISTS(SELECT FROM wms_event_closing_private.expected ex JOIN public.inventory i ON i.location_id=ex.source AND i.variant_id=ex.variant
     WHERE ex.session=v_count_session AND ex.source=source_id AND ex.variant=item.variant AND ex.qty=item.qty AND i.updated_at IS NOT DISTINCT FROM ex.inventory_version)
    OR (SELECT coalesce(sum(en.delta),0) FROM wms_event_closing_private.entry en WHERE en.session=v_count_session AND en.source=source_id AND en.variant=item.variant AND en.kind='expected')<>item.physical
    OR EXISTS(SELECT FROM wms_event_closing_private.entry en WHERE en.session=v_count_session AND en.source=source_id AND en.variant=item.variant AND en.kind<>'expected'
     GROUP BY en.kind HAVING sum(en.delta)>0)
  ) THEN reason:='Hasil opname bersama belum sesuai atau saldo berubah';
  ELSIF public.ce_correction_held_v1(eid,item.variant,qc_code,'sell')>0 OR public.ce_correction_held_v1(eid,item.variant,qc_code,'reserve')>0
     OR public.ce_correction_held_v1(eid,item.variant,qc_code,'stage')>0
     OR EXISTS(SELECT 1 FROM public.ce_quick_display_correction_v1 c WHERE c.event=eid AND c.variant=item.variant AND c.qc=qc_code AND c.status='pending')
   THEN reason:='Koreksi stok tertunda';
  ELSIF kind='display' THEN
   SELECT qty_on_hand INTO stage_qty FROM public.inventory WHERE location_id=dispatch_id AND variant_id=item.variant;
   IF coalesce(stage_qty,0)<>0 THEN reason:='Saldo staging belum kosong; tangani dahulu';END IF;
  END IF;
  IF reason IS NOT NULL THEN
   skipped:=skipped||jsonb_build_array(jsonb_build_object('variant',item.variant,'qty',item.qty,'reason',reason,'current_qty',coalesce(src_qty,0)));
  ELSE
   sent:=sent||jsonb_build_array(jsonb_build_object('variant',item.variant,'qty',item.qty));
   send_lines:=send_lines||jsonb_build_array(jsonb_build_object('variant_id',item.variant,'from_location_id',dispatch_id,'qty',item.qty,'confirmed',true));
   IF kind='display' THEN
    rack_lines:=rack_lines||jsonb_build_array(jsonb_build_object('variant_id',item.variant,'from_location_id',source_id,'to_location_id',dispatch_id,'qty',item.qty,'confirmed',true));
   END IF;
  END IF;
 END LOOP;
 n:=jsonb_array_length(sent);
 IF n>0 THEN
  IF kind='display' THEN
   INSERT INTO public.ce_permit(tx,rack,variant,delta) SELECT txid_current(),source_id,x.variant,-x.qty FROM jsonb_to_recordset(sent) x(variant uuid,qty int);
   IF v_count_session IS NOT NULL THEN
    INSERT INTO wms_event_closing_private.staging_authority(tx,variant,source,destination,qty) SELECT txid_current(),x.variant,source_id,dispatch_id,x.qty FROM jsonb_to_recordset(sent) x(variant uuid,qty int);
   END IF;
   staged:=public.wms_post_rack_transfer_v63(md5(v_request::text||':stage')::uuid,w,rack_lines,NULL,'Clearance kembali ke staging');
   IF staged->>'status' IS DISTINCT FROM 'POSTED' OR EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) OR EXISTS(SELECT FROM wms_event_closing_private.staging_authority WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Transfer staging belum lengkap';END IF;
  END IF;
  -- Exact whole balance in dispatch rack; staging and dispatch occur within the same transaction.
  IF EXISTS(SELECT 1 FROM jsonb_to_recordset(sent) x(variant uuid,qty int) LEFT JOIN public.inventory i ON i.variant_id=x.variant AND i.location_id=dispatch_id WHERE i.qty_on_hand IS DISTINCT FROM x.qty) THEN
   RAISE EXCEPTION 'Saldo pengiriman berubah; batch dibatalkan tanpa mengurangi stok';
  END IF;
  INSERT INTO public.ce_permit(tx,rack,variant,delta) SELECT txid_current(),dispatch_id,x.variant,-x.qty FROM jsonb_to_recordset(sent) x(variant uuid,qty int);
  IF v_count_session IS NOT NULL THEN
   INSERT INTO wms_event_closing_private.dispatch_authority(tx,transfer,variant,location,qty)
    SELECT txid_current(),v_request,x.variant,dispatch_id,x.qty FROM jsonb_to_recordset(sent) x(variant uuid,qty int);
  END IF;
  dispatch_result:=public.wms_dispatch_transfer_v63(v_request,w,target,send_lines,'Sisa EVENT '||eid::text);
  IF EXISTS(SELECT FROM wms_event_closing_private.dispatch_authority WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Izin opname belum lengkap';END IF;
  IF dispatch_result->>'status' IS DISTINCT FROM 'IN_TRANSIT' OR EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Pengiriman belum lengkap';END IF;
  IF v_count_session IS NOT NULL THEN
   INSERT INTO wms_event_closing_private.dispatched(session,source,variant,qty,transfer,dispatched_by)
    SELECT v_count_session,source_id,x.variant,x.qty,v_request,a FROM jsonb_to_recordset(sent) x(variant uuid,qty int);
  END IF;
 END IF;
 answer:=jsonb_build_object('request_id',v_request,'status',CASE WHEN n>0 THEN 'IN_TRANSIT' ELSE 'NO_MATCH' END,'sent',sent,'skipped',skipped,'transfer',dispatch_result,'staging',staged);
 INSERT INTO public.ce_log(req,event,actor,shift_id,action,body,result) VALUES(v_request,eid,a,NULL,'return_batch',p,answer);
 INSERT INTO public.ce_r3_audit(event,actor,action,detail) VALUES(eid,a,'return_batch',p||jsonb_build_object('result',answer));
 RETURN answer;
END
$function$;
REVOKE ALL ON FUNCTION public.wms_event_return_batch_v1(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_event_return_batch_v1(jsonb) TO authenticated;

