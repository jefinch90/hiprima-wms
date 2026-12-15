-- EV7-001 candidate. Explicit production approval required. Do not apply automatically.
BEGIN;
ALTER TABLE public.wms_inbound_documents ALTER COLUMN vendor_id DROP NOT NULL;
ALTER TABLE public.wms_inbound_documents ADD COLUMN receipt_kind text NOT NULL DEFAULT 'PURCHASE';
ALTER TABLE public.wms_inbound_documents ADD CONSTRAINT wms_ev7_receipt_kind_check CHECK (
 (receipt_kind='PURCHASE' AND vendor_id IS NOT NULL) OR
 (receipt_kind IN ('LEGACY_BAZAR','LEGACY_ONLINE_RETURN') AND vendor_id IS NULL AND po_reference IS NULL));
CREATE UNIQUE INDEX wms_ev7_legacy_ref_unique ON public.wms_inbound_documents(sj_key) WHERE receipt_kind<>'PURCHASE';
ALTER TABLE public.wms_inbound_document_lines ADD COLUMN master_supplier_id uuid, ADD COLUMN master_supplier_name text;
-- Supplier snapshot deliberately has no FK: it is historical attribution, not a purchasing vendor.
CREATE FUNCTION public.wms_ev7_inbound_version() RETURNS text LANGUAGE sql STABLE SET search_path TO public,pg_temp AS $$ SELECT 'EV7-001'::text $$;
CREATE FUNCTION public.wms_ev7_master_suppliers(p_variant_ids uuid[]) RETURNS TABLE(variant_id uuid,master_supplier_id uuid,master_supplier_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public,pg_temp AS $$
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 IF p_variant_ids IS NULL OR cardinality(p_variant_ids) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Daftar SKU tidak valid'; END IF;
 RETURN QUERY SELECT pv.id,p.primary_supplier_id,s.name FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id LEFT JOIN public.suppliers s ON s.id=p.primary_supplier_id WHERE pv.id=ANY(p_variant_ids);
END; $$;
CREATE OR REPLACE FUNCTION public.wms_receive_legacy_inbound_ev7(p_request_id uuid, p_receipt_kind text, p_delivery_note text, p_received_date date, p_notes text, p_lines jsonb, p_confirm_not_in_opening boolean)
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
  v_supplier_id uuid;
  v_supplier_name text;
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
  IF coalesce(v_role,'') NOT IN ('owner','admin','warehouse_manager','warehouse_staff') THEN
    RAISE EXCEPTION 'Akses ditolak: pengguna tidak berhak menerima stok';
  END IF;
  IF p_receipt_kind IS NULL OR p_receipt_kind NOT IN ('LEGACY_BAZAR','LEGACY_ONLINE_RETURN') OR p_confirm_not_in_opening IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Jenis penerimaan atau konfirmasi stok awal tidak valid';
  END IF;
  PERFORM public.wms_require_live();
  IF p_request_id IS NULL OR p_received_date IS NULL
     OR v_sj IS NULL OR length(v_sj)>120
     OR length(coalesce(v_notes,''))>500 THEN
    RAISE EXCEPTION 'Dokumen Inbound tidak lengkap atau melebihi batas panjang';
  END IF;
  IF p_lines IS NULL OR coalesce(jsonb_typeof(p_lines),'') <> 'array' THEN
    RAISE EXCEPTION 'Daftar SKU harus array';
  END IF;
  IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Daftar SKU harus terdiri atas 1 sampai 200 SKU';
  END IF;
  v_sj_key := upper(regexp_replace(v_sj,'\s+',' ','g'));

  -- Retry request yang sama harus menghasilkan balasan identik tanpa movement baru.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  SELECT * INTO v_existing FROM public.wms_inbound_documents
  WHERE request_id=p_request_id;
  IF FOUND THEN
    PERFORM public.wms_assert_warehouse_active(v_existing.warehouse_id);
    IF v_existing.created_by IS DISTINCT FROM v_user
      OR v_existing.receipt_kind IS DISTINCT FROM p_receipt_kind
      OR v_existing.vendor_id IS NOT NULL
      OR v_existing.sj_key IS DISTINCT FROM v_sj_key
      OR v_existing.received_date IS DISTINCT FROM p_received_date
      OR v_existing.po_reference IS NOT NULL
      OR v_existing.notes IS DISTINCT FROM v_notes
      OR v_existing.request_lines IS DISTINCT FROM p_lines THEN
      RAISE EXCEPTION 'Request ID sudah dipakai untuk data berbeda';
    END IF;
    RETURN v_existing.result;
  END IF;

  IF p_received_date IS DISTINCT FROM (now() AT TIME ZONE 'Asia/Jakarta')::date THEN
    RAISE EXCEPTION 'Tanggal penerimaan harus hari ini (WIB)';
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
    IF EXISTS (SELECT 1 FROM public.stock_movements m
      WHERE m.variant_id=v_variant AND m.movement_type::text IN ('inbound','return_in')
        AND upper(regexp_replace(btrim(coalesce(m.reference_no,'')),'\s+',' ','g'))=v_sj_key) THEN
      RAISE EXCEPTION 'SKU dan referensi sudah tercatat pada movement Inbound/Return In';
    END IF;
    v_doc_total:=v_doc_total+v_line_expected;
  END LOOP;

  v_receipt:='LRI-'||to_char(now() at time zone 'Asia/Jakarta','YYYYMMDD')||'-'||upper(left(replace(p_request_id::text,'-',''),12));
  -- Unique partial index on legacy reference (all legacy kinds and warehouses) prevents concurrent duplicates.
  INSERT INTO public.wms_inbound_documents(
    request_id,receipt_no,vendor_id,receipt_kind,sj_number,sj_key,received_date,
    po_reference,notes,request_lines,result,created_by
  ) VALUES(
    p_request_id,v_receipt,NULL,p_receipt_kind,v_sj,v_sj_key,p_received_date,
    NULL,v_notes,p_lines,'{}'::jsonb,v_user
  );

  PERFORM public.wms_assert_warehouse_active((SELECT warehouse_id FROM public.wms_inbound_documents WHERE request_id=p_request_id));
  -- Semua movement dalam transaksi database yang sama; satu error = semuanya rollback.
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_variant:=(v_line->>'variant_id')::uuid;
    v_line_expected:=(v_line->>'total_qty')::integer;
    SELECT pv.sku,p.primary_supplier_id,s.name INTO STRICT v_sku,v_supplier_id,v_supplier_name
      FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id
      LEFT JOIN public.suppliers s ON s.id=p.primary_supplier_id WHERE pv.id=v_variant;
    v_result_items:='[]'::jsonb;
    FOR v_qc_item IN SELECT value FROM jsonb_array_elements(v_line->'items') LOOP
      v_qc:=upper(v_qc_item->>'qc');
      v_qty:=(v_qc_item->>'qty')::integer;
      v_location:=(v_qc_item->>'location_id')::uuid;
      v_move:=NULL;
      SELECT s.new_movement_no,s.destination_qty_after INTO v_move,v_after
      FROM public.receive_inbound_stock(
        v_variant,v_location,v_qty,v_sj,
        concat_ws(' | ',v_notes,'Dokumen '||v_receipt,p_receipt_kind,'Konfirmasi di luar stok awal','Supplier master '||v_supplier_id::text)
      ) s;
      IF v_move IS NULL THEN RAISE EXCEPTION 'Gagal membuat movement untuk SKU %, QC %',v_sku,v_qc; END IF;
      v_result_items:=v_result_items||jsonb_build_array(jsonb_build_object(
        'qc',v_qc,'qty',v_qty,'location_id',v_location,
        'movement_no',v_move,'destination_qty_after',v_after
      ));
    END LOOP;
    INSERT INTO public.wms_inbound_document_lines(
      document_request_id,variant_id,total_qty,qc_items,result,master_supplier_id,master_supplier_name
    ) VALUES(p_request_id,v_variant,v_line_expected,v_line->'items',v_result_items,v_supplier_id,v_supplier_name);
    v_result_lines:=v_result_lines||jsonb_build_array(jsonb_build_object(
      'variant_id',v_variant,'sku',v_sku,'total_qty',v_line_expected,'items',v_result_items,
      'master_supplier_id',v_supplier_id,'master_supplier_name',v_supplier_name
    ));
  END LOOP;

  v_result:=jsonb_build_object(
    'request_id',p_request_id,'receipt_no',v_receipt,'vendor_id',NULL::uuid,'receipt_kind',p_receipt_kind,
    'sj_number',v_sj,'line_count',jsonb_array_length(p_lines),
    'total_qty',v_doc_total,'lines',v_result_lines
  );
  UPDATE public.wms_inbound_documents SET result=v_result WHERE request_id=p_request_id;
  RETURN v_result;
END;
$function$
;
REVOKE ALL ON FUNCTION public.wms_receive_legacy_inbound_ev7(uuid,text,text,date,text,jsonb,boolean) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.wms_ev7_master_suppliers(uuid[]) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.wms_ev7_inbound_version() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_receive_legacy_inbound_ev7(uuid,text,text,date,text,jsonb,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.wms_ev7_master_suppliers(uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.wms_ev7_inbound_version() TO authenticated;
COMMIT;
