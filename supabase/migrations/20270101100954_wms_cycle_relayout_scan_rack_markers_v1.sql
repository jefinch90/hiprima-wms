BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE public.wms_cycle_relayout_scan_receipt_v1(
 request_id uuid PRIMARY KEY,session_id uuid NOT NULL REFERENCES public.stock_opname_sessions(id),
 location_id uuid NOT NULL,actor uuid NOT NULL,payload jsonb NOT NULL,result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.wms_cycle_relayout_scan_receipt_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_cycle_relayout_scan_receipt_v1 FROM PUBLIC,anon,authenticated,service_role;
-- Relayout migration must precede this additive migration. Only the existing canonical location helper is reused.
CREATE FUNCTION public.wms_cycle_relayout_scan_scope_v1(p_session_id uuid,p_location_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id;
 IF NOT FOUND OR s.warehouse_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak ditemukan';END IF;
 PERFORM public.wms_assert_warehouse_access(s.warehouse_id);
 IF s.opname_type<>'cycle_count' OR s.status NOT IN('draft','counting') OR coalesce(s.notes,'') !~* 'penataan[[:space:]]+display'
 OR NOT EXISTS(SELECT 1 FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE c.warehouse_key='STORE' AND c.warehouse_id=s.warehouse_id) THEN RETURN false;END IF;
 RETURN (SELECT count(*)>=2 FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id))
 AND EXISTS(SELECT 1 FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id) WHERE location_id=p_location_id)
 AND NOT EXISTS(
  (SELECT location_id FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id) EXCEPT SELECT location_id FROM public.stock_opname_locations WHERE session_id=s.id)
  UNION ALL
  (SELECT location_id FROM public.stock_opname_locations WHERE session_id=s.id EXCEPT SELECT location_id FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id))
 );
END $$;
CREATE FUNCTION public.wms_cycle_relayout_scan_identity_v1(p_session_id uuid,p_location_id uuid,p_code text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; actual_code text; ids uuid[]; v public.product_variants%ROWTYPE; ln public.stock_opname_lines%ROWTYPE; mixed boolean; live_qty int; live_version timestamptz; product_name text;
BEGIN
 IF p_code IS NULL OR length(btrim(p_code)) NOT BETWEEN 1 AND 80 OR public.wms_sku_search_key_v1(p_code)='' OR public.wms_sku_search_key_v1(p_code)~'[[:cntrl:]]' THEN RETURN jsonb_build_object('status','unknown');END IF;
 IF EXISTS(SELECT 1 FROM public.ce_r3_label e WHERE public.wms_sku_code_eq_v1(e.barcode,p_code)) THEN RETURN jsonb_build_object('status','event_label'); END IF;
 actual_code:=btrim(public.wms_barcode_alias_resolve_v1(p_code));
 IF EXISTS(SELECT 1 FROM public.ce_r3_label e WHERE public.wms_sku_code_eq_v1(e.barcode,actual_code)) THEN RETURN jsonb_build_object('status','event_label'); END IF;
 SELECT array_agg(x.id ORDER BY x.id) INTO ids FROM (SELECT pv.id FROM public.product_variants pv
  WHERE public.wms_sku_code_eq_v1(pv.sku,p_code) OR public.wms_sku_code_eq_v1(pv.barcode,p_code)
     OR public.wms_sku_code_eq_v1(pv.sku,actual_code) OR public.wms_sku_code_eq_v1(pv.barcode,actual_code) LIMIT 2) x;
 IF coalesce(cardinality(ids),0)=0 THEN RETURN jsonb_build_object('status','unknown');END IF;
 IF cardinality(ids)<>1 THEN RETURN jsonb_build_object('status','ambiguous');END IF;
 SELECT * INTO STRICT s FROM public.stock_opname_sessions WHERE id=p_session_id;
 SELECT * INTO STRICT v FROM public.product_variants WHERE id=ids[1];
 SELECT p.name INTO product_name FROM public.products p WHERE p.id=v.product_id AND p.is_active;
 IF NOT coalesce(v.is_active,false) OR product_name IS NULL OR coalesce(v.is_non_sale,false) THEN RETURN jsonb_build_object('status','inactive');END IF;
 SELECT i.qty_on_hand,i.updated_at INTO live_qty,live_version FROM public.inventory i WHERE i.variant_id=v.id AND i.location_id=p_location_id;
 SELECT * INTO ln FROM public.stock_opname_lines WHERE session_id=s.id AND location_id=p_location_id AND variant_id=v.id;
 IF ln.id IS NULL AND coalesce(live_qty,0)<>0 THEN RETURN jsonb_build_object('status','snapshot_changed');END IF;
 IF ln.id IS NOT NULL AND (NOT ln.snapshot_captured_v66 OR ln.snapshot_stock_version_v66 IS DISTINCT FROM live_version OR ln.system_qty<>coalesce(live_qty,0)) THEN RETURN jsonb_build_object('status','snapshot_changed'); END IF;
 IF ln.id IS NOT NULL AND (ln.recount_qty IS NOT NULL OR ln.recounted_at IS NOT NULL OR ln.variance_reason_category IS NOT NULL OR ln.investigation_notes IS NOT NULL) THEN RETURN jsonb_build_object('status','reviewed'); END IF;
 SELECT EXISTS(SELECT 1 FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
 WHERE i.variant_id=v.id AND i.qty_on_hand>0 AND a.warehouse_id=s.warehouse_id AND
 (upper(a.area_type::text) IN('DEFECT','REJECT') OR upper(a.code) IN('DEFECT','REJECT')
 OR EXISTS(SELECT 1 FROM public.ce_rack cr WHERE l.id IN(cr.rack,cr.stage,cr.reserve) AND upper(cr.qc)='DEFECT'))) INTO mixed;
 RETURN jsonb_build_object('status',CASE WHEN ln.id IS NULL THEN 'outside_rack' ELSE 'match' END,'requires_mixed',mixed,
  'line',jsonb_build_object('line_id',ln.id,'variant_id',v.id,'sku',v.sku,'product_name',product_name,'color',v.color,'size',v.size,
  'counted_qty',ln.counted_qty,'counted_at',ln.counted_at,'recount_qty',ln.recount_qty,'recounted_at',ln.recounted_at,
  'variance_reason_category',ln.variance_reason_category,'investigation_notes',ln.investigation_notes));
END $$;
CREATE FUNCTION public.wms_cycle_relayout_scan_preview_v1(p_session_id uuid,p_location_id uuid,p_code text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_require_live();
 IF NOT public.wms_cycle_relayout_scan_scope_v1(p_session_id,p_location_id) THEN RAISE EXCEPTION 'Mode Penataan Display tidak tersedia untuk sesi/rak ini';END IF;
 RETURN public.wms_cycle_relayout_scan_identity_v1(p_session_id,p_location_id,p_code);
END $$;
CREATE FUNCTION public.wms_cycle_relayout_scan_add_v1(p_request_id uuid,p_session_id uuid,p_location_id uuid,p_code text,p_qty integer,
 p_confirm_normal boolean,p_confirm_mixed boolean DEFAULT false,p_expected_variant uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp SET lock_timeout='5s' AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; old public.wms_cycle_relayout_scan_receipt_v1%ROWTYPE; d jsonb; pay jsonb;
 l public.stock_opname_lines%ROWTYPE; variant uuid; prior_qty int; next_qty bigint; result jsonb; was_added boolean;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 IF p_request_id IS NULL OR p_qty IS NULL OR p_qty<1 OR p_confirm_normal IS DISTINCT FROM true OR p_confirm_mixed IS NULL OR p_code IS NULL OR length(btrim(p_code)) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Scan atau konfirmasi Normal tidak valid';END IF;
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id FOR UPDATE;
 IF NOT FOUND OR s.warehouse_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak ditemukan';END IF;
 PERFORM public.wms_assert_warehouse_access(s.warehouse_id);
 pay:=jsonb_build_object('code',btrim(p_code),'qty',p_qty,'normal',p_confirm_normal,'mixed',p_confirm_mixed,'expected_variant',p_expected_variant);
 PERFORM pg_advisory_xact_lock(hashtextextended('WMS:CC:RELAYOUT:SCAN:'||p_request_id::text,0));
 SELECT * INTO old FROM public.wms_cycle_relayout_scan_receipt_v1 WHERE request_id=p_request_id;
 IF FOUND THEN
  IF old.session_id IS DISTINCT FROM p_session_id OR old.location_id IS DISTINCT FROM p_location_id OR old.actor IS DISTINCT FROM auth.uid() OR old.payload IS DISTINCT FROM pay THEN RAISE EXCEPTION 'Request ID sudah digunakan atau payload berubah';END IF;
  RETURN old.result;
 END IF;
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM public.wms_assert_warehouse_active(s.warehouse_id);
 LOCK TABLE public.warehouses,public.wms_warehouse_config,public.stock_areas,public.locations,public.ce_rack,public.ce_r3_label,
 public.products,public.product_variants,public.wms_barcode_alias_v1,public.stock_opname_locations IN SHARE MODE;
 LOCK TABLE public.inventory IN SHARE MODE;
 IF NOT public.wms_cycle_relayout_scan_scope_v1(p_session_id,p_location_id) THEN RAISE EXCEPTION 'Mode Penataan Display tidak tersedia untuk sesi/rak ini'; END IF;
 d:=public.wms_cycle_relayout_scan_identity_v1(p_session_id,p_location_id,p_code);
 IF d->>'status' NOT IN('match','outside_rack') THEN RETURN d;END IF;
 variant:=(d->'line'->>'variant_id')::uuid;
 IF p_expected_variant IS NOT NULL AND variant IS DISTINCT FROM p_expected_variant THEN RAISE EXCEPTION 'Identitas SKU berubah'; END IF;
 IF d->'requires_mixed'='true'::jsonb AND NOT p_confirm_mixed THEN RETURN d||jsonb_build_object('status','confirm_mixed'); END IF;
 was_added:=d->>'status'='outside_rack';
 IF was_added THEN PERFORM public.add_stock_opname_line(s.id,variant,p_location_id);END IF;
 SELECT * INTO STRICT l FROM public.stock_opname_lines WHERE session_id=s.id AND location_id=p_location_id AND variant_id=variant FOR UPDATE;
 IF was_added AND l.system_qty<>0 THEN RAISE EXCEPTION 'Saldo sistem bukan nol; jangan tambah baris otomatis';END IF;
 IF l.recount_qty IS NOT NULL OR l.recounted_at IS NOT NULL OR l.variance_reason_category IS NOT NULL OR l.investigation_notes IS NOT NULL THEN RAISE EXCEPTION 'SKU sudah diperiksa ulang; gunakan koreksi manual';END IF;
 prior_qty:=l.counted_qty;next_qty:=coalesce(prior_qty,0)::bigint+p_qty;
 IF next_qty>2147483647 THEN RAISE EXCEPTION 'Jumlah fisik melampaui batas';END IF;
 PERFORM public.save_stock_opname_count(s.id,variant,p_location_id,next_qty::int);
 SELECT * INTO STRICT l FROM public.stock_opname_lines WHERE id=l.id;
 result:=jsonb_build_object('status','saved','request_id',p_request_id,'added_line',was_added,'prior_qty',prior_qty,
  'line',d->'line'||jsonb_build_object('line_id',l.id,'counted_qty',l.counted_qty,'counted_at',l.counted_at,'recount_qty',l.recount_qty,'recounted_at',l.recounted_at,
  'variance_reason_category',l.variance_reason_category,'investigation_notes',l.investigation_notes));
 INSERT INTO public.wms_cycle_relayout_scan_receipt_v1(request_id,session_id,location_id,actor,payload,result)
 VALUES(p_request_id,s.id,p_location_id,auth.uid(),pay,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wms_cycle_relayout_scan_scope_v1(uuid,uuid),public.wms_cycle_relayout_scan_identity_v1(uuid,uuid,text),
 public.wms_cycle_relayout_scan_preview_v1(uuid,uuid,text),public.wms_cycle_relayout_scan_add_v1(uuid,uuid,uuid,text,integer,boolean,boolean,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_cycle_relayout_scan_scope_v1(uuid,uuid),public.wms_cycle_relayout_scan_preview_v1(uuid,uuid,text),
 public.wms_cycle_relayout_scan_add_v1(uuid,uuid,uuid,text,integer,boolean,boolean,uuid) TO authenticated;

-- Explicit physical rack completion; includes empty racks. No stock mutation.
CREATE TABLE public.wms_cycle_relayout_rack_marks_v1(
 session_id uuid NOT NULL REFERENCES public.stock_opname_sessions(id),location_id uuid NOT NULL,
 actor uuid NOT NULL,digest text NOT NULL,confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(session_id,location_id)
);
ALTER TABLE public.wms_cycle_relayout_rack_marks_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_cycle_relayout_rack_marks_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_cycle_relayout_rack_digest_v1(p_session_id uuid,p_location_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE lines jsonb; stock jsonb; h text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.stock_opname_locations WHERE session_id=p_session_id AND location_id=p_location_id) THEN RETURN jsonb_build_object('valid',false,'reason','Rak di luar scope');END IF;
 IF EXISTS(SELECT 1 FROM public.stock_opname_lines l LEFT JOIN public.inventory i ON i.variant_id=l.variant_id AND i.location_id=l.location_id
 WHERE l.session_id=p_session_id AND l.location_id=p_location_id AND (l.counted_qty IS NULL OR l.counted_at IS NULL OR l.counted_qty<0 OR NOT l.snapshot_captured_v66
 OR l.snapshot_stock_version_v66 IS DISTINCT FROM i.updated_at OR l.system_qty<>coalesce(i.qty_on_hand,0) OR l.system_qty<0
 OR (l.recount_qty IS NOT NULL AND (l.recount_qty<0 OR l.recounted_at IS NULL OR l.recounted_at<l.counted_at))))
 THEN RETURN jsonb_build_object('valid',false,'reason','Hitungan belum lengkap atau snapshot berubah'); END IF;
 IF EXISTS(SELECT 1 FROM public.inventory i WHERE i.location_id=p_location_id AND i.qty_on_hand>0
 AND NOT EXISTS(SELECT 1 FROM public.stock_opname_lines l WHERE l.session_id=p_session_id AND l.location_id=p_location_id AND l.variant_id=i.variant_id))
 THEN RETURN jsonb_build_object('valid',false,'reason','Ada SKU positif yang belum masuk hitungan'); END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]') INTO lines FROM public.stock_opname_lines l WHERE l.session_id=p_session_id AND l.location_id=p_location_id;
 SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.variant_id),'[]') INTO stock FROM public.inventory i WHERE i.location_id=p_location_id;
 h:=md5(jsonb_build_object('session',p_session_id,'rack',p_location_id,'counts',lines,'stock',stock)::text);
 RETURN jsonb_build_object('valid',true,'digest',h,'line_count',jsonb_array_length(lines));
END $$;

CREATE FUNCTION public.wms_cycle_relayout_mark_rack_v1(p_session_id uuid,p_location_id uuid,p_confirm_physical boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp SET lock_timeout='5s' AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; d jsonb; m public.wms_cycle_relayout_rack_marks_v1%ROWTYPE;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 IF p_confirm_physical IS DISTINCT FROM true THEN RAISE EXCEPTION 'Konfirmasi fisik rak wajib';END IF;
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id FOR UPDATE;
 IF NOT FOUND OR s.warehouse_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid';END IF;
 PERFORM public.wms_require_live();
 PERFORM public.wms_assert_warehouse_access(s.warehouse_id);
 LOCK TABLE public.warehouses,public.wms_warehouse_config,public.stock_areas,public.locations,public.ce_rack,public.stock_opname_locations IN SHARE MODE;
 LOCK TABLE public.inventory IN SHARE MODE;
 IF NOT public.wms_cycle_relayout_scan_scope_v1(p_session_id,p_location_id) THEN RAISE EXCEPTION 'Rak atau scope Penataan Display tidak valid'; END IF;
 d:=public.wms_cycle_relayout_rack_digest_v1(p_session_id,p_location_id);
 IF d->'valid' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION '%',d->>'reason';END IF;
 INSERT INTO public.wms_cycle_relayout_rack_marks_v1(session_id,location_id,actor,digest)
 VALUES(p_session_id,p_location_id,auth.uid(),d->>'digest')
 ON CONFLICT(session_id,location_id) DO UPDATE SET actor=excluded.actor,digest=excluded.digest,confirmed_at=clock_timestamp()
 WHERE wms_cycle_relayout_rack_marks_v1.digest IS DISTINCT FROM excluded.digest OR wms_cycle_relayout_rack_marks_v1.actor IS DISTINCT FROM excluded.actor;
 SELECT * INTO STRICT m FROM public.wms_cycle_relayout_rack_marks_v1 WHERE session_id=p_session_id AND location_id=p_location_id;
 RETURN jsonb_build_object('status','complete','location_id',m.location_id,'confirmed_at',m.confirmed_at,'line_count',d->'line_count');
END $$;

CREATE FUNCTION public.wms_cycle_relayout_markers_status_v1(p_session_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; r record; d jsonb; m public.wms_cycle_relayout_rack_marks_v1%ROWTYPE;
 rows jsonb:='[]'; done int:=0; state text; first_rack uuid;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id;
 IF NOT FOUND OR s.warehouse_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid';END IF;
 PERFORM public.wms_assert_warehouse_access(s.warehouse_id);
 SELECT location_id INTO first_rack FROM public.stock_opname_locations WHERE session_id=s.id ORDER BY location_id LIMIT 1;
 IF first_rack IS NULL OR NOT public.wms_cycle_relayout_scan_scope_v1(s.id,first_rack) THEN RETURN jsonb_build_object('eligible',false,'rows','[]'::jsonb,'total',0,'done',0); END IF;
 FOR r IN SELECT * FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id) ORDER BY code LOOP
  d:=public.wms_cycle_relayout_rack_digest_v1(s.id,r.location_id);
  SELECT * INTO m FROM public.wms_cycle_relayout_rack_marks_v1 WHERE session_id=s.id AND location_id=r.location_id;
  state:=CASE WHEN NOT FOUND THEN 'missing' WHEN d->'valid'='true'::jsonb AND m.digest=d->>'digest' THEN 'complete' ELSE 'stale' END;
  IF state='complete' THEN done:=done+1;END IF;
  rows:=rows||jsonb_build_array(jsonb_build_object('location_id',r.location_id,'rack',r.code,'state',state,'mine',m.actor=auth.uid(),
    'confirmed_at',m.confirmed_at,'line_count',d->'line_count','reason',d->>'reason'));
 END LOOP;
 RETURN jsonb_build_object('eligible',true,'rows',rows,'total',jsonb_array_length(rows),'done',done);
END $$;

-- Internal gate usable by legacy submit transition and new relayout preview/finalizer.
CREATE FUNCTION public.wms_cycle_relayout_markers_require_v1(p_session_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; r record; d jsonb; missing text[]:='{}';
BEGIN
 SELECT * INTO STRICT s FROM public.stock_opname_sessions WHERE id=p_session_id;
 IF s.opname_type<>'cycle_count' OR s.warehouse_id IS NULL OR coalesce(s.notes,'') !~* 'penataan[[:space:]]+display'
 OR NOT EXISTS(SELECT 1 FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE c.warehouse_key='STORE' AND c.warehouse_id=s.warehouse_id)
 OR (SELECT count(*) FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id))<2
 OR EXISTS((SELECT location_id FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id) EXCEPT SELECT location_id FROM public.stock_opname_locations WHERE session_id=s.id)
 UNION ALL(SELECT location_id FROM public.stock_opname_locations WHERE session_id=s.id EXCEPT SELECT location_id FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id))) THEN RAISE EXCEPTION 'Scope Penataan Display belum lengkap'; END IF;
 FOR r IN SELECT * FROM public.wms_cycle_relayout_locations_v1(s.warehouse_id) ORDER BY code LOOP
  d:=public.wms_cycle_relayout_rack_digest_v1(s.id,r.location_id);
  IF d->'valid' IS DISTINCT FROM 'true'::jsonb OR NOT EXISTS(SELECT 1 FROM public.wms_cycle_relayout_rack_marks_v1 m WHERE m.session_id=s.id AND m.location_id=r.location_id AND m.digest=d->>'digest')
  THEN missing:=array_append(missing,r.code);END IF;
 END LOOP;
 IF cardinality(missing)>0 THEN RAISE EXCEPTION 'Rak fisik belum dikonfirmasi atau data berubah: %',array_to_string(missing,', ');END IF;
END $$;

-- Protect even a legacy or outdated client: a marked session may not bypass physical completion
-- or finalize as ordinary Adjustment. Any attempted legacy writes roll back on this trigger.
CREATE FUNCTION public.wms_cycle_relayout_session_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF OLD.opname_type='cycle_count' AND coalesce(OLD.notes,'')~*'penataan[[:space:]]+display'
 AND (coalesce(NEW.notes,'')!~*'penataan[[:space:]]+display' OR NEW.opname_type IS DISTINCT FROM OLD.opname_type OR NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id) AND NEW.status<>'cancelled' THEN RAISE EXCEPTION 'Penanda Penataan Display tidak boleh dihapus dari sesi aktif';END IF;
 IF NEW.opname_type='cycle_count' AND coalesce(NEW.notes,'')~*'penataan[[:space:]]+display' AND NEW.status IS DISTINCT FROM OLD.status THEN
  IF NEW.status='review' THEN PERFORM public.wms_cycle_relayout_markers_require_v1(OLD.id);
  ELSIF NEW.status='finalized' AND NOT EXISTS(SELECT 1 FROM public.wms_cycle_relayout_audit_v1 WHERE session_id=OLD.id) THEN
   RAISE EXCEPTION 'Penataan Display harus melalui finalisasi rekonsiliasi resmi, bukan Adjustment';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER wms_cycle_relayout_session_guard_v1 BEFORE UPDATE OF status,notes,opname_type,warehouse_id ON public.stock_opname_sessions FOR EACH ROW EXECUTE FUNCTION public.wms_cycle_relayout_session_guard_v1();
REVOKE ALL ON FUNCTION public.wms_cycle_relayout_rack_digest_v1(uuid,uuid),public.wms_cycle_relayout_mark_rack_v1(uuid,uuid,boolean),public.wms_cycle_relayout_markers_status_v1(uuid),
 public.wms_cycle_relayout_markers_require_v1(uuid),public.wms_cycle_relayout_session_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_cycle_relayout_mark_rack_v1(uuid,uuid,boolean),public.wms_cycle_relayout_markers_status_v1(uuid) TO authenticated;
COMMIT;

