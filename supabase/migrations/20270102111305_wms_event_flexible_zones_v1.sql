-- Extend optional physical zones to four per location. Existing claims and count ledger are unchanged.
-- countA = zone A; countB = total B/C/D for legacy clients; zoneCounts is actual per-zone data.
ALTER TABLE wms_event_closing_private.zone DROP CONSTRAINT zone_zone_check;
ALTER TABLE wms_event_closing_private.zone ADD CONSTRAINT zone_zone_check CHECK (zone IN ('A','B','C','D'));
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
 v_last wms_event_closing_private.entry%ROWTYPE;v_owner boolean;v_hold wms_event_closing_private.repeat_hold%ROWTYPE;v_key text;v_seen bigint;v_other bigint:=0;v_hold_id uuid;v_block wms_event_closing_private.partial_blocked%ROWTYPE;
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
   'zones',(SELECT jsonb_agg(jsonb_build_object('zone',z.zone,'actor',z.actor,'name',pr.full_name,'claimedAt',z.claimed_at,'hasHistory',EXISTS(SELECT FROM wms_event_closing_private.entry en WHERE en.session=z.session AND en.source=z.source AND en.zone=z.zone) OR EXISTS(SELECT FROM wms_event_closing_private.repeat_hold h WHERE h.session=z.session AND h.source=z.source AND h.zone=z.zone) OR EXISTS(SELECT FROM wms_event_closing_private.partial_blocked h WHERE h.session=z.session AND h.source=z.source AND h.zone=z.zone),'device',CASE WHEN z.actor=v_actor THEN z.device ELSE NULL END,
    'state',CASE WHEN z.submitted_at IS NOT NULL THEN 'submitted' WHEN z.actor IS NOT NULL THEN 'counting' ELSE 'open' END,
    'pieces',coalesce((SELECT sum(en.delta) FROM wms_event_closing_private.entry en WHERE en.session=z.session AND en.source=z.source AND en.zone=z.zone AND en.kind='expected'),0),
    'last',(SELECT CASE WHEN en.op='scan' THEN en.request ELSE NULL END FROM wms_event_closing_private.entry en WHERE en.session=z.session AND en.source=z.source AND en.zone=z.zone AND en.actor=v_actor AND en.device=v_device AND en.op IN('scan','manual')
         AND NOT EXISTS(SELECT FROM wms_event_closing_private.entry un WHERE un.target_request=en.request) ORDER BY en.created_at DESC,en.request DESC LIMIT 1)) ORDER BY z.zone)
    FROM wms_event_closing_private.zone z LEFT JOIN public.profiles pr ON pr.id=z.actor WHERE z.session=s.session AND z.source=s.source),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('variant',e.variant,'sku',pv.sku,'expected',e.qty,'current',coalesce(i.qty_on_hand,0),'countA',x.a,'countB',x.b,'zoneCounts',coalesce((SELECT jsonb_object_agg(q.zone,q.qty) FROM (SELECT en.zone,sum(en.delta) qty FROM wms_event_closing_private.entry en WHERE en.session=e.session AND en.source=e.source AND en.variant=e.variant AND en.kind='expected' GROUP BY en.zone) q),'{}'::jsonb),'releasedQty',coalesce((SELECT sum(r.qty) FROM wms_event_closing_private.partial_release r WHERE r.session=e.session AND r.source=e.source AND r.variant=e.variant),0),
     'releaseRemaining',(SELECT r.remaining FROM wms_event_closing_private.partial_release r WHERE r.session=e.session AND r.source=e.source AND r.variant=e.variant ORDER BY r.release_revision DESC LIMIT 1),
     'status',CASE WHEN EXISTS(SELECT FROM wms_event_closing_private.retained r WHERE r.session=e.session AND r.source=e.source AND r.variant=e.variant) THEN 'retained' WHEN EXISTS(SELECT FROM wms_event_closing_private.dispatched d WHERE d.session=e.session AND d.source=e.source AND d.variant=e.variant) THEN 'sent' WHEN coalesce(i.qty_on_hand,0)<>e.qty OR i.updated_at IS DISTINCT FROM e.inventory_version THEN 'stale' WHEN x.a+x.b=e.qty THEN 'match' WHEN x.a+x.b>e.qty THEN 'excess'
      WHEN x.a+x.b=0 AND NOT (SELECT bool_and(z.submitted_at IS NOT NULL) FROM wms_event_closing_private.zone z WHERE z.session=s.session AND z.source=s.source) THEN 'uncounted' ELSE 'short' END) ORDER BY pv.sku)
     FROM wms_event_closing_private.expected e JOIN public.product_variants pv ON pv.id=e.variant LEFT JOIN public.inventory i ON i.variant_id=e.variant AND i.location_id=e.source
     CROSS JOIN LATERAL(SELECT coalesce(sum(en.delta) FILTER(WHERE en.zone='A'),0) a,coalesce(sum(en.delta) FILTER(WHERE en.zone<>'A'),0) b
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
  SELECT * INTO v_block FROM wms_event_closing_private.partial_blocked WHERE request=v_request;
  IF FOUND THEN
   IF v_block.actor IS DISTINCT FROM v_actor OR v_block.device IS DISTINCT FROM v_device OR v_block.session IS DISTINCT FROM v_session OR v_block.source IS DISTINCT FROM v_source OR v_block.zone IS DISTINCT FROM v_zone THEN RAISE EXCEPTION 'Akses nomor scan ditolak' USING ERRCODE='42501';END IF;
   RETURN v_block.receipt;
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
  SELECT * INTO v_block FROM wms_event_closing_private.partial_blocked WHERE request=v_request;
  IF FOUND THEN
   IF v_block.actor IS DISTINCT FROM v_actor OR v_block.device IS DISTINCT FROM v_device OR v_block.body IS DISTINCT FROM p OR v_block.op IS DISTINCT FROM op THEN RAISE EXCEPTION 'Nomor scan sudah digunakan';END IF;
   RETURN v_block.receipt;
  END IF;
 END IF;
 IF op='review_issue' THEN
  IF NOT v_owner OR v_group.sealed_at IS NULL OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Hanya Owner/Admin review hasil yang sudah terkunci' USING ERRCODE='42501';END IF;
  IF length(btrim(coalesce(p->>'reason',''))) NOT BETWEEN 5 AND 500 OR length(btrim(coalesce(p->>'reference',''))) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Catatan penyelesaian dan referensi wajib';END IF;
  v_code:=p->>'code';v_kind:=p->>'kind';
  IF v_zone NOT IN('A','B','C','D') OR v_kind NOT IN('unexpected','unknown','ambiguous','qc_mismatch') THEN RAISE EXCEPTION 'Pengecualian tidak sesuai';END IF;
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
  THEN RAISE EXCEPTION 'Rekap berubah atau seluruh zona belum selesai';END IF;
  UPDATE wms_event_closing_private.source SET sealed_at=now(),sealed_by=v_actor,revision=revision+1 WHERE session=v_session AND source=v_source RETURNING revision INTO v_q;
  RETURN jsonb_build_object('status','sealed','revision',v_q);
 END IF;

 IF op='add_zone' THEN
  IF NOT v_owner OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Owner/Admin harus mengonfirmasi zona tambahan' USING ERRCODE='42501';END IF;
  IF (p->>'revision')::bigint IS DISTINCT FROM v_group.revision THEN RAISE EXCEPTION 'Rekap berubah. Sinkronkan dulu';END IF;
  IF v_zone NOT IN('C','D') OR v_zone IS NULL THEN RAISE EXCEPTION 'Maksimum empat zona A–D';END IF;
  IF v_zone='D' AND NOT EXISTS(SELECT FROM wms_event_closing_private.zone WHERE session=v_session AND source=v_source AND zone='C') THEN RAISE EXCEPTION 'Tambahkan Zona C lebih dahulu';END IF;
  INSERT INTO wms_event_closing_private.zone(session,source,zone) VALUES(v_session,v_source,v_zone) ON CONFLICT DO NOTHING;
  IF FOUND THEN
   UPDATE wms_event_closing_private.source SET revision=revision+1 WHERE session=v_session AND source=v_source;
   INSERT INTO public.ce_r3_audit(event,actor,action,detail) VALUES(v_event,v_actor,'count_add_zone',jsonb_build_object('session',v_session,'source',v_source,'zone',v_zone));
  END IF;
  RETURN jsonb_build_object('status','zone_added','zone',v_zone);
 END IF;
 IF v_zone NOT IN('A','B','C','D') OR v_zone IS NULL THEN RAISE EXCEPTION 'Pilih zona fisik';END IF;
 SELECT * INTO STRICT v_claim FROM wms_event_closing_private.zone WHERE session=v_session AND source=v_source AND zone=v_zone FOR UPDATE;

 IF op IN('release_zone','remove_zone') THEN
  IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Konfirmasi pemisahan barang dan antrean selesai diperlukan';END IF;
  IF (p->>'expected_claimed_at')::timestamptz IS DISTINCT FROM v_claim.claimed_at THEN RAISE EXCEPTION 'Petugas zona berubah. Sinkronkan dulu';END IF;
  IF v_claim.submitted_at IS NOT NULL THEN RAISE EXCEPTION 'Zona selesai tidak dapat dilepas';END IF;
  IF op='remove_zone' THEN
   IF NOT v_owner OR v_zone NOT IN('C','D') OR v_claim.actor IS NOT NULL THEN RAISE EXCEPTION 'Hanya Owner/Admin dapat menghapus zona tambahan kosong yang belum ditugaskan' USING ERRCODE='42501';END IF;
   IF v_zone='C' AND EXISTS(SELECT FROM wms_event_closing_private.zone WHERE session=v_session AND source=v_source AND zone='D') THEN RAISE EXCEPTION 'Kurangi Zona D terlebih dahulu';END IF;
  ELSE
   IF v_claim.actor IS NULL THEN RAISE EXCEPTION 'Zona sudah tersedia';END IF;
   IF v_claim.actor IS DISTINCT FROM v_actor OR v_claim.device IS DISTINCT FROM v_device THEN
    IF NOT v_owner THEN RAISE EXCEPTION 'Hanya pemilik zona atau Owner/Admin yang dapat melepas' USING ERRCODE='42501';END IF;
   END IF;
  END IF;
  -- A supervisor may recover an abandoned empty zone only. A live non-empty
  -- handover must be initiated from its current device after queue sync.
  IF op='remove_zone' OR v_claim.actor IS DISTINCT FROM v_actor OR v_claim.device IS DISTINCT FROM v_device THEN
   IF EXISTS(SELECT FROM wms_event_closing_private.entry WHERE session=v_session AND source=v_source AND zone=v_zone)
    OR EXISTS(SELECT FROM wms_event_closing_private.repeat_hold WHERE session=v_session AND source=v_source AND zone=v_zone)
    OR EXISTS(SELECT FROM wms_event_closing_private.partial_blocked WHERE session=v_session AND source=v_source AND zone=v_zone)
   THEN RAISE EXCEPTION 'Zona memiliki riwayat. Petugas lama harus sinkronkan dan melepas melalui perangkatnya';END IF;
  ELSE
   IF EXISTS(SELECT FROM wms_event_closing_private.entry WHERE session=v_session AND source=v_source AND zone=v_zone AND kind<>'expected' GROUP BY kind,code HAVING sum(delta)>0)
   THEN RAISE EXCEPTION 'Selesaikan pengecualian barang terlebih dahulu sebelum serah terima';END IF;
  END IF;
  INSERT INTO public.ce_r3_audit(event,actor,action,detail) VALUES(v_event,v_actor,CASE WHEN op='remove_zone' THEN 'count_remove_zone' ELSE 'count_release_zone' END,
    jsonb_build_object('session',v_session,'source',v_source,'zone',v_zone,'previous_actor',v_claim.actor,'previous_device',v_claim.device,'previous_claimed_at',v_claim.claimed_at,'count_preserved',true));
  IF op='remove_zone' THEN
   DELETE FROM wms_event_closing_private.zone WHERE session=v_session AND source=v_source AND zone=v_zone;
  ELSE
   UPDATE wms_event_closing_private.zone SET actor=null,device=null,claimed_at=null WHERE session=v_session AND source=v_source AND zone=v_zone;
  END IF;
  UPDATE wms_event_closing_private.source SET revision=revision+1 WHERE session=v_session AND source=v_source;
  RETURN jsonb_build_object('status',CASE WHEN op='remove_zone' THEN 'zone_removed' ELSE 'zone_released' END,'zone',v_zone);
 END IF;
 -- Users with an old page may safely finish existing A/B scan queues.
 -- They must refresh before adding or operating C/D, or editing manual qty.
 IF (v_zone IN('C','D') OR (op='manual' AND EXISTS(SELECT FROM wms_event_closing_private.zone WHERE session=v_session AND source=v_source AND zone IN('C','D')))) AND p->>'zone_version' IS DISTINCT FROM '2' THEN
  RAISE EXCEPTION 'Muat ulang Smart Scan untuk versi zona fleksibel';END IF;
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
 IF p ? 'claim_token' AND (p->>'claim_token')::timestamptz IS DISTINCT FROM v_claim.claimed_at THEN RAISE EXCEPTION 'Penugasan zona sudah berubah. Sinkronkan dan periksa barang sebelum scan ulang';END IF;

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
  v_result:=wms_event_closing_private.block_released_scan(v_session,v_source,v_variant,v_zone,v_actor,v_device,v_request,op,p,coalesce(v_sku,v_code),v_group.revision);
  IF v_result IS NOT NULL THEN RETURN v_result;END IF;
  IF v_kind='expected' AND p ? 'additional_hold' THEN RAISE EXCEPTION 'Konfirmasi tambahan tidak berlaku untuk scan reguler';END IF;
  IF v_kind='expected' THEN SELECT coalesce(sum(en.delta),0) INTO v_other FROM wms_event_closing_private.entry en WHERE en.session=v_session AND en.source=v_source AND en.variant=v_variant AND en.kind='expected' AND en.zone<>v_zone; END IF;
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
  SELECT sku INTO v_sku FROM public.product_variants WHERE id=v_variant;
  v_result:=wms_event_closing_private.block_released_scan(v_session,v_source,v_variant,v_zone,v_actor,v_device,v_request,op,p,v_sku,v_group.revision);
  IF v_result IS NOT NULL THEN RETURN v_result;END IF;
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
  v_result:=wms_event_closing_private.block_released_scan(v_session,v_source,v_variant,v_zone,v_actor,v_device,v_request,op,p,coalesce(v_sku,v_code),v_group.revision,v_last.created_at);
  IF v_result IS NOT NULL THEN RETURN v_result;END IF;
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
CREATE OR REPLACE FUNCTION public.wms_event_release_partial_v1(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'Asia/Jakarta'
AS $function$
DECLARE a uuid:=auth.uid();role_name text;v_store uuid;v_event uuid;v_session uuid;v_source uuid;v_variant uuid;v_dest uuid;v_request uuid;v_device uuid;
 s wms_event_closing_private.source%ROWTYPE;ex wms_event_closing_private.expected%ROWTYPE;
 prior wms_event_closing_private.partial_release%ROWTYPE;iv public.inventory%ROWTYPE;
 e public.pos_event_p0%ROWTYPE;pv public.product_variants%ROWTYPE;dest_code text;src_area uuid;dest_area uuid;
 ca int;cb int;qty int;remain int;price bigint;line jsonb;proof text;v_snapshot jsonb;v_result jsonb;move jsonb;source_after int;source_version timestamptz;dest_before int;dest_after int;rev bigint;zone_count record;
 v_mode text;existing_price wms_pos_impf_private.price_authority%ROWTYPE;
BEGIN
 IF a IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>15000 THEN RAISE EXCEPTION 'Akses parsial ditolak' USING ERRCODE='42501';END IF;
 SELECT role::text INTO role_name FROM public.profiles WHERE id=a AND is_active;
 IF role_name IS NULL OR role_name NOT IN('owner','admin') THEN RAISE EXCEPTION 'Hanya Owner/Admin STORE' USING ERRCODE='42501';END IF;
 SELECT c.warehouse_id INTO STRICT v_store FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE c.warehouse_key='STORE';
 IF (p->>'store')::uuid IS DISTINCT FROM v_store OR public.wms_can_operate(v_store) IS NOT TRUE THEN RAISE EXCEPTION 'Akses STORE ditolak' USING ERRCODE='42501';END IF;
 v_event:=(p->>'id')::uuid;v_request:=(p->>'request')::uuid;v_mode:=p->>'mode';
 IF v_event IS NULL OR v_request IS NULL OR v_mode IS NULL OR v_mode NOT IN('preview','release','status') THEN RAISE EXCEPTION 'Permintaan parsial tidak sah';END IF;
 PERFORM public.wms_require_live();
 -- Same global lock order as retain/dispatch. Status and preview do not write inventory.
 IF v_mode='status' THEN PERFORM pg_advisory_xact_lock(hashtextextended('ce-return-batch:'||v_request,0));END IF;
 IF v_mode='release' THEN
  PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||v_store,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||v_event,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-return-batch:'||v_request,0));
 END IF;
 SELECT * INTO prior FROM wms_event_closing_private.partial_release WHERE request=v_request;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM a OR prior.event IS DISTINCT FROM v_event OR (v_mode='release' AND prior.payload IS DISTINCT FROM p) THEN RAISE EXCEPTION 'Nomor permintaan sudah digunakan';END IF;
  RETURN prior.result;
 END IF;
 IF v_mode='status' THEN RETURN jsonb_build_object('request_id',v_request,'status','NOT_FOUND');END IF;
 IF EXISTS(SELECT FROM public.ce_log WHERE req=v_request) THEN RAISE EXCEPTION 'Nomor permintaan sudah digunakan';END IF;
 IF v_mode='release' THEN SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=v_event AND wh=v_store FOR UPDATE;
 ELSE SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=v_event AND wh=v_store;END IF;
 IF e.state<>'approved' OR e.reviewer IS NULL OR e.ends>clock_timestamp() OR NOT EXISTS(SELECT FROM public.ce_r3_mode m WHERE m.event=v_event AND m.phase='closing')
 OR EXISTS(SELECT FROM public.ce_shift WHERE event=v_event AND closed IS NULL)
 OR EXISTS(SELECT FROM public.ce_r3_attempt WHERE event=v_event AND state IN('prepared','paid_pending'))
 OR EXISTS(SELECT FROM public.ce_void c JOIN public.ce_log l ON l.req=c.sale WHERE l.event=v_event AND c.approved IS NULL)
 THEN RAISE EXCEPTION 'Event belum siap penutupan; selesaikan shift, pembayaran dan void';END IF;
 v_session:=(p->>'session')::uuid;v_source:=(p->>'source')::uuid;v_dest:=(p->>'destination')::uuid;v_variant:=(p->>'variant')::uuid;v_device:=(p->>'device')::uuid;
 IF v_session IS NULL OR v_source IS NULL OR v_dest IS NULL OR v_variant IS NULL OR v_device IS NULL OR v_dest=v_source THEN RAISE EXCEPTION 'Pilih lokasi, SKU dan perangkat yang sah';END IF;
 IF NOT EXISTS(SELECT FROM wms_event_closing_private.session WHERE id=v_session AND event=v_event AND store=v_store) THEN RAISE EXCEPTION 'Sesi opname tidak cocok';END IF;
 IF v_mode='release' THEN SELECT * INTO STRICT s FROM wms_event_closing_private.source WHERE session=v_session AND source=v_source FOR UPDATE;
 ELSE SELECT * INTO STRICT s FROM wms_event_closing_private.source WHERE session=v_session AND source=v_source;END IF;
 IF s.kind<>'display' OR s.qc<>'DEFECT' OR s.sealed_at IS NOT NULL THEN RAISE EXCEPTION 'Parsial hanya Display Event DEFECT yang masih terbuka';END IF;
 IF (SELECT count(*) FROM wms_event_closing_private.zone WHERE session=v_session AND source=v_source)<2 OR EXISTS(SELECT FROM wms_event_closing_private.zone WHERE session=v_session AND source=v_source AND (actor IS NULL OR device IS NULL)) THEN RAISE EXCEPTION 'Aktifkan seluruh zona agar hitungan dapat diverifikasi';END IF;
 IF NOT EXISTS(SELECT FROM public.ce_rack WHERE event=v_event AND qc='DEFECT' AND rack=v_source) THEN RAISE EXCEPTION 'Rak Event tidak sah';END IF;
 SELECT l.area_id INTO STRICT src_area FROM public.locations l JOIN public.stock_areas ar ON ar.id=l.area_id WHERE l.id=v_source AND l.is_active AND ar.is_active AND ar.warehouse_id=v_store AND upper(ar.area_type::text)='DEFECT';
 SELECT l.area_id,l.code INTO STRICT dest_area,dest_code FROM public.locations l JOIN public.stock_areas ar ON ar.id=l.area_id JOIN wms_event_closing_private.retention_destination d ON d.location_id=l.id AND d.enabled
 WHERE l.id=v_dest AND l.code='D1-T19' AND l.is_active AND ar.is_active AND ar.warehouse_id=v_store AND upper(ar.area_type::text)='DEFECT'
 AND NOT EXISTS(SELECT FROM public.ce_rack r WHERE l.id IN(r.rack,r.stage,r.reserve));
 IF src_area IS DISTINCT FROM dest_area THEN RAISE EXCEPTION 'Tujuan DEFECT tidak sah';END IF;
 IF v_mode='release' THEN
  PERFORM public.wms_sc_lock();
  PERFORM i.id FROM public.inventory i WHERE i.variant_id=v_variant AND i.location_id IN(v_source,v_dest) ORDER BY i.location_id FOR UPDATE OF i;
 END IF;
 SELECT * INTO STRICT ex FROM wms_event_closing_private.expected WHERE session=v_session AND source=v_source AND variant=v_variant;
 IF EXISTS(SELECT FROM wms_event_closing_private.retained WHERE session=v_session AND source=v_source AND variant=v_variant)
 OR EXISTS(SELECT FROM wms_event_closing_private.dispatched WHERE session=v_session AND source=v_source AND variant=v_variant) THEN RAISE EXCEPTION 'SKU sudah diproses';END IF;
 SELECT * INTO STRICT iv FROM public.inventory WHERE variant_id=v_variant AND location_id=v_source;
 IF iv.qty_on_hand IS DISTINCT FROM ex.qty OR iv.updated_at IS DISTINCT FROM ex.inventory_version THEN RAISE EXCEPTION 'Saldo berubah; rekonsiliasi dulu';END IF;
 IF EXISTS(SELECT FROM wms_event_closing_private.entry en WHERE en.session=v_session AND en.source=v_source AND en.kind<>'expected' AND en.variant=v_variant GROUP BY en.kind HAVING sum(en.delta)>0)
 OR public.ce_correction_held_v1(v_event,v_variant,'DEFECT','sell')>0 OR public.ce_correction_held_v1(v_event,v_variant,'DEFECT','reserve')>0 OR public.ce_correction_held_v1(v_event,v_variant,'DEFECT','stage')>0
 OR EXISTS(SELECT FROM public.ce_quick_display_correction_v1 WHERE event=v_event AND variant=v_variant AND qc='DEFECT' AND status='pending') THEN RAISE EXCEPTION 'Ada pengecualian atau koreksi SKU tertunda';END IF;
 SELECT coalesce(sum(delta) FILTER(WHERE zone='A'),0),coalesce(sum(delta) FILTER(WHERE zone<>'A'),0) INTO ca,cb
 FROM wms_event_closing_private.entry WHERE session=v_session AND source=v_source AND variant=v_variant AND kind='expected';
 qty:=ca+cb;remain:=ex.qty-qty;
 IF EXISTS(SELECT FROM wms_event_closing_private.entry WHERE session=v_session AND source=v_source AND variant=v_variant AND kind='expected' GROUP BY zone HAVING sum(delta)<0) OR ca<0 OR cb<0 OR qty<=0 OR remain<0 OR (remain>0 AND qty<>1) THEN RAISE EXCEPTION 'Hanya SKU cocok atau satu barang customer terverifikasi yang bisa dilepas';END IF;
 IF remain>0 AND EXISTS(SELECT FROM wms_event_closing_private.partial_release WHERE session=v_session AND source=v_source AND variant=v_variant AND remaining>0) THEN RAISE EXCEPTION 'Pelepasan customer untuk SKU ini sudah dipakai; selesaikan hitung sisa';END IF;
 SELECT * INTO STRICT pv FROM public.product_variants WHERE id=v_variant AND is_active AND NOT coalesce(is_non_sale,false);
 IF pv.hpp IS NULL OR pv.hpp<=0 OR NOT EXISTS(SELECT FROM public.products WHERE id=pv.product_id AND is_active) THEN RAISE EXCEPTION 'Master SKU atau HPP belum valid';END IF;
 SELECT x INTO STRICT line FROM jsonb_array_elements(e.lines) x WHERE x->>'id'=v_variant::text AND x->>'qc'='DEFECT';
 IF line->>'sku' IS DISTINCT FROM pv.sku OR line->'eligible' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(line->'price') IS DISTINCT FROM 'number' OR jsonb_typeof(line->'master') IS DISTINCT FROM 'number' OR (line->>'master')::numeric<=0
 OR (line->>'price')::numeric NOT BETWEEN 1 AND 1000000000 OR trunc((line->>'price')::numeric)<>(line->>'price')::numeric OR (line->>'price')::numeric<pv.hpp THEN RAISE EXCEPTION 'Harga Clearance terakhir tidak sah atau di bawah HPP';END IF;
 price:=(line->>'price')::bigint;
 SELECT * INTO existing_price FROM wms_pos_impf_private.price_authority WHERE warehouse=v_store AND variant=v_variant AND location=v_dest;
 IF FOUND AND (NOT existing_price.enabled OR existing_price.event<>v_event OR existing_price.approved_price<>price) THEN RAISE EXCEPTION 'Otorisasi harga reguler berbeda atau nonaktif; review Owner';END IF;
 v_snapshot:=jsonb_build_object('variant',v_variant,'sku',pv.sku,'expected',ex.qty,'countA',ca,'countB',cb,'qty',qty,'remaining',remain,'price',price,'source',v_source,'destination',v_dest,'destination_code',dest_code,'inventory_version',ex.inventory_version,
 'partial_before',coalesce((SELECT sum(r.qty) FROM wms_event_closing_private.partial_release r WHERE r.session=v_session AND r.source=v_source AND r.variant=v_variant),0),
 'entry_count',(SELECT count(*) FROM wms_event_closing_private.entry en WHERE en.session=v_session AND en.source=v_source AND en.variant=v_variant),
 'last_count_at',(SELECT max(en.created_at) FROM wms_event_closing_private.entry en WHERE en.session=v_session AND en.source=v_source AND en.variant=v_variant));
 IF EXISTS(SELECT FROM wms_event_closing_private.zone WHERE session=v_session AND source=v_source AND zone IN('C','D')) THEN
  v_snapshot:=v_snapshot||jsonb_build_object('zoneCounts',(SELECT jsonb_object_agg(z.zone,coalesce(q.qty,0)) FROM wms_event_closing_private.zone z LEFT JOIN (SELECT en.zone,sum(en.delta) qty FROM wms_event_closing_private.entry en WHERE en.session=v_session AND en.source=v_source AND en.variant=v_variant AND en.kind='expected' GROUP BY en.zone) q ON q.zone=z.zone WHERE z.session=v_session AND z.source=v_source),'zoneAssignment',(SELECT jsonb_object_agg(z.zone,z.claimed_at) FROM wms_event_closing_private.zone z WHERE z.session=v_session AND z.source=v_source));
 END IF;
 IF v_mode='preview' THEN RETURN jsonb_build_object('status','PREVIEW','request_id',v_request,'snapshot',v_snapshot);END IF;
 IF p->'snapshot' IS DISTINCT FROM v_snapshot OR p->'physical_confirmed' IS DISTINCT FROM 'true'::jsonb OR p->'zones_confirmed' IS DISTINCT FROM 'true'::jsonb OR p->'price_confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Data berubah atau konfirmasi fisik/zona/harga belum lengkap; preview ulang';END IF;
 proof:=nullif(btrim(coalesce(p->>'payment_reference','')),'');
 IF remain>0 AND (p->'payment_confirmed' IS DISTINCT FROM 'true'::jsonb OR proof IS NULL OR length(proof) NOT BETWEEN 3 AND 100) THEN RAISE EXCEPTION 'Bukti pembayaran customer wajib untuk pelepasan parsial';END IF;
 IF remain=0 THEN proof:=NULL;END IF;
 IF proof IS NOT NULL AND EXISTS(SELECT FROM wms_event_closing_private.partial_release WHERE event=v_event AND variant=v_variant AND lower(payment_reference)=lower(proof)) THEN RAISE EXCEPTION 'Rujukan pembayaran SKU sudah digunakan';END IF;
 SELECT coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v_variant AND location_id=v_dest),0) INTO dest_before;
 -- Only exact approved prior Clearance price, scoped to this SKU and permanent destination.
 INSERT INTO wms_pos_impf_private.price_authority(warehouse,variant,location,event,approved_price,enabled,approved_by)
 VALUES(v_store,v_variant,v_dest,v_event,price,true,a) ON CONFLICT(warehouse,variant,location) DO NOTHING;
 IF wms_pos_impf_private.price(v_store,v_variant,v_dest) IS DISTINCT FROM price THEN RAISE EXCEPTION 'Harga POS DEFECT tidak valid; transfer tidak dilakukan';END IF;
 INSERT INTO public.ce_permit(tx,rack,variant,delta) VALUES(txid_current(),v_source,v_variant,-qty);
 move:=public.wms_post_rack_transfer_v63(v_request,v_store,jsonb_build_array(jsonb_build_object('variant_id',v_variant,'from_location_id',v_source,'to_location_id',v_dest,'qty',qty,'confirmed',true)),NULL,'Finalisasi parsial DEFECT Store · Event '||v_event::text);
 IF move->>'status' IS DISTINCT FROM 'POSTED' OR nullif(move->>'reference_no','') IS NULL OR EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Transfer parsial belum lengkap';END IF;
 SELECT coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v_variant AND location_id=v_source),0) INTO source_after;
 SELECT coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=v_variant AND location_id=v_dest),0) INTO dest_after;
 IF source_after<>remain OR dest_after<>dest_before+qty THEN RAISE EXCEPTION 'Saldo setelah transfer tidak cocok';END IF;
 IF remain=0 THEN
  INSERT INTO wms_event_closing_private.retained(session,source,variant,qty,destination,request,reference_no,actor)
  VALUES(v_session,v_source,v_variant,qty,v_dest,v_request,move->>'reference_no',a);
 ELSE
  SELECT updated_at INTO STRICT source_version FROM public.inventory WHERE variant_id=v_variant AND location_id=v_source;
  -- Keep original count entries; append explicit release deductions to remaining-count ledger.
  FOR zone_count IN SELECT en.zone z,sum(en.delta) c FROM wms_event_closing_private.entry en WHERE en.session=v_session AND en.source=v_source AND en.variant=v_variant AND en.kind='expected' GROUP BY en.zone HAVING sum(en.delta)>0 LOOP
   INSERT INTO wms_event_closing_private.entry(request,session,source,zone,actor,device,op,code,variant,kind,delta,body,receipt)
   VALUES(md5(v_request::text||':release:'||zone_count.z)::uuid,v_session,v_source,zone_count.z,a,v_device,'manual',pv.sku,v_variant,'expected',-zone_count.c,
    jsonb_build_object('action','partial_release','request',v_request,'reason','Barang terverifikasi dipindah ke Store, bukan koreksi scan'),
    jsonb_build_object('kind','partial_release','qty',-zone_count.c,'undoable',false));
  END LOOP;
  UPDATE wms_event_closing_private.expected SET qty=remain,inventory_version=source_version WHERE session=v_session AND source=v_source AND variant=v_variant;
 END IF;
 UPDATE wms_event_closing_private.source SET revision=revision+1 WHERE session=v_session AND source=v_source RETURNING revision INTO rev;
 v_result:=jsonb_build_object('status','RELEASED','request_id',v_request,'variant',v_variant,'qty',qty,'remaining',remain,'price',price,'destination',v_dest,'destination_code',dest_code,'reference_no',move->>'reference_no','revision',rev);
 INSERT INTO wms_event_closing_private.partial_release(request,session,source,variant,event,destination,actor,device,expected_before,qty,count_a,count_b,remaining,release_revision,payment_reference,price,reference_no,payload,result)
 VALUES(v_request,v_session,v_source,v_variant,v_event,v_dest,a,v_device,ex.qty,qty,ca,cb,remain,rev,proof,price,move->>'reference_no',p,v_result);
 INSERT INTO public.ce_log(req,event,actor,shift_id,action,body,result) VALUES(v_request,v_event,a,NULL,'partial_release',p,v_result);
 INSERT INTO public.ce_r3_audit(event,actor,action,detail) VALUES(v_event,a,'partial_release',p||jsonb_build_object('result',v_result));
 RETURN v_result;
END $function$
;
REVOKE ALL ON FUNCTION public.wms_event_closing_count_v1(text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_event_closing_count_v1(text,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.wms_event_release_partial_v1(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.wms_event_release_partial_v1(jsonb) TO authenticated;
