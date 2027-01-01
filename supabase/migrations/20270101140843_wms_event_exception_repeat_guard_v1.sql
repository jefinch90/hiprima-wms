-- A repeat hold is an idempotent receipt only: never a scan/count/stock ledger entry.
CREATE TABLE wms_event_closing_private.repeat_hold(
 request uuid PRIMARY KEY,session uuid NOT NULL,source uuid NOT NULL,zone text NOT NULL,actor uuid NOT NULL,device uuid NOT NULL,
 canonical text NOT NULL,code text NOT NULL,seen_qty bigint NOT NULL CHECK(seen_qty>=0),body jsonb NOT NULL,receipt jsonb NOT NULL,
 confirmed_request uuid UNIQUE,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(session,source,zone) REFERENCES wms_event_closing_private.zone(session,source,zone)
);
ALTER TABLE wms_event_closing_private.repeat_hold ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wms_event_closing_private.repeat_hold FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.wms_event_closing_count_v1(op text, p jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'Asia/Jakarta'
AS $function$
DECLARE v_actor uuid:=auth.uid();v_role text;v_store uuid;v_event uuid;v_name text;v_session uuid;v_device uuid;
 v_source uuid;v_zone text;v_request uuid;v_code text;v_variant uuid;v_sku text;v_kind text;v_label_qc text;v_ids uuid[];
 v_q int;v_current int;v_total int;v_delta int;v_result jsonb;v_groups jsonb;v_prior wms_event_closing_private.entry%ROWTYPE;
 v_group wms_event_closing_private.source%ROWTYPE;v_claim wms_event_closing_private.zone%ROWTYPE;
 v_last wms_event_closing_private.entry%ROWTYPE;v_owner boolean;v_hold wms_event_closing_private.repeat_hold%ROWTYPE;v_key text;v_seen bigint;v_other bigint:=0;v_hold_id uuid;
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
     'status',CASE WHEN EXISTS(SELECT FROM wms_event_closing_private.retained r WHERE r.session=e.session AND r.source=e.source AND r.variant=e.variant) THEN 'retained' WHEN EXISTS(SELECT FROM wms_event_closing_private.dispatched d WHERE d.session=e.session AND d.source=e.source AND d.variant=e.variant) THEN 'sent' WHEN coalesce(i.qty_on_hand,0)<>e.qty OR i.updated_at IS DISTINCT FROM e.inventory_version THEN 'stale' WHEN x.a+x.b=e.qty THEN 'match' WHEN x.a+x.b>e.qty THEN 'excess'
      WHEN x.a+x.b=0 AND NOT (SELECT bool_and(z.submitted_at IS NOT NULL) FROM wms_event_closing_private.zone z WHERE z.session=s.session AND z.source=s.source) THEN 'uncounted' ELSE 'short' END) ORDER BY pv.sku)
     FROM wms_event_closing_private.expected e JOIN public.product_variants pv ON pv.id=e.variant LEFT JOIN public.inventory i ON i.variant_id=e.variant AND i.location_id=e.source
     CROSS JOIN LATERAL(SELECT coalesce(sum(en.delta) FILTER(WHERE en.zone='A'),0) a,coalesce(sum(en.delta) FILTER(WHERE en.zone='B'),0) b
      FROM wms_event_closing_private.entry en WHERE en.session=e.session AND en.source=e.source AND en.variant=e.variant AND en.kind='expected') x
     WHERE e.session=s.session AND e.source=s.source),'[]'::jsonb),
   'exceptionScans',coalesce((SELECT jsonb_agg(jsonb_build_object('request',en.request,'code',en.code,'sku',pv.sku,'variant',en.variant,'kind',en.kind,'zone',en.zone,'at',en.created_at,
    'canUndo',s.sealed_at IS NULL AND z.submitted_at IS NULL AND z.actor=v_actor AND z.device=v_device AND en.actor=v_actor AND en.device=v_device) ORDER BY en.zone,en.created_at,en.request)
    FROM wms_event_closing_private.entry en JOIN wms_event_closing_private.zone z ON z.session=en.session AND z.source=en.source AND z.zone=en.zone LEFT JOIN public.product_variants pv ON pv.id=en.variant
    WHERE en.session=s.session AND en.source=s.source AND en.op='scan' AND en.kind<>'expected' AND en.delta=1
      AND NOT EXISTS(SELECT FROM wms_event_closing_private.entry un WHERE un.target_request=en.request)),'[]'::jsonb),
   'issues',coalesce((SELECT jsonb_agg(jsonb_build_object('code',q.code,'sku',q.sku,'kind',q.kind,'qty',q.qty,'zone',q.zone,'reviewed',EXISTS(SELECT FROM wms_event_closing_private.issue_review rv WHERE rv.session=s.session AND rv.source=s.source AND rv.zone=q.zone AND rv.kind=q.kind AND rv.code=q.code)))
    FROM (SELECT en.code,pv.sku,en.kind,en.zone,sum(en.delta) qty FROM wms_event_closing_private.entry en LEFT JOIN public.product_variants pv ON pv.id=en.variant
      WHERE en.session=s.session AND en.source=s.source AND en.kind<>'expected' GROUP BY en.code,pv.sku,en.kind,en.zone HAVING sum(en.delta)>0) q),'[]'::jsonb)
  ) ORDER BY CASE s.kind WHEN 'display' THEN 1 WHEN 'reserve' THEN 2 ELSE 3 END,s.qc DESC),'[]'::jsonb) INTO v_groups
  FROM wms_event_closing_private.source s WHERE s.session=v_session;
  RETURN jsonb_build_object('event',v_event,'store',v_store,'name',v_name,'actor',v_actor,'canReview',v_owner,'session',v_session,'phase','closing','updated',now(),'groups',v_groups,'retentionDestinations',CASE WHEN v_owner THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',l.id,'code',l.code,'name',l.name) ORDER BY CASE WHEN l.code='D1-T19' THEN 0 ELSE 1 END,l.code) FROM wms_event_closing_private.retention_destination d JOIN public.locations l ON l.id=d.location_id JOIN public.stock_areas a ON a.id=l.area_id WHERE d.enabled AND l.is_active AND a.is_active AND a.warehouse_id=v_store AND upper(a.area_type::text)='DEFECT' AND NOT EXISTS(SELECT FROM public.ce_rack r WHERE l.id IN(r.rack,r.stage,r.reserve))),'[]'::jsonb) ELSE '[]'::jsonb END);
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
  SELECT * INTO v_hold FROM wms_event_closing_private.repeat_hold WHERE request=v_request;
  IF FOUND THEN
   IF v_hold.actor IS DISTINCT FROM v_actor OR v_hold.device IS DISTINCT FROM v_device OR v_hold.session IS DISTINCT FROM v_session OR v_hold.source IS DISTINCT FROM v_source OR v_hold.zone IS DISTINCT FROM v_zone THEN RAISE EXCEPTION 'Akses nomor scan ditolak' USING ERRCODE='42501';END IF;
   RETURN v_hold.receipt;
  END IF;
  RETURN jsonb_build_object('request',v_request,'kind','NOT_FOUND');
 END IF;
 IF op IN('scan','manual','undo') THEN
  v_request:=(p->>'request')::uuid;
  IF v_request IS NULL THEN RAISE EXCEPTION 'Permintaan wajib';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-count-request:'||v_request,0));
  SELECT * INTO v_prior FROM wms_event_closing_private.entry WHERE request=v_request;
  IF FOUND THEN
   IF v_prior.actor IS DISTINCT FROM v_actor OR v_prior.device IS DISTINCT FROM v_device OR v_prior.body IS DISTINCT FROM p OR v_prior.op IS DISTINCT FROM op THEN RAISE EXCEPTION 'Nomor scan sudah digunakan';END IF;
   RETURN v_prior.receipt;
  END IF;
  SELECT * INTO v_hold FROM wms_event_closing_private.repeat_hold WHERE request=v_request;
  IF FOUND THEN
   IF op<>'scan' OR v_hold.actor IS DISTINCT FROM v_actor OR v_hold.device IS DISTINCT FROM v_device OR v_hold.body IS DISTINCT FROM p THEN RAISE EXCEPTION 'Nomor scan sudah digunakan';END IF;
   RETURN v_hold.receipt;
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
  IF v_kind='expected' AND p ? 'additional_hold' THEN RAISE EXCEPTION 'Konfirmasi tambahan tidak berlaku untuk scan reguler';END IF;
  IF v_kind<>'expected' THEN
   v_key:=CASE WHEN v_variant IS NOT NULL THEN 'variant:'||v_variant ELSE 'code:'||public.wms_sku_search_key_v1(v_code) END;
   SELECT coalesce(sum(en.delta) FILTER(WHERE en.zone=v_zone),0),coalesce(sum(en.delta) FILTER(WHERE en.zone<>v_zone),0)
   INTO v_seen,v_other FROM wms_event_closing_private.entry en
   WHERE en.session=v_session AND en.source=v_source AND en.kind<>'expected'
    AND CASE WHEN en.variant IS NOT NULL THEN 'variant:'||en.variant ELSE 'code:'||public.wms_sku_search_key_v1(en.code) END=v_key;
   IF p ? 'additional_hold' THEN
    IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR p->'repeat_guard_v1' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Konfirmasi barang fisik tambahan wajib';END IF;
    v_hold_id:=(p->>'additional_hold')::uuid;
    SELECT * INTO v_hold FROM wms_event_closing_private.repeat_hold WHERE request=v_hold_id FOR UPDATE;
    IF NOT FOUND OR v_hold.request=v_request OR v_hold.session IS DISTINCT FROM v_session OR v_hold.source IS DISTINCT FROM v_source OR v_hold.zone IS DISTINCT FROM v_zone OR v_hold.actor IS DISTINCT FROM v_actor OR v_hold.device IS DISTINCT FROM v_device OR v_hold.canonical IS DISTINCT FROM v_key OR v_hold.code IS DISTINCT FROM v_code OR v_hold.confirmed_request IS NOT NULL OR v_hold.seen_qty<=0 THEN RAISE EXCEPTION 'Konfirmasi tambahan tidak valid atau sudah digunakan';END IF;
    IF v_hold.seen_qty IS DISTINCT FROM v_seen OR v_hold.created_at<clock_timestamp()-interval '5 minutes' THEN v_hold_id:=NULL;END IF;
   END IF;
   IF (v_seen>0 OR p ? 'additional_hold') AND v_hold_id IS NULL THEN
    v_result:=jsonb_build_object('request',v_request,'sku',coalesce(v_sku,v_code),'code',v_code,'kind',CASE WHEN p->'repeat_guard_v1'='true'::jsonb THEN 'repeat_exception' ELSE v_kind END,'qty',0,'undoable',false,'seen_qty',v_seen,'other_zone_qty',v_other,'can_add',v_seen>0,
     'message',CASE WHEN p->'repeat_guard_v1' IS DISTINCT FROM 'true'::jsonb THEN 'Sudah tercatat sebagai pengecualian. Scan ulang tidak menambah. Muat ulang halaman sebelum mencatat barang fisik tambahan.' WHEN v_seen>0 THEN 'Barang ini sudah tercatat sebagai pengecualian. Belum ditambah. Pastikan barang fisik berbeda sebelum tambah 1 pcs.' ELSE 'Hitungan berubah. Belum ditambah. Periksa fisik lalu scan ulang barang belum tercatat.' END);
    INSERT INTO wms_event_closing_private.repeat_hold(request,session,source,zone,actor,device,canonical,code,seen_qty,body,receipt)
    VALUES(v_request,v_session,v_source,v_zone,v_actor,v_device,v_key,v_code,v_seen,p,v_result);
    RETURN v_result;
   END IF;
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
  IF p->'exception'='true'::jsonb THEN
   IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR length(btrim(coalesce(p->>'reason',''))) NOT BETWEEN 5 AND 250 THEN RAISE EXCEPTION 'Konfirmasi fisik dan alasan koreksi wajib';END IF;
   SELECT * INTO v_last FROM wms_event_closing_private.entry en
    WHERE en.request=(p->>'scan')::uuid AND en.session=v_session AND en.source=v_source AND en.zone=v_zone
      AND en.actor=v_actor AND en.device=v_device AND en.op='scan' AND en.kind<>'expected' AND en.delta=1
      AND NOT EXISTS(SELECT FROM wms_event_closing_private.entry un WHERE un.target_request=en.request);
   IF v_last.request IS NULL THEN RAISE EXCEPTION 'Scan pengecualian tidak aktif, sudah dikoreksi, atau bukan milik perangkat ini';END IF;
  ELSE
  SELECT * INTO v_last FROM wms_event_closing_private.entry en
   WHERE en.session=v_session AND en.source=v_source AND en.zone=v_zone AND en.actor=v_actor AND en.device=v_device AND en.op IN('scan','manual')
    AND NOT EXISTS(SELECT FROM wms_event_closing_private.entry un WHERE un.target_request=en.request)
   ORDER BY en.created_at DESC,en.request DESC LIMIT 1;
  IF v_last.request IS NULL OR v_last.request IS DISTINCT FROM (p->>'scan')::uuid OR v_last.op<>'scan' THEN RAISE EXCEPTION 'Hanya scan terakhir milik perangkat ini dapat dibatalkan';END IF;
  END IF;
  v_variant:=v_last.variant;v_code:=v_last.code;v_kind:=v_last.kind;v_delta:=-v_last.delta;
  SELECT sku INTO v_sku FROM public.product_variants WHERE id=v_variant;
 ELSE RAISE EXCEPTION 'Tindakan opname tidak dikenal';END IF;
 IF v_kind='expected' THEN
  SELECT qty INTO STRICT v_q FROM wms_event_closing_private.expected WHERE session=v_session AND source=v_source AND variant=v_variant;
  SELECT coalesce(sum(delta),0)+v_delta INTO v_total FROM wms_event_closing_private.entry WHERE session=v_session AND source=v_source AND variant=v_variant AND kind='expected';
  IF v_total<0 OR v_total>999999 THEN RAISE EXCEPTION 'Total fisik tidak valid';END IF;
 END IF;
 v_result:=jsonb_build_object('request',v_request,'sku',coalesce(v_sku,v_code),'kind',CASE WHEN v_kind='expected' THEN 'match' ELSE v_kind END,
 'qty',v_delta,'total',v_total,'other_zone_qty',v_other,'undoable',op='scan','message',CASE WHEN op='undo' THEN CASE WHEN p->'exception'='true'::jsonb THEN 'Scan pengecualian dikoreksi; stok tidak berubah' ELSE 'Scan terakhir dibatalkan' END WHEN op='manual' THEN 'Hitung ulang zona tersimpan'
  WHEN v_kind<>'expected' THEN 'Tercatat 1 pcs sebagai pengecualian (bukan stok WMS). Jangan scan ulang barang yang sama.'||CASE WHEN v_other>0 THEN ' SKU yang sama juga tercatat di zona lain; pastikan barang berbeda.' ELSE '' END
  WHEN v_total>v_q THEN 'Fisik lebih dari saldo WMS; hitung ulang' ELSE 'Scan tercatat di server' END);
 INSERT INTO wms_event_closing_private.entry(request,session,source,zone,actor,device,op,code,variant,kind,delta,target_request,body,receipt)
 VALUES(v_request,v_session,v_source,v_zone,v_actor,v_device,op,v_code,v_variant,v_kind,v_delta,CASE WHEN op='undo' THEN v_last.request ELSE NULL END,p,v_result);
 IF v_hold_id IS NOT NULL THEN UPDATE wms_event_closing_private.repeat_hold SET confirmed_request=v_request WHERE request=v_hold_id AND confirmed_request IS NULL;IF NOT FOUND THEN RAISE EXCEPTION 'Konfirmasi tambahan sudah digunakan';END IF;END IF;
 UPDATE wms_event_closing_private.source SET revision=revision+1 WHERE session=v_session AND source=v_source;
 RETURN v_result;
END
$function$
;

