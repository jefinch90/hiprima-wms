BEGIN;
SET LOCAL lock_timeout='3s';
-- Requesting stock is not a movement. Only the existing authorized dispatch posts inventory.
CREATE TABLE public.ce_restock_request_v1(
 id uuid PRIMARY KEY, event uuid NOT NULL REFERENCES public.pos_event_p0(id),
 ref text NOT NULL UNIQUE, requester uuid NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(),
 picker uuid, picked_at timestamptz, closed_at timestamptz, closed_by uuid, close_reason text,
 CHECK ((closed_at IS NULL)=(closed_by IS NULL))
);
CREATE TABLE public.ce_restock_line_v1(
 request uuid NOT NULL REFERENCES public.ce_restock_request_v1(id), variant uuid NOT NULL REFERENCES public.product_variants(id),
 qc text NOT NULL CHECK(qc IN ('NORMAL','DEFECT')), qty integer NOT NULL CHECK(qty>0), sent integer NOT NULL DEFAULT 0 CHECK(sent>=0 AND sent<=qty),
 reason text NOT NULL, position text, PRIMARY KEY(request,variant,qc)
);
CREATE TABLE public.ce_restock_shipment_v1(
 transfer uuid PRIMARY KEY REFERENCES public.wms_interwarehouse_transfers(id),
 request uuid NOT NULL REFERENCES public.ce_restock_request_v1(id), actor uuid NOT NULL, sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.ce_restock_op_v1(
 id uuid PRIMARY KEY, event uuid NOT NULL, actor uuid NOT NULL, op text NOT NULL, payload jsonb NOT NULL, result jsonb NOT NULL
);
CREATE INDEX ce_restock_event_v1 ON public.ce_restock_request_v1(event,requested_at DESC) WHERE closed_at IS NULL;
CREATE INDEX ce_restock_variant_v1 ON public.ce_restock_line_v1(variant,qc,request) WHERE sent<qty;
CREATE INDEX ce_restock_shipment_req_v1 ON public.ce_restock_shipment_v1(request);
ALTER TABLE public.ce_restock_request_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ce_restock_line_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ce_restock_shipment_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ce_restock_op_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_restock_request_v1,public.ce_restock_line_v1,public.ce_restock_shipment_v1,public.ce_restock_op_v1 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.ce_restock_list_v1(eid uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
SELECT coalesce(jsonb_agg(jsonb_build_object(
'id',r.id,'ref',r.ref,'requested_at',r.requested_at,'requester',coalesce(nullif(p.full_name,''),'Tim Store'),
'picker_id',r.picker,'picker',coalesce(nullif(pk.full_name,''),CASE WHEN r.picker IS NOT NULL THEN 'Tim Gudang Utama' END),'picked_at',r.picked_at,'closed_at',r.closed_at,'close_reason',r.close_reason,
'lines',coalesce(l.rows,'[]'::jsonb),'shipments',coalesce(s.rows,'[]'::jsonb),
'requested_qty',l.requested_qty,'sent_qty',l.sent_qty,
'status',CASE WHEN r.closed_at IS NOT NULL THEN 'closed' WHEN l.sent_qty=l.requested_qty THEN CASE WHEN coalesce(s.transit,false) THEN 'sent' WHEN coalesce(s.short,false) THEN 'closed_short' ELSE 'received' END WHEN l.sent_qty>0 THEN 'partial' WHEN r.picker IS NOT NULL THEN 'picking' ELSE 'requested' END
) ORDER BY (r.closed_at IS NULL AND l.sent_qty<l.requested_qty) DESC,r.requested_at DESC),'[]')
FROM public.ce_restock_request_v1 r
LEFT JOIN public.profiles p ON p.id=r.requester LEFT JOIN public.profiles pk ON pk.id=r.picker
JOIN LATERAL(SELECT sum(x.qty)::int requested_qty,sum(x.sent)::int sent_qty,jsonb_agg(jsonb_build_object('variant',x.variant,'sku',v.sku,'qc',x.qc,'qty',x.qty,'sent',x.sent,'reason',x.reason,'position',x.position) ORDER BY v.sku,x.qc) rows FROM public.ce_restock_line_v1 x JOIN public.product_variants v ON v.id=x.variant WHERE x.request=r.id)l ON true
LEFT JOIN LATERAL(SELECT bool_or(t.status='IN_TRANSIT') transit,bool_or(t.status='CLOSED_SHORT') short,jsonb_agg(jsonb_build_object('transfer',t.id,'ref',t.transfer_no,'status',t.status,'qty',(SELECT sum(tl.qty) FROM public.wms_interwarehouse_transfer_lines tl WHERE tl.transfer_id=t.id),'received',(SELECT sum(tl.partial_received_qty) FROM public.wms_interwarehouse_transfer_lines tl WHERE tl.transfer_id=t.id)) ORDER BY d.sent_at) rows FROM public.ce_restock_shipment_v1 d JOIN public.wms_interwarehouse_transfers t ON t.id=d.transfer WHERE d.request=r.id)s ON true
WHERE r.event=eid
$f$;
REVOKE ALL ON FUNCTION public.ce_restock_list_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_event_restock_request_v1(op text,p jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid();who text; main_wh uuid;store_wh uuid;eid uuid;req uuid;doc uuid;can_request boolean;can_ship boolean;boss boolean;snap jsonb;prior public.ce_restock_op_v1%ROWTYPE;
 r public.ce_restock_request_v1%ROWTYPE; j jsonb;x record;v_id uuid;qc_text text;q int;already int;source jsonb;why text;pos text;ans jsonb;ref_no text;batch jsonb;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 SELECT c.warehouse_id INTO STRICT main_wh FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE warehouse_key='UTAMA';
 SELECT c.warehouse_id INTO STRICT store_wh FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active WHERE warehouse_key='STORE';
 boss:=who IN ('owner','admin');
 can_request:=who IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') AND public.wms_can_operate(store_wh) IS TRUE;
 can_ship:=who IN ('owner','admin','warehouse_manager','warehouse_staff') AND public.wms_can_operate(main_wh) IS TRUE;
 IF a IS NULL OR who IS NULL OR NOT(coalesce(can_request,false) OR coalesce(can_ship,false)) OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses permintaan restok ditolak'; END IF;
 eid:=(p->>'id')::uuid;
 IF eid IS NULL OR NOT EXISTS(SELECT FROM public.pos_event_p0 e WHERE e.id=eid AND e.wh=store_wh) THEN RAISE EXCEPTION 'Event tidak tersedia'; END IF;
 IF op='list' THEN RETURN jsonb_build_object('event',eid,'canRequest',can_request,'canShip',can_ship,'canCancel',boss,'requests',public.ce_restock_list_v1(eid)); END IF;
 IF op NOT IN ('submit','start','dispatch','cancel') OR (op='submit' AND NOT can_request) OR (op IN ('start','dispatch') AND NOT can_ship) OR (op='cancel' AND NOT boss) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses tindakan ditolak'; END IF;
 PERFORM public.wms_require_live();
 req:=(p->>'request')::uuid;
 IF req IS NULL THEN RAISE EXCEPTION 'Nomor tindakan wajib'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||store_wh,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-restock:'||eid,0));
 SELECT * INTO prior FROM public.ce_restock_op_v1 WHERE id=req;
 IF FOUND THEN
  IF prior.event<>eid OR prior.actor<>a OR prior.op<>op OR prior.payload<>p THEN RAISE EXCEPTION 'Nomor permintaan telah dipakai'; END IF;
  RETURN prior.result;
 END IF;
 IF NOT EXISTS(SELECT FROM public.pos_event_p0 e JOIN public.ce_r3_mode m ON m.event=e.id WHERE e.id=eid AND e.wh=store_wh AND e.state='approved' AND ((e.ends>now() AND m.phase IN ('prepared','active')) OR (op='cancel' AND m.phase='closing'))) THEN RAISE EXCEPTION 'Event tidak menerima permintaan'; END IF;
 IF op='submit' THEN
  batch:=p->'lines';
  IF jsonb_typeof(batch) IS DISTINCT FROM 'array' OR jsonb_array_length(batch) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Pilih 1–200 SKU/kondisi'; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(batch) l WHERE l->>'variant' IS NULL OR coalesce(l->>'qc','') NOT IN ('NORMAL','DEFECT') OR jsonb_typeof(l->'qty') IS DISTINCT FROM 'number' OR coalesce(l->>'qty','') !~ '^[1-9][0-9]*$' OR coalesce(l->>'reason','') NOT IN ('Display fisik kosong','Antisipasi penjualan','Pemerataan display','Kebutuhan lainnya')) OR EXISTS(SELECT FROM jsonb_array_elements(batch) l GROUP BY l->>'variant',l->>'qc' HAVING count(*)>1) THEN RAISE EXCEPTION 'SKU, kondisi, qty atau alasan tidak valid'; END IF;
  snap:=public.ce_refill_snapshot_v1(eid,main_wh,store_wh);
  SELECT count(*)+1 INTO already FROM public.ce_restock_request_v1 WHERE (requested_at AT TIME ZONE 'Asia/Jakarta')::date=(now() AT TIME ZONE 'Asia/Jakarta')::date;
  ref_no:='REQ-'||to_char(now(),'DDMMYY')||'-'||lpad(already::text,greatest(3,length(already::text)),'0');
  INSERT INTO public.ce_restock_request_v1(id,event,ref,requester) VALUES(req,eid,ref_no,a);
  FOR j IN SELECT value FROM jsonb_array_elements(batch) LOOP
   v_id:=(j->>'variant')::uuid;qc_text:=j->>'qc';q:=(j->>'qty')::int;why:=j->>'reason';
   SELECT l INTO source FROM jsonb_array_elements(snap) l WHERE (l->>'variant')::uuid=v_id AND l->>'qc'=qc_text;
   IF source IS NULL OR (source->>'shipping')::int+(source->>'receiving')::int+(source->>'blocked')::int>0 THEN RAISE EXCEPTION 'SKU/kondisi atau kiriman berubah; muat ulang'; END IF;
   SELECT coalesce(sum(l.qty-l.sent),0)::int INTO already FROM public.ce_restock_line_v1 l JOIN public.ce_restock_request_v1 d ON d.id=l.request WHERE d.event=eid AND d.closed_at IS NULL AND l.variant=v_id AND l.qc=qc_text AND l.sent<l.qty;
   IF already>0 AND j->'extra' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Sudah ada permintaan SKU; konfirmasi hanya jumlah tambahan'; END IF;
   IF q>greatest(0,(source->>'main')::int-already) THEN RAISE EXCEPTION 'Qty melebihi saldo Utama setelah permintaan berjalan'; END IF;
   SELECT loc.code INTO pos FROM public.ce_display_position_v1 d JOIN public.locations loc ON loc.id=d.location WHERE d.event=eid AND d.variant=v_id AND d.qc=qc_text;
   INSERT INTO public.ce_restock_line_v1(request,variant,qc,qty,reason,position) VALUES(req,v_id,qc_text,q,why,pos);
  END LOOP;
  ans:=jsonb_build_object('request',req,'ref',ref_no,'status','requested','qty',(SELECT sum(qty) FROM public.ce_restock_line_v1 WHERE request=req));
 ELSE
  doc:=(p->>'document')::uuid;
  SELECT * INTO r FROM public.ce_restock_request_v1 WHERE id=doc AND event=eid FOR UPDATE;
  IF NOT FOUND OR r.closed_at IS NOT NULL OR NOT EXISTS(SELECT FROM public.ce_restock_line_v1 WHERE request=doc AND sent<qty) THEN RAISE EXCEPTION 'Permintaan sudah selesai atau tidak ditemukan'; END IF;
  IF op='start' THEN
   IF r.picker IS NOT NULL AND r.picker<>a AND NOT boss THEN RAISE EXCEPTION 'Picking sedang ditangani petugas lain';END IF;
   UPDATE public.ce_restock_request_v1 SET picker=a,picked_at=CASE WHEN picker=a THEN coalesce(picked_at,now()) ELSE now() END WHERE id=doc;
   ans:=jsonb_build_object('request',req,'document',doc,'status','picking');
  ELSIF op='cancel' THEN
   why:=trim(coalesce(p->>'reason',''));
   IF char_length(why) NOT BETWEEN 5 AND 200 THEN RAISE EXCEPTION 'Alasan pembatalan sisa wajib'; END IF;
   UPDATE public.ce_restock_request_v1 SET closed_at=now(),closed_by=a,close_reason=why WHERE id=doc;
   ans:=jsonb_build_object('request',req,'document',doc,'status','closed');
  ELSE
   batch:=p->'lines';
   IF r.picker IS DISTINCT FROM a OR p->'departed' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(batch) IS DISTINCT FROM 'array' OR jsonb_array_length(batch) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Mulai picking dan konfirmasi barang fisik berangkat'; END IF;
   IF EXISTS(SELECT FROM jsonb_array_elements(batch) l WHERE l->'confirmed' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(l->'qty') IS DISTINCT FROM 'number' OR coalesce(l->>'qty','') !~ '^[1-9][0-9]*$' OR coalesce(l->>'qc','') NOT IN ('NORMAL','DEFECT') OR l->>'variant_id' IS NULL OR l->>'from_location_id' IS NULL OR jsonb_typeof(l->'expected_display') IS DISTINCT FROM 'number' OR coalesce(l->>'expected_display','') !~ '^[0-9]+$') OR EXISTS(SELECT FROM jsonb_array_elements(batch) l GROUP BY l->>'variant_id',l->>'from_location_id' HAVING count(*)>1) THEN RAISE EXCEPTION 'Baris picking tidak valid'; END IF;
   IF EXISTS(SELECT FROM jsonb_to_recordset(batch) l(variant_id uuid,from_location_id uuid,qc text,qty int,expected_display int,confirmed boolean)
    LEFT JOIN public.locations loc ON loc.id=l.from_location_id AND loc.is_active LEFT JOIN public.stock_areas sa ON sa.id=loc.area_id AND sa.is_active AND sa.warehouse_id=main_wh
    WHERE sa.id IS NULL OR upper(sa.area_type::text)<>l.qc OR NOT EXISTS(SELECT FROM public.ce_restock_line_v1 k WHERE k.request=doc AND k.variant=l.variant_id AND k.qc=l.qc AND k.sent<k.qty)) THEN RAISE EXCEPTION 'Rak, SKU atau QC tidak sesuai permintaan';END IF;
   FOR x IN SELECT l.variant_id,l.qc,sum(l.qty)::int qty FROM jsonb_to_recordset(batch) l(variant_id uuid,qc text,qty int) GROUP BY l.variant_id,l.qc LOOP
    IF NOT EXISTS(SELECT FROM public.ce_restock_line_v1 k WHERE k.request=doc AND k.variant=x.variant_id AND k.qc=x.qc AND k.qty-k.sent>=x.qty) THEN RAISE EXCEPTION 'Qty kirim melebihi sisa permintaan';END IF;
   END LOOP;
   IF EXISTS(SELECT FROM public.wms_interwarehouse_transfers t WHERE t.id=req) THEN RAISE EXCEPTION 'Nomor transfer telah dipakai';END IF;
   ans:=public.wms_clearance_refill_v1('dispatch',jsonb_build_object('id',eid,'request',req,'target',3,'lines',batch));
   IF ans->>'transfer_no' IS NULL OR coalesce(ans->>'status','') NOT IN ('IN_TRANSIT','RECEIVED','CLOSED_SHORT') THEN RAISE EXCEPTION 'Bukti kiriman belum terverifikasi';END IF;
   INSERT INTO public.ce_restock_shipment_v1(transfer,request,actor) VALUES(req,doc,a);
   FOR x IN SELECT l.variant_id,l.qc,sum(l.qty)::int qty FROM jsonb_to_recordset(batch) l(variant_id uuid,qc text,qty int) GROUP BY l.variant_id,l.qc LOOP
    UPDATE public.ce_restock_line_v1 SET sent=sent+x.qty WHERE request=doc AND variant=x.variant_id AND qc=x.qc;
   END LOOP;
   ans:=ans||jsonb_build_object('request',req,'document',doc);
  END IF;
 END IF;
 INSERT INTO public.ce_restock_op_v1 VALUES(req,eid,a,op,p,ans);
 RETURN ans;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_restock_request_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_restock_request_v1(text,jsonb) TO authenticated;

CREATE FUNCTION public.ce_restock_actions_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
SELECT coalesce(jsonb_agg(jsonb_build_object('id','event-restock:'||r.id,'module','Clearance Event','title',CASE WHEN r.picker IS NULL THEN 'Permintaan restok menunggu picking' ELSE 'Sisa permintaan restok perlu dikirim' END,'detail',r.ref||' · '||x.remaining||' pcs belum dikirim','scope','Gudang Utama → Offline Store','state',CASE WHEN now()-r.requested_at>interval '1 day' THEN 'Terlambat' ELSE 'Menunggu' END,'at',r.requested_at,'pic','Tim Gudang Utama','mine',p.role::text IN ('owner','admin','warehouse_manager','warehouse_staff') AND public.wms_can_operate(m.warehouse_id) IS TRUE,'action','Buka permintaan','href','/event-refill/?permintaan=1&request='||r.id,'kind','event-restock')),'[]')
FROM public.ce_restock_request_v1 r JOIN public.pos_event_p0 e ON e.id=r.event JOIN public.ce_r3_mode mode ON mode.event=e.id JOIN public.profiles p ON p.id=auth.uid() AND p.is_active JOIN public.wms_warehouse_config m ON m.warehouse_key='UTAMA'
JOIN LATERAL(SELECT sum(qty-sent) remaining FROM public.ce_restock_line_v1 WHERE request=r.id)x ON x.remaining>0
WHERE r.closed_at IS NULL AND mode.phase IN ('prepared','active','closing') AND p.role::text IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') AND (public.wms_can_operate(e.wh) IS TRUE OR (p.role::text<>'operational_manager' AND public.wms_can_operate(m.warehouse_id) IS TRUE))
$f$;
REVOKE ALL ON FUNCTION public.ce_restock_actions_v1() FROM PUBLIC,anon,authenticated,service_role;
DO $patch$ DECLARE s text;needle text:='RETURN jsonb_build_object(''rows'',report||public.ce_correction_actions_v1(),';BEGIN
 s:=pg_get_functiondef('public.wms_action_center_v1()'::regprocedure);
 IF length(s)-length(replace(s,needle,''))<>length(needle) THEN RAISE EXCEPTION 'Baseline Pusat Tindakan berbeda';END IF;
 EXECUTE replace(s,needle,'BEGIN report:=report||public.ce_restock_actions_v1(); EXCEPTION WHEN OTHERS THEN failures:=failures||jsonb_build_array(''Permintaan Restok Event''); END; '||needle);
END $patch$;
COMMIT;
