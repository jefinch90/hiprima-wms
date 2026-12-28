BEGIN;
SET LOCAL lock_timeout='5s';
DO $$ BEGIN
 IF md5(pg_get_functiondef('public.finalize_stock_opname_checked(uuid)'::regprocedure)) <> 'cd038a3d2c184a594729cd5035b69aa8'
 OR md5(pg_get_functiondef('public.finalize_stock_opname(uuid)'::regprocedure)) <> '6e7f567c65b52eefe5475630945616cd' THEN RAISE EXCEPTION 'Kontrak finalisasi stok berubah'; END IF;
END $$;
CREATE TABLE public.wms_cycle_reconcile_audit_v1(
 session_id uuid PRIMARY KEY REFERENCES public.stock_opname_sessions(id),
 confirmed_by uuid NOT NULL,
 confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 preview jsonb NOT NULL,
 original_lines jsonb NOT NULL
);
ALTER TABLE public.wms_cycle_reconcile_audit_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_cycle_reconcile_audit_v1 FROM PUBLIC,anon,authenticated,service_role;

-- Read-only preview. No client-supplied quantities are trusted.
CREATE FUNCTION public.wms_cycle_reconcile_preview_v1(p_session_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public,pg_temp AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; r record; m record;
  changes jsonb := '[]'; details jsonb := '[]'; ledger jsonb;
  raw_delta bigint; count_delta bigint; recount_delta bigint; latest timestamptz;
  ncount bigint; nrecount bigint; target bigint; diff bigint; ain bigint:=0; aout bigint:=0; nlines int:=0;
  changed boolean; row_data jsonb; p jsonb;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 PERFORM public.wms_require_live();
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id;
 IF NOT FOUND OR s.warehouse_id IS NULL OR s.status<>'review' OR s.opname_type<>'cycle_count' THEN RAISE EXCEPTION 'Rekonsiliasi hanya untuk Cycle Count Review dengan gudang valid'; END IF;
 PERFORM public.wms_assert_warehouse_active(s.warehouse_id);
 PERFORM public.wms_assert_warehouse_access(s.warehouse_id);
 -- A fresh cycle count stays entirely on the legacy finalizer.
 IF NOT EXISTS(SELECT 1 FROM public.stock_opname_lines l LEFT JOIN public.inventory i ON i.variant_id=l.variant_id AND i.location_id=l.location_id
    WHERE l.session_id=s.id AND (NOT l.snapshot_captured_v66 OR l.snapshot_stock_version_v66 IS DISTINCT FROM i.updated_at OR l.system_qty<>coalesce(i.qty_on_hand,0))) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stock_opname_locations ol WHERE ol.session_id=s.id) OR EXISTS(
   SELECT 1 FROM public.stock_opname_locations ol JOIN public.locations l ON l.id=ol.location_id JOIN public.stock_areas a ON a.id=l.area_id
   WHERE ol.session_id=s.id AND (a.warehouse_id<>s.warehouse_id OR NOT l.is_active OR NOT a.is_active)) THEN
   RAISE EXCEPTION 'Scope rak berubah atau tidak aktif';
 END IF;
 IF EXISTS(SELECT 1 FROM public.stock_opname_locations ol JOIN public.inventory i ON i.location_id=ol.location_id WHERE ol.session_id=s.id AND i.qty_on_hand>0 AND NOT EXISTS(SELECT 1 FROM public.stock_opname_lines l WHERE l.session_id=s.id AND l.location_id=i.location_id AND l.variant_id=i.variant_id)) THEN
   RAISE EXCEPTION 'SKU baru masuk ke rak; rekonsiliasi otomatis tidak aman';
 END IF;
 FOR r IN
   SELECT l.*,v.sku,loc.code AS rack,COALESCE(i.qty_on_hand,0) AS live_qty,i.updated_at AS live_version
   FROM public.stock_opname_lines l
   JOIN public.product_variants v ON v.id=l.variant_id JOIN public.locations loc ON loc.id=l.location_id
   LEFT JOIN public.inventory i ON i.variant_id=l.variant_id AND i.location_id=l.location_id
   WHERE l.session_id=s.id ORDER BY l.id
 LOOP
   IF NOT r.snapshot_captured_v66 OR r.counted_qty IS NULL OR r.counted_at IS NULL OR
      (r.recount_qty IS NOT NULL AND (r.recounted_at IS NULL OR r.recounted_at<r.counted_at)) OR
      (r.counted_qty<>r.system_qty AND r.recount_qty IS NULL) OR
      NOT EXISTS(SELECT 1 FROM public.stock_opname_locations ol WHERE ol.session_id=s.id AND ol.location_id=r.location_id)
      THEN RAISE EXCEPTION 'Hitung atau snapshot belum valid: % / %',r.sku,r.rack; END IF;
   changed := r.snapshot_stock_version_v66 IS DISTINCT FROM r.live_version OR r.system_qty<>r.live_qty;
   raw_delta:=0; count_delta:=0; recount_delta:=0; latest:=NULL; ledger:='[]';
   IF changed AND (r.snapshot_stock_version_v66 IS NULL OR r.live_version IS NULL OR r.live_version<=r.snapshot_stock_version_v66) THEN
      RAISE EXCEPTION 'Riwayat snapshot tidak lengkap: % / %',r.sku,r.rack;
   END IF;
   FOR m IN SELECT id,movement_type::text AS kind,quantity,created_at,from_location_id,to_location_id,
       CASE WHEN to_location_id=r.location_id THEN quantity ELSE 0 END - CASE WHEN from_location_id=r.location_id THEN quantity ELSE 0 END AS delta
       FROM public.stock_movements
       WHERE variant_id=r.variant_id AND (from_location_id=r.location_id OR to_location_id=r.location_id)
       AND created_at>coalesce(r.snapshot_stock_version_v66,r.created_at)
       ORDER BY created_at,id
   LOOP
     IF m.kind NOT IN ('inbound','outbound','transfer','return_in','return_out') OR m.delta=0 OR m.quantity<=0 OR
        m.created_at<r.created_at OR m.created_at=r.counted_at OR m.created_at=r.recounted_at THEN
        RAISE EXCEPTION 'Pergerakan tidak dapat direkonsiliasi otomatis: % / %',r.sku,r.rack;
     END IF;
     raw_delta:=raw_delta+m.delta;
     IF m.created_at>r.counted_at THEN count_delta:=count_delta+m.delta; END IF;
     IF m.created_at>r.recounted_at THEN recount_delta:=recount_delta+m.delta; END IF;
     latest:=m.created_at; ledger:=ledger||jsonb_build_array(to_jsonb(m));
   END LOOP;
   IF (changed AND (latest IS DISTINCT FROM r.live_version OR r.system_qty+raw_delta<>r.live_qty)) OR
      (NOT changed AND jsonb_array_length(ledger)>0) THEN
      RAISE EXCEPTION 'Mutasi tidak cocok dengan stok: % / %',r.sku,r.rack;
   END IF;
   ncount:=r.counted_qty+count_delta;
   nrecount:=CASE WHEN r.recount_qty IS NULL THEN NULL ELSE r.recount_qty+recount_delta END;
   target:=coalesce(nrecount,ncount); diff:=target-r.live_qty;
   IF ncount<0 OR ncount>2147483647 OR (nrecount IS NOT NULL AND (nrecount<0 OR nrecount>2147483647)) OR
      (ncount<>r.live_qty AND nrecount IS NULL) OR
      (diff<>0 AND (nrecount IS NULL OR nullif(trim(r.variance_reason_category),'') IS NULL OR nullif(trim(r.investigation_notes),'') IS NULL))
      THEN RAISE EXCEPTION 'SKU perlu verifikasi ulang atau alasan selisih: % / %',r.sku,r.rack; END IF;
   IF diff>0 THEN ain:=ain+diff; ELSIF diff<0 THEN aout:=aout-diff; END IF;
   IF diff<>0 THEN nlines:=nlines+1; END IF;
   row_data:=jsonb_build_object('line_id',r.id,'sku',r.sku,'rack',r.rack,'snapshot',r.system_qty,'system_now',r.live_qty,
      'physical_original',coalesce(r.recount_qty,r.counted_qty),'physical_projected',target,'adjustment',diff,
      'counted_projected',ncount,'recount_projected',nrecount,'current_version',r.live_version,
      'movement_count',jsonb_array_length(ledger),'movement_delta_after_count',target-coalesce(r.recount_qty,r.counted_qty));
   details:=details||jsonb_build_array(jsonb_build_object('row',to_jsonb(r),'ledger',ledger,'plan',row_data));
   IF changed THEN changes:=changes||jsonb_build_array(row_data); END IF;
 END LOOP;
 IF jsonb_array_length(details)=0 OR jsonb_array_length(changes)=0 THEN RAISE EXCEPTION 'Snapshot tidak memerlukan rekonsiliasi'; END IF;
 p:=jsonb_build_object('session_id',s.id,'session_code',s.session_code,'changed_rows',changes,'total_lines',jsonb_array_length(details),
   'adjustment_lines',nlines,'qty_adjustment_in',ain,'qty_adjustment_out',aout,
   'token',md5(jsonb_build_object('session',to_jsonb(s),'details',details)::text));
 RETURN p;
END;$$;

CREATE FUNCTION public.wms_cycle_reconcile_finalize_v1(p_session_id uuid,p_token text)
RETURNS TABLE(session_code text,adjustment_lines integer,qty_adjustment_in integer,qty_adjustment_out integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp SET lock_timeout TO '5s' AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; p jsonb; ch jsonb; orig jsonb; old_line public.stock_opname_lines%ROWTYPE;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 PERFORM public.wms_require_live();
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id FOR UPDATE;
 IF NOT FOUND OR s.warehouse_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid'; END IF;
 PERFORM public.wms_assert_warehouse_active(s.warehouse_id);
 PERFORM public.wms_assert_warehouse_access(s.warehouse_id);
 IF s.status='finalized' AND EXISTS(SELECT 1 FROM public.wms_cycle_reconcile_audit_v1 WHERE session_id=s.id AND preview->>'token'=p_token) THEN
   RETURN QUERY SELECT s.session_code,s.adjustment_lines,s.qty_adjustment_in,s.qty_adjustment_out; RETURN;
 END IF;
 -- Same core locks as the existing finalizer; freeze ledger & count lines for exact recheck.
 LOCK TABLE public.warehouses,public.stock_areas,public.locations IN SHARE MODE;
 LOCK TABLE public.inventory IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.stock_movements,public.stock_opname_lines,public.stock_opname_locations IN SHARE ROW EXCLUSIVE MODE;
 p:=public.wms_cycle_reconcile_preview_v1(p_session_id);
 IF p IS NULL OR p_token IS NULL OR p->>'token' IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'Stok atau data hitung berubah. Buka preview baru.'; END IF;
 SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) INTO orig FROM public.stock_opname_lines l WHERE l.session_id=s.id AND l.id IN(SELECT (x->>'line_id')::uuid FROM jsonb_array_elements(p->'changed_rows') x);
 INSERT INTO public.wms_cycle_reconcile_audit_v1(session_id,confirmed_by,preview,original_lines) VALUES(s.id,auth.uid(),p,orig);
 FOR ch IN SELECT * FROM jsonb_array_elements(p->'changed_rows') LOOP
   SELECT * INTO STRICT old_line FROM public.stock_opname_lines WHERE id=(ch->>'line_id')::uuid AND session_id=s.id;
   UPDATE public.stock_opname_lines SET system_qty=(ch->>'system_now')::int,
       snapshot_stock_version_v66=(ch->>'current_version')::timestamptz,
       counted_qty=(ch->>'counted_projected')::int,recount_qty=(ch->>'recount_projected')::int
       WHERE id=old_line.id;
   -- The existing stale-reason trigger clears reasons if quantities change.
   -- Restore the validated original investigation and preserve its author/time.
   UPDATE public.stock_opname_lines SET variance_reason_category=old_line.variance_reason_category,
     investigation_notes=old_line.investigation_notes,reason_recorded_by=old_line.reason_recorded_by,
     reason_recorded_at=old_line.reason_recorded_at WHERE id=old_line.id;
 END LOOP;
 RETURN QUERY SELECT f.session_code,f.adjustment_lines,f.qty_adjustment_in,f.qty_adjustment_out
   FROM public.finalize_stock_opname_checked(p_session_id) f;
END;$$;

CREATE FUNCTION public.wms_cycle_reconcile_receipt_v1(p_session_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public,pg_temp AS $$
DECLARE s public.stock_opname_sessions%ROWTYPE; p jsonb;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff','operational_manager','viewer']::public.app_user_role[]);
 SELECT * INTO s FROM public.stock_opname_sessions WHERE id=p_session_id;
 IF NOT FOUND OR s.warehouse_id IS NULL THEN RETURN NULL; END IF;
 PERFORM public.wms_assert_warehouse_access(s.warehouse_id);
 SELECT preview INTO p FROM public.wms_cycle_reconcile_audit_v1 WHERE session_id=s.id;
 RETURN p;
END;$$;
REVOKE ALL ON FUNCTION public.wms_cycle_reconcile_preview_v1(uuid),public.wms_cycle_reconcile_finalize_v1(uuid,text),public.wms_cycle_reconcile_receipt_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_cycle_reconcile_preview_v1(uuid),public.wms_cycle_reconcile_finalize_v1(uuid,text),public.wms_cycle_reconcile_receipt_v1(uuid) TO authenticated;
COMMIT;
