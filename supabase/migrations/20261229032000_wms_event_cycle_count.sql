BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
-- Event count documents only. No inventory or POS function is changed.
CREATE TABLE public.ce_event_count_v1(
 id uuid PRIMARY KEY,event uuid NOT NULL REFERENCES public.pos_event_p0(id),
 position uuid NOT NULL REFERENCES public.locations(id),counter uuid NOT NULL REFERENCES public.profiles(id),
 day date NOT NULL, status text NOT NULL DEFAULT 'counting' CHECK(status IN ('counting','submitted','verified','superseded')),
 snapshot jsonb NOT NULL, watermark bigint NOT NULL, counts jsonb NOT NULL DEFAULT '[]',
 unknowns jsonb NOT NULL DEFAULT '[]', revision int NOT NULL DEFAULT 0 CHECK(revision>=0),
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(), submitted_at timestamptz,
 reviewed_by uuid REFERENCES public.profiles(id), reviewed_at timestamptz, review_note text
);
CREATE UNIQUE INDEX ce_event_count_scope_v1 ON public.ce_event_count_v1(event,position,day) WHERE status<>'superseded';
ALTER TABLE public.ce_event_count_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_event_count_v1 FROM PUBLIC,anon,authenticated,service_role;
-- Snapshot includes only Event sell pool, mapped to its physical display position.
CREATE FUNCTION public.ce_event_count_snapshot_v1(eid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE s jsonb; j jsonb;
BEGIN
 s:=public.wms_event_display_v1('list','{}');
 IF s->>'event' IS DISTINCT FROM eid::text OR jsonb_typeof(s->'rows') IS DISTINCT FROM 'array'
 OR jsonb_typeof(s->'displayPositions') IS DISTINCT FROM 'array' OR jsonb_typeof(s->'displayLocations') IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'Event atau posisi display tidak tersedia';END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('variant',r->>'variant','qc',r->>'qc','sku',r->>'sku','product',r->>'product','barcode',r->'barcode','aliases',coalesce(r->'aliases','[]'),'display',(r->>'display')::int,'position',p->'location','code',p->'code','changedAt',d.changed_at,'blocked',coalesce((r->>'blocked')::int,0)) ORDER BY r->>'sku',r->>'qc'),'[]') INTO j
 FROM jsonb_array_elements(s->'rows') r
 LEFT JOIN LATERAL (SELECT x FROM jsonb_array_elements(s->'displayPositions') x WHERE x->>'variant'=r->>'variant' AND x->>'qc'=r->>'qc') pp(p) ON true
 LEFT JOIN public.ce_display_position_v1 d ON d.event=eid AND d.variant=(r->>'variant')::uuid AND d.qc=r->>'qc';
 RETURN jsonb_build_object('rows',j,'locations',s->'displayLocations');
END $f$;
REVOKE ALL ON FUNCTION public.ce_event_count_snapshot_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.ce_event_count_diff_v1(c public.ce_event_count_v1,live jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
WITH keys AS (
 SELECT r->>'variant' variant,r->>'qc' qc FROM jsonb_array_elements(c.snapshot->'rows') r WHERE r->>'position'=c.position::text
 UNION SELECT r->>'variant',r->>'qc' FROM jsonb_array_elements(c.counts) r
 UNION SELECT r->>'variant',r->>'qc' FROM jsonb_array_elements(live->'rows') r WHERE r->>'position'=c.position::text
), event_moves AS (
 SELECT DISTINCT m.variant_id::text variant,r.qc FROM public.stock_movements m JOIN public.ce_rack r ON r.event=c.event AND (r.rack=m.from_location_id OR r.rack=m.to_location_id)
 WHERE m.movement_no>c.watermark
), pending AS (
 SELECT DISTINCT a.variant::text variant,a.qc FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_to_recordset(t.draft->'lines') a(variant uuid,qc text)
 WHERE t.event=c.event AND t.state IN ('prepared','paid_pending')
), d AS (
 SELECT k.variant,k.qc,coalesce(b->>'sku',n->>'sku') sku,coalesce(b->>'product',n->>'product') product,b->>'position' origin,b->>'code' origin_code,
 CASE WHEN b->>'position'=c.position::text THEN (b->>'display')::int ELSE 0 END expected,
 CASE WHEN x IS NULL THEN NULL ELSE (x->>'qty')::int END qty,
 coalesce((x->>'keep')::int,0) keep,coalesce(x->>'keepNote','') keep_note,
 CASE WHEN b IS NULL OR n IS NULL OR b->'display' IS DISTINCT FROM n->'display' OR b->'position' IS DISTINCT FROM n->'position' OR b->'changedAt' IS DISTINCT FROM n->'changedAt'
 OR coalesce((n->>'blocked')::int,0)>0 OR em.variant IS NOT NULL OR p.variant IS NOT NULL THEN true ELSE false END stale
 FROM keys k
 LEFT JOIN LATERAL (SELECT r FROM jsonb_array_elements(c.snapshot->'rows') r WHERE r->>'variant'=k.variant AND r->>'qc'=k.qc) as base(b) ON true
 LEFT JOIN LATERAL (SELECT r FROM jsonb_array_elements(live->'rows') r WHERE r->>'variant'=k.variant AND r->>'qc'=k.qc) as current(n) ON true
 LEFT JOIN LATERAL (SELECT r FROM jsonb_array_elements(c.counts) r WHERE r->>'variant'=k.variant AND r->>'qc'=k.qc) as actual(x) ON true
 LEFT JOIN event_moves em USING(variant,qc) LEFT JOIN pending p USING(variant,qc)
)
SELECT coalesce(jsonb_agg(to_jsonb(d)||jsonb_build_object('delta',CASE WHEN qty IS NOT NULL THEN qty+keep-expected END,'status',
 CASE WHEN stale THEN 'stale' WHEN qty IS NULL THEN 'uncounted' WHEN qty+keep=expected THEN 'match' WHEN origin IS DISTINCT FROM c.position::text AND qty+keep>0 THEN 'wrong_position' WHEN qty+keep>expected THEN 'excess' ELSE 'short' END) ORDER BY sku,qc),'[]')
FROM d
$f$;
REVOKE ALL ON FUNCTION public.ce_event_count_diff_v1(public.ce_event_count_v1,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_event_cycle_count_v1(op text,p jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid();who text;w uuid;eid uuid;today date:=current_date;loc uuid;req uuid;sc public.ce_event_count_v1%ROWTYPE;
 boss boolean; canwork boolean; s jsonb; cat jsonb; expected jsonb; diffs jsonb; j jsonb; cc jsonb; uu jsonb; rev int; note text; mark bigint; current_sc public.ce_event_count_v1%ROWTYPE;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF a IS NULL OR who IS NULL OR who NOT IN ('owner','admin','warehouse_manager','warehouse_staff') OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses Cycle Count Event ditolak';END IF;
 SELECT warehouse_id INTO STRICT w FROM public.wms_warehouse_config WHERE warehouse_key='STORE';
 IF public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses STORE ditolak';END IF;
 PERFORM public.wms_require_live();
 boss:=who IN ('owner','admin','warehouse_manager');
 IF (SELECT count(*) FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE e.wh=w AND e.state='approved' AND m.phase IN ('prepared','active') AND e.ends>now())<>1 THEN RAISE EXCEPTION 'Event aktif tidak tunggal';END IF;
 SELECT e.id INTO STRICT eid FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE e.wh=w AND e.state='approved' AND m.phase IN ('prepared','active') AND e.ends>now();
 IF op='list' THEN
  s:=public.ce_event_count_snapshot_v1(eid);
  RETURN jsonb_build_object('event',eid,'actor',a,'boss',boss,'day',today,'locations',s->'locations','sessions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'position',t.position,'counter',t.counter,'counterName',pr.full_name,'status',t.status,'day',t.day,'revision',t.revision,'submittedAt',t.submitted_at,'startedAt',t.started_at) ORDER BY t.started_at DESC) FROM public.ce_event_count_v1 t JOIN public.profiles pr ON pr.id=t.counter WHERE t.event=eid AND t.day=today AND t.status<>'superseded'),'[]'));
 END IF;
 req:=(p->>'id')::uuid;
 IF req IS NULL OR (p->>'event')::uuid IS DISTINCT FROM eid THEN RAISE EXCEPTION 'Sesi atau Event berubah';END IF;
 IF op IN ('start','recount','verify') THEN
  -- Same transaction locks as Event checkout/refill. Held only while reading the snapshot.
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 END IF;
 IF op IN ('start','recount') THEN
  loc:=(p->>'position')::uuid;
  IF loc IS NULL OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Pilih tiang dan konfirmasi penghentian pergerakan fisik';END IF;
  SELECT * INTO sc FROM public.ce_event_count_v1 WHERE id=req FOR UPDATE;
  IF FOUND THEN
   IF sc.event<>eid OR sc.counter<>a OR sc.position<>loc OR sc.day<>today THEN RAISE EXCEPTION 'Nomor sesi telah digunakan';END IF;
  ELSE
   s:=public.ce_event_count_snapshot_v1(eid);
   IF NOT EXISTS(SELECT FROM jsonb_array_elements(s->'locations') r WHERE r->>'id'=loc::text) THEN RAISE EXCEPTION 'Tiang bukan lokasi display aktif';END IF;
   SELECT * INTO current_sc FROM public.ce_event_count_v1 WHERE event=eid AND position=loc AND day=today AND status<>'superseded' FOR UPDATE;
   IF FOUND THEN
    IF op<>'recount' OR NOT boss OR current_sc.id::text IS DISTINCT FROM p->>'previous' OR (current_sc.status='counting' AND (p->'abandon' IS DISTINCT FROM 'true'::jsonb OR coalesce(length(btrim(p->>'reason')),0) NOT BETWEEN 5 AND 250)) THEN RAISE EXCEPTION 'Tiang telah ditugaskan; lanjutkan sesi atau minta supervisor hitung ulang';END IF;
    UPDATE public.ce_event_count_v1 SET status='superseded',review_note='Dihitung ulang oleh '||a::text||' · '||req::text||coalesce(' · '||nullif(btrim(p->>'reason'),''),'') WHERE id=current_sc.id;
   ELSIF op='recount' THEN RAISE EXCEPTION 'Sesi lama tidak ditemukan';END IF;
   SELECT coalesce(max(movement_no),0) INTO mark FROM public.stock_movements;
   INSERT INTO public.ce_event_count_v1(id,event,position,counter,day,snapshot,watermark) VALUES(req,eid,loc,a,today,s,mark) RETURNING * INTO sc;
  END IF;
 ELSIF op IN ('get','save','submit','review','verify') THEN
  SELECT * INTO STRICT sc FROM public.ce_event_count_v1 WHERE id=req AND event=eid AND day=today FOR UPDATE;
  IF sc.status='superseded' THEN RAISE EXCEPTION 'Sesi dihitung ulang';END IF;
  IF sc.counter<>a AND NOT (boss AND op IN ('review','verify') AND sc.status IN ('submitted','verified')) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Sesi milik petugas lain';END IF;
 ELSE RAISE EXCEPTION 'Tindakan Cycle Count tidak dikenal';END IF;
 IF op='save' THEN
  cc:=p->'counts';uu:=p->'unknowns';rev:=(p->>'revision')::int;
  IF sc.status<>'counting' OR jsonb_typeof(cc) IS DISTINCT FROM 'array' OR jsonb_typeof(uu) IS DISTINCT FROM 'array' OR jsonb_array_length(cc)>1000 OR jsonb_array_length(uu)>100 OR rev IS NULL THEN RAISE EXCEPTION 'Draf tidak valid atau telah dikirim';END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(cc) x WHERE jsonb_typeof(x) IS DISTINCT FROM 'object'
    OR coalesce(x->>'qty','')!~'^[0-9]{1,5}$' OR coalesce(x->>'keep','')!~'^[0-9]{1,5}$'
    OR NOT EXISTS(SELECT FROM jsonb_array_elements(sc.snapshot->'rows') r WHERE r->>'variant'=x->>'variant' AND r->>'qc'=x->>'qc')
    OR ((x->>'keep')::int>0 AND (coalesce(length(btrim(x->>'keepNote')),0) NOT BETWEEN 5 AND 250 OR NOT EXISTS(SELECT FROM jsonb_array_elements(sc.snapshot->'rows') r WHERE r->>'variant'=x->>'variant' AND r->>'qc'=x->>'qc' AND r->>'position'=sc.position::text))))
    OR EXISTS(SELECT FROM jsonb_array_elements(cc) x GROUP BY x->>'variant',x->>'qc' HAVING count(*)>1)
    OR EXISTS(SELECT FROM jsonb_array_elements(uu) x WHERE jsonb_typeof(x) IS DISTINCT FROM 'object' OR coalesce(length(btrim(x->>'code')),0) NOT BETWEEN 1 AND 160 OR coalesce(x->>'qty','')!~'^[1-9][0-9]{0,4}$' OR coalesce(x->>'qc','') NOT IN ('NORMAL','DEFECT','UNKNOWN') OR coalesce(length(x->>'note'),0)>250) THEN RAISE EXCEPTION 'SKU, kondisi, keep atau jumlah tidak valid';END IF;
  IF rev=sc.revision-1 AND cc=sc.counts AND uu=sc.unknowns THEN NULL; -- exact retry
  ELSIF rev<>sc.revision THEN RAISE EXCEPTION 'Draf telah berubah di perangkat lain. Muat ulang sebelum lanjut';
  ELSE UPDATE public.ce_event_count_v1 SET counts=cc,unknowns=uu,revision=revision+1 WHERE id=req RETURNING * INTO sc;END IF;
 ELSIF op='submit' THEN
  IF sc.status='submitted' THEN NULL;
  ELSIF sc.status<>'counting' OR (p->>'revision')::int IS DISTINCT FROM sc.revision OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Simpan dan konfirmasi fisik terlebih dahulu';
  ELSIF EXISTS(SELECT FROM jsonb_array_elements(sc.snapshot->'rows') r WHERE r->>'position'=sc.position::text AND NOT EXISTS(SELECT FROM jsonb_array_elements(sc.counts) x WHERE x->>'variant'=r->>'variant' AND x->>'qc'=r->>'qc')) THEN RAISE EXCEPTION 'Masih ada SKU belum dihitung. Konfirmasi nol jika fisik kosong';
  ELSE UPDATE public.ce_event_count_v1 SET status='submitted',submitted_at=clock_timestamp() WHERE id=req RETURNING * INTO sc;END IF;
 END IF;
 IF op IN ('review','verify') THEN
  IF NOT boss OR sc.status NOT IN ('submitted','verified') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supervisor perlu menunggu pengiriman hasil hitung';END IF;
  s:=public.ce_event_count_snapshot_v1(eid);diffs:=public.ce_event_count_diff_v1(sc,s);
  IF op='verify' THEN
   IF sc.status='verified' THEN NULL;
   ELSIF p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR jsonb_array_length(sc.unknowns)>0 OR EXISTS(SELECT FROM jsonb_array_elements(diffs) x WHERE x->>'status'<>'match') THEN RAISE EXCEPTION 'Masih ada selisih atau pergerakan. Selesaikan investigasi dan hitung ulang; belum boleh finalisasi';
   ELSE UPDATE public.ce_event_count_v1 SET status='verified',reviewed_by=a,reviewed_at=clock_timestamp(),review_note='Fisik sesuai; tanpa perubahan stok' WHERE id=req RETURNING * INTO sc;END IF;
  END IF;
  RETURN jsonb_build_object('id',sc.id,'status',sc.status,'position',sc.position,'counter',sc.counter,'diffs',diffs,'unknowns',sc.unknowns,'peers',CASE WHEN op='verify' THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'position',t.position,'diffs',public.ce_event_count_diff_v1(t,s))) FROM public.ce_event_count_v1 t WHERE t.event=eid AND t.day=today AND t.id<>sc.id AND t.status IN ('submitted','verified')),'[]') END);
 END IF;
 -- No expected quantities or origins in the first-count response.
 SELECT coalesce(jsonb_agg(r-ARRAY['display','position','code','changedAt','blocked'] ORDER BY r->>'sku',r->>'qc'),'[]') INTO cat FROM jsonb_array_elements(sc.snapshot->'rows') r;
 SELECT coalesce(jsonb_agg(jsonb_build_object('variant',r->>'variant','qc',r->>'qc')),'[]') INTO expected FROM jsonb_array_elements(sc.snapshot->'rows') r WHERE r->>'position'=sc.position::text;
 RETURN jsonb_build_object('id',sc.id,'event',sc.event,'position',sc.position,'counter',sc.counter,'status',sc.status,'revision',sc.revision,'catalog',cat,'expected',expected,'counts',sc.counts,'unknowns',sc.unknowns);
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_cycle_count_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_cycle_count_v1(text,jsonb) TO authenticated;
COMMIT;
