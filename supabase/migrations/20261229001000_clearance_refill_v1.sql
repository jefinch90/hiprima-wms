-- Event-only read and guarded dispatch/receive wrappers. Existing stock, sale, transfer and ACL contracts unchanged.
CREATE FUNCTION public.ce_refill_snapshot_v1(eid uuid,main_wh uuid,store_wh uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
WITH approved AS MATERIALIZED (
 SELECT l.variant,l.qc,v.sku,v.barcode,p.name product,CASE WHEN lower(regexp_replace(trim(coalesce(p.brand,'')),'\s+',' ','g')) IN ('prima hijab outfit','primahijab outfit') THEN 'Primahijab Outfit' ELSE coalesce(nullif(trim(p.brand),''),'Brand belum diisi') END brand,
 r.rack,r.stage
 FROM public.ce_r3_label l JOIN public.ce_rack r ON r.event=l.event AND r.qc=l.qc
 JOIN public.product_variants v ON v.id=l.variant JOIN public.products p ON p.id=v.product_id
 WHERE l.event=eid AND v.is_active AND p.is_active AND NOT coalesce(v.is_non_sale,false)
), source AS MATERIALIZED (
 SELECT i.variant_id variant,upper(a.area_type::text) qc,sum(i.qty_on_hand)::int qty,
 jsonb_agg(jsonb_build_object('id',loc.id,'code',loc.code,'qty',i.qty_on_hand) ORDER BY i.qty_on_hand DESC,loc.code) racks
 FROM public.inventory i JOIN public.locations loc ON loc.id=i.location_id JOIN public.stock_areas a ON a.id=loc.area_id
 WHERE a.warehouse_id=main_wh AND a.is_active AND loc.is_active AND i.qty_on_hand>0 AND upper(a.area_type::text) IN ('NORMAL','DEFECT')
 GROUP BY i.variant_id,upper(a.area_type::text)
), transit AS MATERIALIZED (
 SELECT l.variant_id variant,l.qc,
 coalesce(sum(l.qty-l.partial_received_qty) FILTER(WHERE t.notes='Clearance refill '||eid::text),0)::int shipping,
 coalesce(sum(l.qty-l.partial_received_qty) FILTER(WHERE t.notes IS DISTINCT FROM 'Clearance refill '||eid::text),0)::int blocked
 FROM public.wms_interwarehouse_transfer_lines l JOIN public.wms_interwarehouse_transfers t ON t.id=l.transfer_id
 WHERE t.source_warehouse_id=main_wh AND t.destination_warehouse_id=store_wh AND t.status='IN_TRANSIT'
 GROUP BY l.variant_id,l.qc
), sold AS MATERIALIZED (
 SELECT (j->>'sku') sku,j->>'qc' qc,sum((j->>'qty')::int)::int sold,
 coalesce(sum((j->>'qty')::int) FILTER(WHERE (l.stamp AT TIME ZONE 'Asia/Jakarta')::date=(now() AT TIME ZONE 'Asia/Jakarta')::date),0)::int today_sold,
 coalesce(sum((j->>'qty')::int) FILTER(WHERE (l.stamp AT TIME ZONE 'Asia/Jakarta')::date<(now() AT TIME ZONE 'Asia/Jakarta')::date),0)::int prior_sold
 FROM public.ce_log l CROSS JOIN LATERAL jsonb_array_elements(l.result->'items') j
 WHERE l.event=eid AND l.action='checkout' AND NOT EXISTS(SELECT FROM public.ce_void cv WHERE cv.sale=l.req AND cv.approved IS NOT NULL)
 GROUP BY 1,2
), r AS (
 SELECT a.variant,a.sku,a.barcode,a.product,a.brand,a.qc,
 coalesce(d.qty_on_hand,0) display,coalesce(s.qty,0) main,
 coalesce(t.shipping,0) shipping,coalesce(rec.qty_on_hand,0) receiving,coalesce(t.blocked,0) blocked,
 coalesce(z.sold,0) sold,coalesce(z.today_sold,0) today_sold,
 CASE WHEN (now() AT TIME ZONE 'Asia/Jakarta')::date > (coalesce((SELECT activated_at FROM public.ce_r3_mode WHERE event=eid),(SELECT starts FROM public.pos_event_p0 WHERE id=eid)) AT TIME ZONE 'Asia/Jakarta')::date THEN round(coalesce(z.prior_sold,0)::numeric / ((now() AT TIME ZONE 'Asia/Jakarta')::date-(coalesce((SELECT activated_at FROM public.ce_r3_mode WHERE event=eid),(SELECT starts FROM public.pos_event_p0 WHERE id=eid)) AT TIME ZONE 'Asia/Jakarta')::date),1) END daily_avg,coalesce(s.racks,'[]'::jsonb) racks
 FROM approved a LEFT JOIN source s ON s.variant=a.variant AND s.qc=a.qc
 LEFT JOIN public.inventory d ON d.variant_id=a.variant AND d.location_id=a.rack
 LEFT JOIN public.inventory rec ON rec.variant_id=a.variant AND rec.location_id=a.stage
 LEFT JOIN transit t ON t.variant=a.variant AND t.qc=a.qc
 LEFT JOIN sold z ON z.sku=a.sku AND z.qc=a.qc
)
SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.sku,r.qc),'[]'::jsonb) FROM r
$f$;
REVOKE ALL ON FUNCTION public.ce_refill_snapshot_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_clearance_refill_v1(op text,p jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid(); who text; main_wh uuid; store_wh uuid; eid uuid; event_row public.pos_event_p0; phase text;
 can_ship boolean; can_receive boolean; snap jsonb; req uuid; target int; batch jsonb; r record; item jsonb; found_row jsonb;
 line jsonb; result jsonb:='[]'::jsonb; subreq uuid; allowed int;
BEGIN
 PERFORM public.wms_require_live();
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 SELECT wc.warehouse_id INTO STRICT main_wh FROM public.wms_warehouse_config wc JOIN public.warehouses w ON w.id=wc.warehouse_id WHERE warehouse_key='UTAMA' AND w.is_active;
 SELECT wc.warehouse_id INTO STRICT store_wh FROM public.wms_warehouse_config wc JOIN public.warehouses w ON w.id=wc.warehouse_id WHERE warehouse_key='STORE' AND w.is_active;
 can_ship:=coalesce(public.wms_can_operate(main_wh),false) AND who IN ('owner','admin','warehouse_manager','warehouse_staff');
 can_receive:=coalesce(public.wms_can_operate(store_wh),false) AND who IN ('owner','admin');
 IF who IS NULL OR who NOT IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') OR NOT (can_ship OR public.wms_can_operate(store_wh)) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses operasional Event tidak tersedia'; END IF;
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Data tidak valid'; END IF;
 IF op='list' THEN
  IF (SELECT count(*) FROM public.pos_event_p0 e JOIN public.ce_r3_mode m ON m.event=e.id WHERE e.wh=store_wh AND e.state='approved' AND e.ends>now() AND m.phase IN ('prepared','active'))>1 THEN RAISE EXCEPTION 'Ada lebih dari satu Event yang disiapkan; hubungi Owner'; END IF;
  SELECT e.id INTO eid FROM public.pos_event_p0 e JOIN public.ce_r3_mode m ON m.event=e.id WHERE e.wh=store_wh AND e.state='approved' AND e.ends>now() AND m.phase IN ('prepared','active');
  IF eid IS NULL THEN RETURN jsonb_build_object('event',null,'rows','[]'::jsonb,'incoming','[]'::jsonb); END IF;
 ELSE
  eid:=(p->>'id')::uuid;
  IF op NOT IN ('dispatch','receive_batch') OR eid IS NULL THEN RAISE EXCEPTION 'Tindakan tidak tersedia'; END IF;
  IF (op='dispatch' AND NOT can_ship) OR (op='receive_batch' AND NOT can_receive) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses tindakan ditolak'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||store_wh,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 END IF;
 SELECT * INTO STRICT event_row FROM public.pos_event_p0 e WHERE e.id=eid AND e.wh=store_wh;
 SELECT m.phase INTO STRICT phase FROM public.ce_r3_mode m WHERE m.event=eid;
 IF event_row.state<>'approved' OR event_row.ends<=now() OR phase NOT IN ('prepared','active') THEN RAISE EXCEPTION 'Event tidak menerima stok'; END IF;
 IF op='list' THEN
  RETURN jsonb_build_object('event',eid,'name',event_row.name,'phase',phase,'updated',now(),'canDraft',can_ship,'canReceive',can_receive,
   'rows',public.ce_refill_snapshot_v1(eid,main_wh,store_wh),
   'incoming',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.transfer,x.sku,x.qc),'[]') FROM public.ce_r3_incoming(eid) x));
 END IF;
 req:=(p->>'request')::uuid;
 batch:=p->'lines';
 IF req IS NULL OR jsonb_typeof(batch) IS DISTINCT FROM 'array' OR jsonb_array_length(batch) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Maksimal 200 baris per dokumen, pilih sebagian dahulu'; END IF;
 IF op='dispatch' THEN
  -- Repeat the exact previously submitted request before evaluating the current stock need.
  IF EXISTS(SELECT FROM public.wms_interwarehouse_transfers WHERE id=req) THEN
   RETURN public.wms_dispatch_transfer_v63(req,main_wh,store_wh,batch,'Clearance refill '||eid::text);
  END IF;
  target:=(p->>'target')::int;
  IF target IS NULL OR target<1 THEN RAISE EXCEPTION 'Target display harus bilangan positif'; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(batch) j WHERE j->'confirmed' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR (j->>'qty') !~ '^[1-9][0-9]*$' OR jsonb_typeof(j->'expected_display') IS DISTINCT FROM 'number' OR (j->>'expected_display') !~ '^[0-9]+$') THEN RAISE EXCEPTION 'Cek fisik dan qty wajib sesuai'; END IF;
  snap:=public.ce_refill_snapshot_v1(eid,main_wh,store_wh);
  -- Revalidate all lines against source rack, QC, event and fresh need; group by SKU/QC.
  FOR r IN SELECT x.variant_id,upper(sa.area_type::text) qc,sum(x.qty)::int qty,min(x.expected_display) expected_display,max(x.expected_display) expected_max
   FROM jsonb_to_recordset(batch) x(variant_id uuid,from_location_id uuid,qty int,confirmed boolean,expected_display int)
   JOIN public.locations loc ON loc.id=x.from_location_id AND loc.is_active JOIN public.stock_areas sa ON sa.id=loc.area_id AND sa.is_active AND sa.warehouse_id=main_wh
   GROUP BY x.variant_id,upper(sa.area_type::text)
  LOOP
   SELECT j INTO found_row FROM jsonb_array_elements(snap) j WHERE j->>'variant'=r.variant_id::text AND j->>'qc'=r.qc;
   IF found_row IS NULL OR (found_row->>'shipping')::int+(found_row->>'receiving')::int+(found_row->>'blocked')::int>0 THEN RAISE EXCEPTION 'SKU/QC atau kiriman berubah; muat ulang draf'; END IF;
   IF r.expected_display IS NULL OR r.expected_display<>r.expected_max OR (found_row->>'display')::int>r.expected_display THEN RAISE EXCEPTION 'Stok display bertambah; muat ulang draf agar tidak mengisi dua kali'; END IF;
   allowed:=(found_row->>'main')::int;
   IF r.qty>allowed OR allowed<1 THEN RAISE EXCEPTION 'Stok Gudang Utama berubah; muat ulang draf'; END IF;
  END LOOP;
  IF EXISTS(SELECT FROM jsonb_to_recordset(batch) x(variant_id uuid,from_location_id uuid,qty int)
    WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(snap) j CROSS JOIN LATERAL jsonb_array_elements(j->'racks') ra WHERE j->>'variant'=x.variant_id::text AND ra->>'id'=x.from_location_id::text AND (ra->>'qty')::int>=x.qty)) THEN RAISE EXCEPTION 'Rak atau saldo asal berubah'; END IF;
  RETURN public.wms_dispatch_transfer_v63(req,main_wh,store_wh,batch,'Clearance refill '||eid::text);
 END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(batch) j GROUP BY j->>'line' HAVING count(*)>1) THEN RAISE EXCEPTION 'Baris penerimaan berulang'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(batch) LOOP
  BEGIN
   IF item->'inspected' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Cek fisik wajib'; END IF;
   subreq:=md5(req::text||':'||(item->>'line'))::uuid;
   SELECT public.wms_clearance_admin_v3('receive',jsonb_build_object('id',eid,'store',store_wh,'request',subreq,'line',(item->>'line')::uuid,'rack',(item->>'rack')::uuid,'qty',(item->>'qty')::int,'inspected',true,'slow',item->'slow'='true'::jsonb)) INTO line;
   result:=result||jsonb_build_array(jsonb_build_object('line',item->>'line','ok',true));
  EXCEPTION WHEN OTHERS THEN
   result:=result||jsonb_build_array(jsonb_build_object('line',item->>'line','ok',false,'message','Belum dapat diterima. Periksa kembali dokumen dan kondisi barang.'));
  END;
 END LOOP;
 RETURN jsonb_build_object('results',result);
END
$f$;
REVOKE ALL ON FUNCTION public.wms_clearance_refill_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_refill_v1(text,jsonb) TO authenticated;

-- Tagged refill shipments may only enter the correct Event receiving rack; ordinary shipments are untouched.
CREATE FUNCTION public.ce_refill_receipt_guard_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE note text; eid uuid; expected uuid;
BEGIN
 SELECT t.notes INTO note FROM public.wms_interwarehouse_transfers t WHERE t.id=NEW.transfer_id;
 IF note IS NULL OR note !~ '^Clearance refill [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NEW; END IF;
 eid:=substring(note from 18)::uuid;
 SELECT r.stage INTO expected FROM public.ce_rack r WHERE r.event=eid AND r.qc=NEW.qc;
 IF expected IS NULL OR NEW.to_location_id IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Gunakan rak EVENT TERIMA sesuai QC untuk dokumen refill'; END IF;
 RETURN NEW;
END
$f$;
REVOKE ALL ON FUNCTION public.ce_refill_receipt_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER ce_refill_receipt_guard_v1 BEFORE UPDATE OF to_location_id ON public.wms_interwarehouse_transfer_lines
FOR EACH ROW WHEN (NEW.to_location_id IS NOT NULL) EXECUTE FUNCTION public.ce_refill_receipt_guard_v1();
