-- Stage 1 candidate. Apply only after separate schema/ACL review.
BEGIN;
CREATE TABLE public.wms_online_returns (
  return_id uuid PRIMARY KEY REFERENCES public.stock_movements(id),
  outbound_id uuid NOT NULL REFERENCES public.stock_movements(id),
  request_id uuid NOT NULL REFERENCES public.wms_return_batches_v65(request_id) DEFERRABLE INITIALLY DEFERRED,
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  qc text NOT NULL CHECK (qc IN ('NORMAL','DEFECT','REJECT')),
  source_reference text, source_channel text NOT NULL,
  source_sales_id uuid, source_hpp numeric,
  CHECK ((source_sales_id IS NULL) = (source_hpp IS NULL))
);
CREATE INDEX wms_online_returns_source ON public.wms_online_returns(outbound_id);
ALTER TABLE public.wms_online_returns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_online_returns FROM PUBLIC, anon, authenticated, service_role;

-- Private projection shared by lookup and posting. Unlinked historical receipts
-- cannot safely be attributed by reference. Hold ambiguous sources for review.
CREATE VIEW public.wms_online_sources AS
SELECT m.id, m.movement_no, m.created_at, m.variant_id, m.reference_no, m.sales_channel,
       m.quantity, a.warehouse_id,
       (SELECT coalesce(sum(r.quantity),0) FROM public.wms_online_returns r WHERE r.outbound_id=m.id) AS returned,
       EXISTS (SELECT 1 FROM public.stock_movements h
               WHERE h.movement_type='return_in' AND h.variant_id=m.variant_id AND h.created_at>=m.created_at
               AND NOT EXISTS (SELECT 1 FROM public.wms_online_returns r WHERE r.return_id=h.id)) AS needs_review
FROM public.stock_movements m
JOIN public.locations l ON l.id=m.from_location_id
JOIN public.stock_areas a ON a.id=l.area_id
WHERE m.movement_type='outbound' AND m.transaction_type='sale' AND m.quantity>0
  AND m.sales_channel IN ('TikTok Shop','Shopee','Tokopedia','Lazada','Website','WhatsApp');
REVOKE ALL ON public.wms_online_sources FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.wms_online_return_lookup(p_warehouse_id uuid, p_search text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $lookup$
BEGIN
  IF (public.wms_return_capability_v65(p_warehouse_id)->>'can_return')::boolean IS NOT TRUE
     OR length(trim(coalesce(p_search,''))) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Akses atau pencarian tidak valid';
  END IF;
  PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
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
END;$lookup$;
REVOKE ALL ON FUNCTION public.wms_online_return_lookup(uuid,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_online_return_lookup(uuid,text) TO authenticated;

-- Preserve the V6.7.5 V65 endpoint, including replay of completed pre-upgrade
-- requests. New IN writes always require the original movement, even on old clients.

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
COMMIT;
