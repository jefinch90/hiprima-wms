BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
CREATE TABLE public.wms_v676_rack_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE RESTRICT,
 warehouse_id uuid NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT,
 actor uuid NOT NULL,
 action text NOT NULL CHECK (action IN ('CREATE','UPDATE')),
 before_data jsonb,
 after_data jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wms_v676_rack_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wms_v676_rack_audit FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX wms_v676_rack_audit_location_idx ON public.wms_v676_rack_audit(location_id,created_at DESC);

CREATE FUNCTION public.wms_v676_rack_areas()
RETURNS TABLE(area_id uuid,warehouse_id uuid,warehouse_name text,area_code text,area_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
 SELECT a.id,w.id,w.name,upper(a.area_type::text),a.name
 FROM public.stock_areas a JOIN public.warehouses w ON w.id=a.warehouse_id
 JOIN public.wms_warehouse_config c ON c.warehouse_id=w.id
 JOIN public.profiles p ON p.id=auth.uid()
 WHERE p.is_active AND p.role::text IN ('owner','admin','operational_manager','warehouse_manager')
 AND w.is_active AND a.is_active AND c.warehouse_key IN ('UTAMA','STORE')
 AND upper(a.area_type::text) IN ('NORMAL','DEFECT','REJECT') AND public.wms_can_operate(w.id)
 ORDER BY w.name,a.code;
$f$;
CREATE FUNCTION public.wms_v676_rack_list(p_area_id uuid)
RETURNS TABLE(location_id uuid,code text,name text,is_active boolean,qty bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.wms_v676_rack_areas() a WHERE a.area_id=p_area_id) THEN RAISE EXCEPTION 'Area di luar akses pengelolaan' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT l.id,l.code,l.name,l.is_active,coalesce(sum(i.qty_on_hand),0)::bigint
 FROM public.locations l LEFT JOIN public.inventory i ON i.location_id=l.id
 WHERE l.area_id=p_area_id GROUP BY l.id ORDER BY l.code;
END;
$f$;
CREATE FUNCTION public.wms_v676_rack_save(p_area_id uuid,p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE wh uuid; x jsonb; rack_code text; rack_name text; new_id uuid; results jsonb:='[]'::jsonb;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','operational_manager','warehouse_manager']::public.app_user_role[]);
 IF NOT EXISTS (SELECT 1 FROM public.wms_runtime_state WHERE id=1 AND phase='LIVE') THEN RAISE EXCEPTION 'Pengelolaan rak hanya pada fase LIVE'; END IF;
 SELECT a.warehouse_id INTO wh FROM public.wms_v676_rack_areas() a WHERE a.area_id=p_area_id;
 IF wh IS NULL THEN RAISE EXCEPTION 'Area di luar akses pengelolaan' USING ERRCODE='42501'; END IF;
 IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' THEN RAISE EXCEPTION 'Daftar rak tidak valid'; END IF;
 IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Masukkan 1-100 rak'; END IF;
 -- Serialize all rack changes; fail quickly rather than wait on operational work.
 LOCK TABLE public.locations IN SHARE ROW EXCLUSIVE MODE NOWAIT;
 FOR x IN SELECT value FROM jsonb_array_elements(p_items) LOOP
  rack_code:=upper(btrim(coalesce(x->>'code',''))); rack_name:=nullif(btrim(coalesce(x->>'name','')),'');
  IF jsonb_typeof(x)<>'object' OR rack_code !~ '^[A-Z0-9][A-Z0-9./-]{0,39}$' OR length(coalesce(rack_name,''))>120 THEN RAISE EXCEPTION 'Kode/nama rak tidak valid: %',rack_code; END IF;
  IF EXISTS (SELECT 1 FROM public.locations l WHERE l.area_id=p_area_id AND upper(btrim(l.code))=rack_code) THEN RAISE EXCEPTION 'Kode rak sudah ada: %',rack_code USING ERRCODE='23505'; END IF;
  INSERT INTO public.locations(area_id,code,name,is_active) VALUES(p_area_id,rack_code,coalesce(rack_name,rack_code),true) RETURNING id INTO new_id;
  INSERT INTO public.wms_v676_rack_audit(location_id,warehouse_id,actor,action,after_data) SELECT l.id,wh,auth.uid(),'CREATE',to_jsonb(l) FROM public.locations l WHERE l.id=new_id;
  results:=results||jsonb_build_array(jsonb_build_object('id',new_id,'code',rack_code));
 END LOOP;
 RETURN results;
END;
$f$;
CREATE FUNCTION public.wms_v676_rack_update(p_location_id uuid,p_name text,p_active boolean,p_expected_name text,p_expected_active boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE oldrow public.locations%ROWTYPE; newrow public.locations%ROWTYPE; wh uuid; clean_name text;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','operational_manager','warehouse_manager']::public.app_user_role[]);
 IF NOT EXISTS (SELECT 1 FROM public.wms_runtime_state WHERE id=1 AND phase='LIVE') THEN RAISE EXCEPTION 'Pengelolaan rak hanya pada fase LIVE'; END IF;
 clean_name:=nullif(btrim(coalesce(p_name,'')),'');
 IF clean_name IS NULL OR length(clean_name)>120 OR p_active IS NULL THEN RAISE EXCEPTION 'Nama/status rak tidak valid'; END IF;
 LOCK TABLE public.locations IN SHARE ROW EXCLUSIVE MODE NOWAIT;
 SELECT l.* INTO oldrow FROM public.locations l WHERE l.id=p_location_id;
 SELECT a.warehouse_id INTO wh FROM public.wms_v676_rack_areas() a WHERE a.area_id=oldrow.area_id;
 IF wh IS NULL THEN RAISE EXCEPTION 'Rak di luar akses pengelolaan' USING ERRCODE='42501'; END IF;
 IF oldrow.name IS DISTINCT FROM p_expected_name OR oldrow.is_active IS DISTINCT FROM p_expected_active THEN RAISE EXCEPTION 'Data rak sudah berubah; refresh dahulu'; END IF;
 IF oldrow.is_active AND NOT p_active THEN
  -- Conservative warehouse-wide protection for open opname and in-transit transfers.
  -- Existing posting guards also reject inactive locations; unposted client drafts must be reselected.
  LOCK TABLE public.inventory,public.stock_movements,public.stock_opname_sessions,public.stock_opname_locations,public.stock_opname_lines,public.wms_interwarehouse_transfers,public.wms_interwarehouse_transfer_lines IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  IF EXISTS (SELECT 1 FROM public.inventory i WHERE i.location_id=p_location_id AND i.qty_on_hand<>0) THEN RAISE EXCEPTION 'Rak masih berisi stok. Pindahkan barang terlebih dahulu'; END IF;
  IF EXISTS (SELECT 1 FROM public.stock_opname_sessions s WHERE s.status NOT IN ('finalized','cancelled') AND (s.warehouse_id=wh OR s.warehouse_id IS NULL)) THEN RAISE EXCEPTION 'Stock opname gudang masih terbuka'; END IF;
  IF EXISTS (SELECT 1 FROM public.wms_interwarehouse_transfers t WHERE t.status='IN_TRANSIT' AND wh IN(t.source_warehouse_id,t.destination_warehouse_id)) THEN RAISE EXCEPTION 'Transfer gudang belum selesai'; END IF;
 END IF;
 IF oldrow.name IS NOT DISTINCT FROM clean_name AND oldrow.is_active=p_active THEN RETURN to_jsonb(oldrow); END IF;
 UPDATE public.locations SET name=clean_name,is_active=p_active WHERE id=p_location_id RETURNING * INTO newrow;
 INSERT INTO public.wms_v676_rack_audit(location_id,warehouse_id,actor,action,before_data,after_data) VALUES(p_location_id,wh,auth.uid(),'UPDATE',to_jsonb(oldrow),to_jsonb(newrow));
 RETURN to_jsonb(newrow);
END;
$f$;
CREATE FUNCTION public.wms_v676_rack_history(p_location_id uuid)
RETURNS TABLE(action text,actor_name text,created_at timestamptz,before_data jsonb,after_data jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.locations l JOIN public.wms_v676_rack_areas() a ON a.area_id=l.area_id WHERE l.id=p_location_id) THEN RAISE EXCEPTION 'Rak di luar akses pengelolaan' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT h.action,coalesce(p.full_name,h.actor::text),h.created_at,h.before_data,h.after_data FROM public.wms_v676_rack_audit h LEFT JOIN public.profiles p ON p.id=h.actor WHERE h.location_id=p_location_id ORDER BY h.created_at DESC,h.id DESC LIMIT 100;
END;
$f$;
REVOKE ALL ON FUNCTION public.wms_v676_rack_areas(),public.wms_v676_rack_list(uuid),public.wms_v676_rack_save(uuid,jsonb),public.wms_v676_rack_update(uuid,text,boolean,text,boolean),public.wms_v676_rack_history(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_v676_rack_areas(),public.wms_v676_rack_list(uuid),public.wms_v676_rack_save(uuid,jsonb),public.wms_v676_rack_update(uuid,text,boolean,text,boolean),public.wms_v676_rack_history(uuid) TO authenticated;
COMMIT;
