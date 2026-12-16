-- STAGED ONLY: depends on Stage A enum/read, B ACL, C1 master writes. Do not apply independently.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
CREATE OR REPLACE FUNCTION public.wms_can_operate(p_warehouse_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles p
        JOIN public.wms_warehouse_config c
          ON c.warehouse_id=p_warehouse_id
        WHERE p.id=auth.uid()
          AND p.is_active
          AND (
            p.role::text IN ('owner','admin')
            OR (p.role::text='operational_manager' AND c.warehouse_key IN ('UTAMA','STORE') AND EXISTS (SELECT 1 FROM public.warehouses w WHERE w.id=c.warehouse_id AND w.is_active))
            OR (
                p.role::text IN (
                    'warehouse_manager',
                    'warehouse_staff'
                )
                AND EXISTS (
                    SELECT 1
                    FROM public.wms_staff_warehouses sw
                    WHERE sw.profile_id=p.id
                      AND sw.warehouse_id=p_warehouse_id
                )
            )
          )
    );
$function$;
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
      'warehouse_staff'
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
      'warehouse_staff'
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
  SELECT p.role::text INTO v_role FROM public.profiles p
  WHERE p.id=v_user AND p.is_active=true;
  IF coalesce(v_role,'') NOT IN ('owner','admin','warehouse_manager','operational_manager','warehouse_staff') THEN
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
    IF v_existing.created_by IS DISTINCT FROM v_user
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
  IF coalesce(v_role,'') NOT IN ('owner','admin','warehouse_manager','operational_manager','warehouse_staff') THEN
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
CREATE OR REPLACE FUNCTION public.wms_get_outbound_source_locations(p_variant_id uuid, p_transaction_type text, p_sales_channel text)
 RETURNS TABLE(location_id uuid, location_code text, location_name text, area_code text, area_name text, qty_on_hand integer, warehouse_key text, warehouse_id uuid, warehouse_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_type text;
    v_key text;
BEGIN

    PERFORM public.assert_wms_role(
        ARRAY[
            'owner','admin',
            'warehouse_manager','operational_manager','warehouse_staff'
        ]::public.app_user_role[]
    );

    v_type := lower(trim(
        coalesce(p_transaction_type,'')
    ));

    IF v_type NOT IN (
        'sale','sample','giveaway','internal_use','other'
    ) THEN
        RAISE EXCEPTION 'Transaction Type tidak valid';
    END IF;

    IF v_type = 'sale' THEN
        v_key := public.wms_sale_warehouse_key(
            p_sales_channel
        );

        IF v_key IS NULL THEN
            RAISE EXCEPTION
                'Sales Channel belum memiliki routing gudang';
        END IF;
    END IF;

    RETURN QUERY
    SELECT
        l.id,
        l.code,
        l.name,
        a.code,
        a.name,
        i.qty_on_hand,
        c.warehouse_key,
        w.id,
        w.name
    FROM public.inventory i
    JOIN public.locations l
        ON l.id = i.location_id
    JOIN public.stock_areas a
        ON a.id = l.area_id
    JOIN public.warehouses w
        ON w.id = a.warehouse_id
    JOIN public.wms_warehouse_config c
        ON c.warehouse_id = w.id
    WHERE i.variant_id = p_variant_id
      AND i.qty_on_hand > 0
      AND l.is_active
      AND a.is_active AND public.wms_can_operate(a.warehouse_id)
      AND w.is_active
      AND a.area_type = 'normal'
      AND (v_type <> 'sale' OR NOT EXISTS (SELECT 1 FROM public.product_variants pv WHERE pv.id=i.variant_id AND pv.is_non_sale))
      AND (
          v_type <> 'sale'
          OR c.warehouse_key = v_key
      )
    ORDER BY c.warehouse_key,l.code;

END;
$function$;
CREATE OR REPLACE FUNCTION public.wms_resolve_sales_warehouse(p_sales_channel text)
 RETURNS TABLE(warehouse_key text, warehouse_id uuid, warehouse_name text, is_active boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_key text;
BEGIN
    PERFORM public.assert_wms_role(
        ARRAY[
            'owner','admin',
            'warehouse_manager','operational_manager','warehouse_staff'
        ]::public.app_user_role[]
    );

    v_key := public.wms_sale_warehouse_key(
        p_sales_channel
    );

    IF v_key IS NULL THEN
        RAISE EXCEPTION
            'Sales Channel belum memiliki routing gudang';
    END IF;

    RETURN QUERY
    SELECT
        c.warehouse_key,
        w.id,
        w.name,
        w.is_active
    FROM public.wms_warehouse_config c
    JOIN public.warehouses w
        ON w.id = c.warehouse_id
    WHERE c.warehouse_key = v_key;
END;
$function$;
CREATE OR REPLACE FUNCTION public.wms_outbound_batch_daily_v1(p_date date DEFAULT ((now() AT TIME ZONE 'Asia/Jakarta'::text))::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE b record; scope record; w uuid; actor_name text; batch_count int:=0; batch_qty bigint:=0; total_lines int:=0; batches jsonb:='[]'::jsonb;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 IF p_date IS NULL OR p_date>(now() at time zone 'Asia/Jakarta')::date THEN RAISE EXCEPTION 'Tanggal rekap tidak valid'; END IF;
 FOR b IN SELECT * FROM public.wms_outbound_batch_v1 WHERE transaction_date=p_date AND receipt->>'status'='POSTED' LOOP
   SELECT transaction_type,channel,warehouse_key INTO scope
   FROM jsonb_to_recordset(b.payload) x(transaction_type text,channel text,warehouse_key text) LIMIT 1;
   SELECT c.warehouse_id INTO w FROM public.wms_warehouse_config c WHERE c.warehouse_key=scope.warehouse_key;
   IF w IS NULL OR public.wms_can_operate(w) IS DISTINCT FROM true THEN CONTINUE; END IF;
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
CREATE OR REPLACE FUNCTION public.wms_outbound_batch_post_v1(p_request_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE old_batch record; r record; result record; v record; move_id uuid; before_qty integer; has_sales boolean; receipt jsonb:='[]'::jsonb; summary jsonb; w uuid; actor_id uuid:=auth.uid(); v_batch_reference text; v_transaction_date date; v_sequence bigint; v_channel text; v_warehouse_key text;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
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
   SELECT * INTO STRICT result FROM public.post_outbound_transaction(p_variant_id=>r.variant_id,p_from_location_id=>r.location_id,p_quantity=>r.qty,p_reference_no=>coalesce(nullif(trim(r.order_ref),''),v_batch_reference),p_transaction_type=>r.transaction_type,p_sales_channel=>r.channel,p_discount_amount=>0,p_notes=>left(concat('BATCH ',v_batch_reference,' | ',coalesce(r.notes,'')),600));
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
CREATE OR REPLACE FUNCTION public.wms_outbound_batch_validate_v1(p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE r record; w uuid; s record; n int; q bigint;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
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
CREATE OR REPLACE FUNCTION public.wms_outbound_batch_warehouse_v1(p_type text, p_channel text, p_warehouse text)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE k text; w uuid;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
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
 IF public.wms_can_operate(w) IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses gudang ditolak'; END IF;
 RETURN w;
END $function$;
CREATE OR REPLACE FUNCTION public.wms_post_return_v65(p_request_id uuid, p_warehouse_id uuid, p_direction text, p_lines jsonb, p_reference text, p_reason text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE j jsonb; old_batch public.wms_return_batches_v65%ROWTYPE; payload jsonb; result jsonb:='[]'::jsonb;
 v uuid; loc uuid; amount integer; expected integer; actual integer; after_qty integer; ver timestamptz; expected_ver timestamptz; inserted integer; movement bigint; qc text;
 ref text:=btrim(coalesce(p_reference,'')); why text:=btrim(coalesce(p_reason,'')); note text:=nullif(btrim(coalesce(p_notes,'')),'');
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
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
   VALUES ((CASE WHEN p_direction='IN' THEN 'return_in' ELSE 'return_out' END)::public.stock_movement_type,v,CASE WHEN p_direction='OUT' THEN loc END,CASE WHEN p_direction='IN' THEN loc END,amount,why,ref,note,auth.uid()) RETURNING movement_no INTO movement;
   result:=result||jsonb_build_array(jsonb_build_object('variant_id',v,'location_id',loc,'qc',qc,'quantity',amount,'qty_after',after_qty,'new_movement_no',movement::text));
 END LOOP;
 result:=jsonb_build_object('request_id',p_request_id,'reference',ref,'direction',p_direction,'lines',result);
 INSERT INTO public.wms_return_batches_v65(request_id,warehouse_id,actor,payload,result) VALUES(p_request_id,p_warehouse_id,auth.uid(),payload,result);
 RETURN result;
END;$function$;
CREATE OR REPLACE FUNCTION public.wms_return_capability_v65(p_warehouse_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r text; ph text; ok boolean;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff','viewer']::public.app_user_role[]);
 SELECT role::text INTO r FROM public.profiles WHERE id=auth.uid();
 SELECT phase INTO ph FROM public.wms_runtime_state WHERE id=1;
 ok:=r IN ('owner','admin','warehouse_manager','operational_manager','warehouse_staff') AND public.wms_can_operate(p_warehouse_id) AND EXISTS(SELECT 1 FROM public.warehouses w WHERE w.id=p_warehouse_id AND w.is_active);
 RETURN jsonb_build_object('version','V6.5','phase',ph,'can_return',coalesce(ok,false));
END;$function$;
CREATE OR REPLACE FUNCTION public.wms_return_racks_v65(p_warehouse_id uuid, p_variant_id uuid, p_positive_only boolean DEFAULT false)
 RETURNS TABLE(location_id uuid, location_code text, area_code text, qc text, current_qty integer, stock_version text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF NOT EXISTS(SELECT 1 FROM public.product_variants v JOIN public.products p ON p.id=v.product_id WHERE v.id=p_variant_id AND v.is_active AND p.is_active) THEN RAISE EXCEPTION 'SKU tidak aktif'; END IF;
 RETURN QUERY SELECT l.id,l.code,a.code,upper(a.area_type::text),coalesce(i.qty_on_hand,0),i.updated_at::text
 FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id
 LEFT JOIN public.inventory i ON i.location_id=l.id AND i.variant_id=p_variant_id
 WHERE l.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id AND (NOT coalesce(p_positive_only,false) OR coalesce(i.qty_on_hand,0)>0)
 ORDER BY coalesce(i.qty_on_hand,0) DESC,a.code,l.code,l.id;
END;$function$;
CREATE OR REPLACE FUNCTION public.wms_search_return_skus_v65(p_warehouse_id uuid, p_search text, p_limit integer DEFAULT 30, p_positive_only boolean DEFAULT false)
 RETURNS TABLE(variant_id uuid, sku text, product_code text, product_name text, brand text, color text, size text, total_qty bigint, rack_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q text:=lower(btrim(coalesce(p_search,'')));
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
 IF q='' OR length(q)>100 THEN RETURN; END IF;
 RETURN QUERY SELECT pv.id,pv.sku,p.product_code,p.name,p.brand,pv.color,pv.size,coalesce(z.qty,0)::bigint,coalesce(z.racks,0)::bigint
 FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id
 LEFT JOIN LATERAL (SELECT sum(i.qty_on_hand)::bigint qty,count(*)::bigint racks FROM public.inventory i JOIN public.locations l ON l.id=i.location_id AND l.is_active JOIN public.stock_areas a ON a.id=l.area_id AND a.is_active AND a.warehouse_id=p_warehouse_id WHERE i.variant_id=pv.id AND i.qty_on_hand>0) z ON true
 WHERE pv.is_active AND p.is_active AND (NOT coalesce(p_positive_only,false) OR coalesce(z.qty,0)>0) AND (strpos(lower(pv.sku),q)>0 OR strpos(lower(p.product_code),q)>0 OR strpos(lower(p.name),q)>0 OR strpos(lower(coalesce(pv.color,'')),q)>0)
 ORDER BY CASE WHEN lower(pv.sku)=q THEN 0 WHEN strpos(lower(pv.sku),q)=1 THEN 1 WHEN strpos(lower(pv.sku),q)>0 THEN 2 ELSE 3 END,pv.sku,pv.id LIMIT least(greatest(coalesce(p_limit,30),1),50);
END;$function$;
CREATE OR REPLACE FUNCTION public.wms_transfer_capability_v63()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 RETURN jsonb_build_object('version','6.3.1','ready',true);
END;$function$;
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
            'warehouse_manager','operational_manager','warehouse_staff'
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
                public.wms_can_operate(
                    t.destination_warehouse_id
                ) AS can_receive,
                (
                    SELECT jsonb_agg(
                        jsonb_build_object(
                            'line_id',l.id,
                            'variant_id',l.variant_id,
                            'sku',pv.sku,
                            'qc',l.qc,
                            'qty',l.qty,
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
            WHERE public.wms_can_operate(
                t.source_warehouse_id
            ) OR public.wms_can_operate(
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
CREATE OR REPLACE FUNCTION public.wms_ack_transfer_issue_v63(p_request_id uuid, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE i public.wms_transfer_inspections_v63%ROWTYPE; d public.wms_interwarehouse_transfers%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager']::public.app_user_role[]);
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
END;$function$;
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
            'warehouse_manager','operational_manager','warehouse_staff'
        ]::public.app_user_role[]
    );

    PERFORM public.wms_assert_warehouse_active(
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
            SELECT coalesce(sum(l.qty),0)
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
                'warehouse_staff'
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

        PERFORM public.wms_assert_warehouse_access(
            v_warehouse
        );
    END IF;

    IF TG_OP IN ('INSERT','UPDATE') THEN
        v_location:=NEW.location_id;

        SELECT a.warehouse_id INTO v_warehouse
        FROM public.locations l
        JOIN public.stock_areas a ON a.id=l.area_id
        WHERE l.id=v_location
          AND l.is_active
          AND a.is_active;

        PERFORM public.wms_assert_warehouse_active(
            v_warehouse
        );

        RETURN NEW;
    END IF;

    RETURN OLD;
END;
$function$;
CREATE OR REPLACE FUNCTION public.wms_stock_movements_scoped(p_warehouse_id uuid, p_search text, p_type text, p_limit integer, p_offset integer)
 RETURNS TABLE(movement_id uuid, movement_no bigint, movement_type text, created_at timestamp with time zone, variant_id uuid, sku text, product_code text, product_name text, quantity integer, from_location text, to_location text, reason text, reference_no text, sales_channel text, notes text, created_by uuid, total_count bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN

    PERFORM public.assert_wms_role(
        ARRAY[
            'owner','admin','warehouse_manager','operational_manager',
            'warehouse_staff','viewer'
        ]::public.app_user_role[]
    );

    RETURN QUERY
    SELECT
        m.id,m.movement_no,m.movement_type::text,
        m.created_at,m.variant_id,
        pv.sku,p.product_code,p.name,m.quantity,

        CASE WHEN fl.id IS NULL THEN NULL
            ELSE concat_ws(' / ',fw.name,fl.code)
        END,

        CASE WHEN tl.id IS NULL THEN NULL
            ELSE concat_ws(' / ',tw.name,tl.code)
        END,

        m.reason,m.reference_no,m.sales_channel,
        m.notes,m.created_by,
        count(*) OVER()::bigint

    FROM public.stock_movements m

    JOIN public.product_variants pv
        ON pv.id=m.variant_id
    JOIN public.products p
        ON p.id=pv.product_id

    LEFT JOIN public.locations fl
        ON fl.id=m.from_location_id
    LEFT JOIN public.stock_areas fa
        ON fa.id=fl.area_id
    LEFT JOIN public.warehouses fw
        ON fw.id=fa.warehouse_id

    LEFT JOIN public.locations tl
        ON tl.id=m.to_location_id
    LEFT JOIN public.stock_areas ta
        ON ta.id=tl.area_id
    LEFT JOIN public.warehouses tw
        ON tw.id=ta.warehouse_id

    WHERE (
        p_warehouse_id IS NULL
        OR fa.warehouse_id=p_warehouse_id
        OR ta.warehouse_id=p_warehouse_id
    )
    AND (
        coalesce(trim(p_type),'')=''
        OR m.movement_type::text=trim(p_type)
    )
    AND (
        coalesce(trim(p_search),'')=''
        OR concat_ws(' ',
            pv.sku,p.product_code,p.name,
            m.reference_no,m.reason,m.notes,
            fl.code,tl.code,fw.name,tw.name,
            m.sales_channel
        ) ILIKE '%'||trim(p_search)||'%'
    )

    ORDER BY m.movement_no DESC
    LIMIT greatest(p_limit,1)
    OFFSET greatest(p_offset,0);

END;
$function$;
CREATE OR REPLACE FUNCTION public.wms_stock_opname_locations_scoped(p_warehouse_id uuid)
 RETURNS TABLE(location_id uuid, location_code text, location_name text, area_code text, area_name text, total_sku bigint, total_qty bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN

    PERFORM public.assert_wms_role(
        ARRAY[
            'owner','admin',
            'warehouse_manager','operational_manager','warehouse_staff'
        ]::public.app_user_role[]
    );

    PERFORM public.wms_assert_warehouse_active(
        p_warehouse_id
    );

    RETURN QUERY
    SELECT
        l.id,l.code,l.name,a.code,a.name,
        count(DISTINCT i.variant_id)
            FILTER (WHERE i.qty_on_hand>0),
        coalesce(sum(i.qty_on_hand),0)::bigint
    FROM public.locations l
    JOIN public.stock_areas a
        ON a.id=l.area_id
    LEFT JOIN public.inventory i
        ON i.location_id=l.id
    WHERE a.warehouse_id=p_warehouse_id
      AND a.is_active AND l.is_active
    GROUP BY l.id,l.code,l.name,a.code,a.name
    ORDER BY
        CASE upper(a.code)
            WHEN 'NORMAL' THEN 1
            WHEN 'DEFECT' THEN 2
            ELSE 3
        END,l.code;

END;
$function$;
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
      'warehouse_manager','operational_manager',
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
      'owner', 'admin', 'warehouse_manager','operational_manager'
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
CREATE OR REPLACE FUNCTION public.create_stock_opname_session(p_opname_type text, p_location_ids uuid[] DEFAULT NULL::uuid[], p_notes text DEFAULT NULL::text)
 RETURNS TABLE(session_id uuid, session_code text, total_locations bigint, total_lines bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_id uuid;
BEGIN

    PERFORM public.assert_wms_role(
        ARRAY[
            'owner','admin',
            'warehouse_manager','operational_manager','warehouse_staff'
        ]::public.app_user_role[]
    );

    IF (
        SELECT count(*)
        FROM public.wms_warehouse_config c
        JOIN public.warehouses w ON w.id=c.warehouse_id
        WHERE w.is_active
    ) <> 1 THEN
        RAISE EXCEPTION
            'Pilih gudang melalui versi WMS Multi-Warehouse';
    END IF;

    SELECT w.id INTO STRICT v_id
    FROM public.wms_warehouse_config c
    JOIN public.warehouses w ON w.id=c.warehouse_id
    WHERE w.is_active;

    RETURN QUERY
    SELECT *
    FROM public.wms_create_stock_opname_scoped(
        v_id,p_opname_type,p_location_ids,p_notes
    );

END;
$function$;
CREATE OR REPLACE FUNCTION public.add_stock_opname_line(p_session_id uuid, p_variant_id uuid, p_location_id uuid)
 RETURNS TABLE(line_id uuid, system_qty integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_status text;
  v_type text;
  v_system_qty integer;
  v_line_id uuid;
begin

  perform public.assert_wms_role(
    array[
      'owner',
      'admin',
      'warehouse_manager','operational_manager',
      'warehouse_staff'
    ]::public.app_user_role[]
  );


  select
    status,
    opname_type
  into
    v_status,
    v_type
  from public.stock_opname_sessions
  where
    id = p_session_id
  for update;


  if v_status is null then
    raise exception
      'Session Stock Opname tidak ditemukan';
  end if;

  if v_type = 'full' then
    perform public.assert_wms_role(array[
      'owner', 'admin', 'warehouse_manager','operational_manager'
    ]::public.app_user_role[]);
  end if;


  if v_status not in (
    'draft',
    'counting'
  ) then
    raise exception
      'SKU hanya dapat ditambahkan saat session masih Draft atau Counting';
  end if;


  if not exists (
    select 1
    from public.stock_opname_locations
    where
      session_id =
        p_session_id
      and location_id =
        p_location_id
  ) then
    raise exception
      'Rack tidak termasuk scope Stock Opname';
  end if;


  if not exists (
    select 1
    from public.product_variants
    where
      id = p_variant_id
  ) then
    raise exception
      'SKU tidak ditemukan';
  end if;


  select
    qty_on_hand
  into
    v_system_qty
  from public.inventory
  where
    variant_id =
      p_variant_id
    and location_id =
      p_location_id;


  v_system_qty :=
    coalesce(
      v_system_qty,
      0
    );


  insert into public.stock_opname_lines (
    session_id,
    variant_id,
    location_id,
    system_qty,
    created_at,
    updated_at
  )
  values (
    p_session_id,
    p_variant_id,
    p_location_id,
    v_system_qty,
    now(),
    now()
  )

  on conflict (
    session_id,
    variant_id,
    location_id
  )

  do update set
    updated_at = now()

  returning
    id,
    stock_opname_lines.system_qty
  into
    v_line_id,
    v_system_qty;


  return query
  select
    v_line_id,
    v_system_qty;

end;
$function$;
CREATE OR REPLACE FUNCTION public.save_stock_opname_count(p_session_id uuid, p_variant_id uuid, p_location_id uuid, p_counted_qty integer)
 RETURNS TABLE(system_qty integer, counted_qty integer, variance integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_status text;
  v_type text;
  v_system_qty integer;
begin

  perform public.assert_wms_role(
    array[
      'owner',
      'admin',
      'warehouse_manager','operational_manager',
      'warehouse_staff'
    ]::public.app_user_role[]
  );


  if
    p_counted_qty is null
    or p_counted_qty < 0
  then
    raise exception
      'Stok fisik harus 0 atau lebih';
  end if;


  select
    status,
    opname_type
  into
    v_status,
    v_type
  from public.stock_opname_sessions
  where
    id = p_session_id
  for update;


  if v_status is null then
    raise exception
      'Session Stock Opname tidak ditemukan';
  end if;


  if v_type = 'full' then
    perform public.assert_wms_role(array[
      'owner', 'admin', 'warehouse_manager','operational_manager'
    ]::public.app_user_role[]);
  end if;

  if v_status not in (
    'draft',
    'counting'
  ) then
    raise exception
      'Count hanya dapat dilakukan saat session Draft atau Counting';
  end if;


  update public.stock_opname_lines
  set
    counted_qty =
      p_counted_qty,

    counted_by =
      auth.uid(),

    counted_at =
      now(),

    recount_qty =
      null,

    recounted_by =
      null,

    recounted_at =
      null,

    updated_at =
      now()

  where
    session_id =
      p_session_id

    and variant_id =
      p_variant_id

    and location_id =
      p_location_id

  returning
    stock_opname_lines.system_qty
  into
    v_system_qty;


  if not found then
    raise exception
      'SKU / rack tidak ditemukan dalam session Stock Opname';
  end if;


  update public.stock_opname_sessions
  set
    status = 'counting',

    started_at =
      coalesce(
        started_at,
        now()
      ),

    updated_at =
      now()

  where
    id = p_session_id;


  return query
  select
    v_system_qty,
    p_counted_qty,
    p_counted_qty -
      v_system_qty;

end;
$function$;
CREATE OR REPLACE FUNCTION public.save_stock_opname_recount(p_session_id uuid, p_variant_id uuid, p_location_id uuid, p_recount_qty integer)
 RETURNS TABLE(system_qty integer, first_count_qty integer, recount_qty integer, final_variance integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_status text;
  v_type text;
  v_system_qty integer;
  v_first_count integer;
begin

  perform public.assert_wms_role(
    array[
      'owner',
      'admin',
      'warehouse_manager','operational_manager',
      'warehouse_staff'
    ]::public.app_user_role[]
  );


  if
    p_recount_qty is null
    or p_recount_qty < 0
  then
    raise exception
      'Recount harus 0 atau lebih';
  end if;


  select
    status,
    opname_type
  into
    v_status,
    v_type
  from public.stock_opname_sessions
  where
    id = p_session_id
  for update;


  if v_status is null then
    raise exception
      'Session Stock Opname tidak ditemukan';
  end if;

  if v_type = 'full' then
    perform public.assert_wms_role(array[
      'owner', 'admin', 'warehouse_manager','operational_manager'
    ]::public.app_user_role[]);
  end if;


  if v_status not in (
    'counting',
    'review'
  ) then
    raise exception
      'Recount hanya dapat dilakukan saat Counting atau Review';
  end if;


  update public.stock_opname_lines as l
  set
    recount_qty =
      p_recount_qty,

    recounted_by =
      auth.uid(),

    recounted_at =
      now(),

    updated_at =
      now()

  where
    l.session_id =
      p_session_id

    and l.variant_id =
      p_variant_id

    and l.location_id =
      p_location_id

    and l.counted_qty
      is not null

    and (
      v_type <> 'cycle_count'
      or l.counted_qty <> l.system_qty
      or l.recount_qty is not null
    )

  returning
    l.system_qty,
    l.counted_qty
  into
    v_system_qty,
    v_first_count;


  if not found then
    raise exception
      'First count belum dilakukan atau tidak ada selisih untuk SKU / rack ini';
  end if;


  return query
  select
    v_system_qty,
    v_first_count,
    p_recount_qty,
    p_recount_qty -
      v_system_qty;

end;
$function$;
CREATE OR REPLACE FUNCTION public.submit_stock_opname(p_session_id uuid)
 RETURNS TABLE(session_code text, total_lines bigint, counted_lines bigint, variance_lines bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_status text;
  v_code text;
  v_type text;
  v_pending_recount bigint;
  v_pending_reason bigint;

  v_total bigint;
  v_counted bigint;
  v_variance bigint;
begin

  perform public.assert_wms_role(
    array[
      'owner',
      'admin',
      'warehouse_manager','operational_manager',
      'warehouse_staff'
    ]::public.app_user_role[]
  );


  select
    s.status,
    s.session_code,
    s.opname_type

  into
    v_status,
    v_code,
    v_type

  from public.stock_opname_sessions s

  where
    s.id =
      p_session_id

  for update;


  if v_status is null then
    raise exception
      'Session Stock Opname tidak ditemukan';
  end if;

  if v_type = 'full' then
    perform public.assert_wms_role(array[
      'owner', 'admin', 'warehouse_manager','operational_manager'
    ]::public.app_user_role[]);
  end if;


  if v_status not in (
    'draft',
    'counting'
  ) then
    raise exception
      'Session tidak dapat disubmit dari status %',
      v_status;
  end if;


  select
    count(*),

    count(*) filter (
      where
        l.counted_qty
        is not null
    ),

    count(*) filter (
      where
        l.counted_qty
          is not null

        and coalesce(
          l.recount_qty,
          l.counted_qty
        ) <> l.system_qty
    )

  into
    v_total,
    v_counted,
    v_variance

  from public.stock_opname_lines l

  where
    l.session_id =
      p_session_id;


  if v_total = 0 then
    raise exception
      'Session tidak memiliki SKU untuk dihitung';
  end if;


  if v_counted <> v_total then
    raise exception
      'Masih ada % SKU yang belum dihitung',
      v_total - v_counted;
  end if;


  if v_type = 'cycle_count' then
    select x.pending_recount_lines, x.pending_reason_lines
      into v_pending_recount, v_pending_reason
    from public.get_cycle_count_variance_status(p_session_id) x;

    if v_pending_recount > 0 then
      raise exception 'Submit ditolak. Masih ada % SKU yang wajib Recount.', v_pending_recount;
    end if;
    if v_pending_reason > 0 then
      raise exception 'Submit ditolak. Masih ada % SKU tanpa Kategori Alasan Selisih atau Catatan Investigasi.', v_pending_reason;
    end if;
  end if;

  update public.stock_opname_sessions s
  set
    status =
      'review',

    submitted_at =
      now(),

    updated_at =
      now()

  where
    s.id =
      p_session_id;


  return query
  select
    v_code,
    v_total,
    v_counted,
    v_variance;

end;
$function$;
CREATE OR REPLACE FUNCTION public.get_stock_opname_lines_by_rack(p_session_id uuid, p_location_id uuid, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 500, p_offset integer DEFAULT 0)
 RETURNS TABLE(line_id uuid, variant_id uuid, sku text, product_code text, product_name text, color text, size text, location_id uuid, location_code text, location_name text, area_code text, area_name text, system_qty integer, counted_qty integer, recount_qty integer, final_count_qty integer, variance integer, counted_by uuid, counted_by_name text, counted_at timestamp with time zone, recounted_by uuid, recounted_by_name text, recounted_at timestamp with time zone, total_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin

  perform public.assert_wms_role(
    array[
      'owner',
      'admin',
      'warehouse_manager','operational_manager',
      'warehouse_staff',
      'viewer'
    ]::public.app_user_role[]
  );


  if not exists (
    select 1
    from public.stock_opname_locations osl
    where
      osl.session_id =
        p_session_id

      and osl.location_id =
        p_location_id
  ) then
    raise exception
      'Rack tidak termasuk dalam session Stock Opname';
  end if;


  return query

  with base as (
    select
      sol.id as line_id,

      sol.variant_id,

      pv.sku,
      p.product_code,
      p.name as product_name,

      pv.color,
      pv.size,

      sol.location_id,
      l.code as location_code,
      l.name as location_name,

      sa.code as area_code,
      sa.name as area_name,

      sol.system_qty,
      sol.counted_qty,
      sol.recount_qty,

      case
        when
          sol.counted_qty
          is null
        then null

        else
          coalesce(
            sol.recount_qty,
            sol.counted_qty
          )
      end as final_count_qty,

      case
        when
          sol.counted_qty
          is null
        then null

        else
          coalesce(
            sol.recount_qty,
            sol.counted_qty
          )
          - sol.system_qty
      end as variance,

      sol.counted_by,
      cp.full_name
        as counted_by_name,
      sol.counted_at,

      sol.recounted_by,
      rp.full_name
        as recounted_by_name,
      sol.recounted_at

    from public.stock_opname_lines sol

    join public.product_variants pv
      on pv.id =
         sol.variant_id

    join public.products p
      on p.id =
         pv.product_id

    join public.locations l
      on l.id =
         sol.location_id

    join public.stock_areas sa
      on sa.id =
         l.area_id

    left join public.profiles cp
      on cp.id =
         sol.counted_by

    left join public.profiles rp
      on rp.id =
         sol.recounted_by

    where
      sol.session_id =
        p_session_id

      and sol.location_id =
        p_location_id

      and (
        coalesce(
          trim(p_search),
          ''
        ) = ''

        or pv.sku
          ilike
          '%' ||
          trim(p_search) ||
          '%'

        or p.product_code
          ilike
          '%' ||
          trim(p_search) ||
          '%'

        or p.name
          ilike
          '%' ||
          trim(p_search) ||
          '%'

        or coalesce(
          pv.color,
          ''
        )
          ilike
          '%' ||
          trim(p_search) ||
          '%'

        or coalesce(
          pv.size,
          ''
        )
          ilike
          '%' ||
          trim(p_search) ||
          '%'
      )
  )

  select
    b.line_id,

    b.variant_id,

    b.sku,
    b.product_code,
    b.product_name,

    b.color,
    b.size,

    b.location_id,
    b.location_code,
    b.location_name,

    b.area_code,
    b.area_name,

    b.system_qty,
    b.counted_qty,
    b.recount_qty,

    b.final_count_qty,
    b.variance,

    b.counted_by,
    b.counted_by_name,
    b.counted_at,

    b.recounted_by,
    b.recounted_by_name,
    b.recounted_at,

    count(*) over()
      as total_count

  from base b

  order by
    b.sku

  limit least(
    greatest(
      coalesce(
        p_limit,
        500
      ),
      1
    ),
    500
  )

  offset greatest(
    coalesce(
      p_offset,
      0
    ),
    0
  );

end;
$function$;
CREATE OR REPLACE FUNCTION public.get_stock_opname_racks(p_session_id uuid)
 RETURNS TABLE(location_id uuid, location_code text, location_name text, area_code text, area_name text, total_lines bigint, counted_lines bigint, variance_lines bigint, progress_percent numeric, is_complete boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin

  perform public.assert_wms_role(
    array[
      'owner',
      'admin',
      'warehouse_manager','operational_manager',
      'warehouse_staff',
      'viewer'
    ]::public.app_user_role[]
  );


  return query

  select
    l.id,
    l.code,
    l.name,

    sa.code,
    sa.name,

    count(sol.id)
      as total_lines,

    count(sol.id) filter (
      where
        sol.counted_qty
        is not null
    ) as counted_lines,

    count(sol.id) filter (
      where
        sol.counted_qty
        is not null
        and
        coalesce(
          sol.recount_qty,
          sol.counted_qty
        ) <> sol.system_qty
    ) as variance_lines,

    case
      when count(sol.id) = 0
        then 0
      else
        round(
          (
            count(sol.id) filter (
              where
                sol.counted_qty
                is not null
            )
          )::numeric
          /
          count(sol.id)::numeric
          * 100,
          1
        )
    end as progress_percent,

    (
      count(sol.id) > 0
      and
      count(sol.id) filter (
        where
          sol.counted_qty
          is not null
      ) = count(sol.id)
    ) as is_complete

  from public.stock_opname_locations osl

  join public.locations l
    on l.id =
       osl.location_id

  join public.stock_areas sa
    on sa.id =
       l.area_id

  left join public.stock_opname_lines sol
    on sol.session_id =
       osl.session_id

    and sol.location_id =
        osl.location_id

  where
    osl.session_id =
      p_session_id

  group by
    l.id,
    l.code,
    l.name,
    sa.code,
    sa.name

  order by
    case
      when upper(sa.code) =
        'NORMAL'
      then 1

      when upper(sa.code) =
        'DEFECT'
      then 2

      when upper(sa.code) =
        'REJECT'
      then 3

      else 4
    end,

    l.code;

end;
$function$;
CREATE OR REPLACE FUNCTION public.get_stock_opname_recount_status(p_session_id uuid)
 RETURNS TABLE(pending_recount_lines bigint, recounted_lines bigint, confirmed_variance_lines bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin

  perform public.assert_wms_role(
    array[
      'owner',
      'admin',
      'warehouse_manager','operational_manager',
      'warehouse_staff',
      'viewer'
    ]::public.app_user_role[]
  );


  return query

  select

    count(*) filter (
      where
        sol.counted_qty is not null

        and sol.counted_qty
          <> sol.system_qty

        and sol.recount_qty
          is null
    )::bigint
      as pending_recount_lines,


    count(*) filter (
      where
        sol.recount_qty
          is not null
    )::bigint
      as recounted_lines,


    count(*) filter (
      where
        sol.recount_qty
          is not null

        and sol.recount_qty
          <> sol.system_qty
    )::bigint
      as confirmed_variance_lines

  from public.stock_opname_lines sol

  where
    sol.session_id =
      p_session_id;

end;
$function$;
CREATE OR REPLACE FUNCTION public.get_stock_opname_session_detail(p_session_id uuid)
 RETURNS TABLE(session_id uuid, session_code text, opname_type text, status text, notes text, total_locations bigint, completed_locations bigint, total_lines bigint, counted_lines bigint, variance_lines bigint, progress_percent numeric, created_by uuid, created_by_name text, created_at timestamp with time zone, started_at timestamp with time zone, submitted_at timestamp with time zone, finalized_by uuid, finalized_at timestamp with time zone, adjustment_lines integer, qty_adjustment_in integer, qty_adjustment_out integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin

  perform public.assert_wms_role(
    array[
      'owner',
      'admin',
      'warehouse_manager','operational_manager',
      'warehouse_staff',
      'viewer'
    ]::public.app_user_role[]
  );


  return query

  with session_stats as (
    select
      s.id,

      (
        select count(*)
        from public.stock_opname_locations sl
        where sl.session_id = s.id
      ) as total_locations,

      (
        select count(*)
        from public.stock_opname_lines l
        where l.session_id = s.id
      ) as total_lines,

      (
        select count(*)
        from public.stock_opname_lines l
        where
          l.session_id = s.id
          and l.counted_qty is not null
      ) as counted_lines,

      (
        select count(*)
        from public.stock_opname_lines l
        where
          l.session_id = s.id
          and l.counted_qty is not null
          and
          coalesce(
            l.recount_qty,
            l.counted_qty
          ) <> l.system_qty
      ) as variance_lines

    from public.stock_opname_sessions s
    where s.id = p_session_id
  ),

  rack_stats as (
    select
      count(*) filter (
        where
          x.total_lines > 0
          and
          x.counted_lines =
          x.total_lines
      ) as completed_locations

    from (
      select
        sl.location_id,

        count(sol.id)
          as total_lines,

        count(sol.id) filter (
          where
            sol.counted_qty
            is not null
        ) as counted_lines

      from public.stock_opname_locations sl

      left join public.stock_opname_lines sol
        on sol.session_id =
           sl.session_id
        and sol.location_id =
            sl.location_id

      where
        sl.session_id =
          p_session_id

      group by
        sl.location_id
    ) x
  )

  select
    s.id,
    s.session_code,
    s.opname_type,
    s.status,
    s.notes,

    ss.total_locations,

    coalesce(
      rs.completed_locations,
      0
    ),

    ss.total_lines,
    ss.counted_lines,
    ss.variance_lines,

    case
      when ss.total_lines = 0
        then 0
      else
        round(
          (
            ss.counted_lines::numeric
            /
            ss.total_lines::numeric
          ) * 100,
          1
        )
    end,

    s.created_by,
    p.full_name,

    s.created_at,
    s.started_at,
    s.submitted_at,

    s.finalized_by,
    s.finalized_at,

    s.adjustment_lines,
    s.qty_adjustment_in,
    s.qty_adjustment_out

  from public.stock_opname_sessions s

  join session_stats ss
    on ss.id = s.id

  cross join rack_stats rs

  left join public.profiles p
    on p.id = s.created_by

  where
    s.id =
      p_session_id;

end;
$function$;
CREATE OR REPLACE FUNCTION public.wms_search_opname_skus_v66(p_session_id uuid, p_search text, p_limit integer DEFAULT 15)
 RETURNS TABLE(variant_id uuid, sku text, product_code text, product_name text, brand text, color text, size text, total_qty bigint, rack_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_wh uuid; v_status text; v_type text;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 SELECT s.warehouse_id,s.status,s.opname_type INTO v_wh,v_status,v_type FROM public.stock_opname_sessions s WHERE s.id=p_session_id;
 IF v_wh IS NULL OR v_status NOT IN ('draft','counting') THEN RAISE EXCEPTION 'Sesi aktif dengan gudang wajib dipilih'; END IF;
 IF v_type='full' THEN PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager']::public.app_user_role[]); END IF;
 PERFORM public.wms_assert_warehouse_active(v_wh);
 RETURN QUERY SELECT * FROM public.wms_search_transfer_skus_v63(v_wh,p_search,p_limit,false);
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_cycle_count_line_reasons(p_line_ids uuid[])
 RETURNS TABLE(line_id uuid, variance_reason_category text, investigation_notes text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform public.assert_wms_role(array[
    'owner', 'admin', 'warehouse_manager','operational_manager', 'warehouse_staff', 'viewer'
  ]::public.app_user_role[]);

  return query
  select l.id, l.variance_reason_category, l.investigation_notes
  from public.stock_opname_lines l
  join public.stock_opname_sessions s on s.id = l.session_id
  where l.id = any(p_line_ids) and s.opname_type = 'cycle_count';
end;
$function$;
CREATE OR REPLACE FUNCTION public.get_cycle_count_variance_status(p_session_id uuid)
 RETURNS TABLE(pending_recount_lines bigint, pending_reason_lines bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform public.assert_wms_role(array[
    'owner', 'admin', 'warehouse_manager','operational_manager', 'warehouse_staff', 'viewer'
  ]::public.app_user_role[]);

  return query
  select
    count(*) filter (where l.counted_qty is not null
      and l.counted_qty <> l.system_qty and l.recount_qty is null)::bigint,
    count(*) filter (where l.recount_qty is not null
      and l.recount_qty <> l.system_qty
      and (nullif(trim(l.variance_reason_category), '') is null
        or nullif(trim(l.investigation_notes), '') is null))::bigint
  from public.stock_opname_lines l
  join public.stock_opname_sessions s on s.id = l.session_id
  where s.id = p_session_id and s.opname_type = 'cycle_count';
end;
$function$;
CREATE OR REPLACE FUNCTION public.save_cycle_count_variance_reason(p_line_id uuid, p_category text, p_notes text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_session_id uuid;
  v_type text;
  v_status text;
  v_category text := trim(coalesce(p_category, ''));
  v_notes text := trim(coalesce(p_notes, ''));
begin
  perform public.assert_wms_role(array[
    'owner', 'admin', 'warehouse_manager','operational_manager', 'warehouse_staff'
  ]::public.app_user_role[]);

  select s.id, s.opname_type, s.status
    into v_session_id, v_type, v_status
  from public.stock_opname_lines l
  join public.stock_opname_sessions s on s.id = l.session_id
  where l.id = p_line_id
  for update of s;

  if v_session_id is null then
    raise exception 'SKU Cycle Count tidak ditemukan';
  end if;
  if v_type <> 'cycle_count' or v_status not in ('draft', 'counting', 'review') then
    raise exception 'Alasan hanya dapat diubah pada Cycle Count aktif';
  end if;
  if v_category not in (
    'misplaced_stock', 'unrecorded_movement', 'damaged_or_lost',
    'receiving_error', 'picking_packing_error', 'other'
  ) then
    raise exception 'Kategori Alasan Selisih tidak valid';
  end if;
  if v_notes = '' or char_length(v_notes) > 1000 then
    raise exception 'Catatan Investigasi wajib diisi (maksimal 1000 karakter)';
  end if;

  update public.stock_opname_lines l
  set variance_reason_category = v_category,
      investigation_notes = v_notes,
      reason_recorded_by = auth.uid(),
      reason_recorded_at = now(),
      updated_at = now()
  where l.id = p_line_id
    and l.counted_qty is not null
    and l.recount_qty is not null
    and l.recount_qty <> l.system_qty;

  if not found then
    raise exception 'Alasan hanya dapat disimpan setelah Recount masih selisih';
  end if;
end;
$function$;
CREATE OR REPLACE FUNCTION public.wms_guard_opname_session()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    r record;
BEGIN
    IF TG_OP IN ('INSERT','UPDATE') AND NEW.status IN ('finalized','cancelled') AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active AND p.role::text='operational_manager') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Finalisasi/pembatalan Stock Opname memerlukan Owner/Admin';
    END IF;

    -- Allow authorized management to cancel old sessions
    -- during preparation, without modifying inventory.

    IF TG_OP='UPDATE'
       AND NEW.status='cancelled'
       AND OLD.status IN ('draft','counting','review')
    THEN
        PERFORM public.assert_wms_role(
            ARRAY['owner','admin']::public.app_user_role[]
        );

        RETURN NEW;
    END IF;

    PERFORM public.wms_require_live();

    PERFORM public.assert_wms_role(
        ARRAY[
            'owner','admin','warehouse_manager','operational_manager',
            'warehouse_staff'
        ]::public.app_user_role[]
    );

    IF TG_OP IN ('UPDATE','DELETE') THEN

        IF OLD.warehouse_id IS NOT NULL THEN
            PERFORM public.wms_assert_warehouse_access(
                OLD.warehouse_id
            );
        END IF;

        FOR r IN
            SELECT DISTINCT a.warehouse_id
            FROM public.stock_opname_lines ol
            JOIN public.locations l ON l.id=ol.location_id
            JOIN public.stock_areas a ON a.id=l.area_id
            WHERE ol.session_id=OLD.id
        LOOP
            PERFORM public.wms_assert_warehouse_access(
                r.warehouse_id
            );
        END LOOP;

    END IF;

    IF TG_OP='DELETE' THEN RETURN OLD; END IF;

    IF NEW.warehouse_id IS NOT NULL THEN
        PERFORM public.wms_assert_warehouse_active(
            NEW.warehouse_id
        );
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.stock_opname_lines ol
        JOIN public.locations l ON l.id=ol.location_id
        JOIN public.stock_areas a ON a.id=l.area_id
        WHERE ol.session_id=NEW.id
          AND NEW.warehouse_id IS NOT NULL
          AND a.warehouse_id<>NEW.warehouse_id
    ) THEN
        RAISE EXCEPTION 'Stock Opname lintas gudang ditolak';
    END IF;

    RETURN NEW;
END;
$function$;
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
    IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active AND p.role::text='operational_manager') AND NEW.movement_type::text NOT IN ('inbound','outbound','transfer','return_in','return_out') THEN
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

            PERFORM public.wms_assert_warehouse_active(
                v_warehouse
            );
        END IF;
    END LOOP;

    RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.wms_adjustment_capability_v64(p_warehouse_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r text; ph text; ok boolean;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff','viewer','operational_manager','sales_coordinator']::public.app_user_role[]);
 SELECT role::text INTO r FROM public.profiles WHERE id=auth.uid();
 SELECT phase INTO ph FROM public.wms_runtime_state WHERE id=1;
 ok:=r IN ('owner','admin','warehouse_manager') AND public.wms_can_operate(p_warehouse_id) AND EXISTS(SELECT 1 FROM public.warehouses w WHERE w.id=p_warehouse_id AND w.is_active);
 RETURN jsonb_build_object('version','V6.4','phase',ph,'can_adjust',coalesce(ok,false));
END;$function$;
COMMIT;
