BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path TO public, pg_catalog;
DO $pre66$ BEGIN
 IF (SELECT phase FROM public.wms_runtime_state WHERE id=1) IS DISTINCT FROM 'PREPARATION' THEN RAISE EXCEPTION 'Expected PREPARATION'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_create_stock_opname_scoped(uuid,text,uuid[],text)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'a47ae63dc51fe3ac3327b0acc5e33005' THEN RAISE EXCEPTION 'Contract drift: wms_create_stock_opname_scoped'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.finalize_stock_opname_checked(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '6212f033038ee63a44c017679eb22510' THEN RAISE EXCEPTION 'Contract drift: finalize_stock_opname_checked'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.finalize_stock_opname(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '6e7f567c65b52eefe5475630945616cd' THEN RAISE EXCEPTION 'Contract drift: finalize_stock_opname'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.assert_wms_role(app_user_role[])')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '84a5d7c6a973f53e4ab8c4b03d2d5c1d' THEN RAISE EXCEPTION 'Contract drift: assert_wms_role'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_assert_warehouse_active(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '59e5137fe574e2e81d14502fdeb6287e' THEN RAISE EXCEPTION 'Contract drift: wms_assert_warehouse_active'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_assert_warehouse_access(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '213d803ca761f95d32e3127f97430cd2' THEN RAISE EXCEPTION 'Contract drift: wms_assert_warehouse_access'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_can_operate(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'bb00e78076afd6f8b34c3dd1994e4278' THEN RAISE EXCEPTION 'Contract drift: wms_can_operate'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_require_live()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'ffa1a01acba7e4bf6785163d6b5dda91' THEN RAISE EXCEPTION 'Contract drift: wms_require_live'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_inventory_write()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '9429807b1a42d21eb493b8061bb767e9' THEN RAISE EXCEPTION 'Contract drift: wms_guard_inventory_write'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_movement_access()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '15e4be5f38795680f35c02d18d6e5f2f' THEN RAISE EXCEPTION 'Contract drift: wms_guard_movement_access'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_movement_location()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'ec934f9b3b10be501022d69096023ddd' THEN RAISE EXCEPTION 'Contract drift: wms_guard_movement_location'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_v472_guard_non_sale()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'f1cb5a1148d83e636a21e9e11205c089' THEN RAISE EXCEPTION 'Contract drift: wms_v472_guard_non_sale'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_opname_line()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '4684edf9b5bc5c0a745fd9b63cd2e364' THEN RAISE EXCEPTION 'Contract drift: wms_guard_opname_line'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_guard_opname_session()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'fc69d88c39e47e4106a1e6cd9b01d093' THEN RAISE EXCEPTION 'Contract drift: wms_guard_opname_session'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.clear_stock_opname_stale_reason()')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '0938c6209688aa5038ce1713f301e0c1' THEN RAISE EXCEPTION 'Contract drift: clear_stock_opname_stale_reason'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.get_cycle_count_variance_status(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '6c27613f434aed08c06c30f3d3fb2836' THEN RAISE EXCEPTION 'Contract drift: get_cycle_count_variance_status'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.wms_search_transfer_skus_v63(uuid,text,integer,boolean)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '76548563a92ed4335aa5f9ba4e4ba956' THEN RAISE EXCEPTION 'Contract drift: wms_search_transfer_skus_v63'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.save_stock_opname_count(uuid,uuid,uuid,integer)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '33418249e273dc8b71cb38b97509b576' THEN RAISE EXCEPTION 'Contract drift: save_stock_opname_count'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.save_stock_opname_recount(uuid,uuid,uuid,integer)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '125d8ad11a9a43935f2c61758ce924f3' THEN RAISE EXCEPTION 'Contract drift: save_stock_opname_recount'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.add_stock_opname_line(uuid,uuid,uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '7d942310d9e7d757fab2c4d4a7e842ad' THEN RAISE EXCEPTION 'Contract drift: add_stock_opname_line'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.submit_stock_opname(uuid)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'd176f87196d797a844b8da2d8e4a8396' THEN RAISE EXCEPTION 'Contract drift: submit_stock_opname'; END IF;
 IF md5(replace(pg_get_functiondef(to_regprocedure('public.save_cycle_count_variance_reason(uuid,text,text)')),chr(13)||chr(10),chr(10))) IS DISTINCT FROM 'f3b1caef8b7d709ee892e7131fade855' THEN RAISE EXCEPTION 'Contract drift: save_cycle_count_variance_reason'; END IF;
 IF to_regprocedure('public.wms_opname_snapshot_v66()') IS NOT NULL OR to_regprocedure('public.wms_search_opname_skus_v66(uuid,text,integer)') IS NOT NULL OR EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stock_opname_lines' AND column_name IN ('snapshot_captured_v66','snapshot_stock_version_v66')) THEN RAISE EXCEPTION 'V6.6 already installed; do not rerun'; END IF;
 IF to_regprocedure('public.cycle_count_reason_label(text)') IS NULL THEN RAISE EXCEPTION 'Cycle Count label helper missing'; END IF;
 IF (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('inventory','stock_movements','stock_opname_lines','stock_opname_sessions') AND NOT t.tgisinternal) <> 7 THEN RAISE EXCEPTION 'Unexpected trigger set'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.inventory'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_inventory_write BEFORE INSERT OR DELETE OR UPDATE ON public.inventory FOR EACH ROW EXECUTE FUNCTION wms_guard_inventory_write()') THEN RAISE EXCEPTION 'Trigger drift: inventory'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_movement_access BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_guard_movement_access()') THEN RAISE EXCEPTION 'Trigger drift: stock_movements'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_movement_location BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_guard_movement_location()') THEN RAISE EXCEPTION 'Trigger drift: stock_movements'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_movements'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_v472_non_sale_movement BEFORE INSERT OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION wms_v472_guard_non_sale()') THEN RAISE EXCEPTION 'Trigger drift: stock_movements'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_opname_lines'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER stock_opname_clear_stale_reason BEFORE UPDATE OF counted_qty, recount_qty ON public.stock_opname_lines FOR EACH ROW EXECUTE FUNCTION clear_stock_opname_stale_reason()') THEN RAISE EXCEPTION 'Trigger drift: stock_opname_lines'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_opname_lines'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_opname_line BEFORE INSERT OR DELETE OR UPDATE ON public.stock_opname_lines FOR EACH ROW EXECUTE FUNCTION wms_guard_opname_line()') THEN RAISE EXCEPTION 'Trigger drift: stock_opname_lines'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.stock_opname_sessions'::regclass AND NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER wms_guard_opname_session BEFORE INSERT OR DELETE OR UPDATE ON public.stock_opname_sessions FOR EACH ROW EXECUTE FUNCTION wms_guard_opname_session()') THEN RAISE EXCEPTION 'Trigger drift: stock_opname_sessions'; END IF;
END;$pre66$;
ALTER TABLE public.stock_opname_lines ADD COLUMN snapshot_captured_v66 boolean NOT NULL DEFAULT false, ADD COLUMN snapshot_stock_version_v66 timestamptz;
CREATE FUNCTION public.wms_opname_snapshot_v66() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE v_qty integer; v_version timestamptz;
BEGIN
 SELECT i.qty_on_hand,i.updated_at INTO v_qty,v_version FROM public.inventory i WHERE i.variant_id=NEW.variant_id AND i.location_id=NEW.location_id;
 IF coalesce(v_qty,0) IS DISTINCT FROM NEW.system_qty THEN RAISE EXCEPTION 'Snapshot stok berubah, ulangi pengambilan data'; END IF;
 NEW.snapshot_captured_v66:=true; NEW.snapshot_stock_version_v66:=v_version; RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.wms_opname_snapshot_v66() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER wms_opname_snapshot_v66 BEFORE INSERT ON public.stock_opname_lines FOR EACH ROW EXECUTE FUNCTION public.wms_opname_snapshot_v66();

CREATE OR REPLACE FUNCTION public.wms_create_stock_opname_scoped(p_warehouse_id uuid, p_opname_type text, p_location_ids uuid[] DEFAULT NULL::uuid[], p_notes text DEFAULT NULL::text)
 RETURNS TABLE(session_id uuid, session_code text, total_locations bigint, total_lines bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_type text;

  v_session_id uuid;
  v_opname_no bigint;
  v_session_code text;

  v_location_count bigint;
  v_line_count bigint;

  v_requested_locations bigint;
  v_inserted_locations integer;
begin

  perform public.assert_wms_role(
    array[
      'owner',
      'admin',
      'warehouse_manager',
      'warehouse_staff'
    ]::public.app_user_role[]
  );

  PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
  v_type :=
    lower(
      trim(
        coalesce(
          p_opname_type,
          ''
        )
      )
    );

  if v_type = 'full' then
    perform public.assert_wms_role(array[
      'owner', 'admin', 'warehouse_manager'
    ]::public.app_user_role[]);
  end if;

  if v_type not in (
    'cycle_count',
    'full'
  ) then
    raise exception
      'Jenis stock opname harus cycle_count atau full';
  end if;

  if
    v_type = 'cycle_count'
    and (
      p_location_ids is null
      or cardinality(p_location_ids) = 0
    )
  then
    raise exception
      'Cycle Count wajib memilih minimal 1 rack';
  end if;


  PERFORM public.wms_require_live();
  IF p_location_ids IS NOT NULL AND array_position(p_location_ids,NULL::uuid) IS NOT NULL THEN RAISE EXCEPTION 'Rak tidak valid'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wms-opname-v66:'||p_warehouse_id::text,0));
  IF EXISTS (SELECT 1 FROM public.stock_opname_locations ol JOIN public.stock_opname_sessions os ON os.id=ol.session_id JOIN public.locations l ON l.id=ol.location_id JOIN public.stock_areas a ON a.id=l.area_id WHERE os.status IN ('draft','counting','review') AND a.warehouse_id=p_warehouse_id AND (v_type='full' OR ol.location_id=ANY(p_location_ids))) THEN
    RAISE EXCEPTION 'Rak masih memiliki sesi Stock Opname aktif. Selesaikan atau batalkan sesi sebelumnya.';
  END IF;
  LOCK TABLE public.warehouses, public.stock_areas, public.locations IN SHARE MODE;
  LOCK TABLE public.inventory IN SHARE MODE;
  insert into public.stock_opname_sessions (
    opname_type,
    status,
    notes,
    created_by,
    created_at,
    updated_at
  )
  values (
    v_type,
    'draft',
    nullif(
      trim(p_notes),
      ''
    ),
    auth.uid(),
    now(),
    now()
  )
  returning
    stock_opname_sessions.id,
    stock_opname_sessions.opname_no
  into
    v_session_id,
    v_opname_no;


  v_session_code :=
    case
      when v_type = 'cycle_count'
        then 'CC'
      else 'FO'
    end
    || '-'
    || to_char(
      now() at time zone 'Asia/Jakarta',
      'YYYYMMDD'
    )
    || '-'
    || lpad(
      v_opname_no::text,
      greatest(6,length(v_opname_no::text)),
      '0'
    );


  update public.stock_opname_sessions s
  set
    warehouse_id = p_warehouse_id, session_code =
      v_session_code,

    updated_at =
      now()

  where
    s.id =
      v_session_id;


  if v_type = 'cycle_count' then

    select
      count(
        distinct x.location_id
      )
    into
      v_requested_locations

    from unnest(
      p_location_ids
    ) as x(location_id);


    insert into public.stock_opname_locations (
      session_id,
      location_id
    )
    select
      v_session_id,
      l.id

    from public.locations l

    where
      l.is_active = true AND EXISTS (
            SELECT 1 FROM public.stock_areas wa
            WHERE wa.id=l.area_id
              AND wa.is_active=true
              AND wa.warehouse_id=p_warehouse_id
        )
      and l.id = any(
        p_location_ids
      )

    on conflict do nothing;


    get diagnostics
      v_inserted_locations =
        row_count;


    if
      v_inserted_locations <>
      v_requested_locations
    then
      raise exception
        'Ada rack yang tidak ditemukan atau tidak aktif';
    end if;

  else

    insert into public.stock_opname_locations (
      session_id,
      location_id
    )
    select
      v_session_id,
      l.id

    from public.locations l

    where
      l.is_active = true AND EXISTS (
            SELECT 1 FROM public.stock_areas wa
            WHERE wa.id=l.area_id
              AND wa.is_active=true
              AND wa.warehouse_id=p_warehouse_id
        )

    on conflict do nothing;

  end if;


  select
    count(*)
  into
    v_location_count

  from public.stock_opname_locations sol

  where
    sol.session_id =
      v_session_id;


  if v_location_count = 0 then
    raise exception
      'Tidak ada rack aktif untuk Stock Opname';
  end if;


  insert into public.stock_opname_lines (
    session_id,
    variant_id,
    location_id,
    system_qty,
    created_at,
    updated_at
  )
  select
    v_session_id,
    i.variant_id,
    i.location_id,
    i.qty_on_hand,
    now(),
    now()

  from public.inventory i

  join public.stock_opname_locations sol
    on sol.location_id =
       i.location_id
    and sol.session_id =
        v_session_id

  where
    i.qty_on_hand >= 0

  on conflict do nothing;


  select
    count(*)
  into
    v_line_count

  from public.stock_opname_lines sol

  where
    sol.session_id =
      v_session_id;


  return query
  select
    v_session_id,
    v_session_code,
    v_location_count,
    v_line_count;

end;
$function$;
CREATE FUNCTION public.wms_search_opname_skus_v66(p_session_id uuid,p_search text,p_limit integer DEFAULT 15)
RETURNS TABLE(variant_id uuid,sku text,product_code text,product_name text,brand text,color text,size text,total_qty bigint,rack_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE v_wh uuid; v_status text; v_type text;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 SELECT s.warehouse_id,s.status,s.opname_type INTO v_wh,v_status,v_type FROM public.stock_opname_sessions s WHERE s.id=p_session_id;
 IF v_wh IS NULL OR v_status NOT IN ('draft','counting') THEN RAISE EXCEPTION 'Sesi aktif dengan gudang wajib dipilih'; END IF;
 IF v_type='full' THEN PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]); END IF;
 PERFORM public.wms_assert_warehouse_active(v_wh);
 RETURN QUERY SELECT * FROM public.wms_search_transfer_skus_v63(v_wh,p_search,p_limit,false);
END;
$fn$;
REVOKE ALL ON FUNCTION public.wms_search_opname_skus_v66(uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_search_opname_skus_v66(uuid,text,integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.finalize_stock_opname_checked(p_session_id uuid)
 RETURNS TABLE(session_code text, adjustment_lines integer, qty_adjustment_in integer, qty_adjustment_out integer)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' SET lock_timeout TO '5s'
AS $fn$
DECLARE v_session public.stock_opname_sessions%ROWTYPE;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 PERFORM public.wms_require_live();
 SELECT s.* INTO v_session FROM public.stock_opname_sessions s WHERE s.id=p_session_id FOR UPDATE;
 IF NOT FOUND OR v_session.warehouse_id IS NULL THEN RAISE EXCEPTION 'Session Stock Opname dengan gudang valid diperlukan'; END IF;
 PERFORM public.wms_assert_warehouse_active(v_session.warehouse_id);
 IF v_session.status='finalized' THEN RETURN QUERY SELECT v_session.session_code,v_session.adjustment_lines,v_session.qty_adjustment_in,v_session.qty_adjustment_out; RETURN; END IF;
 IF v_session.status<>'review' THEN RAISE EXCEPTION 'Stock Opname hanya dapat difinalize dari status Review'; END IF;
 -- Serialize even inserts into previously absent SKU/rack pairs. Never change or bypass existing inventory guards.
 LOCK TABLE public.warehouses, public.stock_areas, public.locations IN SHARE MODE;
 LOCK TABLE public.inventory IN SHARE ROW EXCLUSIVE MODE;
 IF NOT EXISTS (SELECT 1 FROM public.stock_opname_lines l WHERE l.session_id=p_session_id) THEN RAISE EXCEPTION 'Session tidak memiliki SKU'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.stock_opname_locations ol WHERE ol.session_id=p_session_id) OR EXISTS (
  SELECT 1 FROM public.stock_opname_locations ol JOIN public.locations l ON l.id=ol.location_id JOIN public.stock_areas a ON a.id=l.area_id WHERE ol.session_id=p_session_id AND (a.warehouse_id<>v_session.warehouse_id OR NOT l.is_active OR NOT a.is_active)
 ) THEN RAISE EXCEPTION 'Scope rak berubah atau tidak aktif'; END IF;
 IF v_session.opname_type='full' AND EXISTS(SELECT 1 FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE a.warehouse_id=v_session.warehouse_id AND l.is_active AND a.is_active AND NOT EXISTS(SELECT 1 FROM public.stock_opname_locations ol WHERE ol.session_id=p_session_id AND ol.location_id=l.id)) THEN RAISE EXCEPTION 'Rack aktif berubah sejak Full Stock Opname'; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_opname_lines l LEFT JOIN public.inventory i ON i.variant_id=l.variant_id AND i.location_id=l.location_id WHERE l.session_id=p_session_id AND (NOT l.snapshot_captured_v66 OR l.snapshot_stock_version_v66 IS DISTINCT FROM i.updated_at OR l.system_qty<>coalesce(i.qty_on_hand,0) OR NOT EXISTS (SELECT 1 FROM public.stock_opname_locations ol WHERE ol.session_id=p_session_id AND ol.location_id=l.location_id))) THEN RAISE EXCEPTION 'Snapshot stok berubah atau sesi lama. Buat sesi baru dan hitung ulang.'; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_opname_locations ol JOIN public.inventory i ON i.location_id=ol.location_id WHERE ol.session_id=p_session_id AND i.qty_on_hand>0 AND NOT EXISTS(SELECT 1 FROM public.stock_opname_lines l WHERE l.session_id=p_session_id AND l.location_id=i.location_id AND l.variant_id=i.variant_id)) THEN RAISE EXCEPTION 'SKU baru masuk ke scope sejak snapshot. Buat sesi baru dan hitung ulang.'; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_opname_lines l WHERE l.session_id=p_session_id AND (l.counted_qty IS NULL OR (l.counted_qty<>l.system_qty AND l.recount_qty IS NULL))) THEN RAISE EXCEPTION 'Finalize ditolak. Count atau Recount belum lengkap.'; END IF;
 RETURN QUERY SELECT f.session_code,f.adjustment_lines,f.qty_adjustment_in,f.qty_adjustment_out FROM public.finalize_stock_opname(p_session_id) f;
END;
$fn$;
REVOKE ALL ON FUNCTION public.finalize_stock_opname_checked(uuid),public.wms_create_stock_opname_scoped(uuid,text,uuid[],text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.finalize_stock_opname_checked(uuid),public.wms_create_stock_opname_scoped(uuid,text,uuid[],text) TO authenticated;
REVOKE ALL ON FUNCTION public.finalize_stock_opname(uuid) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
