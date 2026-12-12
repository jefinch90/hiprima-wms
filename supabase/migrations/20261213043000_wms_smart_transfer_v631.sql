-- CANDIDATE ONLY. Do not execute in production until native acceptance and explicit approval.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $pre$ BEGIN
 IF (SELECT phase FROM public.wms_runtime_state WHERE id=1) IS DISTINCT FROM 'PREPARATION' THEN RAISE EXCEPTION 'Expected PREPARATION'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_movement_location()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'ec934f9b3b10be501022d69096023ddd' THEN RAISE EXCEPTION 'Contract drift: public.wms_guard_movement_location()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_assert_warehouse_active(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '59e5137fe574e2e81d14502fdeb6287e' THEN RAISE EXCEPTION 'Contract drift: public.wms_assert_warehouse_active(uuid)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_scoped_racks(uuid,uuid,text,boolean)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'a2f8db540dc8221139a01fedc7e10ed1' THEN RAISE EXCEPTION 'Contract drift: public.wms_scoped_racks(uuid,uuid,text,boolean)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_require_live()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'ffa1a01acba7e4bf6785163d6b5dda91' THEN RAISE EXCEPTION 'Contract drift: public.wms_require_live()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_can_operate(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'bb00e78076afd6f8b34c3dd1994e4278' THEN RAISE EXCEPTION 'Contract drift: public.wms_can_operate(uuid)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_assert_warehouse_access(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '213d803ca761f95d32e3127f97430cd2' THEN RAISE EXCEPTION 'Contract drift: public.wms_assert_warehouse_access(uuid)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_inventory_write()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '9429807b1a42d21eb493b8061bb767e9' THEN RAISE EXCEPTION 'Contract drift: public.wms_guard_inventory_write()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_movement_access()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '15e4be5f38795680f35c02d18d6e5f2f' THEN RAISE EXCEPTION 'Contract drift: public.wms_guard_movement_access()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_dispatch_transfer(uuid,uuid,uuid,jsonb,text)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'b1d59b7764eb0f17b369ec124d6ae189' THEN RAISE EXCEPTION 'Contract drift: public.wms_dispatch_transfer(uuid,uuid,uuid,jsonb,text)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_receive_transfer(uuid,jsonb)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'f22c633a4c1547b2e3d33dbc85908a38' THEN RAISE EXCEPTION 'Contract drift: public.wms_receive_transfer(uuid,jsonb)'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_transfer_list()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'cf25a3508218bbdff81d3f4d35c6aba1' THEN RAISE EXCEPTION 'Contract drift: public.wms_transfer_list()'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.assert_wms_role(app_user_role[])')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '84a5d7c6a973f53e4ab8c4b03d2d5c1d' THEN RAISE EXCEPTION 'Contract drift: public.assert_wms_role(app_user_role[])'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.transfer_stock(uuid,uuid,uuid,integer,text,text)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'a77b44cd07f4b8bc7e2a8a951556cb94' THEN RAISE EXCEPTION 'Contract drift: public.transfer_stock(uuid,uuid,uuid,integer,text,text)'; END IF;
END; $pre$;
DO $triggercheck$ BEGIN
 IF (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('inventory','stock_movements') AND NOT t.tgisinternal) <> 4 THEN RAISE EXCEPTION 'Unexpected stock trigger set'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.inventory'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_inventory_write BEFORE INSERT OR DELETE OR UPDATE ON public.inventory FOR EACH ROW EXECUTE FUNCTION wms_guard_inventory_write()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_movement_access BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_guard_movement_access()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_movement_location BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_guard_movement_location()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_v472_non_sale_movement BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_v472_guard_non_sale()') THEN RAISE EXCEPTION 'Stock trigger contract drift'; END IF;
END; $triggercheck$;

DO $metadata$ BEGIN
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_v472_guard_non_sale()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'f1cb5a1148d83e636a21e9e11205c089' THEN RAISE EXCEPTION 'Non-sale guard changed'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid='public.inventory'::regclass AND c.relrowsecurity AND NOT c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='postgres' AND ARRAY(SELECT x::text FROM unnest(c.relacl) x ORDER BY x::text COLLATE "C")=ARRAY['authenticated=rxtm/postgres','postgres=arwdDxtm/postgres','service_role=Dxtm/postgres']::text[]) THEN RAISE EXCEPTION 'Table grant/RLS drift: inventory'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid='public.sales_transactions'::regclass AND c.relrowsecurity AND NOT c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='postgres' AND ARRAY(SELECT x::text FROM unnest(c.relacl) x ORDER BY x::text COLLATE "C")=ARRAY['postgres=arwdDxtm/postgres','service_role=arwdDxtm/postgres']::text[]) THEN RAISE EXCEPTION 'Table grant/RLS drift: sales_transactions'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid='public.stock_movements'::regclass AND c.relrowsecurity AND NOT c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='postgres' AND ARRAY(SELECT x::text FROM unnest(c.relacl) x ORDER BY x::text COLLATE "C")=ARRAY['authenticated=rxtm/postgres','postgres=arwdDxtm/postgres','service_role=Dxtm/postgres']::text[]) THEN RAISE EXCEPTION 'Table grant/RLS drift: stock_movements'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid='public.wms_interwarehouse_transfer_lines'::regclass AND c.relrowsecurity AND NOT c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='postgres' AND ARRAY(SELECT x::text FROM unnest(c.relacl) x ORDER BY x::text COLLATE "C")=ARRAY['postgres=arwdDxtm/postgres','service_role=Dxtm/postgres']::text[]) THEN RAISE EXCEPTION 'Table grant/RLS drift: wms_interwarehouse_transfer_lines'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid='public.wms_interwarehouse_transfers'::regclass AND c.relrowsecurity AND NOT c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='postgres' AND ARRAY(SELECT x::text FROM unnest(c.relacl) x ORDER BY x::text COLLATE "C")=ARRAY['postgres=arwdDxtm/postgres','service_role=Dxtm/postgres']::text[]) THEN RAISE EXCEPTION 'Table grant/RLS drift: wms_interwarehouse_transfers'; END IF;
END; $metadata$;
CREATE TABLE public.wms_rack_transfer_batches_v63 (
 request_id uuid PRIMARY KEY, warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
 actor uuid NOT NULL REFERENCES auth.users(id), payload jsonb NOT NULL,
 result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.wms_transfer_inspections_v63 (
 request_id uuid PRIMARY KEY, transfer_id uuid NOT NULL REFERENCES public.wms_interwarehouse_transfers(id),
 actor uuid NOT NULL REFERENCES auth.users(id), payload jsonb NOT NULL,
 outcome text NOT NULL CHECK (outcome IN ('ISSUE','RECEIVED')),
 result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 acknowledged_by uuid REFERENCES auth.users(id), acknowledged_at timestamptz, acknowledgement text,
 CHECK ((acknowledged_by IS NULL AND acknowledged_at IS NULL AND acknowledgement IS NULL) OR
 (outcome='ISSUE' AND acknowledged_by IS NOT NULL AND acknowledged_at IS NOT NULL AND acknowledgement IS NOT NULL))
);
CREATE INDEX wms_transfer_inspections_v63_transfer_idx ON public.wms_transfer_inspections_v63(transfer_id,created_at);
ALTER TABLE public.wms_rack_transfer_batches_v63 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_transfer_inspections_v63 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_rack_transfer_batches_v63,public.wms_transfer_inspections_v63 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_post_rack_transfer_v63(p_request_id uuid,p_warehouse_id uuid,p_lines jsonb,p_reference text DEFAULT NULL,p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE old_row public.wms_rack_transfer_batches_v63%ROWTYPE; r record; v_payload jsonb; v_result jsonb; v_moves jsonb:='[]'; v_ref text:=nullif(btrim(p_reference),''); v_note text:=nullif(btrim(p_notes),'');
BEGIN
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF p_request_id IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Request invalid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 OR length(coalesce(v_ref,''))>100 OR length(coalesce(v_note,''))>500 THEN RAISE EXCEPTION 'Invalid batch length'; END IF;
 v_payload:=jsonb_build_object('lines',p_lines,'reference',v_ref,'notes',v_note);
 PERFORM pg_advisory_xact_lock(hashtextextended('WMS:RACK:V63:'||p_request_id::text,0));
 SELECT * INTO old_row FROM public.wms_rack_transfer_batches_v63 WHERE request_id=p_request_id;
 IF FOUND THEN
   IF old_row.actor IS DISTINCT FROM auth.uid() OR old_row.warehouse_id IS DISTINCT FROM p_warehouse_id OR old_row.payload IS DISTINCT FROM v_payload THEN RAISE EXCEPTION 'Request ID sudah dipakai'; END IF;
   RETURN old_row.result;
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) j WHERE jsonb_typeof(j) IS DISTINCT FROM 'object' OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR (j->>'qty') !~ '^[0-9]+$' OR jsonb_typeof(j->'confirmed') IS DISTINCT FROM 'boolean' OR j->'confirmed' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'Qty atau konfirmasi fisik invalid'; END IF;
 IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_lines) AS x(variant_id uuid,from_location_id uuid,to_location_id uuid,qty integer) GROUP BY x.variant_id,x.from_location_id HAVING count(*)>1) THEN RAISE EXCEPTION 'SKU dan rak asal berulang'; END IF;
 -- Lock existing source AND destination inventory in deterministic order. Missing destination rows handled by legacy upsert.
 PERFORM i.id FROM public.inventory i JOIN (SELECT DISTINCT x.variant_id, loc.id FROM jsonb_to_recordset(p_lines) AS x(variant_id uuid,from_location_id uuid,to_location_id uuid) CROSS JOIN LATERAL (VALUES(x.from_location_id),(x.to_location_id)) loc(id)) k ON k.variant_id=i.variant_id AND k.id=i.location_id ORDER BY i.variant_id,i.location_id FOR UPDATE OF i;
 -- Check all sources against original stock before the first movement; no funding from another line in the batch.
 FOR r IN SELECT * FROM jsonb_to_recordset(p_lines) AS x(variant_id uuid,from_location_id uuid,to_location_id uuid,qty integer) LOOP
  IF r.variant_id IS NULL OR r.from_location_id IS NULL OR r.to_location_id IS NULL OR r.from_location_id=r.to_location_id OR r.qty IS NULL OR r.qty<=0 THEN RAISE EXCEPTION 'Baris transfer invalid'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.locations f JOIN public.locations t ON t.area_id=f.area_id JOIN public.stock_areas a ON a.id=f.area_id WHERE f.id=r.from_location_id AND t.id=r.to_location_id AND f.is_active AND t.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id) THEN RAISE EXCEPTION 'Rak salah gudang/area'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory i WHERE i.variant_id=r.variant_id AND i.location_id=r.from_location_id AND i.qty_on_hand>=r.qty) THEN RAISE EXCEPTION 'Stok transfer tidak mencukupi'; END IF;
 END LOOP;
 FOR r IN SELECT * FROM jsonb_to_recordset(p_lines) AS x(variant_id uuid,from_location_id uuid,to_location_id uuid,qty integer) ORDER BY variant_id,from_location_id,to_location_id LOOP
  v_moves:=v_moves|| (SELECT jsonb_agg(to_jsonb(m)||jsonb_build_object('variant_id',r.variant_id,'from_location_id',r.from_location_id,'to_location_id',r.to_location_id)) FROM public.transfer_stock(r.variant_id,r.from_location_id,r.to_location_id,r.qty,'TRR-'||p_request_id::text,v_note) m);
 END LOOP;
 v_result:=jsonb_build_object('request_id',p_request_id,'status','POSTED','reference_no','TRR-'||p_request_id::text,'movements',v_moves);
 INSERT INTO public.wms_rack_transfer_batches_v63(request_id,warehouse_id,actor,payload,result) VALUES(p_request_id,p_warehouse_id,auth.uid(),v_payload,v_result);
 RETURN v_result;
END;$fn$;

CREATE FUNCTION public.wms_inspect_transfer_v63(p_request_id uuid,p_transfer_id uuid,p_lines jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE d public.wms_interwarehouse_transfers%ROWTYPE; old_row public.wms_transfer_inspections_v63%ROWTYPE; r record; v_issue boolean:=false; v_dest jsonb; v_result jsonb; v_outcome text;
BEGIN
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 IF p_request_id IS NULL OR p_transfer_id IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Inspection invalid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Inspection length invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('WMS:INSPECTION:V63:'||p_request_id::text,0));
 SELECT * INTO STRICT d FROM public.wms_interwarehouse_transfers WHERE id=p_transfer_id FOR UPDATE;
 PERFORM public.wms_assert_warehouse_active(d.destination_warehouse_id);
 SELECT * INTO old_row FROM public.wms_transfer_inspections_v63 WHERE request_id=p_request_id;
 IF FOUND THEN
  IF old_row.actor IS DISTINCT FROM auth.uid() OR old_row.transfer_id IS DISTINCT FROM p_transfer_id OR old_row.payload IS DISTINCT FROM p_lines THEN RAISE EXCEPTION 'Request ID sudah dipakai'; END IF;
  RETURN old_row.result;
 END IF;
 IF d.status IS DISTINCT FROM 'IN_TRANSIT' THEN RAISE EXCEPTION 'Transfer tidak dalam perjalanan'; END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) j WHERE jsonb_typeof(j) IS DISTINCT FROM 'object' OR jsonb_typeof(j->'actual_qty') IS DISTINCT FROM 'number' OR (j->>'actual_qty') !~ '^[0-9]+$' OR jsonb_typeof(j->'confirmed') IS DISTINCT FROM 'boolean' OR jsonb_typeof(j->'issue') IS DISTINCT FROM 'string' OR jsonb_typeof(j->'note') IS DISTINCT FROM 'string') THEN RAISE EXCEPTION 'Data fisik invalid'; END IF;
 IF jsonb_array_length(p_lines)<>(SELECT count(*) FROM public.wms_interwarehouse_transfer_lines WHERE transfer_id=p_transfer_id) OR EXISTS(SELECT 1 FROM jsonb_to_recordset(p_lines) AS x(line_id uuid) GROUP BY line_id HAVING count(*)>1) THEN RAISE EXCEPTION 'Pemeriksaan harus lengkap'; END IF;
 FOR r IN SELECT x.*,l.qty AS expected,l.qc FROM jsonb_to_recordset(p_lines) AS x(line_id uuid,actual_qty integer,to_location_id uuid,confirmed boolean,issue text,note text) LEFT JOIN public.wms_interwarehouse_transfer_lines l ON l.id=x.line_id AND l.transfer_id=p_transfer_id LOOP
  IF r.expected IS NULL OR r.actual_qty IS NULL OR r.actual_qty<0 OR r.issue NOT IN ('','Rusak / QC berbeda','SKU salah','Belum tiba','Lainnya') OR length(r.note)>500 THEN RAISE EXCEPTION 'Baris pemeriksaan invalid'; END IF;
  IF r.actual_qty<>r.expected OR r.issue<>'' THEN
   v_issue:=true;
   IF length(btrim(r.note))=0 THEN RAISE EXCEPTION 'Catatan selisih wajib diisi'; END IF;
  END IF;
 END LOOP;
 IF v_issue THEN
  v_outcome:='ISSUE';
  v_result:=jsonb_build_object('request_id',p_request_id,'transfer_no',d.transfer_no,'status','IN_TRANSIT','inspection','ISSUE');
 ELSE
  IF EXISTS(SELECT 1 FROM public.wms_transfer_inspections_v63 WHERE transfer_id=p_transfer_id AND outcome='ISSUE' AND acknowledged_at IS NULL) THEN RAISE EXCEPTION 'Selisih belum ditinjau pengawas'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_lines) AS x(to_location_id uuid,confirmed boolean) WHERE x.to_location_id IS NULL OR x.confirmed IS DISTINCT FROM true) THEN RAISE EXCEPTION 'Rak dan konfirmasi fisik wajib'; END IF;
  SELECT jsonb_agg(jsonb_build_object('line_id',x.line_id,'to_location_id',x.to_location_id) ORDER BY x.line_id) INTO v_dest FROM jsonb_to_recordset(p_lines) AS x(line_id uuid,to_location_id uuid);
  v_result:=public.wms_receive_transfer(p_transfer_id,v_dest)||jsonb_build_object('request_id',p_request_id,'inspection','RECEIVED');
  v_outcome:='RECEIVED';
 END IF;
 INSERT INTO public.wms_transfer_inspections_v63(request_id,transfer_id,actor,payload,outcome,result) VALUES(p_request_id,p_transfer_id,auth.uid(),p_lines,v_outcome,v_result);
 RETURN v_result;
END;$fn$;

CREATE FUNCTION public.wms_ack_transfer_issue_v63(p_request_id uuid,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE i public.wms_transfer_inspections_v63%ROWTYPE; d public.wms_interwarehouse_transfers%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 SELECT * INTO STRICT i FROM public.wms_transfer_inspections_v63 WHERE request_id=p_request_id;
 SELECT * INTO STRICT d FROM public.wms_interwarehouse_transfers WHERE id=i.transfer_id FOR UPDATE;
 PERFORM public.wms_assert_warehouse_active(d.destination_warehouse_id);
 SELECT * INTO STRICT i FROM public.wms_transfer_inspections_v63 WHERE request_id=p_request_id FOR UPDATE;
 IF i.outcome<>'ISSUE' OR nullif(btrim(p_note),'') IS NULL OR length(p_note)>500 THEN RAISE EXCEPTION 'Review invalid'; END IF;
 IF i.acknowledged_at IS NOT NULL THEN
  IF i.acknowledged_by IS DISTINCT FROM auth.uid() OR i.acknowledgement IS DISTINCT FROM btrim(p_note) THEN RAISE EXCEPTION 'Sudah ditinjau'; END IF;
 ELSE
  IF d.status<>'IN_TRANSIT' THEN RAISE EXCEPTION 'Transfer bukan dalam perjalanan'; END IF;
  UPDATE public.wms_transfer_inspections_v63 SET acknowledged_at=now(),acknowledged_by=auth.uid(),acknowledgement=btrim(p_note) WHERE request_id=p_request_id;
 END IF;
 RETURN jsonb_build_object('request_id',p_request_id,'status','RECHECK_REQUIRED');
END;$fn$;

CREATE FUNCTION public.wms_transfer_list_v63() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE docs jsonb;
BEGIN
 docs:=public.wms_transfer_list();
 RETURN coalesce((SELECT jsonb_agg(j||jsonb_build_object('open_issues', (SELECT count(*) FROM public.wms_transfer_inspections_v63 i WHERE i.transfer_id=(j->>'id')::uuid AND i.outcome='ISSUE' AND i.acknowledged_at IS NULL),'inspections',coalesce((SELECT jsonb_agg(jsonb_build_object('request_id',i.request_id,'outcome',i.outcome,'payload',i.payload,'created_at',i.created_at,'acknowledged_at',i.acknowledged_at,'acknowledgement',i.acknowledgement) ORDER BY i.created_at DESC) FROM public.wms_transfer_inspections_v63 i WHERE i.transfer_id=(j->>'id')::uuid),'[]'::jsonb)) ORDER BY ord) FROM jsonb_array_elements(docs) WITH ORDINALITY AS a(j,ord)),'[]'::jsonb);
END;$fn$;

CREATE FUNCTION public.wms_search_transfer_skus_v63(p_warehouse_id uuid,p_search text,p_limit integer DEFAULT 30,p_positive_only boolean DEFAULT true)
RETURNS TABLE(variant_id uuid,sku text,product_code text,product_name text,brand text,color text,size text,total_qty bigint,rack_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE q text:=lower(btrim(coalesce(p_search,'')));
BEGIN
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF q='' OR length(q)>100 THEN RETURN; END IF;
 RETURN QUERY SELECT pv.id,pv.sku::text,p.product_code::text,p.name::text,p.brand::text,pv.color::text,pv.size::text,coalesce(z.qty,0)::bigint,coalesce(z.racks,0)::bigint
 FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id
 LEFT JOIN LATERAL (SELECT sum(i.qty_on_hand)::bigint qty,count(*)::bigint racks FROM public.inventory i JOIN public.locations l ON l.id=i.location_id AND l.is_active JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND a.warehouse_id=p_warehouse_id WHERE i.variant_id=pv.id AND i.qty_on_hand>0) z ON true
 WHERE (NOT coalesce(p_positive_only,true) OR coalesce(z.qty,0)>0) AND (strpos(lower(pv.sku),q)>0 OR strpos(lower(p.product_code),q)>0 OR strpos(lower(p.name),q)>0 OR strpos(lower(coalesce(pv.color,'')),q)>0)
 ORDER BY CASE WHEN lower(pv.sku)=q THEN 0 WHEN strpos(lower(pv.sku),q)=1 THEN 1 WHEN strpos(lower(pv.sku),q)>0 THEN 2 ELSE 3 END,pv.sku,pv.id LIMIT least(greatest(coalesce(p_limit,30),1),50);
END;$fn$;

CREATE FUNCTION public.wms_rack_transfer_destinations_v63(p_warehouse_id uuid,p_variant_id uuid,p_from_location_id uuid)
RETURNS TABLE(location_id uuid,location_code text,location_name text,area_code text,area_name text,current_qty integer,qty_on_hand integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE v_area uuid;
BEGIN
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 SELECT l.area_id INTO STRICT v_area FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE l.id=p_from_location_id AND l.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id;
 IF p_variant_id IS NULL THEN RAISE EXCEPTION 'SKU wajib dipilih'; END IF;
 RETURN QUERY SELECT l.id,l.code,l.name,a.code,a.name,coalesce(i.qty_on_hand,0)::integer,coalesce(i.qty_on_hand,0)::integer FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id LEFT JOIN public.inventory i ON i.location_id=l.id AND i.variant_id=p_variant_id WHERE l.area_id=v_area AND l.id<>p_from_location_id AND l.is_active ORDER BY coalesce(i.qty_on_hand,0) DESC,l.code;
END;$fn$;

CREATE FUNCTION public.wms_dispatch_transfer_v63(p_request_id uuid,p_source_warehouse_id uuid,p_destination_warehouse_id uuid,p_lines jsonb,p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
BEGIN
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM public.wms_assert_warehouse_active(p_source_warehouse_id);
 IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Daftar transfer tidak valid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Daftar transfer tidak valid'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_lines) j WHERE jsonb_typeof(j) IS DISTINCT FROM 'object' OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR (j->>'qty') !~ '^[0-9]+$' OR j->'confirmed' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'Qty atau konfirmasi fisik invalid'; END IF;
 RETURN public.wms_dispatch_transfer(p_request_id,p_source_warehouse_id,p_destination_warehouse_id,p_lines,p_notes);
END;$fn$;

CREATE FUNCTION public.wms_transfer_capability_v63() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 RETURN jsonb_build_object('version','6.3.1','ready',true);
END;$fn$;

REVOKE ALL ON FUNCTION public.wms_post_rack_transfer_v63(uuid,uuid,jsonb,text,text),public.wms_inspect_transfer_v63(uuid,uuid,jsonb),public.wms_ack_transfer_issue_v63(uuid,text),public.wms_transfer_list_v63(),public.wms_search_transfer_skus_v63(uuid,text,integer,boolean),public.wms_rack_transfer_destinations_v63(uuid,uuid,uuid),public.wms_dispatch_transfer_v63(uuid,uuid,uuid,jsonb,text),public.wms_transfer_capability_v63() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_post_rack_transfer_v63(uuid,uuid,jsonb,text,text),public.wms_inspect_transfer_v63(uuid,uuid,jsonb),public.wms_ack_transfer_issue_v63(uuid,text),public.wms_transfer_list_v63(),public.wms_search_transfer_skus_v63(uuid,text,integer,boolean),public.wms_rack_transfer_destinations_v63(uuid,uuid,uuid),public.wms_dispatch_transfer_v63(uuid,uuid,uuid,jsonb,text),public.wms_transfer_capability_v63() TO authenticated;
-- Legacy direct write RPCs must not bypass server-side inspection and batch idempotency.
-- Gate: confirm old UI/callers migrated BEFORE approval to apply this migration.
REVOKE EXECUTE ON FUNCTION public.transfer_stock(uuid,uuid,uuid,integer,text,text),public.wms_receive_transfer(uuid,jsonb),public.wms_dispatch_transfer(uuid,uuid,uuid,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
