-- Candidate only, not applied. Smart PO inbound: existing stock RPC + PO receipt links atomically.
-- Existing stock/legacy paths are unchanged. Multiple lines for a single SKU allocate deterministically.
BEGIN;

CREATE SCHEMA IF NOT EXISTS wms_po_inbound_private;
REVOKE ALL ON SCHEMA wms_po_inbound_private FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS wms_po_inbound_private.request (
  request_id uuid PRIMARY KEY REFERENCES public.wms_inbound_documents(request_id) ON DELETE RESTRICT,
  po_id uuid NOT NULL REFERENCES public.wms_po_orders(id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT,
  actor uuid NOT NULL REFERENCES auth.users(id),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE wms_po_inbound_private.request ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE wms_po_inbound_private.request FROM PUBLIC, anon, authenticated;

-- One physical stock movement can span two existing lines of the SAME PO.
-- A movement cannot be allocated twice: guard checks total and parent, pair is unique.
ALTER TABLE public.wms_po_receipts DROP CONSTRAINT wms_po_receipts_stock_movement_id_key;
ALTER TABLE public.wms_po_receipts ADD CONSTRAINT wms_po_receipts_movement_line_key UNIQUE(stock_movement_id,po_line_id);

CREATE OR REPLACE FUNCTION wms_po_inbound_private.guard_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE l public.wms_po_lines%ROWTYPE; o public.wms_po_orders%ROWTYPE;
 m public.stock_movements%ROWTYPE; allocated bigint; qty_line bigint;
BEGIN
 SELECT * INTO l FROM public.wms_po_lines WHERE id=NEW.po_line_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PO_SMART: item PO tidak ditemukan'; END IF;
 SELECT * INTO o FROM public.wms_po_orders WHERE id=l.po_id FOR UPDATE;
 IF o.status IS DISTINCT FROM 'FINAL' THEN RAISE EXCEPTION 'PO_SMART: hanya PO final'; END IF;
 SELECT * INTO m FROM public.stock_movements WHERE id=NEW.stock_movement_id FOR UPDATE;
 IF NOT FOUND OR lower(m.movement_type::text)<>'inbound' OR m.variant_id IS DISTINCT FROM l.variant_id THEN
   RAISE EXCEPTION 'PO_SMART: movement bukan inbound SKU yang sesuai';
 END IF;
 IF EXISTS (SELECT 1 FROM public.wms_po_receipts r JOIN public.wms_po_lines x ON x.id=r.po_line_id
             WHERE r.stock_movement_id=m.id AND x.po_id<>o.id) THEN
   RAISE EXCEPTION 'PO_SMART: movement sudah dialokasikan ke PO lain';
 END IF;
 SELECT coalesce(sum(qty_received),0) INTO allocated FROM public.wms_po_receipts WHERE stock_movement_id=m.id;
 SELECT coalesce(sum(qty_received),0) INTO qty_line FROM public.wms_po_receipts WHERE po_line_id=l.id;
 IF NEW.qty_received<=0 OR allocated+NEW.qty_received>m.quantity
   OR qty_line+NEW.qty_received>l.ordered_qty-l.cancelled_qty THEN
   RAISE EXCEPTION 'PO_SMART: qty penerimaan melebihi sisa PO atau movement';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION wms_po_inbound_private.guard_receipt() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER wms_po_receipt_allocation_guard_v1 BEFORE INSERT ON public.wms_po_receipts
FOR EACH ROW EXECUTE FUNCTION wms_po_inbound_private.guard_receipt();

CREATE OR REPLACE FUNCTION wms_po_inbound_private.assert_scope(w uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r text;
BEGIN
 SELECT role::text INTO r FROM public.profiles WHERE id=auth.uid() AND is_active;
 IF auth.uid() IS NULL OR coalesce(r,'') NOT IN ('owner','admin','warehouse_manager','operational_manager','sales_coordinator','warehouse_staff')
    OR w IS NULL THEN RAISE EXCEPTION 'PO_SMART: akses penerimaan ditolak' USING ERRCODE='42501'; END IF;
 PERFORM public.wms_sc_active(w);
 IF r='sales_coordinator' THEN
   IF public.wms_sc_lane(w) IS NOT TRUE THEN RAISE EXCEPTION 'PO_SMART: akses gudang ditolak' USING ERRCODE='42501'; END IF;
 ELSIF public.wms_can_operate(w) IS NOT TRUE THEN
   RAISE EXCEPTION 'PO_SMART: akses gudang ditolak' USING ERRCODE='42501';
 END IF;
END $$;
REVOKE ALL ON FUNCTION wms_po_inbound_private.assert_scope(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.wms_po_smart_inbound_options_v1(p_warehouse_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE data jsonb;
BEGIN
 PERFORM wms_po_inbound_private.assert_scope(p_warehouse_id);
 WITH receipt AS (
   SELECT po_line_id,sum(qty_received)::bigint qty FROM public.wms_po_receipts GROUP BY po_line_id
 ), mapped AS (
   SELECT l.po_id,l.variant_id,v.sku,p.name AS product_name,
     CASE WHEN nullif(btrim(v.barcode),'') IS NOT NULL AND (SELECT count(*) FROM public.product_variants b WHERE b.is_active AND upper(btrim(b.barcode))=upper(btrim(v.barcode)))=1 THEN max(btrim(v.barcode)) ELSE NULL END AS barcode,
     sum(l.ordered_qty-l.cancelled_qty)::bigint ordered,
     sum(coalesce(r.qty,0))::bigint received,
     sum(greatest(0,l.ordered_qty-l.cancelled_qty-coalesce(r.qty,0)))::bigint remaining
   FROM public.wms_po_lines l JOIN public.wms_po_orders o ON o.id=l.po_id AND o.status='FINAL'
   JOIN public.product_variants v ON v.id=l.variant_id AND v.is_active AND NOT coalesce(v.is_non_sale,false)
   JOIN public.products p ON p.id=v.product_id
   LEFT JOIN receipt r ON r.po_line_id=l.id
   GROUP BY l.po_id,l.variant_id,v.sku,p.name,v.barcode
 ), grouped AS (
   SELECT po_id,sum(ordered) ordered,sum(received) received,sum(remaining) remaining,
      jsonb_agg(jsonb_build_object('variant_id',variant_id,'sku',sku,'product_name',product_name,'barcode',barcode,
      'ordered',ordered,'received',received,'remaining',remaining) ORDER BY sku) lines
   FROM mapped GROUP BY po_id HAVING sum(remaining)>0
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',o.id,'po_number',o.po_number,'vendor_id',v.id,
   'vendor_name',v.vendor_name,'order_date',o.order_date,'ordered',g.ordered,'received',g.received,
   'remaining',g.remaining,'lines',g.lines) ORDER BY o.order_date,o.po_number),'[]'::jsonb)
 INTO data FROM grouped g JOIN public.wms_po_orders o ON o.id=g.po_id
 JOIN public.wms_vendor_master v ON v.id=o.vendor_id AND v.is_active;
 RETURN data;
END $$;
REVOKE ALL ON FUNCTION public.wms_po_smart_inbound_options_v1(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_po_smart_inbound_options_v1(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.wms_po_smart_receive_v1(
 p_request_id uuid,p_warehouse_id uuid,p_po_id uuid,p_vendor_id uuid,p_delivery_note text,
 p_received_date date,p_po_reference text,p_notes text,p_lines jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o public.wms_po_orders%ROWTYPE; old_req wms_po_inbound_private.request%ROWTYPE;
 doc public.wms_inbound_documents%ROWTYPE; l jsonb; q jsonb; variant uuid; qty integer;
 cap bigint; outstanding bigint; done bigint; r jsonb; movement public.stock_movements%ROWTYPE;
 line_rec record; item_qty integer; take integer; received_sum bigint:=0; v_user uuid:=auth.uid();
BEGIN
 PERFORM wms_po_inbound_private.assert_scope(p_warehouse_id);
 PERFORM public.wms_sc_lock();
 IF p_request_id IS NULL OR p_po_id IS NULL THEN RAISE EXCEPTION 'PO_SMART: request atau PO kosong'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 SELECT * INTO old_req FROM wms_po_inbound_private.request WHERE request_id=p_request_id;
 IF FOUND THEN
   IF old_req.po_id IS DISTINCT FROM p_po_id OR old_req.warehouse_id IS DISTINCT FROM p_warehouse_id OR old_req.actor IS DISTINCT FROM v_user THEN
     RAISE EXCEPTION 'PO_SMART: request lama berbeda';
   END IF;
   -- Original RPC verifies exact immutable document payload and actor, then returns existing result.
   PERFORM public.wms_receive_inbound_document(p_request_id,p_vendor_id,p_delivery_note,p_received_date,p_po_reference,p_notes,p_lines);
   RETURN old_req.result;
 END IF;
 IF EXISTS(SELECT 1 FROM public.wms_inbound_documents WHERE request_id=p_request_id) THEN
   RAISE EXCEPTION 'PO_SMART: penerimaan lama sudah tercatat, jangan posting ulang';
 END IF;
 PERFORM public.wms_require_live();
 IF p_received_date IS DISTINCT FROM (now() AT TIME ZONE 'Asia/Jakarta')::date THEN
    RAISE EXCEPTION 'PO_SMART: tanggal penerimaan bukan hari ini WIB';
 END IF;
 IF coalesce(jsonb_typeof(p_lines),'')<>'array' OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 THEN
   RAISE EXCEPTION 'PO_SMART: daftar SKU tidak valid';
 END IF;
 -- Lock line(s) first, then header, consistent with existing PO cancel/link functions.
 PERFORM 1 FROM public.wms_po_lines WHERE po_id=p_po_id ORDER BY id FOR UPDATE;
 SELECT * INTO o FROM public.wms_po_orders WHERE id=p_po_id FOR UPDATE;
 IF NOT FOUND OR o.status IS DISTINCT FROM 'FINAL' OR o.vendor_id IS DISTINCT FROM p_vendor_id
    OR o.po_number IS DISTINCT FROM nullif(btrim(p_po_reference),'') THEN
    RAISE EXCEPTION 'PO_SMART: PO final, vendor atau nomor referensi tidak sesuai';
 END IF;
 -- Reject unknown SKU, repeated SKU, mismatched warehouse, unsaleable master, exceeded balance.
 IF (SELECT count(*)<>count(DISTINCT value->>'variant_id') FROM jsonb_array_elements(p_lines)) THEN
    RAISE EXCEPTION 'PO_SMART: SKU kosong atau berulang';
 END IF;
 FOR l IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
   IF coalesce(l->>'total_qty','') !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'PO_SMART: qty tidak valid'; END IF;
   variant:=(l->>'variant_id')::uuid; qty:=(l->>'total_qty')::integer;
   IF NOT EXISTS(SELECT 1 FROM public.product_variants v WHERE v.id=variant AND v.is_active AND NOT coalesce(v.is_non_sale,false))
      THEN RAISE EXCEPTION 'PO_SMART: SKU tidak aktif atau tidak valid'; END IF;
   SELECT coalesce(sum(greatest(0,x.ordered_qty-x.cancelled_qty-coalesce((SELECT sum(qty_received) FROM public.wms_po_receipts WHERE po_line_id=x.id),0))),0)
   INTO cap FROM public.wms_po_lines x WHERE x.po_id=p_po_id AND x.variant_id=variant;
   IF qty>cap THEN RAISE EXCEPTION 'PO_SMART: jumlah SKU melebihi sisa PO (% pcs)',cap; END IF;
   IF coalesce(jsonb_typeof(l->'items'),'')<>'array' THEN RAISE EXCEPTION 'PO_SMART: QC tidak valid'; END IF;
   FOR q IN SELECT value FROM jsonb_array_elements(l->'items') LOOP
     IF NOT EXISTS (SELECT 1 FROM public.locations loc JOIN public.stock_areas a ON a.id=loc.area_id
       WHERE loc.id=(q->>'location_id')::uuid AND loc.is_active AND a.is_active AND a.warehouse_id=p_warehouse_id
         AND upper(a.code)=upper(q->>'qc')) THEN RAISE EXCEPTION 'PO_SMART: rak bukan gudang dan QC yang dipilih'; END IF;
   END LOOP;
 END LOOP;
 -- Existing audited inbound RPC validates all physical and QC fields and performs actual stock movements.
 r:=public.wms_receive_inbound_document(p_request_id,p_vendor_id,p_delivery_note,p_received_date,p_po_reference,p_notes,p_lines);
 SELECT * INTO doc FROM public.wms_inbound_documents WHERE request_id=p_request_id;
 IF NOT FOUND OR doc.created_by IS DISTINCT FROM v_user OR doc.warehouse_id IS DISTINCT FROM p_warehouse_id
    OR doc.po_reference IS DISTINCT FROM o.po_number OR doc.result IS DISTINCT FROM r
    OR r->>'request_id' IS DISTINCT FROM p_request_id::text THEN
    RAISE EXCEPTION 'PO_SMART: bukti penerimaan tidak sesuai';
 END IF;
 FOR l IN SELECT value FROM jsonb_array_elements(r->'lines') LOOP
    variant:=(l->>'variant_id')::uuid;
    FOR q IN SELECT value FROM jsonb_array_elements(l->'items') LOOP
      item_qty:=(q->>'qty')::integer;
      SELECT * INTO movement FROM public.stock_movements m
      WHERE m.movement_no=(q->>'movement_no')::bigint AND m.variant_id=variant
        AND m.to_location_id=(q->>'location_id')::uuid AND m.quantity=item_qty
        AND m.created_by=v_user AND lower(m.movement_type::text)='inbound'
      FOR UPDATE;
      IF NOT FOUND OR EXISTS(SELECT 1 FROM public.wms_po_receipts WHERE stock_movement_id=movement.id) THEN
         RAISE EXCEPTION 'PO_SMART: movement tidak valid atau sudah ditautkan';
      END IF;
      -- Prefer ready/shipped lines, then in-production, then unconfirmed; stable id tie-break.
      FOR line_rec IN SELECT x.id,x.ordered_qty-x.cancelled_qty-coalesce((SELECT sum(qty_received) FROM public.wms_po_receipts WHERE po_line_id=x.id),0) AS rest
        FROM public.wms_po_lines x WHERE x.po_id=p_po_id AND x.variant_id=variant
        ORDER BY CASE x.progress WHEN 'IN_TRANSIT' THEN 0 WHEN 'READY_AT_VENDOR' THEN 1 WHEN 'IN_PRODUCTION' THEN 2 ELSE 3 END,
          x.eta_date NULLS LAST,x.id LOOP
        take:=least(item_qty,greatest(0,line_rec.rest)::integer);
        IF take>0 THEN
          INSERT INTO public.wms_po_receipts(po_line_id,stock_movement_id,qty_received,linked_by)
          VALUES(line_rec.id,movement.id,take,v_user);
          item_qty:=item_qty-take;received_sum:=received_sum+take;
        END IF;
        EXIT WHEN item_qty=0;
      END LOOP;
      IF item_qty<>0 THEN RAISE EXCEPTION 'PO_SMART: alokasi penerimaan tidak lengkap'; END IF;
    END LOOP;
 END LOOP;
 IF received_sum IS DISTINCT FROM (r->>'total_qty')::bigint THEN RAISE EXCEPTION 'PO_SMART: total alokasi berbeda'; END IF;
 SELECT coalesce(sum(greatest(0,x.ordered_qty-x.cancelled_qty-coalesce(y.received,0))),0),coalesce(sum(y.received),0)
 INTO outstanding,done FROM public.wms_po_lines x
 LEFT JOIN LATERAL (SELECT coalesce(sum(qty_received),0)::bigint received FROM public.wms_po_receipts WHERE po_line_id=x.id) y ON true
 WHERE x.po_id=p_po_id;
 r:=r||jsonb_build_object('po_id',p_po_id,'po_number',o.po_number,'po_allocated_qty',received_sum,
  'po_received_qty',done,'po_remaining_qty',outstanding);
 INSERT INTO wms_po_inbound_private.request(request_id,po_id,warehouse_id,actor,result)
 VALUES(p_request_id,p_po_id,p_warehouse_id,v_user,r);
 RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.wms_po_smart_receive_v1(uuid,uuid,uuid,uuid,text,date,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_po_smart_receive_v1(uuid,uuid,uuid,uuid,text,date,text,text,jsonb) TO authenticated;

COMMIT;
