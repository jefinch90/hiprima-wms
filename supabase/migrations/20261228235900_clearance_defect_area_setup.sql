BEGIN;
-- Only a previously disabled, empty canonical STORE DEFECT area can be enabled,
-- atomically with authorised Event rack setup. No stock or location edits.
CREATE FUNCTION public.ce_r3_prepare_qc_area(w uuid,qc text,eid uuid,a uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE ar public.stock_areas; before_data jsonb;
BEGIN
 IF qc NOT IN ('NORMAL','DEFECT') OR NOT EXISTS(SELECT FROM public.wms_warehouse_config WHERE warehouse_key='STORE' AND warehouse_id=w)
 OR a IS DISTINCT FROM auth.uid() OR NOT EXISTS(SELECT FROM public.profiles WHERE id=a AND is_active AND role::text IN ('owner','admin'))
 OR public.wms_can_operate(w) IS NOT TRUE
 OR NOT EXISTS(SELECT FROM public.pos_event_p0 WHERE id=eid AND wh=w AND state='approved') THEN
  RAISE EXCEPTION 'Akses pengaturan rak Event ditolak';
 END IF;
 BEGIN
  SELECT sa.* INTO STRICT ar FROM public.stock_areas sa WHERE sa.warehouse_id=w AND upper(sa.area_type::text)=qc AND upper(sa.code)=qc FOR UPDATE;
 EXCEPTION WHEN no_data_found THEN RAISE EXCEPTION 'Area % Gudang Offline Store belum tersedia. Hubungi pengelola WMS.',qc;
 WHEN too_many_rows THEN RAISE EXCEPTION 'Area % Gudang Offline Store ganda. Hubungi pengelola WMS.',qc;
 END;
 IF NOT ar.is_active THEN
  IF qc<>'DEFECT' OR EXISTS(SELECT FROM public.locations WHERE area_id=ar.id) THEN
   RAISE EXCEPTION 'Area % nonaktif dan perlu diperiksa pengelola WMS. Rak tidak dibuat.',qc;
  END IF;
  before_data:=to_jsonb(ar);
  UPDATE public.stock_areas SET is_active=true,updated_at=clock_timestamp() WHERE id=ar.id RETURNING * INTO ar;
  INSERT INTO public.ce_r3_audit(event,actor,action,detail) VALUES(eid,a,'enable_defect_area',jsonb_build_object('before',before_data,'after',to_jsonb(ar)));
 END IF;
 RETURN ar.id;
END
$f$;
REVOKE ALL ON FUNCTION public.ce_r3_prepare_qc_area(uuid,text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
DO $patch$
DECLARE target regprocedure; src text; old text; qcvar text; nextsrc text;
BEGIN
 FOR target,qcvar IN SELECT * FROM (VALUES ('public.wms_clearance_admin_v3(text,jsonb)'::regprocedure,'rr.qc'),('public.wms_clearance_supplement_v1(text,jsonb)'::regprocedure,'r.qc')) t LOOP
  SELECT pg_get_functiondef(target) INTO STRICT src;
  old:='SELECT sa.id INTO STRICT area FROM public.stock_areas sa WHERE sa.warehouse_id=w AND sa.is_active AND upper(sa.area_type::text)='||qcvar||' AND upper(sa.code)='||qcvar||';';
  IF (length(src)-length(replace(src,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Baseline area Event berbeda: %',target; END IF;
  nextsrc:=replace(src,old,'area:=public.ce_r3_prepare_qc_area(w,'||qcvar||',eid,a);');
  EXECUTE nextsrc;
 END LOOP;
END
$patch$;
COMMIT;
