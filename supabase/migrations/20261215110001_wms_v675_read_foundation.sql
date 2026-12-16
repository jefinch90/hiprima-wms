-- STAGED READ/ACCOUNT FOUNDATION ONLY — DO NOT APPLY TO LIVE.
-- Separate enum migration must commit first. Existing ACLs are intentionally retained unless noted.
BEGIN;
CREATE FUNCTION public.wms_v675_financial_read() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(public.current_user_role()::text IN ('owner','admin','operational_manager','sales_coordinator'),false)
$$;
REVOKE ALL ON FUNCTION public.wms_v675_financial_read() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wms_v675_financial_read() TO authenticated;
CREATE FUNCTION public.wms_v675_extended_read() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(public.current_user_role()::text IN ('operational_manager','sales_coordinator'),false)
$$;
REVOKE ALL ON FUNCTION public.wms_v675_extended_read() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wms_v675_extended_read() TO authenticated;

CREATE OR REPLACE FUNCTION public.wms_provision_staff_v1(p_actor uuid, p_user uuid, p_full_name text, p_role text, p_warehouses uuid[], p_nonce text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_role public.app_user_role;
BEGIN
  IF p_actor IS NULL OR p_user IS NULL OR p_actor=p_user OR p_role IS NULL
     OR p_role NOT IN ('warehouse_staff','warehouse_manager','viewer','operational_manager','sales_coordinator')
     OR length(trim(coalesce(p_full_name,''))) NOT BETWEEN 2 AND 100
     OR p_warehouses IS NULL OR p_nonce IS NULL OR length(p_nonce)<32 THEN
    RAISE EXCEPTION 'Invalid staff request' USING ERRCODE='22023';
  END IF;
  v_role := p_role::public.app_user_role;
  PERFORM 1 FROM public.profiles WHERE id=p_actor AND is_active
    AND role::text IN ('owner','admin') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Staff provisioning denied' USING ERRCODE='42501'; END IF;
  -- Only the fresh Auth user created by the trusted Edge Function can be provisioned.
  PERFORM 1 FROM auth.users WHERE id=p_user AND raw_app_meta_data->>'wms_provision_nonce'=p_nonce
    AND created_at >= now()-interval '15 minutes';
  IF NOT FOUND THEN RAISE EXCEPTION 'Fresh account marker missing' USING ERRCODE='42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.wms_staff_provision_audit_v1 WHERE user_id=p_user) THEN
    RAISE EXCEPTION 'Account already provisioned';
  END IF;
  IF p_role IN ('viewer','sales_coordinator') THEN
    IF cardinality(p_warehouses)<>0 THEN RAISE EXCEPTION 'Viewer cannot have operational assignment'; END IF;
  ELSE
    IF cardinality(p_warehouses) NOT BETWEEN 1 AND 2 OR EXISTS (
      SELECT 1 FROM unnest(p_warehouses) AS q(id)
      WHERE q.id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
        WHERE c.warehouse_id=q.id AND c.warehouse_key IN ('UTAMA','STORE') AND w.is_active
      )
    ) OR (SELECT count(DISTINCT x) FROM unnest(p_warehouses) x)<>cardinality(p_warehouses) THEN
      RAISE EXCEPTION 'Invalid warehouse assignment';
    END IF;
  END IF;
  IF p_role='operational_manager' AND (cardinality(p_warehouses)<>2 OR (SELECT count(DISTINCT c.warehouse_key) FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id WHERE c.warehouse_id=ANY(p_warehouses) AND c.warehouse_key IN ('UTAMA','STORE') AND w.is_active)<>2) THEN RAISE EXCEPTION 'Operational Manager wajib mencakup dua gudang aktif'; END IF;
  -- Lock both sides of the identity/profile relationship before changing the target.
  PERFORM 1 FROM auth.users WHERE id=p_user FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id=p_user) THEN
    PERFORM 1 FROM public.profiles WHERE id=p_user FOR UPDATE;
  END IF;
  -- Never repurpose an existing privileged profile. Auth trigger may already have created a basic profile.
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id=p_user AND role::text IN ('owner','admin')) THEN
    RAISE EXCEPTION 'Privileged profile protected' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.profiles(id,full_name,role,is_active)
  VALUES(p_user,trim(p_full_name),v_role,false)
  ON CONFLICT(id) DO UPDATE SET full_name=EXCLUDED.full_name,role=EXCLUDED.role,is_active=false
  WHERE public.profiles.role::text NOT IN ('owner','admin');
  IF NOT FOUND THEN RAISE EXCEPTION 'Privileged profile protected' USING ERRCODE='42501'; END IF;
  DELETE FROM public.wms_staff_warehouses WHERE profile_id=p_user;
  INSERT INTO public.wms_staff_warehouses(profile_id,warehouse_id,assigned_by)
  SELECT p_user,x,p_actor FROM unnest(p_warehouses) x;
  INSERT INTO public.wms_staff_provision_audit_v1(user_id,actor_id,assigned_role,warehouse_ids)
  VALUES(p_user,p_actor,v_role,p_warehouses);
  UPDATE public.profiles SET is_active=true WHERE id=p_user;
  RETURN jsonb_build_object('created',true,'user_id',p_user);
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_wms_user(p_user_id uuid, p_full_name text, p_role text, p_is_active boolean)
 RETURNS TABLE(user_id uuid, full_name text, role text, is_active boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
declare
  v_current_role text;
  v_target_role text;

  v_role_schema text;
  v_role_type text;

  v_name text;
  v_result_role text;
  v_result_active boolean;
  v_wh uuid[];
begin

  if auth.uid() is null then
    raise exception 'User belum login';
  end if;


  -- Role user yang sedang login
  select p.role::text
  into v_current_role
  from public.profiles p
  where p.id = auth.uid()
    and p.is_active = true;


  if v_current_role is null then
    raise exception 'Profile user tidak ditemukan / tidak aktif';
  end if;


  if v_current_role not in ('owner', 'admin') then
    raise exception 'Anda tidak memiliki akses mengelola user';
  end if;


  -- Validasi target user
  select p.role::text
  into v_target_role
  from public.profiles p
  where p.id = p_user_id FOR UPDATE;


  if v_target_role is null then
    raise exception 'User tidak ditemukan';
  end if;


  -- Validasi role baru
  if p_role not in (
    'owner',
    'admin',
    'warehouse_manager',
    'warehouse_staff',
    'viewer',
    'operational_manager',
    'sales_coordinator'
  ) then
    raise exception 'Role tidak valid';
  end if;


  -- ADMIN tidak boleh mengubah OWNER
  if
    v_current_role = 'admin'
    and v_target_role = 'owner'
  then
    raise exception 'Admin tidak dapat mengubah account Owner';
  end if;


  -- ADMIN tidak boleh membuat OWNER
  if
    v_current_role = 'admin'
    and p_role = 'owner'
  then
    raise exception 'Hanya Owner yang dapat menetapkan role Owner';
  end if;


  -- OWNER tidak boleh menonaktifkan dirinya sendiri
  if
    p_user_id = auth.uid()
    and p_is_active = false
  then
    raise exception 'Anda tidak dapat menonaktifkan account sendiri';
  end if;


  -- Ambil nama enum type role secara otomatis
  select
    tn.nspname,
    t.typname
  into
    v_role_schema,
    v_role_type
  from pg_attribute a
  join pg_class c
    on c.oid = a.attrelid
  join pg_namespace cn
    on cn.oid = c.relnamespace
  join pg_type t
    on t.oid = a.atttypid
  join pg_namespace tn
    on tn.oid = t.typnamespace
  where
    cn.nspname = 'public'
    and c.relname = 'profiles'
    and a.attname = 'role'
    and a.attnum > 0
    and not a.attisdropped
  limit 1;


  if
    v_role_schema is null
    or v_role_type is null
  then
    raise exception 'Role enum tidak ditemukan';
  end if;


  v_name = nullif(
    trim(coalesce(p_full_name, '')),
    ''
  );


  -- Do not silently retain all-warehouse access when converting a new global role to a legacy warehouse role.
  IF v_target_role IN ('operational_manager','sales_coordinator') AND p_role IN ('warehouse_manager','warehouse_staff') THEN
    RAISE EXCEPTION 'Perubahan ke role gudang memerlukan alur penempatan eksplisit';
  END IF;
  IF p_role='operational_manager' THEN
    SELECT array_agg(c.warehouse_id ORDER BY c.warehouse_key) INTO v_wh
    FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
    WHERE c.warehouse_key IN ('UTAMA','STORE') AND w.is_active;
    IF coalesce(cardinality(v_wh),0)<>2 OR (SELECT count(DISTINCT c.warehouse_key) FROM public.wms_warehouse_config c WHERE c.warehouse_id=ANY(v_wh))<>2 THEN RAISE EXCEPTION 'Dua gudang aktif wajib tersedia'; END IF;
    DELETE FROM public.wms_staff_warehouses WHERE profile_id=p_user_id;
    INSERT INTO public.wms_staff_warehouses(profile_id,warehouse_id,assigned_by) SELECT p_user_id,x,auth.uid() FROM unnest(v_wh) x;
  ELSIF p_role='sales_coordinator' OR v_target_role IN ('operational_manager','sales_coordinator') THEN
    DELETE FROM public.wms_staff_warehouses WHERE profile_id=p_user_id;
  END IF;
  -- Dynamic cast mengikuti enum role existing
  execute format(
    '
      update public.profiles
      set
        full_name = $1,
        role = $2::%I.%I,
        is_active = $3,
        updated_at = now()
      where id = $4
      returning
        full_name,
        role::text,
        is_active
    ',
    v_role_schema,
    v_role_type
  )
  into
    v_name,
    v_result_role,
    v_result_active
  using
    v_name,
    p_role,
    p_is_active,
    p_user_id;


  return query
  select
    p_user_id,
    v_name,
    v_result_role,
    v_result_active;

end;
$function$;

CREATE OR REPLACE FUNCTION public.wms_list_warehouses()
 RETURNS TABLE(warehouse_key text, warehouse_id uuid, warehouse_code text, warehouse_name text, is_active boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    PERFORM public.assert_wms_role(
        ARRAY[
            'owner','admin','warehouse_manager',
            'warehouse_staff','viewer','operational_manager','sales_coordinator'
        ]::public.app_user_role[]
    );

    RETURN QUERY
    SELECT
        c.warehouse_key,w.id,w.code,w.name,w.is_active
    FROM public.wms_warehouse_config c
    JOIN public.warehouses w ON w.id=c.warehouse_id
    WHERE public.wms_can_operate(w.id) OR (public.wms_v675_extended_read() AND c.warehouse_key IN ('UTAMA','STORE'))
       OR EXISTS (
           SELECT 1
           FROM public.profiles p
           WHERE p.id=auth.uid()
             AND p.role::text='viewer'
             AND p.is_active
       )
    ORDER BY CASE c.warehouse_key
        WHEN 'UTAMA' THEN 1 ELSE 2 END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.wms_operational_dashboard_v672(p_warehouse_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE v_role text; v_scope uuid[]; v_phase text; v_live timestamptz; v_day date := (statement_timestamp() AT TIME ZONE 'Asia/Jakarta')::date; v_result jsonb;
BEGIN
 SELECT role::text INTO v_role FROM public.profiles WHERE id=auth.uid() AND is_active;
 IF v_role IS NULL OR v_role NOT IN ('owner','admin','warehouse_manager','warehouse_staff','viewer','operational_manager','sales_coordinator') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses dashboard ditolak'; END IF;
 SELECT coalesce(array_agg(c.warehouse_id ORDER BY c.warehouse_id),ARRAY[]::uuid[]) INTO v_scope FROM public.wms_warehouse_config c WHERE v_role='viewer' OR public.wms_can_operate(c.warehouse_id) OR (public.wms_v675_extended_read() AND c.warehouse_key IN ('UTAMA','STORE'));
 IF p_warehouse_id IS NOT NULL AND NOT p_warehouse_id=ANY(v_scope) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses gudang ditolak'; END IF;
 SELECT phase,go_live_at INTO v_phase,v_live FROM public.wms_runtime_state WHERE id=1;
 IF v_phase IS NULL THEN RAISE EXCEPTION 'Status WMS tidak tersedia'; END IF;
 WITH scope AS (SELECT w.id,w.name,w.is_active FROM public.warehouses w WHERE w.id=ANY(v_scope)),
 selected AS (SELECT * FROM scope WHERE p_warehouse_id IS NULL OR id=p_warehouse_id),
 loc AS (SELECT l.id,a.warehouse_id,a.area_type::text qc FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id JOIN selected w ON w.id=a.warehouse_id),
 bal AS (SELECT i.variant_id,i.qty_on_hand qty,l.qc,l.warehouse_id FROM public.inventory i JOIN loc l ON l.id=i.location_id),
 summary AS (SELECT coalesce(sum(qty),0) total,coalesce(sum(qty) FILTER(WHERE qc='normal'),0) normal,coalesce(sum(qty) FILTER(WHERE qc='defect'),0) defect,coalesce(sum(qty) FILTER(WHERE qc='reject'),0) reject,count(DISTINCT variant_id) FILTER(WHERE qty>0) sku_count FROM bal),
 activity AS (SELECT coalesce(sum(m.quantity) FILTER(WHERE m.movement_type='inbound' AND t.id IS NOT NULL),0) inbound,coalesce(sum(m.quantity) FILTER(WHERE m.movement_type='outbound' AND f.id IS NOT NULL),0) outbound FROM public.stock_movements m LEFT JOIN loc f ON f.id=m.from_location_id LEFT JOIN loc t ON t.id=m.to_location_id WHERE (f.id IS NOT NULL OR t.id IS NOT NULL) AND v_live IS NOT NULL AND m.created_at>=v_live AND m.created_at>=(v_day::timestamp AT TIME ZONE 'Asia/Jakarta') AND m.created_at<((v_day+1)::timestamp AT TIME ZONE 'Asia/Jakarta')),
 transit AS (SELECT coalesce(sum(l.qty),0) qty FROM public.wms_interwarehouse_transfer_lines l JOIN public.wms_interwarehouse_transfers t ON t.id=l.transfer_id WHERE t.status='IN_TRANSIT' AND (t.source_warehouse_id IN (SELECT id FROM selected) OR t.destination_warehouse_id IN (SELECT id FROM selected))),
 op AS (SELECT count(*) open_count FROM public.stock_opname_sessions s WHERE s.warehouse_id IN (SELECT id FROM selected) AND lower(s.status) NOT IN ('finalized','cancelled'))
 SELECT jsonb_build_object('version','V6.7.2','role',v_role,'phase',v_phase,'as_of',statement_timestamp(),'day',v_day,'selected',p_warehouse_id,'warehouses',(SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.name),'[]'::jsonb) FROM scope w),'stock',(SELECT to_jsonb(s) FROM summary s),'activity',(SELECT to_jsonb(a) FROM activity a),'in_transit',(SELECT qty FROM transit),'open_opnames',(SELECT open_count FROM op)) INTO v_result;
 RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.wms_warehouse_intelligence_v67(p_warehouse_id uuid DEFAULT NULL::uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_role text; v_scope uuid[]; v_today date := (statement_timestamp() AT TIME ZONE 'Asia/Jakarta')::date;
  v_from date := coalesce(p_from, v_today-29); v_to date := coalesce(p_to,v_today);
  v_phase text; v_live timestamptz; v_fin boolean; v_result jsonb;
BEGIN
  SELECT p.role::text INTO v_role FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active;
  IF v_role IS NULL OR v_role NOT IN ('owner','admin','warehouse_manager','operational_manager','sales_coordinator') THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Akses Warehouse Intelligence ditolak'; END IF;
  v_fin := public.wms_v675_financial_read();
  SELECT coalesce(array_agg(c.warehouse_id ORDER BY c.warehouse_id),ARRAY[]::uuid[]) INTO v_scope FROM public.wms_warehouse_config c WHERE public.wms_can_operate(c.warehouse_id) OR (public.wms_v675_extended_read() AND c.warehouse_key IN ('UTAMA','STORE'));
  IF cardinality(v_scope)=0 OR (p_warehouse_id IS NOT NULL AND NOT p_warehouse_id=ANY(v_scope)) THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Akses gudang ditolak'; END IF;
  IF p_warehouse_id IS NOT NULL THEN v_scope:=ARRAY[p_warehouse_id]; END IF;
  IF v_from>v_to OR v_to>v_today OR v_to-v_from>365 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Periode harus valid, maksimal 366 hari dan tidak melampaui hari ini WIB'; END IF;
  SELECT phase,go_live_at INTO v_phase,v_live FROM public.wms_runtime_state WHERE id=1;
  IF v_phase IS NULL THEN RAISE EXCEPTION 'Status operasional tidak tersedia'; END IF;
  WITH
  loc AS MATERIALIZED (SELECT l.id, l.code, a.area_type::text qc,a.warehouse_id,(l.is_active AND a.is_active AND w.is_active) active,w.name warehouse FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id JOIN public.warehouses w ON w.id=a.warehouse_id WHERE a.warehouse_id=ANY(v_scope)),
  dim AS MATERIALIZED (SELECT pv.id variant_id,pv.sku,p.id product_id,p.product_code,p.name product,p.brand,coalesce(c.name,'Belum dikategorikan') category,pv.is_non_sale non_sale,coalesce(fc.segment,CASE WHEN lower(trim(c.name)) IN ('rok','outer','celana','top','vest','hijab','blazer','dress','skirt','pants','culottes','tunic','tunik','inner','sweater','shirt','tops','jacket','cardigan') THEN 'fashion' ELSE 'unknown' END) segment,pv.is_active AND p.is_active active,pv.hpp,pv.min_stock,pv.max_stock,pv.first_stock_in_date,pv.last_stock_in_date FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id LEFT JOIN public.categories c ON c.id=p.category_id LEFT JOIN public.iseller_product_family_categories fc ON fc.product_code=upper(trim(p.product_code))),
  stock AS MATERIALIZED (SELECT i.id,i.variant_id,i.location_id,l.code rack,l.qc,l.warehouse_id,l.warehouse,l.active rack_active,i.qty_on_hand qty,d.sku,d.product_id,d.product_code,d.product,d.brand,d.category,d.non_sale,d.segment,d.active,d.first_stock_in_date,d.last_stock_in_date,CASE WHEN v_fin AND d.hpp>0 THEN d.hpp END hpp,CASE WHEN v_fin THEN d.hpp IS NULL OR d.hpp<=0 END missing_hpp,i.updated_at FROM public.inventory i JOIN loc l ON l.id=i.location_id JOIN dim d ON d.variant_id=i.variant_id),
  legs AS MATERIALIZED (SELECT m.variant_id,m.from_location_id location_id,-m.quantity::bigint delta FROM public.stock_movements m JOIN loc l ON l.id=m.from_location_id UNION ALL SELECT m.variant_id,m.to_location_id,m.quantity::bigint FROM public.stock_movements m JOIN loc l ON l.id=m.to_location_id),
  ledger AS (SELECT variant_id,location_id,sum(delta) ledger_qty FROM legs GROUP BY variant_id,location_id),
  recon AS (SELECT coalesce(s.variant_id,g.variant_id) variant_id,coalesce(s.location_id,g.location_id) location_id,l.code rack,l.warehouse,l.warehouse_id,l.qc,d.sku,d.product,d.brand,d.category,d.non_sale,d.segment,coalesce(s.qty,0) qty,coalesce(g.ledger_qty,0) ledger_qty,coalesce(s.qty,0)-coalesce(g.ledger_qty,0) difference FROM stock s FULL JOIN ledger g USING(variant_id,location_id) JOIN loc l ON l.id=coalesce(s.location_id,g.location_id) JOIN dim d ON d.variant_id=coalesce(s.variant_id,g.variant_id)),
  moves AS MATERIALIZED (SELECT m.id,m.movement_no::text movement_no,m.variant_id,d.sku,d.product,d.brand,d.category,d.non_sale,d.segment,m.movement_type::text AS "type",m.quantity qty,m.created_at,(m.created_at AT TIME ZONE 'Asia/Jakarta')::date AS "day",coalesce(m.transaction_type,'unclassified') transaction_type,m.sales_channel,m.reference_no,m.reason,f.warehouse_id from_wh,f.warehouse from_warehouse,f.code from_rack,f.qc from_qc,t.warehouse_id to_wh,t.warehouse to_warehouse,t.code to_rack,t.qc to_qc,CASE WHEN x.dispatch_movement_no=m.movement_no THEN 'dispatch' WHEN y.receive_movement_no=m.movement_no THEN 'receive' WHEN m.movement_type='transfer' AND m.from_location_id IS NOT NULL AND m.to_location_id IS NOT NULL THEN 'rack' WHEN m.movement_type='transfer' THEN 'unclassified' ELSE NULL END transfer_kind,coalesce(x.transfer_id,y.transfer_id) transfer_id,CASE WHEN v_live IS NULL THEN false ELSE m.created_at>=v_live END operational FROM public.stock_movements m JOIN dim d ON d.variant_id=m.variant_id LEFT JOIN loc f ON f.id=m.from_location_id LEFT JOIN loc t ON t.id=m.to_location_id LEFT JOIN LATERAL (SELECT z.dispatch_movement_no,z.transfer_id FROM public.wms_interwarehouse_transfer_lines z WHERE z.dispatch_movement_no=m.movement_no LIMIT 1) x ON m.movement_type='transfer' LEFT JOIN LATERAL (SELECT z.receive_movement_no,z.transfer_id FROM public.wms_interwarehouse_transfer_lines z WHERE z.receive_movement_no=m.movement_no LIMIT 1) y ON m.movement_type='transfer' WHERE (f.id IS NOT NULL OR t.id IS NOT NULL) AND m.created_at >= ((v_from-(v_to-v_from+1))::timestamp AT TIME ZONE 'Asia/Jakarta') AND m.created_at < ((v_to+1)::timestamp AT TIME ZONE 'Asia/Jakarta') ORDER BY m.movement_no DESC LIMIT 50001),
  transit AS MATERIALIZED (SELECT z.id,z.variant_id,d.sku,d.product,d.brand,d.category,d.non_sale,d.segment,z.qty,lower(z.qc) qc,t.transfer_no,t.dispatched_at,CASE WHEN t.source_warehouse_id=ANY(v_scope) THEN t.source_warehouse_id END from_wh,CASE WHEN t.destination_warehouse_id=ANY(v_scope) THEN t.destination_warehouse_id END to_wh FROM public.wms_interwarehouse_transfer_lines z JOIN public.wms_interwarehouse_transfers t ON t.id=z.transfer_id JOIN dim d ON d.variant_id=z.variant_id WHERE t.status='IN_TRANSIT' AND (t.source_warehouse_id=ANY(v_scope) OR t.destination_warehouse_id=ANY(v_scope))),
  vd AS MATERIALIZED (SELECT z.id::text id,h.request_id,h.receipt_no,h.received_date AS "day",h.warehouse_id,w.name warehouse,h.vendor_id,v.vendor_name,d.sku,d.product,d.brand,d.category,d.non_sale,d.segment,z.total_qty qty,z.qc_items FROM public.wms_inbound_document_lines z JOIN public.wms_inbound_documents h ON h.request_id=z.document_request_id JOIN public.wms_vendor_master v ON v.id=h.vendor_id JOIN public.warehouses w ON w.id=h.warehouse_id JOIN dim d ON d.variant_id=z.variant_id WHERE h.warehouse_id=ANY(v_scope) AND h.received_date BETWEEN v_from AND v_to),
  vq AS (SELECT vd.*,q.normal,q.defect,q.reject,coalesce(q.valid AND q.total=vd.qty,false) qc_valid FROM vd CROSS JOIN LATERAL (SELECT coalesce(sum(n) FILTER(WHERE qc='normal'),0) normal,coalesce(sum(n) FILTER(WHERE qc='defect'),0) defect,coalesce(sum(n) FILTER(WHERE qc='reject'),0) reject,sum(n) total,bool_and(coalesce(qc IN ('normal','defect','reject') AND n>0,false)) valid FROM (SELECT lower(j->>'qc') qc,CASE WHEN (j->>'qty') ~ '^[0-9]{1,10}$' THEN (j->>'qty')::bigint END n FROM jsonb_array_elements(CASE WHEN jsonb_typeof(vd.qc_items)='array' THEN vd.qc_items ELSE '[]'::jsonb END) j) v) q),
  op AS MATERIALIZED (SELECT s.id,s.session_code,s.opname_type,s.status,s.warehouse_id,w.name warehouse,s.created_at,s.finalized_at,s.qty_adjustment_in,s.qty_adjustment_out,coalesce(q.total,0) lines,coalesce(q.counted,0) counted,coalesce(q.variance,0) variance,coalesce(q.system_qty,0) system_qty,coalesce(q.abs_diff,0) abs_diff FROM public.stock_opname_sessions s JOIN public.warehouses w ON w.id=s.warehouse_id CROSS JOIN LATERAL (SELECT count(*) total,count(*) FILTER(WHERE counted_qty IS NOT NULL) counted,count(*) FILTER(WHERE coalesce(recount_qty,counted_qty)<>system_qty) variance,sum(system_qty) system_qty,sum(abs(coalesce(recount_qty,counted_qty)::bigint-system_qty)) abs_diff FROM public.stock_opname_lines z WHERE z.session_id=s.id) q WHERE s.warehouse_id=ANY(v_scope) AND (s.created_at AT TIME ZONE 'Asia/Jakarta')::date BETWEEN v_from AND v_to),
  racks AS (SELECT l.id,l.code rack,l.qc,l.warehouse_id,l.warehouse,l.active,coalesce(sum(s.qty),0) qty,count(s.id) FILTER(WHERE s.qty>0) sku_count FROM loc l LEFT JOIN stock s ON s.location_id=l.id GROUP BY l.id,l.code,l.qc,l.warehouse_id,l.warehouse,l.active),
  data AS (SELECT jsonb_build_object('version','V6.7','role',v_role,'financial',v_fin,'phase',v_phase,'go_live_at',v_live,'as_of',statement_timestamp(),'from',v_from,'to',v_to,'warehouses',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',w.id,'name',w.name,'code',w.code,'active',w.is_active) ORDER BY w.name),'[]') FROM public.warehouses w WHERE w.id=ANY(v_scope)),
  'sku_master',(SELECT coalesce(jsonb_agg(jsonb_build_object('variant_id',d.variant_id,'sku',d.sku,'product_id',d.product_id,'product_code',d.product_code,'product',d.product,'brand',d.brand,'category',d.category,'non_sale',d.non_sale,'segment',d.segment,'active',d.active) ORDER BY d.variant_id),'[]'::jsonb) FROM dim d),
  'stock', (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]') FROM stock s),
  'racks',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.warehouse,r.rack),'[]') FROM racks r),
  'movements',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.created_at DESC,m.id),'[]') FROM moves m WHERE m."day">=v_from),
  'previous_movements',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.created_at DESC,m.id),'[]') FROM moves m WHERE m."day"<v_from),
  'transit',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]') FROM transit t),
  'vendor',(SELECT coalesce(jsonb_agg(to_jsonb(q)-'qc_items'-'normal'-'defect'-'reject'||jsonb_build_object('normal',CASE WHEN q.qc_valid THEN q.normal END,'defect',CASE WHEN q.qc_valid THEN q.defect END,'reject',CASE WHEN q.qc_valid THEN q.reject END) ORDER BY q."day" DESC,q.id),'[]') FROM vq q),
  'opname',(SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.created_at DESC),'[]') FROM op o),
  'recon',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.warehouse,r.rack,r.sku),'[]') FROM recon r WHERE r.difference<>0),
  'quality',jsonb_build_object('sku_master_rows',(SELECT count(*) FROM dim),'stock_rows',(SELECT count(*) FROM stock),'movement_rows',(SELECT count(*) FROM moves WHERE "day">=v_from),'previous_movement_rows',(SELECT count(*) FROM moves WHERE "day"<v_from),'recon_rows',(SELECT count(*) FROM recon),'recon_mismatch_rows',(SELECT count(*) FROM recon WHERE difference<>0),'unconfigured_stock_rows',CASE WHEN v_fin THEN (SELECT count(*) FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id WHERE NOT EXISTS(SELECT 1 FROM public.wms_warehouse_config c WHERE c.warehouse_id=a.warehouse_id)) END,'unscoped_inbound_docs',CASE WHEN v_fin THEN (SELECT count(*) FROM public.wms_inbound_documents WHERE warehouse_id IS NULL AND received_date BETWEEN v_from AND v_to) END,'unscoped_opnames',CASE WHEN v_fin THEN (SELECT count(*) FROM public.stock_opname_sessions WHERE warehouse_id IS NULL AND (created_at AT TIME ZONE 'Asia/Jakarta')::date BETWEEN v_from AND v_to) END)) j)
  SELECT j INTO v_result FROM data;
  IF (SELECT count(DISTINCT x->>'variant_id') FROM jsonb_array_elements(v_result->'sku_master') x) <> jsonb_array_length(v_result->'sku_master') THEN RAISE EXCEPTION 'Master SKU memiliki identitas duplikat'; END IF;
  IF jsonb_array_length(v_result->'sku_master')>50000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Master SKU melebihi 50.000 baris; laporan lengkap tidak tersedia. Tidak ada hasil terpotong.'; END IF;
  IF jsonb_array_length(v_result->'movements')+jsonb_array_length(v_result->'previous_movements')>50000 OR jsonb_array_length(v_result->'stock')>50000 OR jsonb_array_length(v_result->'vendor')>50000 OR jsonb_array_length(v_result->'transit')>50000 OR jsonb_array_length(v_result->'recon')>50000 OR jsonb_array_length(v_result->'opname')>50000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Dataset melampaui batas 50.000 baris; kecilkan periode atau pilih gudang. Tidak ada hasil terpotong.'; END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.wms_mp674_stock(p_product_id uuid)
 RETURNS TABLE(variant_id uuid, sku text, color text, size text, barcode text, normal_qty bigint, defect_qty bigint, reject_qty bigint, total_qty bigint, normal_locations text, defect_locations text, reject_locations text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$ BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff','viewer','operational_manager','sales_coordinator']::public.app_user_role[]);
 RETURN QUERY SELECT v.variant_id,v.sku,v.color,v.size,v.barcode,v.normal_qty,v.defect_qty,v.reject_qty,v.total_qty,v.normal_locations,v.defect_locations,v.reject_locations FROM public.get_product_variants(p_product_id) v;
END; $function$;

CREATE OR REPLACE FUNCTION public.get_product_variants(p_product_id uuid)
 RETURNS TABLE(variant_id uuid, sku text, color text, size text, barcode text, hpp numeric, selling_price numeric, normal_qty bigint, defect_qty bigint, reject_qty bigint, total_qty bigint, normal_locations text, defect_locations text, reject_locations text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH location_sums AS (
    SELECT
      i.variant_id,
      sa.code AS area_code,
      l.code AS location_code,
      SUM(i.qty_on_hand)::bigint AS qty
    FROM public.inventory i
    JOIN public.locations l
      ON l.id = i.location_id
    JOIN public.stock_areas sa
      ON sa.id = l.area_id
    GROUP BY
      i.variant_id,
      sa.code,
      l.code
  )

  SELECT
    pv.id AS variant_id,
    pv.sku,
    pv.color,
    pv.size,
    pv.barcode,

    CASE WHEN public.wms_v675_financial_read() THEN pv.hpp ELSE NULL::numeric END,
    CASE WHEN public.wms_v675_financial_read() THEN pv.selling_price ELSE NULL::numeric END,

    COALESCE(
      SUM(ls.qty) FILTER (WHERE ls.area_code = 'NORMAL'),
      0
    )::bigint AS normal_qty,

    COALESCE(
      SUM(ls.qty) FILTER (WHERE ls.area_code = 'DEFECT'),
      0
    )::bigint AS defect_qty,

    COALESCE(
      SUM(ls.qty) FILTER (WHERE ls.area_code = 'REJECT'),
      0
    )::bigint AS reject_qty,

    COALESCE(SUM(ls.qty), 0)::bigint AS total_qty,

    STRING_AGG(
      ls.location_code || ' — ' || ls.qty::text || ' pcs',
      ', ' ORDER BY ls.location_code
    ) FILTER (
      WHERE ls.area_code = 'NORMAL'
        AND ls.qty <> 0
    ) AS normal_locations,

    STRING_AGG(
      ls.location_code || ' — ' || ls.qty::text || ' pcs',
      ', ' ORDER BY ls.location_code
    ) FILTER (
      WHERE ls.area_code = 'DEFECT'
        AND ls.qty <> 0
    ) AS defect_locations,

    STRING_AGG(
      ls.location_code || ' — ' || ls.qty::text || ' pcs',
      ', ' ORDER BY ls.location_code
    ) FILTER (
      WHERE ls.area_code = 'REJECT'
        AND ls.qty <> 0
    ) AS reject_locations

  FROM public.product_variants pv

  LEFT JOIN location_sums ls
    ON ls.variant_id = pv.id

  WHERE pv.product_id = p_product_id

  GROUP BY
    pv.id,
    pv.sku,
    pv.color,
    pv.size,
    pv.barcode,
    pv.hpp,
    pv.selling_price

  ORDER BY pv.sku;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_product_variants(uuid) FROM PUBLIC, anon;

CREATE OR REPLACE FUNCTION public.get_product_profitability(p_product_id uuid)
 RETURNS TABLE(variant_id uuid, sku text, color text, size text, barcode text, hpp numeric, selling_price numeric, gross_profit numeric, margin_pct numeric, normal_qty bigint, defect_qty bigint, reject_qty bigint, total_qty bigint, normal_inventory_value_hpp numeric, defect_inventory_value_hpp numeric, reject_inventory_value_hpp numeric, total_inventory_value_hpp numeric, potential_sales_value numeric, potential_gross_profit numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
 IF NOT public.wms_v675_financial_read() THEN RAISE EXCEPTION 'Akses finansial ditolak' USING ERRCODE='42501'; END IF;
 RETURN QUERY

  with stock as (

    select
      i.variant_id,

      coalesce(
        sum(
          case
            when sa.area_type = 'normal'
            then i.qty_on_hand
            else 0
          end
        ),
        0
      )::bigint as normal_qty,

      coalesce(
        sum(
          case
            when sa.area_type = 'defect'
            then i.qty_on_hand
            else 0
          end
        ),
        0
      )::bigint as defect_qty,

      coalesce(
        sum(
          case
            when sa.area_type = 'reject'
            then i.qty_on_hand
            else 0
          end
        ),
        0
      )::bigint as reject_qty,

      coalesce(
        sum(i.qty_on_hand),
        0
      )::bigint as total_qty

    from public.inventory i

    join public.locations l
      on l.id = i.location_id

    join public.stock_areas sa
      on sa.id = l.area_id

    group by
      i.variant_id
  )


  select

    pv.id as variant_id,
    pv.sku,
    pv.color,
    pv.size,
    pv.barcode,


    -- ========================================================
    -- PRICE
    -- ========================================================

    coalesce(
      pv.hpp,
      0
    )::numeric as hpp,

    coalesce(
      pv.selling_price,
      0
    )::numeric as selling_price,


    -- ========================================================
    -- GROSS PROFIT / UNIT
    -- ========================================================

    (
      coalesce(pv.selling_price, 0)
      -
      coalesce(pv.hpp, 0)
    )::numeric as gross_profit,


    -- ========================================================
    -- MARGIN %
    -- ========================================================

    case

      when coalesce(pv.selling_price, 0) > 0

      then round(
        (
          (
            coalesce(pv.selling_price, 0)
            -
            coalesce(pv.hpp, 0)
          )
          /
          pv.selling_price
        ) * 100,
        2
      )::numeric

      else null

    end as margin_pct,


    -- ========================================================
    -- QUANTITY
    -- ========================================================

    coalesce(
      s.normal_qty,
      0
    )::bigint as normal_qty,

    coalesce(
      s.defect_qty,
      0
    )::bigint as defect_qty,

    coalesce(
      s.reject_qty,
      0
    )::bigint as reject_qty,

    coalesce(
      s.total_qty,
      0
    )::bigint as total_qty,


    -- ========================================================
    -- INVENTORY VALUE - HPP
    --
    -- SEMUA STATUS DIHITUNG
    -- ========================================================

    (
      coalesce(s.normal_qty, 0)
      *
      coalesce(pv.hpp, 0)
    )::numeric as normal_inventory_value_hpp,


    (
      coalesce(s.defect_qty, 0)
      *
      coalesce(pv.hpp, 0)
    )::numeric as defect_inventory_value_hpp,


    (
      coalesce(s.reject_qty, 0)
      *
      coalesce(pv.hpp, 0)
    )::numeric as reject_inventory_value_hpp,


    (
      coalesce(s.total_qty, 0)
      *
      coalesce(pv.hpp, 0)
    )::numeric as total_inventory_value_hpp,


    -- ========================================================
    -- POTENTIAL SALES
    --
    -- HANYA NORMAL
    -- ========================================================

    (
      coalesce(s.normal_qty, 0)
      *
      coalesce(pv.selling_price, 0)
    )::numeric as potential_sales_value,


    -- ========================================================
    -- POTENTIAL GROSS PROFIT
    --
    -- HANYA NORMAL
    -- ========================================================

    (
      coalesce(s.normal_qty, 0)
      *
      (
        coalesce(pv.selling_price, 0)
        -
        coalesce(pv.hpp, 0)
      )
    )::numeric as potential_gross_profit


  from public.product_variants pv

  left join stock s
    on s.variant_id = pv.id

  where
    pv.product_id = p_product_id

  order by
    pv.sku;


END;
$function$;

CREATE OR REPLACE FUNCTION public.get_inventory_valuation_summary()
 RETURNS TABLE(normal_qty bigint, defect_qty bigint, reject_qty bigint, total_qty bigint, normal_inventory_value_hpp numeric, defect_inventory_value_hpp numeric, reject_inventory_value_hpp numeric, total_inventory_value_hpp numeric, potential_sales_value numeric, potential_gross_profit numeric, margin_pct numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
 IF NOT public.wms_v675_financial_read() THEN RAISE EXCEPTION 'Akses finansial ditolak' USING ERRCODE='42501'; END IF;
 RETURN QUERY

  with stock as (

    select

      i.variant_id,

      coalesce(
        sum(
          case
            when sa.area_type = 'normal'
            then i.qty_on_hand
            else 0
          end
        ),
        0
      )::bigint as normal_qty,

      coalesce(
        sum(
          case
            when sa.area_type = 'defect'
            then i.qty_on_hand
            else 0
          end
        ),
        0
      )::bigint as defect_qty,

      coalesce(
        sum(
          case
            when sa.area_type = 'reject'
            then i.qty_on_hand
            else 0
          end
        ),
        0
      )::bigint as reject_qty,

      coalesce(
        sum(i.qty_on_hand),
        0
      )::bigint as total_qty

    from public.inventory i

    join public.locations l
      on l.id = i.location_id

    join public.stock_areas sa
      on sa.id = l.area_id

    group by
      i.variant_id
  ),


  totals as (

    select

      -- ======================================================
      -- QUANTITY
      -- ======================================================

      coalesce(
        sum(s.normal_qty),
        0
      )::bigint as normal_qty,

      coalesce(
        sum(s.defect_qty),
        0
      )::bigint as defect_qty,

      coalesce(
        sum(s.reject_qty),
        0
      )::bigint as reject_qty,

      coalesce(
        sum(s.total_qty),
        0
      )::bigint as total_qty,


      -- ======================================================
      -- INVENTORY VALUE - HPP
      -- SEMUA STATUS
      -- ======================================================

      coalesce(
        sum(
          s.normal_qty * coalesce(pv.hpp, 0)
        ),
        0
      )::numeric as normal_inventory_value_hpp,


      coalesce(
        sum(
          s.defect_qty * coalesce(pv.hpp, 0)
        ),
        0
      )::numeric as defect_inventory_value_hpp,


      coalesce(
        sum(
          s.reject_qty * coalesce(pv.hpp, 0)
        ),
        0
      )::numeric as reject_inventory_value_hpp,


      coalesce(
        sum(
          s.total_qty * coalesce(pv.hpp, 0)
        ),
        0
      )::numeric as total_inventory_value_hpp,


      -- ======================================================
      -- POTENTIAL SALES
      -- NORMAL ONLY
      -- ======================================================

      coalesce(
        sum(
          s.normal_qty
          *
          coalesce(pv.selling_price, 0)
        ),
        0
      )::numeric as potential_sales_value,


      -- ======================================================
      -- POTENTIAL GROSS PROFIT
      -- NORMAL ONLY
      -- ======================================================

      coalesce(
        sum(
          s.normal_qty
          *
          (
            coalesce(pv.selling_price, 0)
            -
            coalesce(pv.hpp, 0)
          )
        ),
        0
      )::numeric as potential_gross_profit


    from stock s

    join public.product_variants pv
      on pv.id = s.variant_id
  )


  select

    normal_qty,
    defect_qty,
    reject_qty,
    total_qty,

    normal_inventory_value_hpp,
    defect_inventory_value_hpp,
    reject_inventory_value_hpp,
    total_inventory_value_hpp,

    potential_sales_value,
    potential_gross_profit,


    -- ========================================================
    -- AGGREGATE MARGIN
    -- ========================================================

    case

      when potential_sales_value > 0

      then round(
        (
          potential_gross_profit
          /
          potential_sales_value
        ) * 100,
        2
      )::numeric

      else null

    end as margin_pct

  from totals;


END;
$function$;

CREATE OR REPLACE FUNCTION public.wms_valuation_by_warehouse(p_warehouse_id uuid)
 RETURNS TABLE(normal_qty bigint, defect_qty bigint, reject_qty bigint, total_qty bigint, normal_inventory_value_hpp numeric, defect_inventory_value_hpp numeric, reject_inventory_value_hpp numeric, total_inventory_value_hpp numeric, potential_sales_value numeric, potential_gross_profit numeric, margin_pct numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$

    WITH stock AS (
        SELECT
            a.area_type::text AS qc,
            i.qty_on_hand AS qty,
            coalesce(pv.hpp,0) AS hpp,
            coalesce(pv.selling_price,0) AS price, pv.is_non_sale AS non_sale
        FROM public.inventory i
        JOIN public.locations l
            ON l.id=i.location_id
        JOIN public.stock_areas a
            ON a.id=l.area_id
        JOIN public.product_variants pv
            ON pv.id=i.variant_id
        WHERE p_warehouse_id IS NULL
           OR a.warehouse_id=p_warehouse_id
    ),
    totals AS (
        SELECT
            coalesce(sum(qty) FILTER(
                WHERE qc='normal'),0)::bigint AS nq,
            coalesce(sum(qty) FILTER(
                WHERE qc='defect'),0)::bigint AS dq,
            coalesce(sum(qty) FILTER(
                WHERE qc='reject'),0)::bigint AS rq,
            coalesce(sum(qty),0)::bigint AS tq,
            coalesce(sum(qty*hpp) FILTER(
                WHERE qc='normal'),0)::numeric AS nv,
            coalesce(sum(qty*hpp) FILTER(
                WHERE qc='defect'),0)::numeric AS dv,
            coalesce(sum(qty*hpp) FILTER(
                WHERE qc='reject'),0)::numeric AS rv,
            coalesce(sum(qty*hpp),0)::numeric AS tv,
            coalesce(sum(qty*price) FILTER(
                WHERE qc='normal' AND NOT non_sale),0)::numeric AS ps,
            coalesce(sum(qty*(price-hpp)) FILTER(
                WHERE qc='normal' AND NOT non_sale),0)::numeric AS gp
        FROM stock
    )
    SELECT nq,dq,rq,tq,
        CASE WHEN public.wms_v675_financial_read() THEN nv END,
        CASE WHEN public.wms_v675_financial_read() THEN dv END,
        CASE WHEN public.wms_v675_financial_read() THEN rv END,
        CASE WHEN public.wms_v675_financial_read() THEN tv END,
        CASE WHEN public.wms_v675_financial_read() THEN ps END,
        CASE WHEN public.wms_v675_financial_read() THEN gp END,
        CASE WHEN public.wms_v675_financial_read() AND ps>0
            THEN round(gp/ps*100,2)
            ELSE NULL::numeric
        END
    FROM totals;

$function$;

CREATE POLICY v675_strategy_history_guard ON public.product_variant_price_history AS RESTRICTIVE FOR SELECT TO authenticated USING (public.wms_v675_financial_read());
CREATE POLICY v675_extended_sales_read ON public.iseller_sales_daily FOR SELECT TO authenticated USING (public.wms_v675_extended_read());
CREATE POLICY v675_extended_sales_batches_read ON public.iseller_import_batches FOR SELECT TO authenticated USING (public.wms_v675_extended_read());
COMMIT;
