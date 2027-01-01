BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE public.wms_cycle_relayout_audit_v1(
 session_id uuid PRIMARY KEY REFERENCES public.stock_opname_sessions(id),
 confirmed_by uuid NOT NULL,confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 preview jsonb NOT NULL,original_lines jsonb NOT NULL,transfer_results jsonb NOT NULL
);
ALTER TABLE public.wms_cycle_relayout_audit_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_cycle_relayout_audit_v1 FROM PUBLIC,anon,authenticated,service_role;

-- Internal exact permanent display scope uses the established Kontrol Display rule.
CREATE FUNCTION public.wms_cycle_relayout_locations_v1(p_warehouse uuid)
RETURNS TABLE(location_id uuid,area_id uuid,code text,name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT l.id,l.area_id,l.code::text,l.name::text FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id
 WHERE a.warehouse_id=p_warehouse AND l.is_active AND a.is_active
 AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL'
 AND (upper(btrim(l.code::text))~'^D1-([TW](0[1-9]|[1-9][0-9]+)|DINDING|RAK-HITAM|P0[1-5])$'
   OR upper(btrim(l.code::text))~'^LEMARI HIJAB [A-E]$' OR upper(btrim(l.name::text))~'^LEMARI HIJAB [A-E]$')
 AND upper(btrim(l.code::text)) NOT LIKE 'EVENT-%'
 AND NOT EXISTS(SELECT 1 FROM public.ce_rack cr WHERE l.id IN(cr.rack,cr.stage,cr.reserve))
$$;

CREATE FUNCTION public.wms_cycle_relayout_scope_v1(p_session_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id;
 IF NOT FOUND OR s.warehouse_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak ditemukan'; END IF;
 PERFORM public.wms_assert_warehouse_access(s.warehouse_id);
 IF s.opname_type<>'cycle_count' OR s.status<>'review' OR coalesce(s.notes,'') !~* 'penataan[[:space:]]+display' OR NOT EXISTS (
  SELECT 1 FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active
  WHERE c.warehouse_key='STORE' AND c.warehouse_id=s.warehouse_id) THEN RETURN false; END IF;
 RETURN (SELECT count(*)>=2 FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id))
 AND NOT EXISTS (
   (SELECT location_id FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id)
    EXCEPT SELECT location_id FROM public.stock_opname_locations WHERE session_id=s.id)
   UNION ALL
   (SELECT location_id FROM public.stock_opname_locations WHERE session_id=s.id
    EXCEPT SELECT location_id FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id))
 );
END $$;

CREATE FUNCTION public.wms_cycle_relayout_preview_v1(p_session_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; details jsonb; scope_data jsonb; groups jsonb; moves jsonb; blockers jsonb; plan jsonb;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 PERFORM public.wms_require_live();
 IF NOT public.wms_cycle_relayout_scope_v1(p_session_id) THEN RAISE EXCEPTION 'Penataan Display memerlukan satu Cycle Count Review dengan seluruh rak display permanen Normal STORE (tanpa rak Event).'; END IF;
 SELECT * INTO STRICT s FROM public.stock_opname_sessions WHERE id=p_session_id;
 PERFORM public.wms_assert_warehouse_active(s.warehouse_id);
 PERFORM public.wms_cycle_relayout_markers_require_v1(s.id);
 IF NOT EXISTS(SELECT 1 FROM public.stock_opname_lines WHERE session_id=s.id) THEN RAISE EXCEPTION 'Tidak ada baris hitung'; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_opname_lines l LEFT JOIN public.inventory i ON i.variant_id=l.variant_id AND i.location_id=l.location_id
 WHERE l.session_id=s.id AND (NOT l.snapshot_captured_v66 OR l.snapshot_stock_version_v66 IS DISTINCT FROM i.updated_at
 OR l.system_qty<>coalesce(i.qty_on_hand,0) OR l.system_qty<0 OR coalesce(i.qty_on_hand,0)<0
 OR NOT EXISTS(SELECT 1 FROM public.stock_opname_locations ol WHERE ol.session_id=s.id AND ol.location_id=l.location_id)))
 THEN RAISE EXCEPTION 'Snapshot stok berubah. Tahan finalisasi; cek mutasi yang terjadi selama penghitungan.'; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_opname_locations ol JOIN public.inventory i ON i.location_id=ol.location_id
 WHERE ol.session_id=s.id AND i.qty_on_hand>0 AND NOT EXISTS(SELECT 1 FROM public.stock_opname_lines l WHERE l.session_id=s.id AND l.location_id=i.location_id AND l.variant_id=i.variant_id))
 THEN RAISE EXCEPTION 'SKU baru belum dihitung di scope display. Tahan finalisasi.'; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_opname_lines l WHERE l.session_id=s.id AND
  (l.counted_qty IS NULL OR l.counted_qty<0 OR l.counted_at IS NULL
   OR (l.recount_qty IS NOT NULL AND (l.recount_qty<0 OR l.recounted_at IS NULL OR l.recounted_at<l.counted_at))
   OR (l.counted_qty<>l.system_qty AND l.recount_qty IS NULL)
   OR (coalesce(l.recount_qty,l.counted_qty)<>l.system_qty AND
       (l.recount_qty IS NULL OR nullif(btrim(l.variance_reason_category),'') IS NULL OR nullif(btrim(l.investigation_notes),'') IS NULL))))
 THEN RAISE EXCEPTION 'Lengkapi hitung, recount dan alasan selisih seluruh rak sebelum rekonsiliasi.'; END IF;
 -- The token covers the entire count/session and live inventory snapshots.
 SELECT jsonb_agg(to_jsonb(l)||jsonb_build_object('live_qty',coalesce(i.qty_on_hand,0),'live_version',i.updated_at,'sku',v.sku) ORDER BY l.id)
 INTO details FROM public.stock_opname_lines l JOIN public.product_variants v ON v.id=l.variant_id
 LEFT JOIN public.inventory i ON i.variant_id=l.variant_id AND i.location_id=l.location_id WHERE l.session_id=s.id;
 SELECT jsonb_agg(to_jsonb(r) ORDER BY r.location_id) INTO scope_data FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id) r;
 WITH deltas AS (
  SELECT l.variant_id,l.location_id,r.code AS rack,r.area_id,v.sku::text sku,l.system_qty,
  coalesce(l.recount_qty,l.counted_qty) physical,(coalesce(l.recount_qty,l.counted_qty)::bigint-l.system_qty) delta
  FROM public.stock_opname_lines l JOIN public.product_variants v ON v.id=l.variant_id
  JOIN public.wms_cycle_relayout_locations_v1(s.warehouse_id) r ON r.location_id=l.location_id WHERE l.session_id=s.id
 ), grouped AS (
 SELECT variant_id,sku,sum(system_qty)::bigint system,sum(physical)::bigint physical,sum(delta)::bigint net,
  count(*) FILTER(WHERE delta<0) negative_count,count(*) FILTER(WHERE delta>0) positive_count,
  count(DISTINCT area_id) FILTER(WHERE delta<>0) AS changed_areas,
  coalesce(sum(-delta) FILTER(WHERE delta<0),0)::bigint minus_qty,coalesce(sum(delta) FILTER(WHERE delta>0),0)::bigint plus_qty,
  coalesce(jsonb_agg(jsonb_build_object('location_id',location_id,'rack',rack,'qty',-delta) ORDER BY rack) FILTER(WHERE delta<0),'[]') missing,
  coalesce(jsonb_agg(jsonb_build_object('location_id',location_id,'rack',rack,'qty',delta) ORDER BY rack) FILTER(WHERE delta>0),'[]') found
 FROM deltas GROUP BY variant_id,sku
 ), classified AS (
 SELECT *,CASE WHEN net<>0 THEN 'NET_DIFFERENCE' WHEN changed_areas>1 THEN 'AMBIGUOUS_AREA'
 WHEN negative_count>1 AND positive_count>1 THEN 'AMBIGUOUS_ROUTE'
 WHEN negative_count>0 AND positive_count>0 THEN 'BALANCED_CANDIDATE' ELSE 'UNCHANGED' END classification
 FROM grouped
 ), proposed AS (
 SELECT g.variant_id,g.sku,a.location_id AS from_location_id,b.location_id AS to_location_id,a.rack AS from_rack,b.rack AS to_rack,
 least(-a.delta,b.delta)::int qty,true confirmed
 FROM classified g JOIN deltas a ON a.variant_id=g.variant_id AND a.delta<0
 JOIN deltas b ON b.variant_id=g.variant_id AND b.delta>0
 WHERE g.classification='BALANCED_CANDIDATE' AND a.area_id=b.area_id
 )
 SELECT
 coalesce((SELECT jsonb_agg(to_jsonb(g) ORDER BY sku,variant_id) FROM classified g WHERE classification<>'UNCHANGED'),'[]'),
 coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY sku,from_location_id,to_location_id) FROM proposed p),'[]'),
 coalesce((SELECT jsonb_agg(to_jsonb(g) ORDER BY sku,variant_id) FROM classified g WHERE classification NOT IN('UNCHANGED','BALANCED_CANDIDATE')),'[]')
 INTO groups,moves,blockers;
 plan:=jsonb_build_object('session_id',s.id,'session_code',s.session_code,'total_lines',jsonb_array_length(details),'total_racks',jsonb_array_length(scope_data),
  'unchanged_lines',(SELECT count(*) FROM public.stock_opname_lines l WHERE l.session_id=s.id AND coalesce(l.recount_qty,l.counted_qty)=l.system_qty),
  'groups',groups,'moves',moves,'blockers',blockers,'can_finalize',jsonb_array_length(blockers)=0,
  'token',md5(jsonb_build_object('session',to_jsonb(s),'scope',scope_data,'details',details)::text));
 RETURN plan;
END $$;

CREATE FUNCTION public.wms_cycle_relayout_finalize_v1(p_session_id uuid,p_token text)
RETURNS TABLE(session_code text,adjustment_lines integer,qty_adjustment_in integer,qty_adjustment_out integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp SET lock_timeout='5s' AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; p jsonb; orig jsonb; results jsonb:='[]'; part record; reply jsonb; req uuid;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 PERFORM public.wms_sc_lock();
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id FOR UPDATE;
 IF NOT FOUND OR s.warehouse_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid'; END IF;
 PERFORM public.wms_assert_warehouse_active(s.warehouse_id);
 PERFORM public.wms_assert_warehouse_access(s.warehouse_id);
 IF s.status='finalized' AND EXISTS(SELECT 1 FROM public.wms_cycle_relayout_audit_v1 WHERE session_id=s.id AND preview->>'token'=p_token) THEN
   RETURN QUERY SELECT s.session_code,s.adjustment_lines,s.qty_adjustment_in,s.qty_adjustment_out; RETURN;
 END IF;
 LOCK TABLE public.warehouses,public.wms_warehouse_config,public.stock_areas,public.locations,public.ce_rack,public.product_variants IN SHARE MODE;
 LOCK TABLE public.inventory IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.stock_movements,public.stock_opname_lines,public.stock_opname_locations IN SHARE ROW EXCLUSIVE MODE;
 p:=public.wms_cycle_relayout_preview_v1(p_session_id);
 IF p_token IS NULL OR p->>'token' IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'Stok atau data hitung berubah. Buka preview baru.'; END IF;
 IF p->'can_finalize' IS DISTINCT FROM 'true'::jsonb OR jsonb_array_length(p->'blockers')<>0 THEN
  RAISE EXCEPTION 'Masih ada rute ambigu atau selisih total. Jangan finalisasi otomatis.';
 END IF;
 SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) INTO orig FROM public.stock_opname_lines l WHERE l.session_id=s.id;
 -- Partition by repeated source and maximum 200 lines. All official guarded transfers
 -- execute in one DB transaction, under the same frozen-count/stock locks.
 FOR part IN
  WITH numbered AS (
   SELECT x.*,row_number() OVER(PARTITION BY variant_id,from_location_id ORDER BY to_location_id) slot
   FROM jsonb_to_recordset(p->'moves') AS x(variant_id uuid,from_location_id uuid,to_location_id uuid,qty integer,confirmed boolean)
  ), batches AS (
   SELECT *, (row_number() OVER(PARTITION BY slot ORDER BY variant_id,from_location_id,to_location_id)-1)/200 AS chunk FROM numbered
  )
  SELECT slot,chunk,jsonb_agg(jsonb_build_object('variant_id',variant_id,'from_location_id',from_location_id,
   'to_location_id',to_location_id,'qty',qty,'confirmed',confirmed) ORDER BY variant_id,from_location_id,to_location_id) AS payload
  FROM batches GROUP BY slot,chunk ORDER BY slot,chunk
 LOOP
  req:=md5(s.id::text||':'||p_token||':'||part.slot::text||':'||part.chunk::text)::uuid;
  reply:=public.wms_post_rack_transfer_v63(req,s.warehouse_id,part.payload,s.session_code,'Penataan Display / Cycle Count '||s.session_code);
  IF reply->>'status' IS DISTINCT FROM 'POSTED' OR reply->>'request_id' IS DISTINCT FROM req::text THEN
   RAISE EXCEPTION 'Hasil transfer belum terverifikasi; transaksi dibatalkan.';
  END IF;
  results:=results||jsonb_build_array(reply);
 END LOOP;
 -- Counts were made AFTER the physical rearrangement, BEFORE these ledger transfers.
 -- Never project the newly recorded relocation into counted_qty/recount_qty a second time.
 IF EXISTS(SELECT 1 FROM public.stock_opname_lines l LEFT JOIN public.inventory i ON i.variant_id=l.variant_id AND i.location_id=l.location_id
  WHERE l.session_id=s.id AND coalesce(i.qty_on_hand,0)<>coalesce(l.recount_qty,l.counted_qty)) THEN
  RAISE EXCEPTION 'Saldo sesudah transfer tidak persis hitungan. Semua perubahan dibatalkan.';
 END IF;
 INSERT INTO public.wms_cycle_relayout_audit_v1(session_id,confirmed_by,preview,original_lines,transfer_results)
 VALUES(s.id,auth.uid(),p,orig,results);
 UPDATE public.stock_opname_lines l SET system_qty=coalesce(i.qty_on_hand,0),snapshot_stock_version_v66=i.updated_at
 FROM public.inventory i WHERE l.session_id=s.id AND l.variant_id=i.variant_id AND l.location_id=i.location_id
 AND (l.system_qty IS DISTINCT FROM i.qty_on_hand OR l.snapshot_stock_version_v66 IS DISTINCT FROM i.updated_at);
 -- Preserve original investigation after stale-reason triggers, retaining exact input quantities/timestamps.
 UPDATE public.stock_opname_lines l SET variance_reason_category=x.variance_reason_category,investigation_notes=x.investigation_notes,
  reason_recorded_by=x.reason_recorded_by,reason_recorded_at=x.reason_recorded_at
 FROM jsonb_to_recordset(orig) x(id uuid,variance_reason_category text,investigation_notes text,reason_recorded_by uuid,reason_recorded_at timestamptz)
 WHERE l.session_id=s.id AND l.id=x.id
 AND (l.variance_reason_category IS DISTINCT FROM x.variance_reason_category OR l.investigation_notes IS DISTINCT FROM x.investigation_notes
 OR l.reason_recorded_by IS DISTINCT FROM x.reason_recorded_by OR l.reason_recorded_at IS DISTINCT FROM x.reason_recorded_at);
 -- Finalizer must now report zero adjustment. Any unexpected result rolls back transfers and audit.
 RETURN QUERY SELECT f.session_code,f.adjustment_lines,f.qty_adjustment_in,f.qty_adjustment_out
 FROM public.finalize_stock_opname_checked(s.id) f
 WHERE f.adjustment_lines=0 AND f.qty_adjustment_in=0 AND f.qty_adjustment_out=0;
 IF NOT FOUND THEN RAISE EXCEPTION 'Finalisasi menghasilkan adjustment tak terduga; seluruh transaksi dibatalkan.';END IF;
END $$;
CREATE FUNCTION public.wms_cycle_relayout_receipt_v1(p_session_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; p jsonb;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff','operational_manager','viewer']::public.app_user_role[]);
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id;
 IF NOT FOUND OR s.warehouse_id IS NULL THEN RETURN NULL; END IF;
 PERFORM public.wms_assert_warehouse_access(s.warehouse_id);
 SELECT preview||jsonb_build_object('confirmed_at',confirmed_at,'transfer_results',transfer_results) INTO p
 FROM public.wms_cycle_relayout_audit_v1 WHERE session_id=s.id;
 RETURN p;
END $$;
REVOKE ALL ON FUNCTION public.wms_cycle_relayout_locations_v1(uuid),public.wms_cycle_relayout_scope_v1(uuid),
 public.wms_cycle_relayout_preview_v1(uuid),public.wms_cycle_relayout_finalize_v1(uuid,text),public.wms_cycle_relayout_receipt_v1(uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_cycle_relayout_scope_v1(uuid),public.wms_cycle_relayout_preview_v1(uuid),
 public.wms_cycle_relayout_finalize_v1(uuid,text),public.wms_cycle_relayout_receipt_v1(uuid) TO authenticated;
COMMIT;

