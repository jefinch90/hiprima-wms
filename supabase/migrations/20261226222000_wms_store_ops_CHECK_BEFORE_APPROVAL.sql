BEGIN;
SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='40s';

CREATE TABLE public.wms_sc_checkout_context (
 tx xid8 PRIMARY KEY,
 actor uuid NOT NULL,
 warehouse_id uuid NOT NULL
);
ALTER TABLE public.wms_sc_checkout_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_sc_checkout_context FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_sc_pos_context(p_wh uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
 SELECT EXISTS(SELECT FROM public.wms_sc_checkout_context WHERE tx=pg_current_xact_id_if_assigned() AND actor=auth.uid() AND warehouse_id=p_wh)
$f$;
-- Keep existing OM operations on existing ordinary warehouse rules.
CREATE FUNCTION public.wms_sc_role() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
 SELECT EXISTS(SELECT FROM public.profiles WHERE id=auth.uid() AND role::text='sales_coordinator')
$f$;
CREATE FUNCTION public.wms_sc_store() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
 SELECT public.wms_store_access_wh() WHERE public.wms_store_access_allowed(public.wms_store_access_wh(),'stock_view')
   OR public.wms_sc_pos_context(public.wms_store_access_wh())
$f$;
CREATE FUNCTION public.wms_sc_lane(w uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
 SELECT CASE WHEN public.wms_sc_role() THEN coalesce(w=public.wms_sc_store(),false) ELSE public.wms_can_operate(w) END
$f$;
CREATE FUNCTION public.wms_sc_active(w uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
BEGIN
 IF NOT public.wms_sc_role() THEN PERFORM public.wms_assert_warehouse_active(w);
 ELSIF public.wms_sc_lane(w) IS NOT TRUE THEN RAISE EXCEPTION 'Akses stok STORE tidak aktif'; END IF;
END $f$;
CREATE FUNCTION public.wms_sc_lock() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
BEGIN
 IF public.wms_sc_role() AND NOT public.wms_sc_pos_context(public.wms_store_access_wh()) THEN
   PERFORM public.wms_store_access_lock(public.wms_store_access_wh(),'stock_post');
 END IF;
END $f$;
CREATE FUNCTION public.wms_sc_my_store() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
 SELECT public.wms_store_access_allowed(public.wms_store_access_wh(),'stock_view')
$f$;
REVOKE ALL ON FUNCTION public.wms_sc_pos_context(uuid),public.wms_sc_role(),public.wms_sc_store(),public.wms_sc_lane(uuid),public.wms_sc_active(uuid),public.wms_sc_lock(),public.wms_sc_my_store() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_sc_my_store() TO authenticated;

CREATE FUNCTION public.wms_sc_visible(src uuid,dest uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.role::text IN ('sales_coordinator','operational_manager')) THEN true ELSE
  (src IS NOT NULL OR dest IS NOT NULL) AND EXISTS(SELECT FROM public.profiles WHERE id=auth.uid() AND is_active)
  AND NOT EXISTS(SELECT FROM unnest(ARRAY[src,dest]) AS t(loc) WHERE loc IS NOT NULL AND NOT EXISTS(
   SELECT FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id
   JOIN public.wms_warehouse_config c ON c.warehouse_id=a.warehouse_id JOIN public.warehouses w ON w.id=c.warehouse_id
   WHERE l.id=loc AND w.is_active AND c.warehouse_key IN ('UTAMA','STORE'))) END
$$;
REVOKE ALL ON FUNCTION public.wms_sc_visible(uuid,uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_sc_visible(uuid,uuid) TO authenticated;
CREATE POLICY scom_movement_read ON public.stock_movements AS RESTRICTIVE FOR SELECT TO authenticated
 USING(public.wms_sc_visible(from_location_id,to_location_id));


CREATE FUNCTION public.wms_sc_outbound_core(p_variant_id uuid, p_from_location_id uuid, p_quantity integer, p_reference_no text, p_transaction_type text, p_sales_channel text, p_discount_amount numeric, p_notes text DEFAULT NULL::text)
 RETURNS TABLE(new_movement_no bigint, source_qty_after integer, transaction_type text, sales_channel text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_source_qty integer;
  v_source_after integer;
  v_movement_no bigint;

  v_area_code text;

  v_transaction_type text;
  v_sales_channel text;
begin
  PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);


  -- ==========================================================
  -- AUTHENTICATION
  -- ==========================================================

  if auth.uid() is null then
    raise exception 'User belum login';
  end if;


  -- ==========================================================
  -- NORMALIZE TRANSACTION DATA
  -- ==========================================================

  v_transaction_type =
    lower(trim(coalesce(p_transaction_type, '')));

  v_sales_channel =
    nullif(trim(coalesce(p_sales_channel, '')), '');


  -- ==========================================================
  -- VALIDATE TRANSACTION TYPE
  -- ==========================================================

  if v_transaction_type not in (
    'sale',
    'sample',
    'giveaway',
    'internal_use',
    'other'
  ) then
    raise exception
      'Transaction Type tidak valid';
  end if;


  -- ==========================================================
  -- SALE MUST HAVE SALES CHANNEL
  -- ==========================================================

  if v_transaction_type = 'sale'
     and v_sales_channel is null then

    raise exception
      'Sales Channel wajib diisi untuk transaksi Sale';

  end if;


  -- ==========================================================
  -- NON-SALE DOES NOT USE SALES CHANNEL
  -- ==========================================================

  if v_transaction_type <> 'sale' then
    v_sales_channel := null;
  end if;


  -- ==========================================================
  -- QUANTITY VALIDATION
  -- ==========================================================

  if p_quantity is null or p_quantity <= 0 then
    raise exception
      'Quantity harus lebih dari 0';
  end if;


  -- ==========================================================
  -- REFERENCE VALIDATION
  -- ==========================================================

  if coalesce(trim(p_reference_no), '') = '' then
    raise exception
      'Reference wajib diisi';
  end if;


  -- ==========================================================
  -- VALIDATE SKU
  -- ==========================================================

  if not exists (
    select 1
    from public.product_variants
    where id = p_variant_id
  ) then

    raise exception
      'Variant / SKU tidak ditemukan';

  end if;


  -- ==========================================================
  -- VALIDATE SOURCE LOCATION
  -- V472: prevent sample sales before any stock deduction.
  IF v_transaction_type='sale' AND EXISTS (SELECT 1 FROM public.product_variants WHERE id=p_variant_id AND is_non_sale) THEN
    RAISE EXCEPTION 'V472_NON_SALE: sale blocked';
  END IF;
  -- ==========================================================

  select
    upper(sa.code)
  into
    v_area_code

  from public.locations l

  join public.stock_areas sa
    on sa.id = l.area_id

  where
    l.id = p_from_location_id
    and l.is_active = true;


  if v_area_code is null then
    raise exception
      'Lokasi asal tidak ditemukan / tidak aktif';
  end if;


  -- ==========================================================
  -- OUTBOUND ONLY FROM NORMAL
  -- ==========================================================

  if v_area_code <> 'NORMAL' then
    raise exception
      'Outbound hanya diperbolehkan dari area NORMAL';
  end if;


  -- ==========================================================
  PERFORM public.wms_assert_outbound_location(p_from_location_id, v_transaction_type, v_sales_channel);

  -- LOCK SOURCE INVENTORY
  -- ==========================================================

  select
    qty_on_hand

  into
    v_source_qty

  from public.inventory

  where
    variant_id = p_variant_id
    and location_id = p_from_location_id

  for update;


  if v_source_qty is null then
    raise exception
      'SKU tidak memiliki stok di lokasi asal';
  end if;


  -- ==========================================================
  -- PREVENT NEGATIVE INVENTORY
  -- ==========================================================

  if v_source_qty < p_quantity then
    raise exception
      'Stok tidak cukup. Tersedia: %, diminta: %',
      v_source_qty,
      p_quantity;
  end if;


  -- ==========================================================
  -- DEDUCT INVENTORY
  -- ==========================================================

  update public.inventory

  set
    qty_on_hand = qty_on_hand - p_quantity,
    updated_at = now()

  where
    variant_id = p_variant_id
    and location_id = p_from_location_id

  returning
    qty_on_hand

  into
    v_source_after;


  -- ==========================================================
  -- RECORD STOCK MOVEMENT
  --
  -- IMPORTANT:
  -- transaction_type + sales_channel disimpan di movement
  -- ==========================================================

  insert into public.stock_movements (
    movement_type,
    variant_id,
    from_location_id,
    to_location_id,
    quantity,
    reason,
    reference_no,
    notes,
    created_by,
    created_at,
    transaction_type,
    sales_channel
  )

  values (
    'outbound',
    p_variant_id,
    p_from_location_id,
    null,
    p_quantity,
    'Barang keluar',
    trim(p_reference_no),
    nullif(trim(p_notes), ''),
    auth.uid(),
    now(),
    v_transaction_type,
    v_sales_channel
  )

  returning
    movement_no

  into
    v_movement_no;


  -- ==========================================================
  -- RETURN RESULT TO OUTBOUND PAGE
  -- ==========================================================

  return query

  select
    v_movement_no,
    v_source_after,
    v_transaction_type,
    v_sales_channel;

end;
$function$;
REVOKE ALL ON FUNCTION public.wms_sc_outbound_core(uuid,uuid,integer,text,text,text,numeric,text) FROM PUBLIC,anon,authenticated,service_role;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.post_outbound_transaction(uuid,uuid,integer,text,text,text,numeric,text)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '5e796f14ec728140e66fa5d0f27a52348e5d428091a4f3f97643f0e90e7e9211'
 THEN RAISE EXCEPTION 'Baseline berubah: post_outbound_transaction'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.post_outbound_transaction(p_variant_id uuid, p_from_location_id uuid, p_quantity integer, p_reference_no text, p_transaction_type text, p_sales_channel text, p_discount_amount numeric, p_notes text DEFAULT NULL::text)
 RETURNS TABLE(new_movement_no bigint, source_qty_after integer, transaction_type text, sales_channel text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_source_qty integer;
  v_source_after integer;
  v_movement_no bigint;

  v_area_code text;

  v_transaction_type text;
  v_sales_channel text;
begin
 IF public.wms_sc_role() THEN RAISE EXCEPTION 'Gunakan dokumen atau checkout STORE'; END IF;
  PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);


  -- ==========================================================
  -- AUTHENTICATION
  -- ==========================================================

  if auth.uid() is null then
    raise exception 'User belum login';
  end if;


  -- ==========================================================
  -- NORMALIZE TRANSACTION DATA
  -- ==========================================================

  v_transaction_type =
    lower(trim(coalesce(p_transaction_type, '')));

  v_sales_channel =
    nullif(trim(coalesce(p_sales_channel, '')), '');


  -- ==========================================================
  -- VALIDATE TRANSACTION TYPE
  -- ==========================================================

  if v_transaction_type not in (
    'sale',
    'sample',
    'giveaway',
    'internal_use',
    'other'
  ) then
    raise exception
      'Transaction Type tidak valid';
  end if;


  -- ==========================================================
  -- SALE MUST HAVE SALES CHANNEL
  -- ==========================================================

  if v_transaction_type = 'sale'
     and v_sales_channel is null then

    raise exception
      'Sales Channel wajib diisi untuk transaksi Sale';

  end if;


  -- ==========================================================
  -- NON-SALE DOES NOT USE SALES CHANNEL
  -- ==========================================================

  if v_transaction_type <> 'sale' then
    v_sales_channel := null;
  end if;


  -- ==========================================================
  -- QUANTITY VALIDATION
  -- ==========================================================

  if p_quantity is null or p_quantity <= 0 then
    raise exception
      'Quantity harus lebih dari 0';
  end if;


  -- ==========================================================
  -- REFERENCE VALIDATION
  -- ==========================================================

  if coalesce(trim(p_reference_no), '') = '' then
    raise exception
      'Reference wajib diisi';
  end if;


  -- ==========================================================
  -- VALIDATE SKU
  -- ==========================================================

  if not exists (
    select 1
    from public.product_variants
    where id = p_variant_id
  ) then

    raise exception
      'Variant / SKU tidak ditemukan';

  end if;


  -- ==========================================================
  -- VALIDATE SOURCE LOCATION
  -- V472: prevent sample sales before any stock deduction.
  IF v_transaction_type='sale' AND EXISTS (SELECT 1 FROM public.product_variants WHERE id=p_variant_id AND is_non_sale) THEN
    RAISE EXCEPTION 'V472_NON_SALE: sale blocked';
  END IF;
  -- ==========================================================

  select
    upper(sa.code)
  into
    v_area_code

  from public.locations l

  join public.stock_areas sa
    on sa.id = l.area_id

  where
    l.id = p_from_location_id
    and l.is_active = true;


  if v_area_code is null then
    raise exception
      'Lokasi asal tidak ditemukan / tidak aktif';
  end if;


  -- ==========================================================
  -- OUTBOUND ONLY FROM NORMAL
  -- ==========================================================

  if v_area_code <> 'NORMAL' then
    raise exception
      'Outbound hanya diperbolehkan dari area NORMAL';
  end if;


  -- ==========================================================
  PERFORM public.wms_assert_outbound_location(p_from_location_id, v_transaction_type, v_sales_channel);

  -- LOCK SOURCE INVENTORY
  -- ==========================================================

  select
    qty_on_hand

  into
    v_source_qty

  from public.inventory

  where
    variant_id = p_variant_id
    and location_id = p_from_location_id

  for update;


  if v_source_qty is null then
    raise exception
      'SKU tidak memiliki stok di lokasi asal';
  end if;


  -- ==========================================================
  -- PREVENT NEGATIVE INVENTORY
  -- ==========================================================

  if v_source_qty < p_quantity then
    raise exception
      'Stok tidak cukup. Tersedia: %, diminta: %',
      v_source_qty,
      p_quantity;
  end if;


  -- ==========================================================
  -- DEDUCT INVENTORY
  -- ==========================================================

  update public.inventory

  set
    qty_on_hand = qty_on_hand - p_quantity,
    updated_at = now()

  where
    variant_id = p_variant_id
    and location_id = p_from_location_id

  returning
    qty_on_hand

  into
    v_source_after;


  -- ==========================================================
  -- RECORD STOCK MOVEMENT
  --
  -- IMPORTANT:
  -- transaction_type + sales_channel disimpan di movement
  -- ==========================================================

  insert into public.stock_movements (
    movement_type,
    variant_id,
    from_location_id,
    to_location_id,
    quantity,
    reason,
    reference_no,
    notes,
    created_by,
    created_at,
    transaction_type,
    sales_channel
  )

  values (
    'outbound',
    p_variant_id,
    p_from_location_id,
    null,
    p_quantity,
    'Barang keluar',
    trim(p_reference_no),
    nullif(trim(p_notes), ''),
    auth.uid(),
    now(),
    v_transaction_type,
    v_sales_channel
  )

  returning
    movement_no

  into
    v_movement_no;


  -- ==========================================================
  -- RETURN RESULT TO OUTBOUND PAGE
  -- ==========================================================

  return query

  select
    v_movement_no,
    v_source_after,
    v_transaction_type,
    v_sales_channel;

end;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.receive_inbound_stock(uuid,uuid,integer,text,text)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '3f7bf9bcc77687e815a9cfb1ecc129093092b695aa1ccf61019266f9c4536dc5'
 THEN RAISE EXCEPTION 'Baseline berubah: receive_inbound_stock'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.receive_inbound_stock(p_variant_id uuid, p_to_location_id uuid, p_quantity integer, p_reference_no text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS TABLE(new_movement_no bigint, destination_qty_after integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_destination_after integer;
  v_movement_no bigint;

  v_area_code text;
  v_reason text;
begin
  perform public.assert_wms_role(
    ARRAY[
      'owner',
      'admin',
      'warehouse_manager','operational_manager',
      'sales_coordinator','warehouse_staff'
    ]::public.app_user_role[]
  );


  -- User must be authenticated
  if auth.uid() is null then
    raise exception 'User belum login';
  end if;


  -- Quantity validation
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Quantity harus lebih dari 0';
  end if;


  -- Validate SKU
  if not exists (
    select 1
    from public.product_variants
    where id = p_variant_id
  ) then
    raise exception 'Variant / SKU tidak ditemukan';
  end if;


  -- Get destination stock area
  select
    upper(sa.code)
  into
    v_area_code

  from public.locations l

  join public.stock_areas sa
    on sa.id = l.area_id

  where
    l.id = p_to_location_id
    and l.is_active = true;


  if v_area_code is null then
    raise exception
      'Lokasi tujuan tidak ditemukan / tidak aktif';
  end if;


  -- Only official QC areas may receive inbound
  if v_area_code not in (
    'NORMAL',
    'DEFECT',
    'REJECT'
  ) then
    raise exception
      'Lokasi tujuan bukan area inbound yang valid';
  end if;


  -- Set movement reason based on QC result
  v_reason :=
    case v_area_code
      when 'NORMAL'
        then 'Barang masuk - QC Normal'
      when 'DEFECT'
        then 'Barang masuk - QC Defect'
      when 'REJECT'
        then 'Barang masuk - QC Reject'
    end;


  -- Add stock to destination rack
  insert into public.inventory (
    variant_id,
    location_id,
    qty_on_hand,
    updated_at
  )
  values (
    p_variant_id,
    p_to_location_id,
    p_quantity,
    now()
  )

  on conflict (variant_id, location_id)

  do update set
    qty_on_hand =
      public.inventory.qty_on_hand
      + excluded.qty_on_hand,

    updated_at = now()

  returning qty_on_hand
  into v_destination_after;


  -- Record movement
  insert into public.stock_movements (
    movement_type,
    variant_id,
    from_location_id,
    to_location_id,
    quantity,
    reason,
    reference_no,
    notes,
    created_by,
    created_at
  )
  values (
    'inbound',
    p_variant_id,
    null,
    p_to_location_id,
    p_quantity,
    v_reason,
    nullif(trim(p_reference_no), ''),
    nullif(trim(p_notes), ''),
    auth.uid(),
    now()
  )

  returning movement_no
  into v_movement_no;


  return query

  select
    v_movement_no,
    v_destination_after;

end;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.transfer_stock(uuid,uuid,uuid,integer,text,text)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '31684455df9f00b3c8aa095ed8027bb9efdbe54a110295fffb80f5183408ede2'
 THEN RAISE EXCEPTION 'Baseline berubah: transfer_stock'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.transfer_stock(p_variant_id uuid, p_from_location_id uuid, p_to_location_id uuid, p_quantity integer, p_reference_no text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS TABLE(new_movement_no bigint, source_qty_after integer, destination_qty_after integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_source_qty integer;
  v_source_after integer;
  v_destination_after integer;
  v_movement_no bigint;

  v_from_area_id uuid;
  v_to_area_id uuid;
begin
  perform public.assert_wms_role(
    ARRAY[
      'owner',
      'admin',
      'warehouse_manager','operational_manager',
      'sales_coordinator','warehouse_staff'
    ]::public.app_user_role[]
  );


  -- Harus login
  if auth.uid() is null then
    raise exception 'User belum login';
  end if;

  -- Quantity valid
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Quantity harus lebih dari 0';
  end if;

  -- Rak tidak boleh sama
  if p_from_location_id = p_to_location_id then
    raise exception 'Lokasi asal dan tujuan tidak boleh sama';
  end if;

  -- Variant harus valid
  if not exists (
    select 1
    from public.product_variants
    where id = p_variant_id
  ) then
    raise exception 'Variant / SKU tidak ditemukan';
  end if;

  -- Ambil area rak asal
  select area_id
  into v_from_area_id
  from public.locations
  where
    id = p_from_location_id
    and is_active = true;

  if v_from_area_id is null then
    raise exception 'Lokasi asal tidak ditemukan / tidak aktif';
  end if;

  -- Ambil area rak tujuan
  select area_id
  into v_to_area_id
  from public.locations
  where
    id = p_to_location_id
    and is_active = true;

  if v_to_area_id is null then
    raise exception 'Lokasi tujuan tidak ditemukan / tidak aktif';
  end if;

  -- Tidak boleh pindah antar area memakai Transfer
  if v_from_area_id <> v_to_area_id then
    raise exception
      'Transfer hanya diperbolehkan antar lokasi dalam area stok yang sama';
  end if;

  -- Lock stok asal
  select qty_on_hand
  into v_source_qty
  from public.inventory
  where
    variant_id = p_variant_id
    and location_id = p_from_location_id
  for update;

  if v_source_qty is null then
    raise exception 'SKU tidak memiliki stok di lokasi asal';
  end if;

  if v_source_qty < p_quantity then
    raise exception
      'Stok tidak cukup. Tersedia: %, diminta: %',
      v_source_qty,
      p_quantity;
  end if;

  -- Kurangi stok asal
  update public.inventory
  set
    qty_on_hand = qty_on_hand - p_quantity,
    updated_at = now()
  where
    variant_id = p_variant_id
    and location_id = p_from_location_id
  returning qty_on_hand
  into v_source_after;

  -- Tambah stok tujuan
  insert into public.inventory (
    variant_id,
    location_id,
    qty_on_hand,
    updated_at
  )
  values (
    p_variant_id,
    p_to_location_id,
    p_quantity,
    now()
  )

  on conflict (variant_id, location_id)

  do update set
    qty_on_hand =
      public.inventory.qty_on_hand
      + excluded.qty_on_hand,

    updated_at = now()

  returning qty_on_hand
  into v_destination_after;

  -- Audit trail
  insert into public.stock_movements (
    movement_type,
    variant_id,
    from_location_id,
    to_location_id,
    quantity,
    reason,
    reference_no,
    notes,
    created_by,
    created_at
  )
  values (
    'transfer',
    p_variant_id,
    p_from_location_id,
    p_to_location_id,
    p_quantity,
    'Transfer antar lokasi',
    nullif(trim(p_reference_no), ''),
    nullif(trim(p_notes), ''),
    auth.uid(),
    now()
  )
  returning movement_no
  into v_movement_no;

  return query
  select
    v_movement_no,
    v_source_after,
    v_destination_after;

end;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_dispatch_transfer_v63(uuid,uuid,uuid,jsonb,text)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '42a66d3d88c7e8715ee29eecc7757e0fa5621f14de6e8e54e4f65bef3e346c8b'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_dispatch_transfer_v63'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_dispatch_transfer_v63(p_request_id uuid, p_source_warehouse_id uuid, p_destination_warehouse_id uuid, p_lines jsonb, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF public.wms_sc_role() THEN RAISE EXCEPTION 'Pengiriman antar gudang ditolak'; END IF;
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM public.wms_assert_warehouse_active(p_source_warehouse_id);
 IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Daftar transfer tidak valid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Daftar transfer tidak valid'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_lines) j WHERE jsonb_typeof(j) IS DISTINCT FROM 'object' OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR (j->>'qty') !~ '^[0-9]+$' OR j->'confirmed' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'Qty atau konfirmasi fisik invalid'; END IF;
 RETURN public.wms_dispatch_transfer(p_request_id,p_source_warehouse_id,p_destination_warehouse_id,p_lines,p_notes);
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_guard_inventory_write()'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '8efd59edc8ea2288ef9b6205446d6b65e20d2dded277a4c59d78addfe1be8fac'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_guard_inventory_write'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_guard_inventory_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_phase text;
    v_location uuid;
    v_warehouse uuid;
BEGIN
 PERFORM public.wms_sc_lock();
    SELECT phase INTO STRICT v_phase
    FROM public.wms_runtime_state
    WHERE id=1;

    IF v_phase='IMPORTING' THEN
        PERFORM public.assert_wms_role(
            ARRAY['owner']::public.app_user_role[]
        );
    ELSIF v_phase='LIVE' THEN
        PERFORM public.assert_wms_role(
            ARRAY[
                'owner','admin','warehouse_manager','operational_manager',
                'sales_coordinator','warehouse_staff'
            ]::public.app_user_role[]
        );
    ELSE
        RAISE EXCEPTION
            'WMS belum Go Live. Transaksi stok dikunci.';
    END IF;

    IF TG_OP IN ('UPDATE','DELETE') THEN
        SELECT a.warehouse_id INTO STRICT v_warehouse
        FROM public.locations l
        JOIN public.stock_areas a ON a.id=l.area_id
        WHERE l.id=OLD.location_id;

        IF public.wms_sc_role() THEN PERFORM public.wms_sc_active(v_warehouse); ELSE PERFORM public.wms_assert_warehouse_access(v_warehouse); END IF;
    END IF;

    IF TG_OP IN ('INSERT','UPDATE') THEN
        v_location:=NEW.location_id;

        SELECT a.warehouse_id INTO v_warehouse
        FROM public.locations l
        JOIN public.stock_areas a ON a.id=l.area_id
        WHERE l.id=v_location
          AND l.is_active
          AND a.is_active;

        PERFORM public.wms_sc_active(
            v_warehouse
        );

        RETURN NEW;
    END IF;

    RETURN OLD;
END;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_guard_movement_access()'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'c81fc5e5c5730e343aecbd0cc206f12959fa2e2966aa455556202fe3b2c6fe51'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_guard_movement_access'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_guard_movement_access()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_location uuid;
    v_warehouse uuid;
    v_phase text;
BEGIN
 PERFORM public.wms_sc_lock();
    IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active AND p.role::text='sales_coordinator') AND NEW.movement_type::text NOT IN ('inbound','outbound','transfer','return_in','return_out') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Perubahan stok adjustment/opening memerlukan Owner/Admin';
    END IF;
    SELECT phase INTO STRICT v_phase
    FROM public.wms_runtime_state WHERE id=1;

    IF v_phase='IMPORTING' THEN
        PERFORM public.assert_wms_role(
            ARRAY['owner']::public.app_user_role[]
        );
    ELSE
        PERFORM public.wms_require_live();
    END IF;

    FOREACH v_location IN ARRAY ARRAY[
        NEW.from_location_id,
        NEW.to_location_id
    ] LOOP
        IF v_location IS NOT NULL THEN
            SELECT a.warehouse_id INTO STRICT v_warehouse
            FROM public.locations l
            JOIN public.stock_areas a ON a.id=l.area_id
            WHERE l.id=v_location;

            PERFORM public.wms_sc_active(
                v_warehouse
            );
        END IF;
    END LOOP;

    RETURN NEW;
END;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_inbound_multi_vendors()'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '200e2d3d6213bdf3996dd9eaa7eaf619d47b3d561080120ff9f9768a559a6daa'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_inbound_multi_vendors'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_inbound_multi_vendors()
 RETURNS TABLE(id uuid, name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_role text;
BEGIN
  SELECT p.role::text INTO v_role FROM public.profiles p
  WHERE p.id=v_user AND p.is_active=true;
  IF coalesce(v_role,'') NOT IN ('owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff') THEN
    RAISE EXCEPTION 'Akses ditolak: role tidak berhak melihat vendor untuk Inbound';
  END IF;
  RETURN QUERY SELECT vm.id,
    COALESCE(
      nullif(btrim(to_jsonb(vm)->>'vendor_name'),''),
      nullif(btrim(to_jsonb(vm)->>'name'),''),
      nullif(btrim(to_jsonb(vm)->>'display_name'),''),
      vm.id::text
    ) AS name
  FROM public.wms_vendor_master vm
  WHERE vm.is_active=true
  ORDER BY 2,1;
END;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_inspect_transfer_v63(uuid,uuid,jsonb)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'ac6780016e19665d50644bed01092eb83a21aa206700fdde197ee9ca386f789a'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_inspect_transfer_v63'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_inspect_transfer_v63(p_request_id uuid, p_transfer_id uuid, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d public.wms_interwarehouse_transfers%ROWTYPE; old_row public.wms_transfer_inspections_v63%ROWTYPE; r record; v_issue boolean:=false; v_dest jsonb; v_result jsonb; v_outcome text;
BEGIN
 PERFORM public.wms_sc_lock();
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 IF p_request_id IS NULL OR p_transfer_id IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Inspection invalid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Inspection length invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('WMS:INSPECTION:V63:'||p_request_id::text,0));
 SELECT * INTO STRICT d FROM public.wms_interwarehouse_transfers WHERE id=p_transfer_id FOR UPDATE;
 PERFORM public.wms_sc_active(d.destination_warehouse_id);
 IF public.wms_sc_role() AND (d.dispatched_at IS NULL OR d.dispatched_by IS NULL OR d.dispatched_by=auth.uid()
 OR NOT EXISTS(SELECT FROM public.wms_warehouse_config WHERE warehouse_key='UTAMA' AND warehouse_id=d.source_warehouse_id)
 OR NOT EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines WHERE transfer_id=d.id)
 OR EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=d.id AND NOT EXISTS(
   SELECT FROM public.stock_movements m JOIN public.locations loc ON loc.id=m.from_location_id
   JOIN public.stock_areas a ON a.id=loc.area_id WHERE m.movement_no=l.dispatch_movement_no AND m.movement_type::text='transfer'
   AND m.variant_id=l.variant_id AND m.quantity=l.qty AND m.from_location_id=l.from_location_id AND m.to_location_id IS NULL
   AND m.reference_no=d.transfer_no AND m.created_by=d.dispatched_by AND a.warehouse_id=d.source_warehouse_id)))
 THEN RAISE EXCEPTION 'Pengiriman UTAMA belum terverifikasi'; END IF;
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
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_online_return_lookup(uuid,text)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '04bd74c787e213a05d99bed3f4ec98167eb55d188aa509d2ebed764b926c9d1d'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_online_return_lookup'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_online_return_lookup(p_warehouse_id uuid, p_search text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF (public.wms_return_capability_v65(p_warehouse_id)->>'can_return')::boolean IS NOT TRUE
     OR length(trim(coalesce(p_search,''))) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Akses atau pencarian tidak valid';
  END IF;
  PERFORM public.wms_sc_active(p_warehouse_id);
  RETURN (SELECT coalesce(jsonb_agg(row_to_json(matches)), '[]'::jsonb) FROM (
    SELECT s.id AS outbound_id, s.movement_no::text AS outbound_no, s.variant_id, v.sku,
           p.name AS product_name, s.reference_no, s.created_at, s.sales_channel,
           s.quantity AS shipped, s.returned, s.quantity-s.returned AS remaining, s.needs_review,
           (SELECT string_agg('#'||m.movement_no::text||' '||r.qc||' ×'||r.quantity::text, ', ' ORDER BY m.movement_no)
            FROM public.wms_online_returns r JOIN public.stock_movements m ON m.id=r.return_id
            WHERE r.outbound_id=s.id) AS history
    FROM public.wms_online_sources s
    JOIN public.product_variants v ON v.id=s.variant_id JOIN public.products p ON p.id=v.product_id
    WHERE s.warehouse_id=p_warehouse_id
      AND (s.movement_no::text=trim(p_search) OR s.reference_no=trim(p_search) OR v.sku=trim(p_search))
    ORDER BY (s.movement_no::text=trim(p_search)) DESC NULLS LAST, s.movement_no DESC LIMIT 30
  ) matches);
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_outbound_batch_daily_v1(date)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '9c249c3962cb7d1060aff3db0683d3330dd297ce5aa5c43e05eb2753a791215e'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_outbound_batch_daily_v1'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_outbound_batch_daily_v1(p_date date DEFAULT ((now() AT TIME ZONE 'Asia/Jakarta'::text))::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE b record; scope record; w uuid; actor_name text; batch_count int:=0; batch_qty bigint:=0; total_lines int:=0; batches jsonb:='[]'::jsonb;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 IF p_date IS NULL OR p_date>(now() at time zone 'Asia/Jakarta')::date THEN RAISE EXCEPTION 'Tanggal rekap tidak valid'; END IF;
 FOR b IN SELECT * FROM public.wms_outbound_batch_v1 WHERE transaction_date=p_date AND receipt->>'status'='POSTED' LOOP
   SELECT transaction_type,channel,warehouse_key INTO scope
   FROM jsonb_to_recordset(b.payload) x(transaction_type text,channel text,warehouse_key text) LIMIT 1;
   SELECT c.warehouse_id INTO w FROM public.wms_warehouse_config c WHERE c.warehouse_key=scope.warehouse_key;
   IF w IS NULL OR public.wms_sc_lane(w) IS DISTINCT FROM true THEN CONTINUE; END IF;
   batch_count:=batch_count+1;
   batch_qty:=batch_qty+(b.receipt->>'qty')::bigint;
   total_lines:=total_lines+(b.receipt->>'lines')::int;
   SELECT p.full_name INTO actor_name FROM public.profiles p WHERE p.id=b.actor;
   batches:=batches||jsonb_build_array(jsonb_build_object(
     'request_id',b.request_id,'batch_reference',b.batch_reference,
     'transaction_date',b.transaction_date,'posted_at',b.created_at,'actor',b.actor,'actor_name',coalesce(actor_name,'Petugas WMS'),
     'channel',coalesce(scope.channel,'NON-SALE'),'warehouse_key',scope.warehouse_key,
     'qty',(b.receipt->>'qty')::bigint,'lines',(b.receipt->>'lines')::int,
     'receipt',b.receipt->'receipt'));
 END LOOP;
 RETURN jsonb_build_object('date',p_date,'batch_count',batch_count,'batch_qty',batch_qty,'total_lines',total_lines,'batches',batches);
END $function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_outbound_batch_post_v1(uuid,jsonb)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '59e972968004e7f88ebc33b3036f075d85d8aa62319c04b503a2fba3b80a14f3'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_outbound_batch_post_v1'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_outbound_batch_post_v1(p_request_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE old_batch record; r record; result record; v record; move_id uuid; before_qty integer; has_sales boolean; receipt jsonb:='[]'::jsonb; summary jsonb; w uuid; actor_id uuid:=auth.uid(); v_batch_reference text; v_transaction_date date; v_sequence bigint; v_channel text; v_warehouse_key text;
BEGIN
 PERFORM public.wms_sc_lock();
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 IF actor_id IS NULL OR p_request_id IS NULL THEN RAISE EXCEPTION 'Request ID wajib'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('wms-outbound-batch:'||p_request_id::text,0));
 SELECT * INTO old_batch FROM public.wms_outbound_batch_v1 WHERE request_id=p_request_id;
 IF FOUND THEN
   IF old_batch.actor IS DISTINCT FROM actor_id OR old_batch.payload IS DISTINCT FROM p_rows THEN RAISE EXCEPTION 'Request ID telah dipakai dengan payload berbeda'; END IF;
   FOR r IN SELECT DISTINCT transaction_type,channel,warehouse_key FROM jsonb_to_recordset(p_rows) x(transaction_type text,channel text,warehouse_key text) LOOP
      PERFORM public.wms_outbound_batch_warehouse_v1(r.transaction_type,r.channel,r.warehouse_key);
   END LOOP;
   RETURN old_batch.receipt;
 END IF;
 PERFORM public.wms_require_live();
 -- Serialize with other inventory writers before duplicate/reference check. No phase mutation.
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 summary:=public.wms_outbound_batch_validate_v1(p_rows);
 -- Lock all involved positions in deterministic order; recheck after concurrent writes.
 PERFORM i.id FROM public.inventory i JOIN (SELECT DISTINCT variant_id,location_id FROM jsonb_to_recordset(p_rows) x(variant_id uuid,location_id uuid)) d USING(variant_id,location_id) ORDER BY i.id FOR UPDATE OF i;
 PERFORM pv.id FROM public.product_variants pv JOIN (SELECT DISTINCT variant_id FROM jsonb_to_recordset(p_rows) x(variant_id uuid)) d ON d.variant_id=pv.id ORDER BY pv.id FOR SHARE OF pv;
 LOCK TABLE public.stock_movements IN SHARE ROW EXCLUSIVE MODE;
 summary:=public.wms_outbound_batch_validate_v1(p_rows);
 SELECT (now() at time zone 'Asia/Jakarta')::date INTO v_transaction_date;
 SELECT channel,warehouse_key INTO v_channel,v_warehouse_key
 FROM jsonb_to_recordset(p_rows) x(transaction_type text,channel text,warehouse_key text) LIMIT 1;
 IF v_channel IS NULL OR trim(v_channel)='' THEN v_channel:='NON-SALE'; END IF;
 v_channel:=upper(regexp_replace(trim(v_channel),'[^A-Za-z0-9]+','-','g'));
 INSERT INTO public.wms_outbound_batch_sequence_v1(transaction_date,channel,last_number)
 VALUES(v_transaction_date,v_channel,1)
 ON CONFLICT (transaction_date,channel)
 DO UPDATE SET last_number=public.wms_outbound_batch_sequence_v1.last_number+1
 RETURNING last_number INTO v_sequence;
 v_batch_reference:='OUT-'||to_char(v_transaction_date,'YYYYMMDD')||'-'||v_channel||'-'||lpad(v_sequence::text,greatest(3,length(v_sequence::text)),'0');
 INSERT INTO public.wms_outbound_batch_v1(request_id,actor,payload,batch_reference,transaction_date) VALUES(p_request_id,actor_id,p_rows,v_batch_reference,v_transaction_date);
 FOR r IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(variant_id uuid,location_id uuid,qty integer,transaction_type text,channel text,warehouse_key text,order_ref text,notes text,transaction_date text) ORDER BY variant_id,location_id,order_ref LOOP
   w:=public.wms_outbound_batch_warehouse_v1(r.transaction_type,r.channel,r.warehouse_key);
   PERFORM public.wms_assert_outbound_location(r.location_id,r.transaction_type,r.channel);
   SELECT pv.sku INTO STRICT v FROM public.product_variants pv WHERE pv.id=r.variant_id FOR SHARE;
   SELECT qty_on_hand INTO STRICT before_qty FROM public.inventory WHERE variant_id=r.variant_id AND location_id=r.location_id;
   -- Explicit named parameters preserve verified legacy argument order.
   SELECT * INTO STRICT result FROM public.wms_sc_outbound_core(p_variant_id=>r.variant_id,p_from_location_id=>r.location_id,p_quantity=>r.qty,p_reference_no=>coalesce(nullif(trim(r.order_ref),''),v_batch_reference),p_transaction_type=>r.transaction_type,p_sales_channel=>r.channel,p_discount_amount=>0,p_notes=>left(concat('BATCH ',v_batch_reference,' | ',coalesce(r.notes,'')),600));
   IF result.source_qty_after IS DISTINCT FROM before_qty-r.qty OR (SELECT qty_on_hand FROM public.inventory WHERE variant_id=r.variant_id AND location_id=r.location_id) IS DISTINCT FROM before_qty-r.qty THEN RAISE EXCEPTION 'Rekonsiliasi stok gagal'; END IF;
   SELECT m.id INTO STRICT move_id FROM public.stock_movements m WHERE m.movement_no=result.new_movement_no AND m.variant_id=r.variant_id AND m.from_location_id=r.location_id AND m.quantity=r.qty AND m.created_by=actor_id AND m.movement_type::text='outbound' AND m.reference_no=coalesce(nullif(trim(r.order_ref),''),v_batch_reference) AND m.transaction_type=r.transaction_type AND m.sales_channel IS NOT DISTINCT FROM r.channel;
   -- Stock-only: if an existing trigger/writer created financial data, abort the entire batch.
   IF to_regclass('public.sales_transactions') IS NOT NULL THEN
     EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.sales_transactions WHERE stock_movement_id=$1)' INTO has_sales USING move_id;
     IF has_sales THEN RAISE EXCEPTION 'Unexpected financial record; stock-only batch cancelled'; END IF;
   END IF;
   receipt:=receipt||jsonb_build_array(jsonb_build_object('movement_no',result.new_movement_no,'order_ref',coalesce(nullif(trim(r.order_ref),''),v_batch_reference),'sku',v.sku,'warehouse_key',r.warehouse_key,'location_id',r.location_id,'qty',r.qty,'stock_before',before_qty,'stock_after',result.source_qty_after));
 END LOOP;
 IF jsonb_array_length(receipt)<>(summary->>'lines')::int THEN RAISE EXCEPTION 'Jumlah movement tidak cocok'; END IF;
 summary:=summary||jsonb_build_object('request_id',p_request_id,'batch_reference',v_batch_reference,'transaction_date',v_transaction_date,'status','POSTED','receipt',receipt);
 UPDATE public.wms_outbound_batch_v1 SET receipt=summary WHERE request_id=p_request_id;
 RETURN summary;
END $function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_outbound_batch_validate_v1(jsonb)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'df85f61007675c6fc94921a04f7788029e7633be4d6fd29efbd696360a0d08a1'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_outbound_batch_validate_v1'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_outbound_batch_validate_v1(p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE r record; w uuid; s record; n int; q bigint;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 IF p_rows IS NULL OR jsonb_typeof(p_rows)<>'array' THEN RAISE EXCEPTION 'Format batch tidak valid'; END IF;
 n:=jsonb_array_length(p_rows);
 IF pg_column_size(p_rows)>1048576 OR n NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Batch harus 1-500 baris'; END IF;
 IF (SELECT count(*) FROM (SELECT DISTINCT transaction_type,channel,warehouse_key FROM jsonb_to_recordset(p_rows) x(transaction_type text,channel text,warehouse_key text)) scopes)<>1 THEN RAISE EXCEPTION 'Satu batch hanya untuk satu jenis/channel/gudang'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) x WHERE jsonb_typeof(x)<>'object' OR NOT (x ? 'variant_id' AND x ? 'location_id' AND x ? 'qty' AND x ? 'transaction_type' AND x ? 'channel' AND x ? 'warehouse_key' AND x ? 'notes') OR (x - ARRAY['variant_id','location_id','qty','transaction_type','channel','warehouse_key','order_ref','notes','transaction_date']::text[])<>'{}'::jsonb OR jsonb_typeof(x->'qty') IS DISTINCT FROM 'number') THEN RAISE EXCEPTION 'Tipe data baris tidak valid'; END IF;
 FOR r IN SELECT * FROM jsonb_to_recordset(p_rows) AS x(variant_id uuid,location_id uuid,qty numeric,transaction_type text,channel text,warehouse_key text,order_ref text,notes text,transaction_date text) LOOP
   IF r.variant_id IS NULL OR r.location_id IS NULL OR r.qty IS NULL OR r.qty<>trunc(r.qty) OR r.qty NOT BETWEEN 1 AND 100000 OR coalesce(r.order_ref<>trim(r.order_ref),false) OR length(coalesce(r.order_ref,''))>120 OR length(coalesce(r.notes,''))>500 THEN RAISE EXCEPTION 'Qty, referensi atau catatan tidak valid'; END IF;
   IF r.transaction_date IS NOT NULL AND r.transaction_date<>to_char((now() at time zone 'Asia/Jakarta')::date,'YYYY-MM-DD') THEN RAISE EXCEPTION 'Tanggal transaksi harus hari ini setelah cutover'; END IF;
   IF r.warehouse_key IS NULL OR r.warehouse_key NOT IN ('UTAMA','STORE') THEN RAISE EXCEPTION 'Gudang batch wajib dipilih'; END IF;
   w:=public.wms_outbound_batch_warehouse_v1(r.transaction_type,r.channel,r.warehouse_key);
   PERFORM public.wms_assert_outbound_location(r.location_id,r.transaction_type,r.channel);
   SELECT pv.sku,pv.is_non_sale INTO STRICT s FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id AND p.is_active JOIN public.locations l ON l.id=r.location_id JOIN public.stock_areas a ON a.id=l.area_id AND a.warehouse_id=w WHERE pv.id=r.variant_id AND pv.is_active;
   IF r.transaction_type='sale' AND coalesce(s.is_non_sale,false) THEN RAISE EXCEPTION 'SKU non-sale tidak boleh dijual: %',s.sku; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_rows) x(variant_id uuid,location_id uuid,channel text,transaction_type text,order_ref text) GROUP BY variant_id,location_id,lower(coalesce(channel,'')),transaction_type,nullif(lower(trim(order_ref)),'') HAVING count(*)>1) THEN RAISE EXCEPTION 'Baris SKU/rak/order duplikat; gabungkan qty'; END IF;
 IF EXISTS(SELECT 1 FROM (SELECT variant_id,location_id,sum(qty) qty FROM jsonb_to_recordset(p_rows) x(variant_id uuid,location_id uuid,qty numeric) GROUP BY 1,2) d LEFT JOIN public.inventory i ON i.variant_id=d.variant_id AND i.location_id=d.location_id WHERE i.id IS NULL OR i.qty_on_hand<d.qty) THEN RAISE EXCEPTION 'Total kebutuhan salah satu SKU/rak melebihi stok aktual'; END IF;
 -- Reject repeated order across earlier outbound transactions; batch may include multiple lines per order.
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_rows) x(order_ref text,channel text,transaction_type text) JOIN public.stock_movements m ON lower(trim(m.reference_no))=lower(x.order_ref) AND regexp_replace(lower(coalesce(m.sales_channel,'')),'[^a-z0-9]','','g')=regexp_replace(lower(coalesce(x.channel,'')),'[^a-z0-9]','','g') AND m.movement_type::text='outbound' WHERE trim(coalesce(x.order_ref,''))<>'' ) THEN RAISE EXCEPTION 'Nomor order/referensi sudah pernah diposting; cek histori'; END IF;
 SELECT sum(qty)::bigint INTO q FROM jsonb_to_recordset(p_rows) x(qty numeric);
 RETURN jsonb_build_object('lines',n,'qty',q,'phase',(SELECT phase FROM public.wms_runtime_state WHERE id=1),'validated',true);
END $function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_outbound_batch_warehouse_v1(text,text,text)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'e34e22da0b35e1e121fa0afc82e699ba91922554626c1b758a8d1f5a2dcac539'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_outbound_batch_warehouse_v1'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_outbound_batch_warehouse_v1(p_type text, p_channel text, p_warehouse text)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE k text; w uuid;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 IF p_type IS NULL OR p_type NOT IN ('sale','sample','giveaway','internal_use','other') THEN RAISE EXCEPTION 'Jenis transaksi tidak valid'; END IF;
 IF p_type='sale' THEN
   IF p_channel IS NULL OR p_channel NOT IN ('TikTok Shop','Shopee','Tokopedia','Lazada','Website','WhatsApp','Offline Store','Bazaar/Event','Wholesale/Reseller','Other') THEN RAISE EXCEPTION 'Sales channel tidak valid'; END IF;
   k:=public.wms_sale_warehouse_key(p_channel);
   IF k IS NULL OR (p_warehouse IS NOT NULL AND p_warehouse<>k) THEN RAISE EXCEPTION 'Gudang tidak sesuai channel'; END IF;
 ELSE
   IF p_channel IS NOT NULL THEN RAISE EXCEPTION 'Non-sale tidak boleh memiliki channel'; END IF;
   k:=p_warehouse;
 END IF;
 IF k IS NULL OR k NOT IN ('UTAMA','STORE') THEN RAISE EXCEPTION 'Gudang tidak valid'; END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses h ON h.id=c.warehouse_id AND h.is_active WHERE c.warehouse_key=k;
 IF public.wms_sc_lane(w) IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses gudang ditolak'; END IF;
 RETURN w;
END $function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_post_rack_transfer_v63(uuid,uuid,jsonb,text,text)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'd746603e330fe2e43ff04f7388852a4ddacaff5d46ec82a20f92732b4fce5ef8'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_post_rack_transfer_v63'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_post_rack_transfer_v63(p_request_id uuid, p_warehouse_id uuid, p_lines jsonb, p_reference text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE old_row public.wms_rack_transfer_batches_v63%ROWTYPE; r record; v_payload jsonb; v_result jsonb; v_moves jsonb:='[]'; v_ref text:=nullif(btrim(p_reference),''); v_note text:=nullif(btrim(p_notes),'');
BEGIN
 PERFORM public.wms_sc_lock();
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM public.wms_sc_active(p_warehouse_id);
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
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_post_return_v65(uuid,uuid,text,jsonb,text,text,text)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '86b3f0b0cc3bf38c66263b23424809687fd400f53b039510bab0336a51feabf7'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_post_return_v65'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_post_return_v65(p_request_id uuid, p_warehouse_id uuid, p_direction text, p_lines jsonb, p_reference text, p_reason text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE src record; origin public.wms_online_sources%ROWTYPE; receipt_id uuid; sales_id uuid; historic_cost numeric; j jsonb; old_batch public.wms_return_batches_v65%ROWTYPE; payload jsonb; result jsonb:='[]'::jsonb;
 v uuid; loc uuid; amount integer; expected integer; actual integer; after_qty integer; ver timestamptz; expected_ver timestamptz; inserted integer; movement bigint; qc text;
 ref text:=btrim(coalesce(p_reference,'')); why text:=btrim(coalesce(p_reason,'')); note text:=nullif(btrim(coalesce(p_notes,'')),'');
BEGIN
 PERFORM public.wms_sc_lock();
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_sc_active(p_warehouse_id);
 IF p_request_id IS NULL OR coalesce(p_direction,'') NOT IN ('IN','OUT') OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Request atau baris tidak valid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 OR length(ref) NOT BETWEEN 1 AND 100 OR length(coalesce(note,''))>500 OR (p_direction='IN' AND why NOT IN ('Return customer','Salah size / warna','Barang defect','Barang tidak sesuai','Gagal kirim / RTS','Komplain customer','Lainnya')) OR (p_direction='OUT' AND why NOT IN ('Return ke supplier','Barang defect','Barang reject','Salah produksi','Tidak sesuai PO','Kelebihan kirim','Lainnya')) OR (why='Lainnya' AND note IS NULL) THEN RAISE EXCEPTION 'Referensi, alasan, catatan atau baris tidak valid'; END IF;
 payload:=jsonb_build_object('warehouse',p_warehouse_id,'direction',p_direction,'lines',p_lines,'reference',ref,'reason',why,'notes',note);
 PERFORM pg_advisory_xact_lock(hashtextextended('wms_return_v65:'||p_request_id::text,0));
 SELECT * INTO old_batch FROM public.wms_return_batches_v65 b WHERE b.request_id=p_request_id;
 IF FOUND THEN
   IF old_batch.actor IS DISTINCT FROM auth.uid() OR old_batch.payload IS DISTINCT FROM payload THEN RAISE EXCEPTION 'Request ID sudah dipakai dengan data berbeda'; END IF;
   RETURN old_batch.result;
 END IF;
 PERFORM public.wms_require_live();
 FOR j IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
   IF jsonb_typeof(j) IS DISTINCT FROM 'object' OR jsonb_typeof(j->'quantity') IS DISTINCT FROM 'number' OR jsonb_typeof(j->'expected_qty') IS DISTINCT FROM 'number' OR coalesce(j->>'quantity','') !~ '^[1-9][0-9]{0,9}$' OR coalesce(j->>'expected_qty','') !~ '^(0|[1-9][0-9]{0,9})$' OR j->'confirmed' IS DISTINCT FROM 'true'::jsonb OR coalesce(j->>'qc','') NOT IN ('NORMAL','DEFECT','REJECT') OR NOT (j ? 'stock_version') OR coalesce(jsonb_typeof(j->'stock_version'),'') NOT IN ('string','null') THEN RAISE EXCEPTION 'Qty, QC atau konfirmasi fisik invalid'; END IF;
   v:=(j->>'variant_id')::uuid; loc:=(j->>'location_id')::uuid; amount:=(j->>'quantity')::integer; expected:=(j->>'expected_qty')::integer;
   IF v IS NULL OR loc IS NULL THEN RAISE EXCEPTION 'SKU dan rak wajib'; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_lines) e GROUP BY (e->>'variant_id')::uuid,(e->>'location_id')::uuid HAVING count(*)>1) THEN RAISE EXCEPTION 'Duplikat SKU dan rak'; END IF;
 IF p_direction='IN' THEN
   IF current_setting('transaction_isolation') <> 'read committed' THEN
     RAISE EXCEPTION 'Posting memerlukan READ COMMITTED';
   END IF;
   -- Stable source order before inventory locks. Each subsequent SELECT sees
   -- allocations committed by the previous lock holder at READ COMMITTED.
   FOR src IN
     SELECT (e->>'outbound_id')::uuid AS id, (e->>'variant_id')::uuid AS variant,
            sum((e->>'quantity')::integer) AS requested
     FROM jsonb_array_elements(p_lines) e GROUP BY 1,2 ORDER BY 1,2
   LOOP
     PERFORM 1 FROM public.stock_movements m
       JOIN public.locations l ON l.id=m.from_location_id JOIN public.stock_areas a ON a.id=l.area_id
       WHERE m.id=src.id AND a.warehouse_id=p_warehouse_id
       FOR UPDATE OF m FOR SHARE OF l,a;
     IF NOT FOUND THEN RAISE EXCEPTION 'Outbound tidak tersedia di gudang ini'; END IF;
     SELECT * INTO origin FROM public.wms_online_sources s
       WHERE s.id=src.id AND s.variant_id=src.variant AND s.warehouse_id=p_warehouse_id;
     IF NOT FOUND OR origin.needs_review OR src.requested>origin.quantity-origin.returned THEN
       RAISE EXCEPTION 'Periksa outbound, riwayat dan sisa retur';
     END IF;
   END LOOP;
 END IF;
 FOR j IN SELECT value FROM jsonb_array_elements(p_lines) ORDER BY (value->>'variant_id')::uuid,(value->>'location_id')::uuid LOOP
   v:=(j->>'variant_id')::uuid; loc:=(j->>'location_id')::uuid; amount:=(j->>'quantity')::integer; expected:=(j->>'expected_qty')::integer; expected_ver:=(j->>'stock_version')::timestamptz;
   SELECT upper(a.area_type::text) INTO qc FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE l.id=loc AND l.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id FOR SHARE OF l,a;
   IF qc IS NULL OR qc IS DISTINCT FROM j->>'qc' THEN RAISE EXCEPTION 'Rak atau QC tidak sesuai gudang'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id WHERE pv.id=v AND pv.is_active AND p.is_active) THEN RAISE EXCEPTION 'SKU tidak aktif'; END IF;
   inserted:=0;
   IF p_direction='IN' THEN
     INSERT INTO public.inventory(variant_id,location_id,qty_on_hand) VALUES(v,loc,0) ON CONFLICT(variant_id,location_id) DO NOTHING;
     GET DIAGNOSTICS inserted=ROW_COUNT;
   END IF;
   SELECT i.qty_on_hand,i.updated_at INTO actual,ver FROM public.inventory i WHERE i.variant_id=v AND i.location_id=loc FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Stok tidak cukup'; END IF;
   IF actual<>expected OR (inserted=1 AND expected_ver IS NOT NULL) OR (inserted=0 AND ver IS DISTINCT FROM expected_ver) THEN RAISE EXCEPTION 'Stok berubah sejak diperiksa; muat ulang'; END IF;
   IF p_direction='OUT' AND amount>actual THEN RAISE EXCEPTION 'Stok tidak cukup'; END IF;
   IF p_direction='IN' AND actual::bigint+amount>2147483647 THEN RAISE EXCEPTION 'Qty melebihi batas'; END IF;
   after_qty:=CASE WHEN p_direction='IN' THEN actual+amount ELSE actual-amount END;
   UPDATE public.inventory SET qty_on_hand=after_qty,updated_at=clock_timestamp() WHERE variant_id=v AND location_id=loc;
   INSERT INTO public.stock_movements(movement_type,variant_id,from_location_id,to_location_id,quantity,reason,reference_no,notes,created_by)
   VALUES ((CASE WHEN p_direction='IN' THEN 'return_in' ELSE 'return_out' END)::public.stock_movement_type,v,CASE WHEN p_direction='OUT' THEN loc END,CASE WHEN p_direction='IN' THEN loc END,amount,why,ref,note,auth.uid()) RETURNING movement_no,id INTO movement,receipt_id;
   IF p_direction='IN' THEN
     SELECT * INTO STRICT origin FROM public.wms_online_sources s WHERE s.id=(j->>'outbound_id')::uuid;
     sales_id:=NULL; historic_cost:=NULL;
     IF to_regclass('public.sales_transactions') IS NOT NULL THEN
       EXECUTE 'SELECT t.id,t.hpp_snapshot FROM public.sales_transactions t
                WHERE t.stock_movement_id=$1 AND t.variant_id=$2 AND t.quantity=$3 AND t.hpp_snapshot>=0'
         INTO sales_id,historic_cost USING origin.id,v,origin.quantity;
     END IF;
     INSERT INTO public.wms_online_returns(return_id,outbound_id,request_id,warehouse_id,quantity,qc,
       source_reference,source_channel,source_sales_id,source_hpp)
     VALUES (receipt_id,origin.id,p_request_id,p_warehouse_id,amount,qc,
       origin.reference_no,origin.sales_channel,sales_id,historic_cost);
   END IF;

   result:=result||jsonb_build_array(jsonb_build_object('variant_id',v,'location_id',loc,'qc',qc,'quantity',amount,'qty_after',after_qty,'new_movement_no',movement::text) || CASE WHEN p_direction='IN' THEN jsonb_build_object('outbound_id',origin.id,'outbound_no',origin.movement_no::text,'cost_status',CASE WHEN sales_id IS NULL THEN 'unavailable' ELSE 'historical' END) ELSE '{}'::jsonb END);
 END LOOP;
 result:=jsonb_build_object('request_id',p_request_id,'reference',ref,'direction',p_direction,'lines',result);
 INSERT INTO public.wms_return_batches_v65(request_id,warehouse_id,actor,payload,result) VALUES(p_request_id,p_warehouse_id,auth.uid(),payload,result);
 RETURN result;
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_rack_transfer_destinations_v63(uuid,uuid,uuid)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '1ebd84b9e482e957fdd53fd740b7befa292442d4e76ca8f783c9de5bb24ba718'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_rack_transfer_destinations_v63'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_rack_transfer_destinations_v63(p_warehouse_id uuid, p_variant_id uuid, p_from_location_id uuid)
 RETURNS TABLE(location_id uuid, location_code text, location_name text, area_code text, area_name text, current_qty integer, qty_on_hand integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_area uuid;
BEGIN
 PERFORM public.wms_sc_active(p_warehouse_id);
 SELECT l.area_id INTO STRICT v_area FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE l.id=p_from_location_id AND l.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id;
 IF p_variant_id IS NULL THEN RAISE EXCEPTION 'SKU wajib dipilih'; END IF;
 RETURN QUERY SELECT l.id,l.code,l.name,a.code,a.name,coalesce(i.qty_on_hand,0)::integer,coalesce(i.qty_on_hand,0)::integer FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id LEFT JOIN public.inventory i ON i.location_id=l.id AND i.variant_id=p_variant_id WHERE l.area_id=v_area AND l.id<>p_from_location_id AND l.is_active ORDER BY coalesce(i.qty_on_hand,0) DESC,l.code;
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_receive_inbound_document(uuid,uuid,text,date,text,text,jsonb)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '4ff4f7b22792edf56f1a9d4283e1f03efe8edcea753253a36b3804406f800a55'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_receive_inbound_document'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_receive_inbound_document(p_request_id uuid, p_vendor_id uuid, p_delivery_note text, p_received_date date, p_po_reference text, p_notes text, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_role text;
  v_sj text := nullif(btrim(p_delivery_note),'');
  v_sj_key text;
  v_po text := nullif(btrim(p_po_reference),'');
  v_notes text := nullif(btrim(p_notes),'');
  v_existing record;
  v_receipt text;
  v_line jsonb;
  v_qc_item jsonb;
  v_variant uuid;
  v_qty integer;
  v_line_expected integer;
  v_line_total bigint;
  v_doc_total bigint := 0;
  v_qc text;
  v_seen_qc text[];
  v_seen_variants uuid[] := ARRAY[]::uuid[];
  v_location uuid;
  v_area text;
  v_result_items jsonb;
  v_result_lines jsonb := '[]'::jsonb;
  v_item_count integer;
  v_move bigint;
  v_after integer;
  v_sku text;
  v_result jsonb;
BEGIN
 PERFORM public.wms_sc_lock();
  SELECT p.role::text INTO v_role FROM public.profiles p
  WHERE p.id=v_user AND p.is_active=true;
  IF coalesce(v_role,'') NOT IN ('owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff') THEN
    RAISE EXCEPTION 'Akses ditolak: pengguna tidak berhak menerima stok';
  END IF;
  IF p_request_id IS NULL OR p_vendor_id IS NULL OR p_received_date IS NULL
     OR v_sj IS NULL OR length(v_sj)>120 OR length(coalesce(v_po,''))>120
     OR length(coalesce(v_notes,''))>500 THEN
    RAISE EXCEPTION 'Dokumen Inbound tidak lengkap atau melebihi batas panjang';
  END IF;
  IF p_lines IS NULL OR coalesce(jsonb_typeof(p_lines),'') <> 'array' THEN
    RAISE EXCEPTION 'Daftar SKU harus array';
  END IF;
  IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Daftar SKU harus terdiri atas 1 sampai 200 SKU';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.wms_vendor_master vm
                 WHERE vm.id=p_vendor_id AND vm.is_active=true) THEN
    RAISE EXCEPTION 'Vendor tidak tersedia atau tidak aktif';
  END IF;
  v_sj_key := upper(regexp_replace(v_sj,'\s+',' ','g'));

  -- Retry request yang sama harus menghasilkan balasan identik tanpa movement baru.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  SELECT * INTO v_existing FROM public.wms_inbound_documents
  WHERE request_id=p_request_id;
  IF FOUND THEN
    IF (public.wms_sc_role() AND v_existing.warehouse_id IS DISTINCT FROM public.wms_sc_store()) OR v_existing.created_by IS DISTINCT FROM v_user
      OR v_existing.vendor_id IS DISTINCT FROM p_vendor_id
      OR v_existing.sj_key IS DISTINCT FROM v_sj_key
      OR v_existing.received_date IS DISTINCT FROM p_received_date
      OR v_existing.po_reference IS DISTINCT FROM v_po
      OR v_existing.notes IS DISTINCT FROM v_notes
      OR v_existing.request_lines IS DISTINCT FROM p_lines THEN
      RAISE EXCEPTION 'Request ID sudah dipakai untuk data berbeda';
    END IF;
    RETURN v_existing.result;
  END IF;

  -- Validasi seluruh SKU dan QC sebelum perubahan stok.
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    IF coalesce(jsonb_typeof(v_line),'')<>'object' THEN
      RAISE EXCEPTION 'Format baris SKU tidak valid';
    END IF;
    BEGIN
      v_variant:=(v_line->>'variant_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'ID SKU tidak valid';
    END;
    IF v_variant IS NULL OR v_variant=ANY(v_seen_variants) THEN
      RAISE EXCEPTION 'SKU kosong atau muncul dua kali dalam satu Surat Jalan';
    END IF;
    v_seen_variants:=array_append(v_seen_variants,v_variant);
    IF NOT EXISTS (SELECT 1 FROM public.product_variants WHERE id=v_variant) THEN
      RAISE EXCEPTION 'SKU tidak ditemukan';
    END IF;
    IF coalesce(jsonb_typeof(v_line->'total_qty'),'')<>'number'
       OR coalesce(v_line->>'total_qty','') !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'Jumlah SKU harus bilangan bulat positif';
    END IF;
    v_line_expected:=(v_line->>'total_qty')::integer;
    IF coalesce(jsonb_typeof(v_line->'items'),'')<>'array' THEN
      RAISE EXCEPTION 'QC SKU harus berupa array';
    END IF;
    v_item_count:=jsonb_array_length(v_line->'items');
    IF v_item_count NOT BETWEEN 1 AND 3 THEN
      RAISE EXCEPTION 'Setiap SKU wajib memiliki 1-3 kategori QC';
    END IF;
    v_seen_qc:=ARRAY[]::text[];
    v_line_total:=0;
    FOR v_qc_item IN SELECT value FROM jsonb_array_elements(v_line->'items') LOOP
      v_qc:=upper(coalesce(v_qc_item->>'qc',''));
      IF v_qc NOT IN ('NORMAL','DEFECT','REJECT') OR v_qc=ANY(v_seen_qc) THEN
        RAISE EXCEPTION 'Kategori QC tidak valid atau berulang';
      END IF;
      v_seen_qc:=array_append(v_seen_qc,v_qc);
      IF coalesce(jsonb_typeof(v_qc_item->'qty'),'')<>'number'
         OR coalesce(v_qc_item->>'qty','') !~ '^[1-9][0-9]{0,8}$' THEN
        RAISE EXCEPTION 'Jumlah QC wajib bilangan bulat positif';
      END IF;
      v_qty:=(v_qc_item->>'qty')::integer;
      v_line_total:=v_line_total+v_qty;
      BEGIN
        v_location:=(v_qc_item->>'location_id')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'ID lokasi QC tidak valid';
      END;
      IF v_location IS NULL THEN RAISE EXCEPTION 'Lokasi QC wajib'; END IF;
      SELECT upper(sa.code) INTO v_area
      FROM public.locations loc JOIN public.stock_areas sa ON sa.id=loc.area_id
      WHERE loc.id=v_location AND loc.is_active=true;
      IF v_area IS DISTINCT FROM v_qc THEN
        RAISE EXCEPTION 'Rak tujuan salah untuk area QC %',v_qc;
      END IF;
    END LOOP;
    IF v_line_total<>v_line_expected THEN
      RAISE EXCEPTION 'Total hasil QC (%) tidak sama dengan jumlah SKU (%)',v_line_total,v_line_expected;
    END IF;
    -- Data V4.3K/L tidak menyimpan vendor. Demi keamanan blokir SKU+SJ lama,
    -- termasuk bila vendor baru berbeda (data historis harus diklarifikasi Admin).
    IF EXISTS (
      SELECT 1 FROM public.wms_inbound_qc_batches b
      WHERE b.variant_id=v_variant
      AND upper(regexp_replace(btrim(coalesce(b.reference_no,'')),'\s+',' ','g'))=v_sj_key
    ) THEN
      RAISE EXCEPTION 'SKU % dan Surat Jalan % sudah tercatat melalui Inbound lama',v_variant,v_sj;
    END IF;
    v_doc_total:=v_doc_total+v_line_expected;
  END LOOP;

  v_receipt:='IND-'||to_char(now() at time zone 'Asia/Jakarta','YYYYMMDD')||'-'||upper(left(replace(p_request_id::text,'-',''),12));
  -- Unique (vendor_id,sj_key) dipasang sebelum movement; dua request bersamaan aman.
  INSERT INTO public.wms_inbound_documents(
    request_id,receipt_no,vendor_id,sj_number,sj_key,received_date,
    po_reference,notes,request_lines,result,created_by
  ) VALUES(
    p_request_id,v_receipt,p_vendor_id,v_sj,v_sj_key,p_received_date,
    v_po,v_notes,p_lines,'{}'::jsonb,v_user
  );

  -- Semua movement dalam transaksi database yang sama; satu error = semuanya rollback.
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_variant:=(v_line->>'variant_id')::uuid;
    v_line_expected:=(v_line->>'total_qty')::integer;
    SELECT pv.sku INTO v_sku FROM public.product_variants pv WHERE pv.id=v_variant;
    v_result_items:='[]'::jsonb;
    FOR v_qc_item IN SELECT value FROM jsonb_array_elements(v_line->'items') LOOP
      v_qc:=upper(v_qc_item->>'qc');
      v_qty:=(v_qc_item->>'qty')::integer;
      v_location:=(v_qc_item->>'location_id')::uuid;
      v_move:=NULL;
      SELECT s.new_movement_no,s.destination_qty_after INTO v_move,v_after
      FROM public.receive_inbound_stock(
        v_variant,v_location,v_qty,v_sj,
        concat_ws(' | ',v_notes,'Dokumen Multi-SKU '||v_receipt,'Vendor '||p_vendor_id::text)
      ) s;
      IF v_move IS NULL THEN RAISE EXCEPTION 'Gagal membuat movement untuk SKU %, QC %',v_sku,v_qc; END IF;
      v_result_items:=v_result_items||jsonb_build_array(jsonb_build_object(
        'qc',v_qc,'qty',v_qty,'location_id',v_location,
        'movement_no',v_move,'destination_qty_after',v_after
      ));
    END LOOP;
    INSERT INTO public.wms_inbound_document_lines(
      document_request_id,variant_id,total_qty,qc_items,result
    ) VALUES(p_request_id,v_variant,v_line_expected,v_line->'items',v_result_items);
    v_result_lines:=v_result_lines||jsonb_build_array(jsonb_build_object(
      'variant_id',v_variant,'sku',v_sku,'total_qty',v_line_expected,'items',v_result_items
    ));
  END LOOP;

  v_result:=jsonb_build_object(
    'request_id',p_request_id,'receipt_no',v_receipt,'vendor_id',p_vendor_id,
    'sj_number',v_sj,'line_count',jsonb_array_length(p_lines),
    'total_qty',v_doc_total,'lines',v_result_lines
  );
  UPDATE public.wms_inbound_documents SET result=v_result WHERE request_id=p_request_id;
  RETURN v_result;
END;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_receive_transfer(uuid,jsonb)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '59f3aa755c1fc2d5b89eea8ccb9a16f7d4b2c152c62b0872275081a0f01525cb'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_receive_transfer'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_receive_transfer(p_transfer_id uuid, p_destinations jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    d record;
    r record;
    v_rack uuid;
    v_move bigint;
BEGIN
    PERFORM public.wms_require_live();

    SELECT * INTO STRICT d
    FROM public.wms_interwarehouse_transfers
    WHERE id=p_transfer_id
    FOR UPDATE;

    PERFORM public.wms_sc_active(
        d.destination_warehouse_id
    );

    IF d.status='RECEIVED' THEN
        IF d.received_payload IS DISTINCT FROM p_destinations THEN
            RAISE EXCEPTION 'Transfer sudah diterima';
        END IF;

        RETURN jsonb_build_object(
            'transfer_no',d.transfer_no,
            'status','RECEIVED'
        );
    END IF;

    IF jsonb_typeof(p_destinations)
        IS DISTINCT FROM 'array'
    THEN
        RAISE EXCEPTION 'Rak tujuan wajib diisi';
    END IF;

    IF jsonb_array_length(p_destinations)<>(
        SELECT count(*)
        FROM public.wms_interwarehouse_transfer_lines
        WHERE transfer_id=p_transfer_id
    ) OR EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_destinations)
            AS x(line_id uuid,to_location_id uuid)
        GROUP BY x.line_id
        HAVING count(*)>1
    ) THEN
        RAISE EXCEPTION 'Daftar penerimaan tidak lengkap';
    END IF;

    FOR r IN
        SELECT *
        FROM public.wms_interwarehouse_transfer_lines
        WHERE transfer_id=p_transfer_id
        ORDER BY variant_id,id
    LOOP

        SELECT x.to_location_id INTO v_rack
        FROM jsonb_to_recordset(p_destinations)
            AS x(line_id uuid,to_location_id uuid)
        WHERE x.line_id=r.id;

        IF NOT EXISTS (
            SELECT 1
            FROM public.locations l
            JOIN public.stock_areas a ON a.id=l.area_id
            WHERE l.id=v_rack
              AND l.is_active
              AND a.is_active
              AND a.warehouse_id=d.destination_warehouse_id
              AND upper(a.area_type::text)=r.qc
        ) THEN
            RAISE EXCEPTION
                'Rak tujuan salah gudang atau kategori QC';
        END IF;

        INSERT INTO public.inventory AS i(
            variant_id,location_id,qty_on_hand,updated_at
        )
        VALUES(r.variant_id,v_rack,r.qty,now())
        ON CONFLICT(variant_id,location_id)
        DO UPDATE SET
            qty_on_hand=i.qty_on_hand+EXCLUDED.qty_on_hand,
            updated_at=now();

        INSERT INTO public.stock_movements(
            movement_type,variant_id,
            from_location_id,to_location_id,
            quantity,reason,reference_no,created_by
        )
        VALUES(
            'transfer',r.variant_id,
            NULL,v_rack,r.qty,
            'Inter-Warehouse Receipt',
            d.transfer_no,auth.uid()
        )
        RETURNING movement_no INTO v_move;

        UPDATE public.wms_interwarehouse_transfer_lines
        SET to_location_id=v_rack,
            receive_movement_no=v_move
        WHERE id=r.id;

    END LOOP;

    UPDATE public.wms_interwarehouse_transfers
    SET status='RECEIVED',
        received_payload=p_destinations,
        received_by=auth.uid(),
        received_at=now()
    WHERE id=p_transfer_id;

    RETURN jsonb_build_object(
        'transfer_no',d.transfer_no,
        'status','RECEIVED'
    );
END;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_return_capability_v65(uuid)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '4b5155db892f1ea4f09f247455756db0c76aa5dd1a8d5473044883297ce15cdb'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_return_capability_v65'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_return_capability_v65(p_warehouse_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r text; ph text; ok boolean;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff','viewer']::public.app_user_role[]);
 SELECT role::text INTO r FROM public.profiles WHERE id=auth.uid();
 SELECT phase INTO ph FROM public.wms_runtime_state WHERE id=1;
 ok:=r IN ('owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff') AND public.wms_sc_lane(p_warehouse_id) AND EXISTS(SELECT 1 FROM public.warehouses w WHERE w.id=p_warehouse_id AND w.is_active);
 RETURN jsonb_build_object('version','V6.5','phase',ph,'can_return',coalesce(ok,false));
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_return_racks_v65(uuid,uuid,boolean)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'cc700e657682197ae66320fbcf94f77fd0c71c0dab8faf61c49182bda8143305'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_return_racks_v65'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_return_racks_v65(p_warehouse_id uuid, p_variant_id uuid, p_positive_only boolean DEFAULT false)
 RETURNS TABLE(location_id uuid, location_code text, area_code text, qc text, current_qty integer, stock_version text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_sc_active(p_warehouse_id);
 IF NOT EXISTS(SELECT 1 FROM public.product_variants v JOIN public.products p ON p.id=v.product_id WHERE v.id=p_variant_id AND v.is_active AND p.is_active) THEN RAISE EXCEPTION 'SKU tidak aktif'; END IF;
 RETURN QUERY SELECT l.id,l.code,a.code,upper(a.area_type::text),coalesce(i.qty_on_hand,0),i.updated_at::text
 FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id
 LEFT JOIN public.inventory i ON i.location_id=l.id AND i.variant_id=p_variant_id
 WHERE l.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id AND (NOT coalesce(p_positive_only,false) OR coalesce(i.qty_on_hand,0)>0)
 ORDER BY coalesce(i.qty_on_hand,0) DESC,a.code,l.code,l.id;
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_scoped_racks(uuid,uuid,text,boolean)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '69ac3c3335fa5c5d484892d7d1e76c75d18d45771ee6e2a66d9fe6232ba35fe9'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_scoped_racks'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_scoped_racks(p_warehouse_id uuid, p_variant_id uuid, p_area_code text DEFAULT NULL::text, p_positive_only boolean DEFAULT false)
 RETURNS TABLE(location_id uuid, location_code text, location_name text, area_code text, area_name text, current_qty integer, qty_on_hand integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    PERFORM public.assert_wms_role(
        ARRAY[
            'owner','admin',
            'warehouse_manager','operational_manager','sales_coordinator','warehouse_staff'
        ]::public.app_user_role[]
    );

    PERFORM public.wms_sc_active(
        p_warehouse_id
    );

    IF p_variant_id IS NULL THEN
        RAISE EXCEPTION 'SKU wajib dipilih';
    END IF;

    IF p_area_code IS NOT NULL
       AND upper(trim(p_area_code))
           NOT IN ('NORMAL','DEFECT','REJECT')
    THEN
        RAISE EXCEPTION 'Area QC tidak valid';
    END IF;

    RETURN QUERY
    SELECT
        l.id,l.code,l.name,a.code,a.name,
        coalesce(i.qty_on_hand,0)::integer,
        coalesce(i.qty_on_hand,0)::integer
    FROM public.locations l
    JOIN public.stock_areas a
        ON a.id=l.area_id
    LEFT JOIN public.inventory i
        ON i.location_id=l.id
       AND i.variant_id=p_variant_id
    WHERE a.warehouse_id=p_warehouse_id
      AND a.is_active
      AND l.is_active
      AND (
          p_area_code IS NULL
          OR upper(a.area_type::text)=upper(trim(p_area_code))
      )
      AND (
          NOT p_positive_only
          OR coalesce(i.qty_on_hand,0)>0
      )
    ORDER BY a.code,l.code;
END;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_search_return_skus_v65(uuid,text,integer,boolean)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'e0a60b0a170072bc1a77db75d5ddf5ba07c1155cb01d5581e2ed88e87dfcefd0'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_search_return_skus_v65'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_search_return_skus_v65(p_warehouse_id uuid, p_search text, p_limit integer DEFAULT 30, p_positive_only boolean DEFAULT false)
 RETURNS TABLE(variant_id uuid, sku text, product_code text, product_name text, brand text, color text, size text, total_qty bigint, rack_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q text:=lower(btrim(coalesce(p_search,'')));
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_sc_active(p_warehouse_id);
 IF q='' OR length(q)>100 THEN RETURN; END IF;
 RETURN QUERY SELECT pv.id,pv.sku,p.product_code,p.name,p.brand,pv.color,pv.size,coalesce(z.qty,0)::bigint,coalesce(z.racks,0)::bigint
 FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id
 LEFT JOIN LATERAL (SELECT sum(i.qty_on_hand)::bigint qty,count(*)::bigint racks FROM public.inventory i JOIN public.locations l ON l.id=i.location_id AND l.is_active JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND a.warehouse_id=p_warehouse_id WHERE i.variant_id=pv.id AND i.qty_on_hand>0) z ON true
 WHERE pv.is_active AND p.is_active AND (NOT coalesce(p_positive_only,false) OR coalesce(z.qty,0)>0) AND (strpos(lower(pv.sku),q)>0 OR strpos(lower(p.product_code),q)>0 OR strpos(lower(p.name),q)>0 OR strpos(lower(coalesce(pv.color,'')),q)>0)
 ORDER BY CASE WHEN lower(pv.sku)=q THEN 0 WHEN strpos(lower(pv.sku),q)=1 THEN 1 WHEN strpos(lower(pv.sku),q)>0 THEN 2 ELSE 3 END,pv.sku,pv.id LIMIT least(greatest(coalesce(p_limit,30),1),50);
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_search_transfer_skus_v63(uuid,text,integer,boolean)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '029520406c8cde34df7c7bc626e49321e00c96e206b9869ad52677c750406e8c'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_search_transfer_skus_v63'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_search_transfer_skus_v63(p_warehouse_id uuid, p_search text, p_limit integer DEFAULT 30, p_positive_only boolean DEFAULT true)
 RETURNS TABLE(variant_id uuid, sku text, product_code text, product_name text, brand text, color text, size text, total_qty bigint, rack_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q text:=lower(btrim(coalesce(p_search,'')));
BEGIN
 PERFORM public.wms_sc_active(p_warehouse_id);
 IF q='' OR length(q)>100 THEN RETURN; END IF;
 RETURN QUERY SELECT pv.id,pv.sku::text,p.product_code::text,p.name::text,p.brand::text,pv.color::text,pv.size::text,coalesce(z.qty,0)::bigint,coalesce(z.racks,0)::bigint
 FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id
 LEFT JOIN LATERAL (SELECT sum(i.qty_on_hand)::bigint qty,count(*)::bigint racks FROM public.inventory i JOIN public.locations l ON l.id=i.location_id AND l.is_active JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND a.warehouse_id=p_warehouse_id WHERE i.variant_id=pv.id AND i.qty_on_hand>0) z ON true
 WHERE (NOT coalesce(p_positive_only,true) OR coalesce(z.qty,0)>0) AND (strpos(lower(pv.sku),q)>0 OR strpos(lower(p.product_code),q)>0 OR strpos(lower(p.name),q)>0 OR strpos(lower(coalesce(pv.color,'')),q)>0)
 ORDER BY CASE WHEN lower(pv.sku)=q THEN 0 WHEN strpos(lower(pv.sku),q)=1 THEN 1 WHEN strpos(lower(pv.sku),q)>0 THEN 2 ELSE 3 END,pv.sku,pv.id LIMIT least(greatest(coalesce(p_limit,30),1),50);
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_transfer_capability_v63()'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '26e77592734980b7bea46cf7ab0d505a741cb4eaa3de5842aab12f8888c2c032'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_transfer_capability_v63'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_transfer_capability_v63()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff']::public.app_user_role[]);
 RETURN jsonb_build_object('version','6.3.1','ready',true);
END;$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_control_state()'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'dc690db0fbd65a3740b1f89fce337cce58cf5f25f9790a63ec9e22a8aaf6154f'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_control_state'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_control_state()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_role text;
    v_admin boolean;
BEGIN
 IF EXISTS(SELECT FROM public.profiles WHERE id=auth.uid() AND is_active AND role::text='sales_coordinator') THEN
  RETURN jsonb_build_object('role','sales_coordinator','phase',(SELECT phase FROM public.wms_runtime_state WHERE id=1),
    'warehouses',(SELECT jsonb_agg(jsonb_build_object('id',w.id,'key',c.warehouse_key,'name',w.name,'is_active',w.is_active,'can_operate',public.wms_sc_lane(w.id)))
    FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id WHERE c.warehouse_key='STORE'));
 END IF;
    PERFORM public.assert_wms_role(
        ARRAY[
            'owner','admin',
            'warehouse_manager','operational_manager','warehouse_staff','viewer'
        ]::public.app_user_role[]
    );

    SELECT role::text INTO v_role
    FROM public.profiles WHERE id=auth.uid();

    v_admin:=v_role IN ('owner','admin');

    RETURN jsonb_build_object(
        'role',v_role,
        'phase',(
            SELECT phase
            FROM public.wms_runtime_state WHERE id=1
        ),
        'warehouses',(
            SELECT jsonb_agg(
                jsonb_build_object(
                    'id',w.id,
                    'key',c.warehouse_key,
                    'name',w.name,
                    'is_active',w.is_active,
                    'can_operate',public.wms_can_operate(w.id),
                    'qty',(
                        SELECT coalesce(sum(i.qty_on_hand),0)
                        FROM public.inventory i
                        JOIN public.locations l
                          ON l.id=i.location_id
                        JOIN public.stock_areas a
                          ON a.id=l.area_id
                        WHERE a.warehouse_id=w.id
                    )
                )
                ORDER BY c.warehouse_key DESC
            )
            FROM public.wms_warehouse_config c
            JOIN public.warehouses w ON w.id=c.warehouse_id
        ),
        'in_transit',(
            SELECT coalesce(sum(l.qty-l.partial_received_qty),0)
            FROM public.wms_interwarehouse_transfer_lines l
            JOIN public.wms_interwarehouse_transfers t
              ON t.id=l.transfer_id
            WHERE t.status='IN_TRANSIT'
        ),
        'open_opnames',(
            SELECT count(*)
            FROM public.stock_opname_sessions
            WHERE status NOT IN ('finalized','cancelled')
        ),
        'staff',CASE WHEN v_admin THEN (
            SELECT coalesce(jsonb_agg(
                jsonb_build_object(
                    'id',p.id,
                    'name',p.full_name,
                    'role',p.role,
                    'is_active',p.is_active,
                    'warehouse_ids',(
                        SELECT coalesce(
                            jsonb_agg(sw.warehouse_id),
                            '[]'::jsonb
                        )
                        FROM public.wms_staff_warehouses sw
                        WHERE sw.profile_id=p.id
                    )
                )
                ORDER BY p.full_name,p.id
            ),'[]'::jsonb)
            FROM public.profiles p
            WHERE p.role::text IN (
                'warehouse_staff','warehouse_manager'
            )
        ) ELSE '[]'::jsonb END,
        'latest_batch',CASE WHEN v_admin THEN (
            SELECT jsonb_build_object(
                'batch_id',b.id,
                'status',b.status,
                'preview',b.preview,
                'created_at',b.created_at
            )
            FROM public.wms_opening_batches b
            ORDER BY
                CASE WHEN b.status='APPLIED'
                    THEN 0 ELSE 1 END,
                b.created_at DESC
            LIMIT 1
        ) ELSE NULL END
    );
END;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_transfer_list()'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'a18ddf525b9ff97176d29b7e8e4084db126026da7f5470384a3781a7bb7f36ff'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_transfer_list'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_transfer_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    PERFORM public.assert_wms_role(
        ARRAY[
            'owner','admin',
            'warehouse_manager','operational_manager','warehouse_staff','sales_coordinator'
        ]::public.app_user_role[]
    );

    RETURN coalesce((
        SELECT jsonb_agg(
            to_jsonb(d)
            ORDER BY d.dispatched_at DESC
        )
        FROM (
            SELECT
                t.id,t.transfer_no,t.status,
                t.source_warehouse_id,
                t.destination_warehouse_id,
                sw.name AS source_name,
                dw.name AS destination_name,
                t.dispatched_at,t.received_at,t.notes,
                public.wms_sc_lane(
                    t.destination_warehouse_id
                ) AS can_receive,
                (
                    SELECT jsonb_agg(
                        jsonb_build_object(
                            'line_id',l.id,
                            'variant_id',l.variant_id,
                            'sku',pv.sku,
                            'qc',l.qc,
                            'qty',l.qty,'remaining_qty', CASE WHEN t.status='IN_TRANSIT' THEN l.qty-l.partial_received_qty ELSE 0 END,'received_qty', CASE WHEN t.status='RECEIVED' THEN l.qty ELSE l.partial_received_qty END,
                            'from_rack',fl.code,
                            'to_rack',tl.code
                        )
                        ORDER BY pv.sku,l.id
                    )
                    FROM public.wms_interwarehouse_transfer_lines l
                    JOIN public.product_variants pv
                      ON pv.id=l.variant_id
                    JOIN public.locations fl
                      ON fl.id=l.from_location_id
                    LEFT JOIN public.locations tl
                      ON tl.id=l.to_location_id
                    WHERE l.transfer_id=t.id
                ) AS lines
            FROM public.wms_interwarehouse_transfers t
            JOIN public.warehouses sw
              ON sw.id=t.source_warehouse_id
            JOIN public.warehouses dw
              ON dw.id=t.destination_warehouse_id
            WHERE public.wms_sc_lane(
                t.source_warehouse_id
            ) OR public.wms_sc_lane(
                t.destination_warehouse_id
            )
            ORDER BY
                CASE WHEN t.status='IN_TRANSIT'
                    THEN 0 ELSE 1 END,
                t.dispatched_at DESC
            LIMIT 200
        ) d
    ),'[]'::jsonb);
END;
$function$;
DO $pre$ BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '4c30344df38e95a1c66921af0448f79bd5258d1133810c30405408afdea3e418'
 THEN RAISE EXCEPTION 'Baseline berubah: wms_pos_store_v1'; END IF;
 END $pre$;

CREATE OR REPLACE FUNCTION public.wms_pos_store_v1(op text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
 deal jsonb; detail jsonb; prior_qty int; credit bigint;
 points bigint; spend bigint; earned bigint; gross bigint; member boolean:=false;
 wh uuid; actor_id uuid:=auth.uid(); cfg public.pos_store_control%ROWTYPE;
 tel text; dob text; cust uuid; req uuid; old public.pos_store_sales%ROWTYPE;
 line jsonb; item record; moved record; total bigint:=0; paid bigint; pay text; proof text;
 amount integer; receipt_lines jsonb:='[]'; result jsonb;
 receipt_at timestamptz; receipt_day date; receipt_seq bigint; public_receipt_no text;
 who text; added_pos boolean; added_checkout boolean; sc_correction boolean:=false; cashier_name text; supervisor_ok boolean; manager boolean; sid uuid; till public.pos_till_shifts%ROWTYPE;
 evt public.pos_till_log%ROWTYPE; job public.pos_till_cases%ROWTYPE;
 style jsonb; stamp text; breakdown jsonb; debit_edc jsonb; expected bigint; counted bigint; rec jsonb;
 parts jsonb; repl jsonb; diff bigint; original uuid; ret uuid; dest uuid; doc jsonb; lin jsonb; src record;
 units integer; quality text; target uuid; memo text; hist jsonb; newitem jsonb; orig_line jsonb;
BEGIN
 SELECT role::text, nullif(left(btrim(regexp_replace(coalesce(full_name,''),'[[:cntrl:]]',' ','g')),80),'')
 INTO STRICT who,cashier_name FROM public.profiles WHERE id=actor_id AND is_active FOR SHARE;
 manager:=who IN ('owner','admin');
 supervisor_ok:=manager OR who='operational_manager';
 IF who IS NULL OR who NOT IN ('owner','admin','operational_manager','warehouse_manager','warehouse_staff','sales_coordinator')
   OR (supervisor_ok AND public.wms_v675_financial_read() IS NOT TRUE) THEN RAISE EXCEPTION 'Akses POS ditolak'; END IF;
 SELECT c.warehouse_id INTO STRICT wh FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active FOR SHARE OF c,w;
 added_pos:=public.wms_store_access_allowed(wh,'pos_view');
 added_checkout:=public.wms_store_access_allowed(wh,'pos_checkout');
 IF who='sales_coordinator' THEN
   IF NOT added_pos THEN RAISE EXCEPTION 'Akses Kasir Store belum diberikan'; END IF;
   PERFORM public.wms_store_access_lock(wh,'pos_view');
   IF op IS NULL OR op NOT IN ('access','search','open','summary','status','checkout','close','history','find','create')
   THEN RAISE EXCEPTION 'Operasi kasir tidak diizinkan'; END IF;
   IF op IN ('open','close','checkout','find','create') THEN PERFORM public.wms_store_access_lock(wh,'pos_checkout'); END IF;
   sc_correction:=EXISTS(SELECT 1 FROM public.wms_staff_warehouses sw WHERE sw.profile_id=actor_id AND sw.warehouse_id=wh);
 ELSIF who='operational_manager' AND added_pos THEN
   IF NOT EXISTS(SELECT 1 FROM public.wms_staff_warehouses sw WHERE sw.profile_id=actor_id AND sw.warehouse_id=wh FOR SHARE) THEN
    PERFORM public.wms_store_access_lock(wh,'pos_view');
    IF op IS NULL OR op NOT IN ('access','search','open','summary','status','checkout','close','history','find','create') THEN RAISE EXCEPTION 'Operasi kasir tidak diizinkan'; END IF;
    IF op IN ('open','close','checkout','find','create') THEN PERFORM public.wms_store_access_lock(wh,'pos_checkout'); END IF;
    supervisor_ok:=false;
   ELSE
    PERFORM public.wms_assert_warehouse_active(wh);
   END IF;
 ELSE
   PERFORM public.wms_assert_warehouse_active(wh);
   IF public.wms_can_operate(wh) IS NOT TRUE THEN RAISE EXCEPTION 'Akses STORE ditolak'; END IF;
   IF NOT manager THEN
     PERFORM 1 FROM public.wms_staff_warehouses sw WHERE sw.profile_id=actor_id AND sw.warehouse_id=wh FOR SHARE;
     IF NOT FOUND THEN RAISE EXCEPTION 'Penugasan STORE wajib'; END IF;
   END IF;
 END IF;
 SELECT * INTO STRICT cfg FROM public.pos_store_control WHERE singleton FOR SHARE;
 SELECT * INTO till FROM public.pos_till_shifts t WHERE t.cashier=actor_id AND t.wh_id=wh AND t.closed IS NULL;
 sid:=till.id;
 SELECT s.style INTO style FROM public.pos_till_settings s WHERE s.wh_id=wh;
 style:=coalesce(style,'{"logo":true,"header":"OFFLINE STORE","footer":"Terima kasih sudah belanja!"}'::jsonb);
 IF op='access' THEN RETURN jsonb_build_object('store',wh,'sales',cfg.sales AND (who<>'sales_coordinator' OR added_checkout)
  AND (who<>'operational_manager' OR supervisor_ok OR added_checkout),'sc_correction',sc_correction,'promo_live',cfg.promo_live AND cfg.sales,'staff_payments',cfg.sales AND cfg.staff_payments,
 'crm',cfg.crm AND (who<>'sales_coordinator' OR added_checkout) AND (supervisor_ok OR (cfg.sales AND NOT cfg.loyalty)),'loyalty',cfg.loyalty AND supervisor_ok,'earn_step',cfg.earn_step,'redeem_value',cfg.redeem_value,
 'manager',manager,'supervisor',supervisor_ok,'shift',sid,'cashier_name',cashier_name,'style',style,'reversals',cfg.sales AND cfg.store_reversals); END IF;
 IF (p->>'store')::uuid IS DISTINCT FROM wh THEN RAISE EXCEPTION 'Gudang berubah'; END IF;
 IF NOT supervisor_ok AND (op='join' OR (op IN ('find','create') AND NOT (cfg.sales AND cfg.crm AND NOT cfg.loyalty))) THEN
   RAISE EXCEPTION 'CRM terkunci';
 END IF;
 IF op='history' THEN
   RETURN (SELECT coalesce(jsonb_agg(h.outcome ORDER BY h.at_time DESC),'[]') FROM
     (SELECT e.outcome,e.at_time FROM public.pos_till_log e WHERE e.wh_id=wh AND (supervisor_ok OR e.actor_id=auth.uid())
      AND e.action IN ('checkout','execute','close') AND (nullif(btrim(p->>'id'),'') IS NULL OR
        CASE WHEN btrim(p->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN e.id=btrim(p->>'id')::uuid
          WHEN btrim(p->>'id') ~* '^POS-STORE-[0-9]{8}-[0-9]{4,19}$' THEN e.id=(
           SELECT sale.request_id FROM public.pos_store_sales sale
           WHERE sale.warehouse_id=wh AND sale.receipt ? 'receipt_no' AND sale.receipt->>'receipt_no'=upper(btrim(p->>'id')))
          ELSE false END)
      ORDER BY e.at_time DESC LIMIT 50) h);
 END IF;
 IF op='queue' THEN
   RETURN (SELECT coalesce(jsonb_agg(to_jsonb(c)-'requester'-'supervisor'||jsonb_build_object('mine',c.requester=actor_id,'method',s.receipt->>'method')),'[]')
     FROM public.pos_till_cases c JOIN public.pos_store_sales s ON s.request_id=c.sale_id
     WHERE s.warehouse_id=wh AND (supervisor_ok OR c.requester=actor_id) AND c.status IN ('Menunggu','Disetujui'));
 END IF;
 IF op='racks' THEN
   RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('location',l.id,'rack',l.code,'qc',upper(a.area_type::text)) ORDER BY l.code),'[]')
    FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE a.warehouse_id=wh AND a.is_active AND l.is_active AND upper(a.area_type::text) IN ('NORMAL','DEFECT','REJECT'));
 END IF;
 IF op IN ('status','open','close','request','approve','decline','execute','settings','checkout','summary') THEN
   IF op<>'summary' THEN
     req:=(p->>'request')::uuid;
     IF req IS NULL THEN RAISE EXCEPTION 'Request wajib'; END IF;
     stamp:=encode(sha256(convert_to(p::text,'UTF8')),'hex');
     IF op='status' THEN
       IF NOT pg_try_advisory_xact_lock(hashtextextended('pos:'||req::text,0)) THEN RETURN '{"status":"unknown"}'; END IF;
     ELSE
       PERFORM pg_advisory_xact_lock(hashtextextended('pos:'||req::text,0));
     END IF;
     IF op='checkout' OR (op='status' AND p->>'action'='checkout') THEN
       IF op='checkout' AND current_setting('transaction_isolation')<>'read committed' THEN
         RAISE EXCEPTION 'Isolasi checkout tidak sah';
       END IF;
       SELECT jsonb_build_object('request',req,'status','cancel_'||c.state) INTO result
       FROM public.pos_checkout_cancel_requests c
       WHERE c.request_id=req AND c.warehouse_id=wh AND c.cashier_id=actor_id AND c.state IN ('pending','cancelled')
        AND c.fingerprint=CASE WHEN op='checkout' THEN stamp
          ELSE encode(sha256(convert_to((p->'payload')::text,'UTF8')),'hex') END;
       IF FOUND THEN RETURN result; END IF;
       IF EXISTS(SELECT FROM public.pos_checkout_cancel_requests c WHERE c.request_id=req AND c.state IN ('pending','cancelled')) THEN
         RAISE EXCEPTION 'Konflik request';
       END IF;
     END IF;
     SELECT * INTO evt FROM public.pos_till_log e WHERE e.id=req;
     IF FOUND THEN
       IF evt.actor_id<>actor_id OR evt.wh_id<>wh OR evt.action IS DISTINCT FROM (CASE WHEN op='status' THEN p->>'action' ELSE op END)
          OR evt.fingerprint IS DISTINCT FROM (CASE WHEN op='status' THEN encode(sha256(convert_to((p->'payload')::text,'UTF8')),'hex') ELSE stamp END)
       THEN RAISE EXCEPTION 'Konflik request'; END IF;
       RETURN evt.outcome;
     END IF;
     IF op='status' THEN RETURN '{"status":"unknown"}'; END IF;
   END IF;
   IF op='settings' THEN
     style:=p->'style';
     IF NOT manager OR jsonb_typeof(style->'logo') IS DISTINCT FROM 'boolean' OR jsonb_typeof(style->'header') IS DISTINCT FROM 'string'
       OR jsonb_typeof(style->'footer') IS DISTINCT FROM 'string' OR length(style->>'header') NOT BETWEEN 1 AND 48 OR length(style->>'footer')>100
       OR (style ? 'bits' AND (jsonb_typeof(style->'bits') IS DISTINCT FROM 'string'
          OR octet_length(style->>'bits')<>6144 OR (style->>'bits') COLLATE "C" ~ '[^0-9a-f]'
          OR style->>'bits' ~ '^(0+|f+)$'))
       OR style-ARRAY['logo','header','footer','bits']::text[]<>'{}' THEN RAISE EXCEPTION 'Pengaturan ditolak'; END IF;
     INSERT INTO public.pos_till_settings VALUES(wh,style,actor_id,clock_timestamp())
       ON CONFLICT(wh_id) DO UPDATE SET style=excluded.style,editor=excluded.editor,changed=excluded.changed;
     result:=jsonb_build_object('style',style);
   ELSE
     IF op<>'summary' THEN
       IF NOT cfg.sales THEN RAISE EXCEPTION 'Pilot terkunci'; END IF;
       PERFORM public.wms_require_live();
     END IF;
     IF op='open' THEN
       sid:=req;
       INSERT INTO public.pos_till_shifts(id,wh_id,cashier,float_cash) VALUES(req,wh,actor_id,(p->>'cash')::bigint);
       result:=jsonb_build_object('shift',sid,'cash',(p->>'cash')::bigint);
     ELSIF op NOT IN ('approve','decline') THEN
       SELECT * INTO STRICT till FROM public.pos_till_shifts t WHERE t.id=(p->>'shift')::uuid AND t.cashier=actor_id AND t.wh_id=wh AND t.closed IS NULL FOR UPDATE;
       sid:=till.id;
     END IF;
     IF op IN ('close','summary') THEN
       SELECT jsonb_object_agg(k,coalesce(z.n,0)) INTO breakdown FROM unnest(ARRAY['Tunai','QRIS','Debit','Kredit','Transfer']) k
         LEFT JOIN (SELECT e.tender,sum(e.net) n FROM public.pos_till_log e WHERE e.shift_id=sid GROUP BY e.tender) z ON z.tender=k;
       SELECT jsonb_object_agg(k,coalesce(z.n,0)) INTO debit_edc FROM unnest(ARRAY['BCA','BNI','Tidak tercatat']) k
        LEFT JOIN (SELECT coalesce(e.outcome->>'edc_bank','Tidak tercatat') bank,sum(e.net) n FROM public.pos_till_log e
           WHERE e.shift_id=sid AND e.tender='Debit' GROUP BY 1) z ON z.bank=k;
       expected:=till.float_cash+(breakdown->>'Tunai')::bigint;
       result:=jsonb_build_object('shift',sid,'opened',till.opened,'float',till.float_cash,'expected',expected,'net',breakdown,'debit_edc',debit_edc);
       IF op='summary' THEN RETURN result; END IF;
       counted:=(p->>'cash')::bigint;
       IF counted IS NULL OR counted NOT BETWEEN 0 AND 9007199254740991 OR p->'summary' IS DISTINCT FROM result
         OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Periksa rekonsiliasi'; END IF;
       result:=result||jsonb_build_object('counted',counted,'difference',counted-expected);
       UPDATE public.pos_till_shifts SET closed=clock_timestamp(),reconciliation=result WHERE id=sid;
     END IF;
     IF op IN ('request','approve','decline','execute') THEN
       IF NOT cfg.store_reversals OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Koreksi terkunci'; END IF;
       IF op='request' THEN target:=(p->>'sale')::uuid;
       ELSE
         SELECT c.* INTO STRICT job FROM public.pos_till_cases c JOIN public.pos_store_sales s ON c.sale_id=s.request_id
           WHERE c.id=(p->>'case')::uuid AND s.warehouse_id=wh FOR UPDATE OF c;
         target:=job.sale_id;
       END IF;
       SELECT * INTO STRICT old FROM public.pos_store_sales s WHERE s.request_id=target AND s.warehouse_id=wh FOR UPDATE;
       doc:=old.receipt;
       IF op IN ('approve','decline') THEN
         IF NOT supervisor_ok OR job.requester=actor_id OR job.status<>'Menunggu' THEN RAISE EXCEPTION 'Supervisor berbeda wajib'; END IF;
         UPDATE public.pos_till_cases SET supervisor=actor_id,decided=clock_timestamp(),status=CASE WHEN op='approve' THEN 'Disetujui' ELSE 'Ditolak' END WHERE id=job.id;
         result:=jsonb_build_object('case',job.id);
       ELSE
         IF coalesce((doc->>'earned')::bigint,0)<>0 OR coalesce((doc->>'spent')::bigint,0)<>0
          OR EXISTS (SELECT FROM public.pos_store_ledger l WHERE l.sale_id=old.request_id)
          OR (old.customer IS NOT NULL AND (cfg.loyalty
               OR NOT (doc ?& ARRAY['earned','spent','balance']) OR doc->'earned' NOT IN ('null'::jsonb,'0'::jsonb)
               OR doc->'balance' IS DISTINCT FROM 'null'::jsonb OR doc->'spent' IS DISTINCT FROM '0'::jsonb
               OR NOT EXISTS (SELECT FROM public.pos_store_customers c WHERE c.id=old.customer AND c.warehouse_id=wh)))
          OR coalesce(doc->>'method','') NOT IN ('Tunai','QRIS','Debit','Kredit','Transfer','Gratis') THEN RAISE EXCEPTION 'Metode asal atau kebijakan member tidak didukung'; END IF;
         IF doc->>'method'='Gratis' AND ((doc->>'total')::bigint IS DISTINCT FROM 0 OR NOT doc ? 'promo') THEN RAISE EXCEPTION 'Struk gratis tidak sah'; END IF;
         IF op='request' THEN
           IF (old.actor<>actor_id AND NOT supervisor_ok) OR p->>'reason' IS NULL OR p->>'reason' NOT IN ('Ukuran','Kondisi','Salah transaksi','Berubah pikiran')
             OR p->>'kind' IS NULL OR p->>'kind' NOT IN ('Void','Retur','Tukar') THEN RAISE EXCEPTION 'Permintaan ditolak'; END IF;
           memo:=p->>'kind';
           IF memo='Void' THEN
             SELECT jsonb_agg(jsonb_build_object('movement',x->>'movement','qty',x->'qty','location',x->'location','qc','NORMAL')) INTO parts FROM jsonb_array_elements(doc->'lines') x;
           ELSE parts:=p->'parts'; END IF;
           IF memo='Tukar' THEN repl:=p->'replacement'; END IF;
         ELSE
           IF job.requester<>actor_id OR job.supervisor IS NULL OR job.supervisor=actor_id OR job.status<>'Disetujui'
             OR p->'physical' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Belum disetujui atau belum diterima'; END IF;
           memo:=job.kind;parts:=job.parts;repl:=job.replacement;
         END IF;
         IF jsonb_typeof(parts) IS DISTINCT FROM 'array' OR jsonb_array_length(parts) NOT BETWEEN 1 AND 100
           OR EXISTS(SELECT FROM jsonb_array_elements(parts) x GROUP BY x->>'movement' HAVING count(*)>1)
           OR (memo='Tukar' AND jsonb_array_length(parts)<>1) THEN RAISE EXCEPTION 'Baris tidak sah'; END IF;
         diff:=0; rec:='[]';
         FOR lin IN SELECT value FROM jsonb_array_elements(parts) ORDER BY value->>'movement' LOOP
           SELECT x INTO STRICT orig_line FROM jsonb_array_elements(doc->'lines') x WHERE x->>'movement'=lin->>'movement';
           SELECT m.id INTO STRICT original FROM public.stock_movements m
             JOIN public.locations l ON l.id=m.from_location_id JOIN public.stock_areas a ON a.id=l.area_id
             WHERE m.movement_no=(orig_line->>'movement')::bigint AND m.reference_no='POS-'||target::text
              AND m.movement_type='outbound' AND m.sales_channel='Offline Store' AND m.transaction_type='sale'
              AND m.variant_id=(orig_line->>'variant')::uuid AND m.from_location_id=(orig_line->>'location')::uuid
              AND a.warehouse_id=wh AND m.quantity=(orig_line->>'qty')::int FOR UPDATE OF m;
           units:=(lin->>'qty')::int;quality:=lin->>'qc';dest:=(lin->>'location')::uuid;
           IF units IS NULL OR units<1 OR units+(SELECT coalesce(sum(z.units),0) FROM public.pos_till_returns z WHERE z.original_id=original)>(orig_line->>'qty')::int
             OR quality IS NULL OR quality NOT IN ('NORMAL','DEFECT','REJECT') OR (memo='Void' AND dest<>(orig_line->>'location')::uuid)
             THEN RAISE EXCEPTION 'Sisa tidak cukup'; END IF;
           SELECT l.code INTO STRICT proof FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id
             WHERE l.id=dest AND l.is_active AND a.is_active AND a.warehouse_id=wh AND upper(a.area_type::text)=quality FOR SHARE OF l,a;
           SELECT coalesce(sum(z.units),0) INTO prior_qty FROM public.pos_till_returns z WHERE z.original_id=original;
           credit:=units*(orig_line->>'price')::bigint;
           IF doc ? 'promo' THEN
             IF (orig_line->>'participants')::int>0 THEN
               -- Sale snapshot consumes discounted units first. Remaining units refund at list.
               credit:=credit-ceil((orig_line->>'discount')::numeric*least(prior_qty+units,(orig_line->>'participants')::int)/(orig_line->>'participants')::int)
                           +ceil((orig_line->>'discount')::numeric*least(prior_qty,(orig_line->>'participants')::int)/(orig_line->>'participants')::int);
             ELSE
             credit:=floor((orig_line->>'net')::numeric*(prior_qty+units)/(orig_line->>'qty')::int)
                    -floor((orig_line->>'net')::numeric*prior_qty/(orig_line->>'qty')::int);
             END IF;
             IF credit IS NULL OR credit<0 THEN RAISE EXCEPTION 'Snapshot harga tidak sah'; END IF;
             orig_line:=orig_line||jsonb_build_object('net',credit,'discount',units*(orig_line->>'price')::bigint-credit,'offset',prior_qty);
           END IF;
           diff:=diff-credit;
           rec:=rec||jsonb_build_array(orig_line||jsonb_build_object('qty',units,'qc',quality,'location',dest,'destination',proof));
           IF op='execute' THEN
             -- STORE-only counterpart of v65 stock pair. Standard inventory and movement triggers remain active.
             PERFORM 1 FROM public.product_variants v JOIN public.products b ON b.id=v.product_id WHERE v.id=(orig_line->>'variant')::uuid AND v.is_active AND b.is_active FOR SHARE OF v,b;
             IF NOT FOUND THEN RAISE EXCEPTION 'SKU tidak aktif'; END IF;
             INSERT INTO public.inventory(variant_id,location_id,qty_on_hand,updated_at) VALUES((orig_line->>'variant')::uuid,dest,units,clock_timestamp())
             ON CONFLICT(variant_id,location_id) DO UPDATE SET qty_on_hand=public.inventory.qty_on_hand+excluded.qty_on_hand,updated_at=clock_timestamp();
             INSERT INTO public.stock_movements(movement_type,variant_id,to_location_id,quantity,reason,reference_no,notes,created_by)
              VALUES('return_in',(orig_line->>'variant')::uuid,dest,units,'Return customer','STORE-'||job.id::text,memo||' POS '||target::text,actor_id) RETURNING id INTO ret;
             INSERT INTO public.pos_till_returns VALUES(ret,job.id,original,units,quality);
           END IF;
         END LOOP;
         IF memo='Tukar' THEN
           SELECT i.variant_id,i.location_id,i.qty_on_hand,v.selling_price,v.sku,b.name,l.code INTO STRICT src
            FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
            JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
            WHERE i.variant_id=(repl->>'variant')::uuid AND i.location_id=(repl->>'location')::uuid AND a.warehouse_id=wh
            AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL' AND l.is_active AND a.is_active AND v.is_active AND b.is_active
            AND NOT coalesce(v.is_non_sale,false) AND v.selling_price BETWEEN 1 AND 1000000000 AND v.selling_price=trunc(v.selling_price)
            AND v.selling_price=(repl->>'price')::numeric AND i.qty_on_hand>=units AND v.id<>(orig_line->>'variant')::uuid FOR UPDATE OF i FOR SHARE OF l,a,v,b;
           diff:=diff+units*src.selling_price::bigint;
           newitem:=jsonb_build_object('variant',src.variant_id,'location',src.location_id,'price',src.selling_price,'qty',units,'sku',src.sku,'product',src.name,'rack',src.code);
           IF op='execute' THEN
             SELECT * INTO STRICT moved FROM public.post_outbound_transaction(src.variant_id,src.location_id,units,'STORE-X-'||job.id::text,'sale','Offline Store',0,'Tukar POS');
             IF moved.new_movement_no IS NULL OR moved.source_qty_after IS DISTINCT FROM src.qty_on_hand-units THEN RAISE EXCEPTION 'Stok berubah'; END IF;
             newitem:=newitem||jsonb_build_object('movement',moved.new_movement_no::text);
           END IF;
         END IF;
         IF doc->>'method'='Gratis' AND (memo='Tukar' OR diff IS DISTINCT FROM 0) THEN
           RAISE EXCEPTION 'Struk gratis: hanya retur atau void tanpa refund';
         END IF;
         IF op='request' THEN
           INSERT INTO public.pos_till_cases(id,sale_id,requester,kind,reason,parts,replacement,delta)
            VALUES(req,target,actor_id,memo,p->>'reason',rec,newitem,diff);
           result:=jsonb_build_object('case',req,'delta',diff);
         ELSE
           IF job.delta<>diff OR (p->>'delta')::bigint IS DISTINCT FROM diff OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
            OR job.parts IS DISTINCT FROM rec OR job.replacement IS DISTINCT FROM (newitem-'movement') THEN RAISE EXCEPTION 'Periksa selisih'; END IF;
           pay:=doc->>'method';
           IF diff<>0 AND pay<>'Tunai' THEN
             proof:=p->>'evidence';
             IF NOT cfg.staff_payments OR proof IS NULL OR proof COLLATE "C" !~ '^[A-Z0-9]{8,32}$' OR proof !~ '[A-Z]' OR proof !~ '[0-9]' OR proof ~ '[0-9]{7}' THEN RAISE EXCEPTION 'Bukti wajib'; END IF;
             IF pay='Transfer' THEN
               INSERT INTO public.pos_transfer_correction_refs(warehouse_id,ref_hash,request_id,case_id,actor_id)
               VALUES(wh,sha256(convert_to(proof,'UTF8')),req,job.id,actor_id);
             ELSE
               INSERT INTO public.pos_store_evidence(ref,warehouse_id,method,amount,verified_at,source,verified_by_staff,card_type)
                VALUES(proof,wh,CASE WHEN pay='QRIS' THEN pay ELSE 'Kartu' END,abs(diff),clock_timestamp(),'staff',actor_id,CASE WHEN pay<>'QRIS' THEN pay END);
             END IF;
           END IF;
           result:=jsonb_build_object('sale',target,'case',job.id,'kind',memo,'delta',diff,'method',pay,'lines',rec,'replacement',newitem,'edc_bank',CASE WHEN pay='Debit' THEN doc->>'edc_bank' END,'cashier_name',cashier_name,'style',style,'manual',true);
         END IF;
         IF doc ? 'promo' AND op='execute' THEN result:=result||jsonb_build_object('promo',doc->'promo'); END IF;
       END IF;
     END IF;
   END IF;
   IF op<>'checkout' THEN
     result:=result||jsonb_build_object('request',req,'action',op,'time',clock_timestamp(),'operator',left(actor_id::text,8));
     INSERT INTO public.pos_till_log(id,wh_id,actor_id,shift_id,action,fingerprint,outcome,tender,net)
      VALUES(req,wh,actor_id,sid,op,stamp,result,NULLIF(pay,'Gratis'),CASE WHEN op='execute' THEN diff ELSE 0 END);
     IF op='execute' THEN UPDATE public.pos_till_cases SET status='Selesai',completion=req WHERE id=job.id; END IF;
     RETURN result;
   END IF;
 END IF;

 IF op='search' THEN
   IF length(btrim(coalesce(p->>'q',''))) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Masukkan SKU atau barcode'; END IF;
   RETURN (SELECT coalesce(jsonb_agg(x),'[]') FROM (
    SELECT v.id variant,l.id location,v.sku,v.barcode,b.name product,v.color,v.size,
      l.code rack,l.name source,i.qty_on_hand qty,v.selling_price price
    FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id
    JOIN public.products b ON b.id=v.product_id JOIN public.locations l ON l.id=i.location_id
    JOIN public.stock_areas a ON a.id=l.area_id
    WHERE a.warehouse_id=wh AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL' AND NOT EXISTS (SELECT FROM public.ce_rack cr WHERE l.id IN (cr.rack,cr.stage)) AND NOT EXISTS (SELECT FROM public.ce_gate cg JOIN public.pos_event_p0 pe ON pe.id=cg.event WHERE pe.wh=a.warehouse_id AND cg.enabled AND pe.state='approved' AND clock_timestamp()>=pe.starts AND clock_timestamp()<pe.ends)
      AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
      AND i.qty_on_hand>0 AND v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price
      AND (v.barcode=p->>'q' OR strpos(lower(v.sku),lower(p->>'q'))>0 OR strpos(lower(b.name),lower(p->>'q'))>0)
    ORDER BY coalesce(v.barcode=p->>'q',false) DESC, lower(v.sku)=lower(p->>'q') DESC,v.sku,l.code LIMIT 60
   ) x);
 END IF;
 IF op='join' THEN
   IF NOT cfg.crm OR NOT cfg.loyalty OR p->'opt_in' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Persetujuan anggota wajib'; END IF;
   PERFORM public.wms_require_live();
   cust:=(p->>'customer')::uuid;
   IF NOT EXISTS(SELECT FROM public.pos_store_customers WHERE id=cust AND warehouse_id=wh) THEN RAISE EXCEPTION 'Profil tidak tersedia'; END IF;
   INSERT INTO public.pos_store_members(customer_id,enrolled_by) VALUES(cust,actor_id) ON CONFLICT DO NOTHING;
   SELECT balance INTO STRICT points FROM public.pos_store_members WHERE customer_id=cust;
   RETURN jsonb_build_object('id',cust,'balance',points);
 END IF;
 IF op IN ('find','create') THEN
   IF NOT cfg.crm THEN RAISE EXCEPTION 'CRM belum aktif'; END IF;
   IF jsonb_typeof(p->'phone') IS DISTINCT FROM 'string' OR char_length(p->>'phone')>32
      OR (op='find' AND p-ARRAY['store','phone']<>'{}'::jsonb)
      OR (op='create' AND p-ARRAY['store','phone','name','birthday','profile_consent']<>'{}'::jsonb)
   THEN RAISE EXCEPTION 'Data pelanggan tidak valid'; END IF;
   tel:=regexp_replace(p->>'phone','[ ().-]','','g');
   IF coalesce(tel,'') !~ '^(0|\+62|62)8[1-9][0-9]{7,10}$' THEN RAISE EXCEPTION 'Nomor HP tidak valid'; END IF;
   tel:=regexp_replace(tel,'^(0|\+62)','62');
   IF op='create' THEN
     PERFORM public.wms_require_live();
     IF p->'profile_consent' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Persetujuan simpan profil wajib'; END IF;
     IF jsonb_typeof(p->'name') IS DISTINCT FROM 'string' OR char_length(btrim(p->>'name')) NOT BETWEEN 1 AND 80
        OR p->>'name' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Nama pelanggan tidak valid'; END IF;
     dob:=nullif(p->>'birthday','');
     IF dob IS NOT NULL THEN
       IF dob !~ '^[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'Tanggal lahir tidak valid'; END IF;
       BEGIN PERFORM ('2000-'||dob)::date;
       EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'Tanggal lahir tidak valid'; END;
     END IF;
     INSERT INTO public.pos_store_customers(warehouse_id,phone,display_name,birthday_mmdd,whatsapp,created_by)
     VALUES(wh,tel,btrim(p->>'name'),dob,false,actor_id)
     ON CONFLICT(phone) DO NOTHING;
     IF NOT FOUND THEN RAISE EXCEPTION 'Nomor terdaftar. Gunakan Cari.'; END IF;
   END IF;
   RETURN coalesce((SELECT jsonb_build_object('id',c.id,'name',c.display_name,'balance',CASE WHEN cfg.loyalty THEN m.balance END) FROM public.pos_store_customers c LEFT JOIN public.pos_store_members m ON m.customer_id=c.id WHERE c.phone=tel AND c.warehouse_id=wh),'{}');
 END IF;
 IF op IS DISTINCT FROM 'checkout' OR NOT cfg.sales THEN RAISE EXCEPTION 'Penjualan POS terkunci'; END IF;
 PERFORM public.wms_require_live();
 req:=(p->>'request')::uuid;
 IF req IS NULL THEN RAISE EXCEPTION 'Request wajib'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pos:'||req::text,0));
 SELECT * INTO old FROM public.pos_store_sales WHERE request_id=req;
 IF FOUND THEN
   IF old.actor<>actor_id OR old.warehouse_id<>wh OR old.payload<>p THEN RAISE EXCEPTION 'Konflik request'; END IF;
   RETURN old.receipt;
 END IF;
 cust:=(p->>'customer')::uuid;
 IF NOT supervisor_ok AND (coalesce((p->>'redeem')::bigint,0)<>0 OR
       (cust IS NOT NULL AND NOT (cfg.crm AND NOT cfg.loyalty))) THEN RAISE EXCEPTION 'CRM terkunci'; END IF;
 IF cust IS NOT NULL AND (NOT cfg.crm OR NOT EXISTS(SELECT FROM public.pos_store_customers WHERE id=cust AND warehouse_id=wh)) THEN RAISE EXCEPTION 'Pelanggan tidak tersedia'; END IF;
 spend:=coalesce((p->>'redeem')::bigint,0);
 IF cfg.loyalty AND cust IS NOT NULL THEN
   SELECT balance INTO points FROM public.pos_store_members WHERE customer_id=cust FOR UPDATE;
   member:=FOUND;
 END IF;
 IF spend<0 OR spend>coalesce(points,0) OR (spend>0 AND NOT member)
 OR (member AND ((p->>'earn_step')::integer IS DISTINCT FROM cfg.earn_step
             OR (p->>'redeem_value')::integer IS DISTINCT FROM cfg.redeem_value)) THEN
   RAISE EXCEPTION 'Periksa saldo atau aturan poin'; END IF;
 IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 100
 OR EXISTS(SELECT FROM jsonb_array_elements(p->'lines') x GROUP BY (x->>'variant')::uuid,(x->>'location')::uuid HAVING count(*)>1)
 THEN RAISE EXCEPTION 'Keranjang tidak valid'; END IF;
 IF cfg.promo_live THEN
   IF cfg.loyalty OR member THEN RAISE EXCEPTION 'Kebijakan kombinasi belum tersedia'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('pos-promo:'||wh,0));
   PERFORM i.variant_id FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id
    JOIN public.products b ON b.id=v.product_id JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
    JOIN jsonb_to_recordset(p->'lines') j(variant uuid,location uuid) ON i.variant_id=j.variant AND i.location_id=j.location
    WHERE a.warehouse_id=wh ORDER BY i.variant_id,i.location_id FOR UPDATE OF i FOR SHARE OF v,b,l,a;
   deal:=public.wms_pos_promo_pilot('quote',p);
   IF p ? 'choice' THEN
     IF deal->'invalid' IS DISTINCT FROM 'false'::jsonb OR
       (deal-ARRAY['ttl','options','invalid']) IS DISTINCT FROM p->'promo'
       OR p - ARRAY['request','shift','store','customer','redeem','earn_step','redeem_value','total','paid','confirmed','payment_source','method','evidence','edc_bank','lines','promo','choice'] <> '{}'
       OR EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j WHERE j-ARRAY['variant','location','price','qty'] <> '{}')
       THEN RAISE EXCEPTION 'Promo berubah. Pilih ulang dan tinjau pesanan.'; END IF;
   ELSIF (deal-ARRAY['ttl','allocation']) IS DISTINCT FROM p->'promo' THEN RAISE EXCEPTION 'Promo berubah'; END IF;
 ELSIF p ?| ARRAY['choice','promo'] THEN RAISE EXCEPTION 'Promo terkunci'; END IF;
 FOR line IN SELECT value FROM jsonb_array_elements(p->'lines') ORDER BY (value->>'variant')::uuid,(value->>'location')::uuid LOOP
   amount:=(line->>'qty')::integer;
   SELECT i.variant_id,i.location_id,i.qty_on_hand,v.selling_price,b.name,v.sku,v.color,v.size,l.code INTO STRICT item
   FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
   JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
   WHERE i.variant_id=(line->>'variant')::uuid AND i.location_id=(line->>'location')::uuid
   AND a.warehouse_id=wh AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL'
   AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
   AND v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price
   FOR UPDATE OF i FOR SHARE OF v,b,l,a;
   IF amount IS NULL OR amount NOT BETWEEN 1 AND 9999 OR item.qty_on_hand<amount
      OR item.selling_price IS DISTINCT FROM (line->>'price')::numeric THEN RAISE EXCEPTION 'Stok atau harga berubah'; END IF;
   total:=total+amount*item.selling_price::bigint;
   IF who='sales_coordinator' THEN
     INSERT INTO public.wms_sc_checkout_context(tx,actor,warehouse_id) VALUES(pg_current_xact_id(),actor_id,wh);
     SELECT * INTO STRICT moved FROM public.wms_sc_outbound_core(item.variant_id,item.location_id,amount,'POS-'||req::text,'sale','Offline Store',0,'POS Store');
     DELETE FROM public.wms_sc_checkout_context WHERE tx=pg_current_xact_id() AND actor=actor_id;
   ELSE
   SELECT * INTO STRICT moved FROM public.post_outbound_transaction(item.variant_id,item.location_id,amount,'POS-'||req::text,'sale','Offline Store',0,'POS Store');
   END IF;
   IF moved.new_movement_no IS NULL OR moved.source_qty_after IS DISTINCT FROM item.qty_on_hand-amount THEN RAISE EXCEPTION 'Movement tidak sesuai'; END IF;
   receipt_lines:=receipt_lines||jsonb_build_array(jsonb_build_object('movement',moved.new_movement_no::text,'variant',item.variant_id,'location',item.location_id,
    'qty',amount,'price',item.selling_price,'sku',item.sku,'size',item.size,'color',item.color,'product',item.name,'rack',item.code));
   IF deal->>'id' IS NOT NULL THEN
     SELECT z INTO STRICT detail FROM jsonb_array_elements(deal->'allocation') z
      WHERE (z->>'variant')::uuid=item.variant_id AND (z->>'location')::uuid=item.location_id;
     receipt_lines:=jsonb_set(receipt_lines,'{-1}',(receipt_lines->-1)||detail);
   END IF;
 END LOOP;
 gross:=total;
 IF deal->>'id' IS NOT NULL THEN
   total:=gross-(deal->>'saving')::bigint;
   IF total<>(SELECT sum((x->>'net')::bigint) FROM jsonb_array_elements(receipt_lines) x) OR total<0 THEN RAISE EXCEPTION 'Alokasi gagal'; END IF;
 END IF;
 IF member THEN
   IF spend>gross/cfg.redeem_value THEN RAISE EXCEPTION 'Penukaran melebihi belanja'; END IF;
   total:=gross-spend*cfg.redeem_value;
   earned:=total/cfg.earn_step;
   points:=points-spend+earned;
 END IF;
 pay:=p->>'method';paid:=(p->>'paid')::bigint;
 IF p ? 'edc_bank' AND (p->>'payment_source' IS DISTINCT FROM 'staff_confirmed' OR pay IS DISTINCT FROM 'Debit')
 THEN RAISE EXCEPTION 'Mesin EDC hanya untuk Debit yang dikonfirmasi staf'; END IF;
 IF total IS DISTINCT FROM (p->>'total')::bigint OR paid IS NULL OR paid<total OR paid>9007199254740991 THEN RAISE EXCEPTION 'Jumlah tidak sesuai'; END IF;
 IF (p->>'paid') !~ '^[0-9]+$' OR (p->>'total') !~ '^[0-9]+$' THEN RAISE EXCEPTION 'Rupiah harus bulat'; END IF;
 IF pay='Gratis' THEN
   IF NOT cfg.promo_live OR sid IS NULL OR gross<=0 OR total<>0 OR paid<>0
      OR p ? 'payment_source' OR p->>'evidence' IS NOT NULL OR cust IS NOT NULL OR spend<>0
      OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR jsonb_typeof(p->'choice') IS DISTINCT FROM 'object'
      OR deal->>'mode' IS DISTINCT FROM 'selected' OR deal->>'scope' IS DISTINCT FROM 'receipt'
      OR (deal->>'saving')::bigint IS DISTINCT FROM gross
      OR NOT EXISTS(SELECT FROM public.pos_pilot_promos g JOIN public.pos_pilot_audit a
          ON a.promo=g.id AND a.rev=g.rev AND a.actor=g.reviewer AND a.action IN ('approve','publish')
         WHERE g.id=(deal->>'id')::uuid AND g.rev=(deal->>'rev')::int AND g.wh=(p->>'store')::uuid AND g.state='approved'
          AND g.kind='cart' AND a.actor_role IN ('owner','admin'))
   THEN RAISE EXCEPTION 'Nota gratis tidak sah'; END IF;
 ELSIF cfg.promo_live AND total=0 AND deal->>'scope'='receipt' THEN
   RAISE EXCEPTION 'Gunakan alur nota gratis tanpa pembayaran';
 ELSIF p->>'payment_source'='staff_confirmed' THEN
   IF NOT cfg.staff_payments OR sid IS NULL OR pay IS NULL OR pay NOT IN ('QRIS','Debit','Kredit','Transfer')
      OR paid<>total OR total<=0 OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR p->>'evidence' IS NOT NULL
      OR (pay='Debit' AND (jsonb_typeof(p->'edc_bank') IS DISTINCT FROM 'string' OR coalesce(p->>'edc_bank','') NOT IN ('BCA','BNI')))
      OR p - ARRAY['request','shift','store','customer','redeem','earn_step','redeem_value','total','paid','confirmed','payment_source','method','evidence','edc_bank','lines','promo','choice']::text[] <> '{}'::jsonb
      OR EXISTS (SELECT FROM jsonb_array_elements(p->'lines') AS x WHERE x - ARRAY['variant','location','price','qty']::text[] <> '{}'::jsonb)
   THEN RAISE EXCEPTION 'Konfirmasi pembayaran staf atau pilihan EDC tidak sah'; END IF;
 ELSIF p ? 'payment_source' THEN
   proof:=p->>'evidence';
   IF p->>'payment_source' IS DISTINCT FROM 'staff' OR NOT cfg.staff_payments
      OR pay IS NULL OR pay NOT IN ('QRIS','Debit','Kredit') OR paid<>total OR total<=0
      OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR proof IS NULL OR jsonb_typeof(p->'evidence')<>'string'
      OR proof COLLATE "C" !~ '^[A-Z0-9]{8,32}$' OR proof !~ '[A-Z]' OR proof !~ '[0-9]' OR proof ~ '[0-9]{7}'
      OR p - ARRAY['request','shift','store','customer','redeem','earn_step','redeem_value','total','paid','confirmed','payment_source','method','evidence','lines','promo','choice']::text[] <> '{}'::jsonb
      OR EXISTS (SELECT FROM jsonb_array_elements(p->'lines') AS x WHERE x - ARRAY['variant','location','price','qty']::text[] <> '{}'::jsonb)
   THEN RAISE EXCEPTION 'Konfirmasi staf tidak sah'; END IF;
   INSERT INTO public.pos_store_evidence(ref,warehouse_id,method,amount,verified_at,source,verified_by_staff,card_type)
   VALUES(proof,wh,CASE WHEN pay='QRIS' THEN pay ELSE 'Kartu' END,total,clock_timestamp(),'staff',actor_id,
          CASE WHEN pay<>'QRIS' THEN pay END);
 ELSIF pay='Tunai' AND p->'confirmed'='true'::jsonb AND p->>'evidence' IS NULL THEN NULL;
 ELSIF supervisor_ok AND pay IN ('QRIS','Kartu') AND paid=total THEN
   SELECT ref INTO STRICT proof FROM public.pos_store_evidence e WHERE e.source='legacy' AND ref=p->>'evidence' AND warehouse_id=wh AND method=pay AND e.amount=total FOR UPDATE;
 ELSE RAISE EXCEPTION 'Bukti pembayaran belum sah'; END IF;
 result:=jsonb_build_object('request',req,'gross',gross,'spent',spend,'earned',earned,'balance',points,'total',total,'change',paid-total,'lines',receipt_lines);
 IF deal->>'id' IS NOT NULL THEN result:=result||jsonb_build_object('promo',
   CASE WHEN p ? 'choice' THEN deal-ARRAY['ttl','allocation','options','invalid'] ELSE p->'promo' END); END IF;
 IF p->>'payment_source'='staff_confirmed' THEN
   result:=result||jsonb_build_object('method',pay,'payment_source','staff_confirmed','edc_bank',p->>'edc_bank');
 ELSIF p->>'payment_source'='staff' THEN
   result:=result||jsonb_build_object('method',pay,'payment_source','staff');
 END IF;
 receipt_at:=clock_timestamp();
 receipt_day:=(receipt_at AT TIME ZONE 'Asia/Jakarta')::date;
 INSERT INTO public.pos_store_receipt_daily AS daily(warehouse_id,business_date,last_no)
 VALUES(wh,receipt_day,1)
 ON CONFLICT(warehouse_id,business_date) DO UPDATE SET last_no=daily.last_no+1
 RETURNING last_no INTO STRICT receipt_seq;
 public_receipt_no:='POS-STORE-'||to_char(receipt_day,'YYYYMMDD')||'-'||lpad(receipt_seq::text,greatest(4,length(receipt_seq::text)),'0');
 result:=result||jsonb_build_object('receipt_no',public_receipt_no,'style',style,'time',receipt_at,'operator',left(actor_id::text,8),'cashier_name',cashier_name,'shift',sid,
    'method',pay,'paid',paid,'action','checkout');
 INSERT INTO public.pos_till_log(id,wh_id,actor_id,shift_id,action,fingerprint,outcome,tender,net)
 VALUES(req,wh,actor_id,sid,op,stamp,result,NULLIF(pay,'Gratis'),total);
 INSERT INTO public.pos_store_sales VALUES(req,wh,actor_id,cust,proof,p,result,now());
 IF member THEN
   UPDATE public.pos_store_members SET balance=points WHERE customer_id=cust;
   INSERT INTO public.pos_store_ledger(sale_id,customer_id,earned,spent,balance_after,earn_step,redeem_value)
     VALUES(req,cust,earned,spend,points,cfg.earn_step,cfg.redeem_value);
 END IF;
 RETURN result;
END;$function$;
CREATE FUNCTION public.wms_scom_read_v1(op text, wh uuid DEFAULT NULL, start_row int DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $$
DECLARE uid uuid:=auth.uid(); who text; scope_ids uuid[]; store_id uuid; result jsonb;
BEGIN
 SELECT role::text INTO STRICT who FROM public.profiles WHERE id=uid AND is_active;
 IF who IS NULL OR who NOT IN ('sales_coordinator','operational_manager')
 OR start_row IS NULL OR start_row NOT BETWEEN 0 AND 10000000 THEN RAISE EXCEPTION 'denied'; END IF;
 SELECT array_agg(w.warehouse_id) INTO scope_ids FROM public.wms_list_warehouses() w
 WHERE w.is_active AND w.warehouse_key IN ('STORE','UTAMA')
 AND (who='sales_coordinator' OR (public.wms_can_operate(w.warehouse_id) AND EXISTS
 (SELECT FROM public.wms_staff_warehouses s WHERE s.warehouse_id=w.warehouse_id AND s.profile_id=uid)));
 IF scope_ids IS NULL OR (wh IS NOT NULL AND NOT wh=ANY(scope_ids)) THEN RAISE EXCEPTION 'scope'; END IF;
 IF who='sales_coordinator' AND op IN ('runtime','movement') THEN
   PERFORM public.wms_store_access_lock(public.wms_store_access_wh(),'stock_view');
   scope_ids:=ARRAY[public.wms_store_access_wh()];
   IF wh IS NOT NULL AND NOT wh=ANY(scope_ids) THEN RAISE EXCEPTION 'Akses STORE ditolak'; END IF;
 END IF;
 IF op='runtime' AND who='sales_coordinator' THEN
   SELECT jsonb_build_object('phase',phase,'activation',go_live_at) INTO STRICT result FROM public.wms_runtime_state WHERE id=1;
   RETURN result;
 END IF;
 IF op='movement' AND who='sales_coordinator' THEN
   RETURN (SELECT coalesce(jsonb_agg(x ORDER BY x.movement_no DESC),'[]') FROM (
    SELECT m.id movement_id,m.movement_no,m.movement_type,m.created_at,m.variant_id,v.sku,p.product_code,p.name product_name,m.quantity,
     CASE WHEN f.id IS NOT NULL THEN concat_ws(' / ',fw.name,f.code) END from_location,
     CASE WHEN t.id IS NOT NULL THEN concat_ws(' / ',tw.name,t.code) END to_location,
     m.reason,m.reference_no,m.sales_channel,NULL::text notes,NULL::uuid created_by,count(*) OVER() total_count
    FROM public.stock_movements m JOIN public.product_variants v ON v.id=m.variant_id JOIN public.products p ON p.id=v.product_id
    LEFT JOIN public.locations f ON f.id=m.from_location_id LEFT JOIN public.stock_areas fa ON fa.id=f.area_id LEFT JOIN public.warehouses fw ON fw.id=fa.warehouse_id
    LEFT JOIN public.locations t ON t.id=m.to_location_id LEFT JOIN public.stock_areas ta ON ta.id=t.area_id LEFT JOIN public.warehouses tw ON tw.id=ta.warehouse_id
    WHERE (m.from_location_id IS NULL OR fa.warehouse_id=ANY(scope_ids)) AND (m.to_location_id IS NULL OR ta.warehouse_id=ANY(scope_ids))
    AND (fa.warehouse_id=ANY(scope_ids) OR ta.warehouse_id=ANY(scope_ids))
    AND (wh IS NULL OR wh IN (fa.warehouse_id,ta.warehouse_id))
    ORDER BY m.movement_no DESC LIMIT 500 OFFSET start_row) x);
 END IF;
 SELECT c.warehouse_id INTO STRICT store_id FROM public.wms_warehouse_config c WHERE c.warehouse_key='STORE' AND c.warehouse_id=ANY(scope_ids);
 IF wh IS NOT NULL AND wh<>store_id THEN RAISE EXCEPTION 'scope'; END IF;
 IF op='promo' THEN
   IF (public.wms_pos_promo_pilot('list','{}')->>'store')::uuid IS DISTINCT FROM store_id THEN RAISE EXCEPTION 'assignment'; END IF;
   RETURN (SELECT coalesce(jsonb_agg(x ORDER BY x.stamp DESC),'[]') FROM (
     SELECT a.stamp,a.promo,a.rev,a.action,a.snapshot->>'title' title,
       a.snapshot->>'starts' starts,a.snapshot->>'ends' ends,a.snapshot->>'state' state
     FROM public.pos_pilot_audit a JOIN public.pos_pilot_promos d ON d.id=a.promo
     WHERE d.wh=store_id AND (d.author=uid OR a.action IN ('approve','deactivate'))
     ORDER BY a.stamp DESC,a.promo,a.rev LIMIT 50 OFFSET start_row) x);
 END IF;
 RAISE EXCEPTION 'denied';
END $$;
REVOKE ALL ON FUNCTION public.wms_scom_read_v1(text,uuid,int) FROM PUBLIC,anon,service_role,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_scom_read_v1(text,uuid,int) TO authenticated;


DO $promo_scope$
DECLARE f regprocedure:='public.wms_pos_promo_pilot(text,jsonb)'::regprocedure;
 s text:=replace(pg_get_functiondef(f),chr(13),'');
 denied text:=$a$ OR (who='sales_coordinator' AND op='quote') THEN RAISE EXCEPTION 'denied'; END IF;$a$;
 assigned text:=$a$ IF who='sales_coordinator' THEN
   IF (SELECT granted FROM public.pos_promo_access WHERE wh=whid AND person=uid ORDER BY seq DESC LIMIT 1) IS NOT TRUE THEN RAISE EXCEPTION 'assignment'; END IF;
 ELSIF NOT boss THEN$a$;
BEGIN
 IF NOT (SELECT prosecdef FROM pg_proc WHERE oid=f) OR has_function_privilege('anon',f,'EXECUTE')
 OR length(s)-length(replace(s,denied,''))<>length(denied) OR length(s)-length(replace(s,assigned,''))<>length(assigned)
 OR strpos(s,'pos_receipt_promo_scope_v1')=0
 THEN RAISE EXCEPTION 'Promo baseline tidak sesuai; jangan ganti pricing'; END IF;
 s:=replace(s,denied,$a$ THEN RAISE EXCEPTION 'denied'; END IF;$a$);
 s:=replace(s,assigned,$a$ IF op='quote' AND who IN ('sales_coordinator','operational_manager') AND public.wms_store_access_allowed(whid,'pos_checkout') THEN
   PERFORM public.wms_store_access_lock(whid,'pos_checkout');
 ELSIF who='sales_coordinator' THEN
   IF op='quote' OR (SELECT granted FROM public.pos_promo_access WHERE wh=whid AND person=uid ORDER BY seq DESC LIMIT 1) IS NOT TRUE THEN RAISE EXCEPTION 'assignment'; END IF;
 ELSIF NOT boss THEN$a$);
 EXECUTE s;
END
$promo_scope$;

COMMIT;
