BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='60s';
-- Event-specific lineage and approval ledger. Existing transfer amounts/history stay immutable.
CREATE TABLE public.ce_refill_origin_v1(
 transfer uuid PRIMARY KEY REFERENCES public.wms_interwarehouse_transfers(id) DEFERRABLE INITIALLY DEFERRED,
 event uuid NOT NULL REFERENCES public.pos_event_p0(id), registered_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.ce_transfer_correction_v1(
 id uuid PRIMARY KEY,event uuid NOT NULL REFERENCES public.pos_event_p0,line uuid NOT NULL REFERENCES public.wms_interwarehouse_transfer_lines,
 bucket text NOT NULL CHECK(bucket IN ('transit','stage','sell')),qty integer NOT NULL CHECK(qty>0),
 reason text NOT NULL CHECK(reason IN ('SKU salah','QC salah','Qty tidak sesuai','Batal dikirim','Salah penempatan')),
 note text NOT NULL CHECK(length(btrim(note)) BETWEEN 5 AND 500),
 found_sku text CHECK(length(found_sku)<=100),status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','confirmed','returned','dispatch','rejected')),
 requester uuid NOT NULL REFERENCES public.profiles(id),requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 approver uuid REFERENCES public.profiles(id),decided_at timestamptz,decision_note text,
 confirmer uuid REFERENCES public.profiles(id),confirmed_at timestamptz,physical_qty integer,system_qty integer,stock_version timestamptz,
 executed_by uuid REFERENCES public.profiles(id),executed_at timestamptz,return_movement bigint REFERENCES public.stock_movements(movement_no),return_transfer uuid UNIQUE REFERENCES public.wms_interwarehouse_transfers(id),
 CHECK((status='pending')=(approver IS NULL)),
 CHECK(status NOT IN ('confirmed','returned') OR (bucket='transit' AND confirmer IS NOT NULL AND confirmed_at IS NOT NULL AND physical_qty=system_qty+qty)),
 CHECK(status<>'returned' OR return_movement IS NOT NULL),
 CHECK(status<>'dispatch' OR (bucket IN ('stage','sell') AND return_transfer IS NOT NULL)));
CREATE UNIQUE INDEX ce_corr_one_open_v1 ON public.ce_transfer_correction_v1(line,bucket) WHERE status IN ('pending','approved','confirmed');
CREATE INDEX ce_corr_event_v1 ON public.ce_transfer_correction_v1(event,status);
CREATE TABLE public.ce_correction_requests_v1(id uuid PRIMARY KEY,event uuid NOT NULL,actor uuid NOT NULL,op text NOT NULL,payload jsonb NOT NULL,result jsonb NOT NULL,at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE public.ce_correction_permit_v1(tx bigint,doc uuid,PRIMARY KEY(tx,doc));
ALTER TABLE public.ce_refill_origin_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ce_transfer_correction_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ce_correction_requests_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ce_correction_permit_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_refill_origin_v1,public.ce_transfer_correction_v1,public.ce_correction_requests_v1,public.ce_correction_permit_v1 FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO public.ce_refill_origin_v1(transfer,event)
SELECT t.id,e.id FROM public.wms_interwarehouse_transfers t
JOIN public.pos_event_p0 e ON t.notes='Clearance refill '||e.id::text AND t.destination_warehouse_id=e.wh
JOIN public.wms_warehouse_config c ON c.warehouse_id=t.source_warehouse_id AND c.warehouse_key='UTAMA';

-- Register dispatch within the existing refill transaction, before transfer creation.
DO $patch$
DECLARE f regprocedure:='public.wms_clearance_refill_v1(text,jsonb)'::regprocedure;s text:=pg_get_functiondef(f); needle text:=$q$  RETURN public.wms_dispatch_transfer_v63(req,main_wh,store_wh,batch,'Clearance refill '||eid::text);
 END IF;$q$;
BEGIN
 IF length(s)-length(replace(s,needle,''))<>length(needle) THEN RAISE EXCEPTION 'Refill dispatch baseline changed';END IF;
 EXECUTE replace(s,needle,$q$  INSERT INTO public.ce_refill_origin_v1(transfer,event) VALUES(req,eid);
  RETURN public.wms_dispatch_transfer_v63(req,main_wh,store_wh,batch,'Clearance refill '||eid::text);
 END IF;$q$);
END $patch$;
DO $resume$
DECLARE f regprocedure:='public.wms_clearance_refill_v1(text,jsonb)'::regprocedure;s text:=pg_get_functiondef(f);needle text:=$q$ IF event_row.state<>'approved' OR event_row.ends<=now() OR phase NOT IN ('prepared','active') THEN RAISE EXCEPTION 'Event tidak menerima stok'; END IF;$q$;
BEGIN
 IF length(s)-length(replace(s,needle,''))<>length(needle) THEN RAISE EXCEPTION 'Refill status baseline changed';END IF;
 EXECUTE replace(s,needle,$q$ IF op='dispatch' THEN
  SELECT jsonb_build_object('transfer_no',t.transfer_no,'status',t.status) INTO result
  FROM public.wms_interwarehouse_transfers t JOIN public.ce_refill_origin_v1 o ON o.transfer=t.id
  WHERE t.id=(p->>'request')::uuid AND o.event=eid AND t.dispatched_by=a AND t.request_lines=p->'lines';
  IF result IS NOT NULL THEN RETURN result;END IF;
  result:='[]'::jsonb;
 END IF;
 IF event_row.state<>'approved' OR event_row.ends<=now() OR phase NOT IN ('prepared','active') THEN
  IF op='receive_batch' AND jsonb_typeof(p->'lines')='array' AND jsonb_array_length(p->'lines') BETWEEN 1 AND 200 AND (p->>'request')::uuid IS NOT NULL THEN
   FOR item IN SELECT value FROM jsonb_array_elements(p->'lines') LOOP
    subreq:=md5((p->>'request')||':'||(item->>'line'))::uuid;
    result:=result||jsonb_build_array(jsonb_build_object('line',item->>'line','ok',EXISTS(SELECT FROM public.ce_log log WHERE log.req=subreq AND log.event=eid AND log.actor=a AND log.action='receive' AND log.body=jsonb_build_object('id',eid,'store',store_wh,'request',subreq,'line',(item->>'line')::uuid,'rack',(item->>'rack')::uuid,'qty',(item->>'qty')::int,'inspected',true,'slow',item->'slow'='true'::jsonb))));
   END LOOP;
   RETURN jsonb_build_object('results',result);
  END IF;
  RAISE EXCEPTION 'Event tidak menerima stok';
 END IF;$q$);
END $resume$;
CREATE FUNCTION public.ce_refill_origin_guard_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF NEW.notes LIKE 'Clearance refill %' AND NOT EXISTS(SELECT FROM public.ce_refill_origin_v1 o JOIN public.pos_event_p0 e ON e.id=o.event JOIN public.wms_warehouse_config c ON c.warehouse_id=NEW.source_warehouse_id AND c.warehouse_key='UTAMA' WHERE o.transfer=NEW.id AND NEW.notes='Clearance refill '||o.event::text AND NEW.destination_warehouse_id=e.wh) THEN
 RAISE EXCEPTION 'Kirim stok Event dari menu Refill Event'; END IF;
 RETURN NEW;
END $f$;
CREATE TRIGGER ce_refill_origin_guard_v1 BEFORE INSERT OR UPDATE OF notes,source_warehouse_id,destination_warehouse_id ON public.wms_interwarehouse_transfers FOR EACH ROW EXECUTE FUNCTION public.ce_refill_origin_guard_v1();
CREATE FUNCTION public.ce_correction_transfer_guard_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF OLD.status=NEW.status THEN RETURN NEW; END IF;
 IF NEW.status='CLOSED_SHORT' AND EXISTS(SELECT FROM public.ce_refill_origin_v1 o WHERE o.transfer=NEW.id UNION ALL SELECT FROM public.ce_transfer_correction_v1 c WHERE c.return_transfer=NEW.id) AND NOT EXISTS(SELECT FROM public.ce_correction_permit_v1 p WHERE p.tx=txid_current() AND p.doc=NEW.id) THEN
 RAISE EXCEPTION 'Sisa kiriman Event hanya dapat ditutup lewat koreksi disetujui';END IF;
 IF EXISTS(SELECT FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE l.transfer_id=NEW.id AND c.bucket='transit' AND c.status IN ('pending','approved','confirmed','returned')) AND NOT EXISTS(SELECT FROM public.ce_correction_permit_v1 p WHERE p.tx=txid_current() AND p.doc=NEW.id) THEN
 RAISE EXCEPTION 'Dokumen memiliki koreksi Event; selesaikan lewat Koreksi Kiriman';END IF;
 RETURN NEW;
END $f$;
CREATE TRIGGER ce_correction_transfer_guard_v1 BEFORE UPDATE OF status ON public.wms_interwarehouse_transfers FOR EACH ROW EXECUTE FUNCTION public.ce_correction_transfer_guard_v1();
CREATE FUNCTION public.ce_correction_line_guard_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE event_id uuid;st uuid;event_phase text;
BEGIN
 SELECT o.event INTO event_id FROM public.ce_refill_origin_v1 o WHERE o.transfer=NEW.transfer_id;
 IF NEW.to_location_id IS NOT NULL AND EXISTS(SELECT FROM public.ce_rack r WHERE r.stage=NEW.to_location_id) THEN
 SELECT r.stage INTO st FROM public.ce_rack r WHERE r.event=event_id AND r.qc=upper(NEW.qc::text);
 SELECT m.phase INTO event_phase FROM public.ce_r3_mode m WHERE m.event=event_id;
 IF st IS DISTINCT FROM NEW.to_location_id OR event_phase NOT IN ('prepared','active','closing') OR event_phase IS NULL THEN RAISE EXCEPTION 'Rak EVENT TERIMA hanya untuk kiriman Refill Event yang sesuai';END IF;
 END IF;
 IF EXISTS(SELECT FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE l.transfer_id=NEW.transfer_id AND c.bucket='transit' AND c.status IN ('pending','approved','confirmed','returned')) AND NOT EXISTS(SELECT FROM public.ce_correction_permit_v1 p WHERE p.tx=txid_current() AND p.doc=NEW.transfer_id) THEN RAISE EXCEPTION 'Gunakan Koreksi Kiriman untuk dokumen ini';END IF;
 RETURN NEW;
END $f$;
CREATE TRIGGER ce_correction_line_guard_v1 BEFORE UPDATE OF to_location_id,partial_received_qty,receive_movement_no ON public.wms_interwarehouse_transfer_lines FOR EACH ROW EXECUTE FUNCTION public.ce_correction_line_guard_v1();
-- Do not permit inbound, adjustment or unrelated rack transfers to create Event receiving stock.
CREATE FUNCTION public.ce_event_receiving_movement_guard_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE r public.ce_rack%ROWTYPE;
BEGIN
 SELECT * INTO r FROM public.ce_rack WHERE stage=NEW.to_location_id;
 IF NOT FOUND THEN RETURN NEW;END IF;
 IF NEW.movement_type::text='transfer' AND NEW.from_location_id=r.rack THEN RETURN NEW;END IF;
 IF NEW.movement_type::text='transfer' AND NEW.from_location_id IS NULL AND EXISTS(
 SELECT FROM public.ce_refill_origin_v1 o JOIN public.wms_interwarehouse_transfers d ON d.id=o.transfer JOIN public.wms_interwarehouse_transfer_lines l ON l.transfer_id=d.id
 JOIN public.ce_r3_mode m ON m.event=o.event
 WHERE o.event=r.event AND m.phase IN ('prepared','active','closing') AND d.status='IN_TRANSIT' AND d.transfer_no=NEW.reference_no AND l.variant_id=NEW.variant_id AND upper(l.qc::text)=r.qc AND l.qty-l.partial_received_qty>=NEW.quantity)
 THEN RETURN NEW;END IF;
 RAISE EXCEPTION 'Stok EVENT TERIMA harus berasal dari kiriman Event yang sah';
END $f$;
CREATE TRIGGER ce_event_receiving_movement_guard_v1 BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.ce_event_receiving_movement_guard_v1();
-- Only a completed original line can supply a new case. Reserve the exact affected quantity.
CREATE FUNCTION public.ce_correction_held_v1(eid uuid,v uuid,q text,b text) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
 SELECT coalesce(sum(c.qty),0) FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE c.event=eid AND l.variant_id=v AND upper(l.qc::text)=q AND c.bucket=b AND c.status IN ('pending','approved','confirmed')
$f$;
DO $view$
DECLARE s text:=pg_get_viewdef('public.ce_available'::regclass,true); needle text:='i.qty_on_hand AS qty';
BEGIN
 IF length(s)-length(replace(s,needle,''))<>length(needle) THEN RAISE EXCEPTION 'Event availability view changed';END IF;
 EXECUTE 'CREATE OR REPLACE VIEW public.ce_available WITH(security_invoker=true) AS '||replace(s,needle,'greatest(0,i.qty_on_hand-public.ce_correction_held_v1(r.event,v.id,r.qc,''sell''))::integer AS qty');
END $view$;
-- Only existing protected internal view/functions read the hold total.
REVOKE ALL ON FUNCTION public.ce_correction_held_v1(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
-- The view is internal; SECURITY DEFINER checkout functions execute as its owner.
DO $snapshot$
DECLARE f regprocedure:='public.ce_refill_snapshot_v1(uuid,uuid,uuid)'::regprocedure;s text:=pg_get_functiondef(f); needle text:='coalesce(d.qty_on_hand,0) display'; needle2 text:='coalesce(t.blocked,0) blocked';
BEGIN
 IF length(s)-length(replace(s,needle,''))<>length(needle) OR length(s)-length(replace(s,needle2,''))<>length(needle2) THEN RAISE EXCEPTION 'Refill snapshot baseline changed';END IF;
 s:=replace(s,needle,'greatest(0,coalesce(d.qty_on_hand,0)-public.ce_correction_held_v1(eid,a.variant,a.qc,''sell''))::integer display');
 s:=replace(s,needle2,'(coalesce(t.blocked,0)+public.ce_correction_held_v1(eid,a.variant,a.qc,''sell'')+public.ce_correction_held_v1(eid,a.variant,a.qc,''stage''))::integer blocked');
 EXECUTE s;
END $snapshot$;
-- Preserve the original arrival validation; include completed unaffected lines of a partially corrected document.
CREATE OR REPLACE FUNCTION public.ce_r3_incoming(eid uuid) RETURNS TABLE(line uuid,variant uuid,sku text,qty integer,qc text,rack uuid,stage uuid,transfer text,kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
 WITH good AS (
 SELECT b.id line,b.variant_id variant,pv.sku,b.qty,r.qc,r.rack,r.stage,d.transfer_no::text transfer,'full'::text kind
 FROM public.ce_rack r JOIN public.pos_event_p0 e ON e.id=r.event
 JOIN public.wms_interwarehouse_transfer_lines b ON upper(b.qc::text)=r.qc AND b.partial_received_qty=0
 JOIN public.wms_interwarehouse_transfers d ON d.id=b.transfer_id AND d.status='RECEIVED' AND d.destination_warehouse_id=e.wh
 JOIN public.wms_warehouse_config wc ON wc.warehouse_id=d.source_warehouse_id AND wc.warehouse_key='UTAMA'
 JOIN public.wms_transfer_inspections_v63 ins ON ins.transfer_id=d.id AND ins.outcome='RECEIVED'
 CROSS JOIN LATERAL jsonb_to_recordset(ins.payload) z(line_id uuid,to_location_id uuid,actual_qty int,confirmed boolean)
 JOIN public.product_variants pv ON pv.id=b.variant_id JOIN public.ce_r3_label lb ON lb.event=r.event AND lb.variant=b.variant_id AND lb.qc=r.qc
 WHERE r.event=eid AND z.line_id=b.id AND z.to_location_id=r.stage AND z.confirmed AND z.actual_qty=b.qty
 AND NOT EXISTS(SELECT FROM public.ce_pass cp WHERE cp.line=b.id)
 UNION ALL
 SELECT b.id,b.variant_id,pv.sku,b.partial_received_qty,r.qc,r.rack,r.stage,d.transfer_no::text,'partial-final'::text
 FROM public.ce_rack r JOIN public.pos_event_p0 e ON e.id=r.event
 JOIN public.wms_interwarehouse_transfer_lines b ON upper(b.qc::text)=r.qc AND b.partial_received_qty>0
 JOIN public.wms_interwarehouse_transfers d ON d.id=b.transfer_id AND (d.status IN ('RECEIVED','CLOSED_SHORT') OR (d.status='IN_TRANSIT' AND b.partial_received_qty=b.qty AND EXISTS(SELECT FROM public.ce_transfer_correction_v1 c JOIN public.wms_interwarehouse_transfer_lines l ON l.id=c.line WHERE l.transfer_id=d.id AND c.bucket='transit' AND c.status<>'rejected'))) AND d.destination_warehouse_id=e.wh
 JOIN public.wms_warehouse_config wc ON wc.warehouse_id=d.source_warehouse_id AND wc.warehouse_key='UTAMA'
 JOIN public.product_variants pv ON pv.id=b.variant_id JOIN public.ce_r3_label lb ON lb.event=r.event AND lb.variant=b.variant_id AND lb.qc=r.qc
 WHERE r.event=eid AND NOT EXISTS(SELECT FROM public.ce_pass cp WHERE cp.line=b.id)
 AND (SELECT coalesce(sum(sm.quantity),0)=b.partial_received_qty AND bool_and(sm.to_location_id=r.stage AND sm.variant_id=b.variant_id AND pe.action='receive' AND pe.transfer_id=d.id AND pm.transfer_id=d.id)
 FROM public.wms_transfer_partial_movements pm JOIN public.stock_movements sm ON sm.movement_no=pm.movement_no JOIN public.wms_transfer_partial_events pe ON pe.request_id=pm.request_id WHERE pm.line_id=b.id)
 ), adjusted AS (
 SELECT g.*,g.qty-coalesce((SELECT sum(c.qty)::int FROM public.ce_transfer_correction_v1 c WHERE c.line=g.line AND c.bucket='stage' AND c.status='dispatch'),0) net
 FROM good g WHERE NOT EXISTS(SELECT FROM public.ce_transfer_correction_v1 c WHERE c.line=g.line AND c.bucket='stage' AND c.status IN ('pending','approved','confirmed'))
 )
 SELECT a.line,a.variant,a.sku,a.net,a.qc,a.rack,a.stage,a.transfer,a.kind FROM adjusted a WHERE a.net>0
$f$;
CREATE FUNCTION public.ce_correction_phase_guard_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF NEW.phase='active' AND OLD.phase IS DISTINCT FROM NEW.phase AND EXISTS(SELECT FROM public.ce_transfer_correction_v1 c WHERE c.event=NEW.event AND c.status IN ('pending','approved','confirmed','dispatch') AND (c.return_transfer IS NULL OR NOT EXISTS(SELECT FROM public.wms_interwarehouse_transfers t WHERE t.id=c.return_transfer AND t.status='RECEIVED'))) THEN RAISE EXCEPTION 'Selesaikan koreksi kiriman sebelum mengaktifkan Event';END IF;
 IF NEW.phase='closed' AND (EXISTS(SELECT FROM public.ce_refill_origin_v1 o JOIN public.wms_interwarehouse_transfers d ON d.id=o.transfer WHERE o.event=NEW.event AND d.status='IN_TRANSIT') OR EXISTS(SELECT FROM public.ce_transfer_correction_v1 c WHERE c.event=NEW.event AND (c.status IN ('pending','approved','confirmed') OR (c.status='dispatch' AND NOT EXISTS(SELECT FROM public.wms_interwarehouse_transfers t WHERE t.id=c.return_transfer AND t.status='RECEIVED'))))) THEN RAISE EXCEPTION 'Masih ada kiriman atau koreksi Event belum selesai';END IF;
 RETURN NEW;
END $f$;
CREATE TRIGGER ce_correction_phase_guard_v1 BEFORE UPDATE OF phase ON public.ce_r3_mode FOR EACH ROW EXECUTE FUNCTION public.ce_correction_phase_guard_v1();
REVOKE ALL ON FUNCTION public.ce_refill_origin_guard_v1(),public.ce_correction_transfer_guard_v1(),public.ce_correction_line_guard_v1(),public.ce_event_receiving_movement_guard_v1(),public.ce_correction_phase_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_event_transfer_correction_v1(op text,p jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE a uuid:=auth.uid(); who text; boss boolean; main_ok boolean; store_ok boolean; main_wh uuid; store_wh uuid; eid uuid; phase text;
 req uuid; cid uuid; lid uuid; did uuid; q int; received int; available int; physical int; bucket text; why text; memo text; found_sku text; loc uuid; stage_loc uuid; sell_loc uuid; sys int; ver timestamptz; mv bigint;
 d public.wms_interwarehouse_transfers%ROWTYPE; l public.wms_interwarehouse_transfer_lines%ROWTYPE; c public.ce_transfer_correction_v1%ROWTYPE; old public.ce_correction_requests_v1%ROWTYPE; r record;
 answer jsonb; left_qty bigint; lines_out jsonb; case_out jsonb; done_qty int;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF a IS NULL OR who NOT IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') OR who IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>200000 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses koreksi tidak tersedia'; END IF;
 boss:=who IN ('owner','admin');
 SELECT w.id INTO STRICT main_wh FROM public.wms_warehouse_config wc JOIN public.warehouses w ON w.id=wc.warehouse_id AND w.is_active WHERE wc.warehouse_key='UTAMA';
 SELECT w.id INTO STRICT store_wh FROM public.wms_warehouse_config wc JOIN public.warehouses w ON w.id=wc.warehouse_id AND w.is_active WHERE wc.warehouse_key='STORE';
 main_ok:=coalesce(public.wms_can_operate(main_wh),false);store_ok:=coalesce(public.wms_can_operate(store_wh),false);
 IF NOT(main_ok OR store_ok) THEN RAISE EXCEPTION 'Akses gudang tidak tersedia';END IF;
 eid:=(p->>'id')::uuid;
 IF eid IS NULL AND op='list' THEN
  SELECT e.id INTO eid FROM public.pos_event_p0 e JOIN public.ce_r3_mode m ON m.event=e.id WHERE e.wh=store_wh AND m.phase IN ('prepared','active','closing') ORDER BY e.starts DESC LIMIT 1;
  IF eid IS NULL THEN RETURN jsonb_build_object('event',NULL,'lines','[]'::jsonb,'cases','[]'::jsonb,'boss',boss,'main',main_ok,'store',store_ok);END IF;
 END IF;
 IF eid IS NULL THEN RAISE EXCEPTION 'Pilih Event'; END IF;
 SELECT m.phase INTO STRICT phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event WHERE m.event=eid AND e.wh=store_wh;
 IF op='list' THEN
  WITH base AS (
   SELECT line_row.id,line_row.transfer_id,t.transfer_no,t.status,line_row.variant_id,v.sku,line_row.qc,line_row.qty,
    CASE WHEN t.status='RECEIVED' AND line_row.partial_received_qty=0 AND line_row.receive_movement_no IS NOT NULL THEN line_row.qty ELSE line_row.partial_received_qty END received,
    src.code source_rack,rr.stage,rr.rack,cp.line IS NOT NULL displayed
   FROM public.ce_refill_origin_v1 o JOIN public.wms_interwarehouse_transfers t ON t.id=o.transfer
   JOIN public.wms_interwarehouse_transfer_lines line_row ON line_row.transfer_id=t.id JOIN public.product_variants v ON v.id=line_row.variant_id JOIN public.locations src ON src.id=line_row.from_location_id
   JOIN public.ce_rack rr ON rr.event=o.event AND rr.qc=upper(line_row.qc::text) LEFT JOIN public.ce_pass cp ON cp.line=line_row.id WHERE o.event=eid
  ) SELECT coalesce(jsonb_agg(jsonb_build_object('line',b.id,'doc',b.transfer_id,'transfer',b.transfer_no,'status',b.status,'sku',b.sku,'qc',b.qc,'qty',b.qty,'received',b.received,'source',b.source_rack,'displayed',b.displayed,
   'transit',CASE WHEN b.status='IN_TRANSIT' THEN greatest(0,b.qty-b.received-coalesce((SELECT sum(x.qty) FROM public.ce_transfer_correction_v1 x WHERE x.line=b.id AND x.bucket='transit' AND x.status IN ('pending','approved','confirmed','returned')),0)) ELSE 0 END,
   'at_store',greatest(0,least(b.received-coalesce((SELECT sum(x.qty) FROM public.ce_transfer_correction_v1 x WHERE x.line=b.id AND x.bucket IN ('stage','sell') AND x.status<>'rejected'),0),
       coalesce((SELECT i.qty_on_hand FROM public.inventory i WHERE i.location_id=CASE WHEN b.displayed THEN b.rack ELSE b.stage END AND i.variant_id=b.variant_id),0)-public.ce_correction_held_v1(eid,b.variant_id,upper(b.qc::text),CASE WHEN b.displayed THEN 'sell' ELSE 'stage' END))),
   'correction_doc',EXISTS(SELECT FROM public.ce_transfer_correction_v1 x JOIN public.wms_interwarehouse_transfer_lines y ON y.id=x.line WHERE y.transfer_id=b.transfer_id AND x.bucket='transit' AND x.status IN ('approved','confirmed','returned'))) ORDER BY b.transfer_no,b.sku,b.qc,b.id),'[]') INTO lines_out FROM base b;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',c2.id,'line',c2.line,'doc',l2.transfer_id,'transfer',d2.transfer_no,'sku',v.sku,'qc',l2.qc,'source',loc2.code,'qty',c2.qty,'bucket',c2.bucket,'reason',c2.reason,'note',c2.note,'found_sku',c2.found_sku,
    'status',CASE WHEN c2.status='dispatch' AND rt.status='RECEIVED' THEN 'returned' ELSE c2.status END,'requested_at',c2.requested_at,'requester',u.full_name,'approver',ap.full_name,'confirmer',cf.full_name,'executor',ex.full_name,
    'return_transfer',rt.transfer_no,'return_movement',c2.return_movement,'decided_at',c2.decided_at,'decision_note',c2.decision_note,'confirmed_at',c2.confirmed_at,'executed_at',c2.executed_at,'physical_qty',c2.physical_qty,'system_qty',c2.system_qty) ORDER BY c2.requested_at DESC),'[]') INTO case_out
  FROM public.ce_transfer_correction_v1 c2 JOIN public.wms_interwarehouse_transfer_lines l2 ON l2.id=c2.line JOIN public.wms_interwarehouse_transfers d2 ON d2.id=l2.transfer_id JOIN public.product_variants v ON v.id=l2.variant_id JOIN public.locations loc2 ON loc2.id=l2.from_location_id
  JOIN public.profiles u ON u.id=c2.requester LEFT JOIN public.profiles ap ON ap.id=c2.approver LEFT JOIN public.profiles cf ON cf.id=c2.confirmer LEFT JOIN public.profiles ex ON ex.id=c2.executed_by LEFT JOIN public.wms_interwarehouse_transfers rt ON rt.id=c2.return_transfer WHERE c2.event=eid;
  RETURN jsonb_build_object('event',eid,'lines',lines_out,'cases',case_out,'boss',boss,'main',main_ok AND who<>'operational_manager','store',store_ok AND who<>'operational_manager','phase',phase);
 END IF;
 IF op NOT IN ('submit','approve','reject','receive_good','confirm_source','finish_transit','dispatch_back') OR who='operational_manager' THEN RAISE EXCEPTION 'Tindakan tidak diizinkan'; END IF;
 req:=(p->>'request')::uuid;
 IF req IS NULL THEN RAISE EXCEPTION 'Nomor permintaan wajib';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||store_wh,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-correction:'||req::text,0));
 SELECT * INTO old FROM public.ce_correction_requests_v1 WHERE id=req;
 IF FOUND THEN
  IF old.actor<>a OR old.event<>eid OR old.op<>op OR old.payload<>p THEN RAISE EXCEPTION 'Nomor permintaan sudah dipakai';END IF;
  RETURN old.result;
 END IF;
 SELECT m.phase INTO STRICT phase FROM public.ce_r3_mode m WHERE m.event=eid FOR SHARE;
 IF phase NOT IN ('prepared','active','closing') THEN RAISE EXCEPTION 'Event telah ditutup';END IF;
 PERFORM public.wms_require_live();
 IF op='finish_transit' THEN did:=(p->>'doc')::uuid;
 ELSIF op IN ('submit','receive_good') THEN lid:=(p->>'line')::uuid;SELECT * INTO STRICT l FROM public.wms_interwarehouse_transfer_lines WHERE id=lid;did:=l.transfer_id;
 ELSE cid:=(p->>'case')::uuid;SELECT * INTO STRICT c FROM public.ce_transfer_correction_v1 WHERE id=cid AND event=eid FOR UPDATE;lid:=c.line;SELECT * INTO STRICT l FROM public.wms_interwarehouse_transfer_lines WHERE id=lid;did:=l.transfer_id;
 END IF;
 SELECT t.* INTO STRICT d FROM public.wms_interwarehouse_transfers t JOIN public.ce_refill_origin_v1 o ON o.transfer=t.id WHERE t.id=did AND o.event=eid AND t.source_warehouse_id=main_wh AND t.destination_warehouse_id=store_wh FOR UPDATE OF t;
 IF lid IS NOT NULL THEN
 SELECT * INTO STRICT l FROM public.wms_interwarehouse_transfer_lines WHERE id=lid AND transfer_id=did FOR UPDATE;
 SELECT rr2.stage,rr2.rack INTO STRICT stage_loc,sell_loc FROM public.ce_rack rr2 WHERE rr2.event=eid AND rr2.qc=upper(l.qc::text);
 received:=CASE WHEN d.status='RECEIVED' AND l.partial_received_qty=0 AND l.receive_movement_no IS NOT NULL THEN l.qty ELSE l.partial_received_qty END;
 END IF;
 IF op='submit' THEN
  bucket:=p->>'bucket';q:=(p->>'qty')::int;why:=p->>'reason';memo:=btrim(coalesce(p->>'note',''));found_sku:=nullif(btrim(coalesce(p->>'found_sku','')),'');
  IF p->'physical' IS DISTINCT FROM 'true'::jsonb OR q IS NULL OR q<1 OR length(memo) NOT BETWEEN 5 AND 500 OR length(coalesce(found_sku,''))>100 OR why NOT IN ('SKU salah','QC salah','Qty tidak sesuai','Batal dikirim','Salah penempatan') OR bucket NOT IN ('transit','stage','sell') THEN RAISE EXCEPTION 'Lengkapi pemeriksaan fisik dan alasan';END IF;
  IF bucket='transit' THEN
   IF d.status<>'IN_TRANSIT' THEN RAISE EXCEPTION 'Kiriman sudah diterima';END IF;
   SELECT l.qty-l.partial_received_qty-coalesce(sum(x.qty),0) INTO available FROM public.ce_transfer_correction_v1 x WHERE x.line=l.id AND x.bucket='transit' AND x.status<>'rejected';
  ELSE
   IF NOT store_ok THEN RAISE EXCEPTION 'Tim Store harus mengonfirmasi barang yang sudah diterima';END IF;
   IF (bucket='sell') IS DISTINCT FROM EXISTS(SELECT FROM public.ce_pass cp WHERE cp.line=l.id) THEN RAISE EXCEPTION 'Lokasi barang berubah; muat ulang';END IF;
   loc:=CASE WHEN bucket='sell' THEN sell_loc ELSE stage_loc END;
   IF bucket='sell' AND EXISTS(SELECT FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_to_recordset(t.draft->'lines') x(variant uuid,qc text) WHERE t.event=eid AND t.state IN ('prepared','paid_pending') AND x.variant=l.variant_id AND x.qc=upper(l.qc::text)) THEN RAISE EXCEPTION 'Barang sedang dalam pembayaran; selesaikan transaksi dulu';END IF;
   SELECT received-coalesce(sum(x.qty),0) INTO available FROM public.ce_transfer_correction_v1 x WHERE x.line=l.id AND x.bucket IN ('stage','sell') AND x.status<>'rejected';
   SELECT least(available,coalesce((SELECT qty_on_hand FROM public.inventory WHERE variant_id=l.variant_id AND location_id=loc),0)-public.ce_correction_held_v1(eid,l.variant_id,upper(l.qc::text),bucket)) INTO available;
  END IF;
  IF available IS NULL OR q>available THEN RAISE EXCEPTION 'Qty melebihi saldo atau belum tercatat di lokasi ini';END IF;
  INSERT INTO public.ce_transfer_correction_v1(id,event,line,bucket,qty,reason,note,found_sku,requester) VALUES(req,eid,l.id,bucket,q,why,memo,found_sku,a);
  answer:=jsonb_build_object('status','pending','case',req);
 ELSIF op IN ('approve','reject') THEN
  IF NOT boss OR (who<>'owner' AND c.requester=a) OR c.status<>'pending' OR (op='reject' AND p->'physical_restored' IS DISTINCT FROM 'true'::jsonb) OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR length(btrim(coalesce(p->>'note',''))) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Keputusan Owner/Admin dan catatan wajib';END IF;
  UPDATE public.ce_transfer_correction_v1 SET status=CASE WHEN op='approve' THEN 'approved' ELSE 'rejected' END,approver=a,decided_at=clock_timestamp(),decision_note=btrim(p->>'note') WHERE id=c.id;
  answer:=jsonb_build_object('status',CASE WHEN op='approve' THEN 'approved' ELSE 'rejected' END,'case',c.id);
 ELSIF op='receive_good' THEN
  -- Only verified good quantities on a correction document. Never receive the reserved correction balance.
  IF NOT store_ok OR d.status<>'IN_TRANSIT' OR p->'physical' IS DISTINCT FROM 'true'::jsonb OR NOT EXISTS(SELECT FROM public.ce_transfer_correction_v1 x JOIN public.wms_interwarehouse_transfer_lines y ON y.id=x.line WHERE y.transfer_id=did AND x.bucket='transit' AND x.status IN ('approved','confirmed')) OR EXISTS(SELECT FROM public.ce_pass cp WHERE cp.line=l.id) THEN RAISE EXCEPTION 'Barang benar hanya dapat diterima setelah koreksi terkait disetujui';END IF;
  q:=(p->>'qty')::int;
  SELECT l.qty-l.partial_received_qty-coalesce(sum(x.qty),0) INTO available FROM public.ce_transfer_correction_v1 x WHERE x.line=l.id AND x.bucket='transit' AND x.status<>'rejected';
  IF q IS NULL OR q NOT BETWEEN 1 AND available THEN RAISE EXCEPTION 'Qty melebihi bagian yang benar'; END IF;
  INSERT INTO public.ce_correction_permit_v1 VALUES(txid_current(),did);
  INSERT INTO public.inventory AS i(variant_id,location_id,qty_on_hand,updated_at) VALUES(l.variant_id,stage_loc,q,now()) ON CONFLICT(variant_id,location_id) DO UPDATE SET qty_on_hand=i.qty_on_hand+EXCLUDED.qty_on_hand,updated_at=now();
  INSERT INTO public.stock_movements(movement_type,variant_id,to_location_id,quantity,reason,reference_no,notes,created_by) VALUES('transfer',l.variant_id,stage_loc,q,'Inter-Warehouse Receipt',d.transfer_no,'Koreksi Event · barang sesuai '||req::text,a) RETURNING movement_no INTO mv;
  UPDATE public.wms_interwarehouse_transfer_lines SET partial_received_qty=partial_received_qty+q,to_location_id=stage_loc,receive_movement_no=mv WHERE id=l.id;
  answer:=jsonb_build_object('status','received_good','line',l.id,'qty',q,'movement',mv);
  INSERT INTO public.wms_transfer_partial_events(request_id,transfer_id,actor,action,payload,result) VALUES(req,did,a,'receive',p,answer);
  INSERT INTO public.wms_transfer_partial_movements(movement_no,transfer_id,line_id,request_id) VALUES(mv,did,l.id,req);
  DELETE FROM public.ce_correction_permit_v1 WHERE tx=txid_current() AND doc=did;
 ELSIF op='confirm_source' THEN
  IF NOT main_ok OR c.bucket<>'transit' OR c.status NOT IN ('approved','confirmed') OR d.status<>'IN_TRANSIT' OR p->'physical' IS DISTINCT FROM 'true'::jsonb OR p->'wrong_returned' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Konfirmasi fisik Gudang Utama dan barang salah wajib';END IF;
  physical:=(p->>'physical_qty')::int;
  SELECT i.qty_on_hand,i.updated_at INTO STRICT sys,ver FROM public.inventory i JOIN public.locations loc2 ON loc2.id=i.location_id AND loc2.is_active JOIN public.stock_areas sa ON sa.id=loc2.area_id AND sa.is_active AND sa.warehouse_id=main_wh AND upper(sa.area_type::text)=upper(l.qc::text) WHERE i.variant_id=l.variant_id AND i.location_id=l.from_location_id FOR UPDATE OF i;
  IF physical IS NULL OR physical<>sys+c.qty THEN RAISE EXCEPTION 'Saldo fisik rak asal belum cocok dengan qty koreksi; jangan menambah stok';END IF;
  UPDATE public.ce_transfer_correction_v1 SET status='confirmed',confirmer=a,confirmed_at=clock_timestamp(),physical_qty=physical,system_qty=sys,stock_version=ver WHERE id=c.id;
  answer:=jsonb_build_object('status','confirmed','case',c.id,'physical_qty',physical);
 ELSIF op='finish_transit' THEN
  IF NOT main_ok OR d.status<>'IN_TRANSIT' OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Konfirmasi penyelesaian Gudang Utama wajib';END IF;
  IF NOT EXISTS(SELECT FROM public.ce_transfer_correction_v1 x JOIN public.wms_interwarehouse_transfer_lines y ON y.id=x.line WHERE y.transfer_id=did AND x.bucket='transit' AND x.status='confirmed') OR EXISTS(
    SELECT FROM public.wms_interwarehouse_transfer_lines y WHERE y.transfer_id=did AND y.qty-y.partial_received_qty<>coalesce((SELECT sum(x.qty) FROM public.ce_transfer_correction_v1 x WHERE x.line=y.id AND x.bucket='transit' AND x.status='confirmed'),0))
  THEN RAISE EXCEPTION 'Masih ada sisa kiriman yang belum diterima atau dikonfirmasi kembali';END IF;
  IF EXISTS(SELECT FROM public.ce_transfer_correction_v1 x JOIN public.wms_interwarehouse_transfer_lines y ON y.id=x.line WHERE y.transfer_id=did AND x.bucket='transit' AND x.status IN ('pending','approved')) THEN RAISE EXCEPTION 'Masih ada pengajuan belum selesai';END IF;
  SELECT sum(y.qty-y.partial_received_qty) INTO left_qty FROM public.wms_interwarehouse_transfer_lines y WHERE y.transfer_id=did;
  FOR r IN SELECT x.id,x.qty,x.system_qty,x.physical_qty,x.stock_version,y.variant_id,y.from_location_id,y.qc FROM public.ce_transfer_correction_v1 x JOIN public.wms_interwarehouse_transfer_lines y ON y.id=x.line WHERE y.transfer_id=did AND x.bucket='transit' AND x.status='confirmed' ORDER BY y.variant_id,y.from_location_id,x.id FOR UPDATE OF x
  LOOP
   SELECT i.qty_on_hand,i.updated_at INTO STRICT sys,ver FROM public.inventory i JOIN public.locations loc2 ON loc2.id=i.location_id AND loc2.is_active JOIN public.stock_areas sa ON sa.id=loc2.area_id AND sa.is_active AND sa.warehouse_id=main_wh AND upper(sa.area_type::text)=upper(r.qc::text) WHERE i.variant_id=r.variant_id AND i.location_id=r.from_location_id FOR UPDATE OF i;
   IF sys<>r.system_qty OR ver IS DISTINCT FROM r.stock_version OR r.physical_qty<>sys+r.qty THEN RAISE EXCEPTION 'Saldo rak asal berubah; konfirmasi fisik ulang';END IF;
   UPDATE public.inventory SET qty_on_hand=qty_on_hand+r.qty,updated_at=now() WHERE variant_id=r.variant_id AND location_id=r.from_location_id;
   INSERT INTO public.stock_movements(movement_type,variant_id,to_location_id,quantity,reason,reference_no,notes,created_by) VALUES('transfer',r.variant_id,r.from_location_id,r.qty,'Event Transfer Correction Return',d.transfer_no,'Koreksi kiriman '||r.id::text,a) RETURNING movement_no INTO mv;
   UPDATE public.ce_transfer_correction_v1 SET status='returned',executed_by=a,executed_at=clock_timestamp(),return_movement=mv WHERE id=r.id;
  END LOOP;
  INSERT INTO public.ce_correction_permit_v1 VALUES(txid_current(),did);
  UPDATE public.wms_interwarehouse_transfers SET status='CLOSED_SHORT' WHERE id=did;
  DELETE FROM public.ce_correction_permit_v1 WHERE tx=txid_current() AND doc=did;
  answer:=jsonb_build_object('status','closed_corrected','transfer',d.transfer_no,'returned_qty',left_qty);
  INSERT INTO public.wms_transfer_partial_events(request_id,transfer_id,actor,action,payload,result) VALUES(req,did,a,'close_short',p,answer);
 ELSIF op='dispatch_back' THEN
  IF NOT store_ok OR c.status<>'approved' OR c.bucket NOT IN ('stage','sell') OR p->'physical' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Persetujuan dan konfirmasi barang Store wajib';END IF;
  q:=c.qty;loc:=CASE WHEN c.bucket='sell' THEN sell_loc ELSE stage_loc END;
  IF NOT EXISTS(SELECT FROM public.inventory i WHERE i.variant_id=l.variant_id AND i.location_id=loc AND i.qty_on_hand>=q FOR UPDATE) THEN RAISE EXCEPTION 'Stok lokasi asal kurang; periksa fisik kembali';END IF;
  IF c.bucket='sell' THEN
   IF EXISTS(SELECT FROM public.ce_r3_attempt t CROSS JOIN LATERAL jsonb_to_recordset(t.draft->'lines') x(variant uuid,qc text) WHERE t.event=eid AND t.state IN ('prepared','paid_pending') AND x.variant=l.variant_id AND x.qc=upper(l.qc::text)) THEN RAISE EXCEPTION 'Selesaikan pembayaran SKU ini dulu';END IF;
   INSERT INTO public.ce_permit VALUES(txid_current(),sell_loc,l.variant_id,-q);
   PERFORM public.wms_post_rack_transfer_v63(md5(req::text||':rack')::uuid,store_wh,jsonb_build_array(jsonb_build_object('variant_id',l.variant_id,'from_location_id',sell_loc,'to_location_id',stage_loc,'qty',q,'confirmed',true)),NULL,'Koreksi Event '||c.id::text);
  END IF;
  INSERT INTO public.ce_permit VALUES(txid_current(),stage_loc,l.variant_id,-q);
  answer:=public.wms_dispatch_transfer_v63(req,store_wh,main_wh,jsonb_build_array(jsonb_build_object('variant_id',l.variant_id,'from_location_id',stage_loc,'qty',q,'confirmed',true)),'Koreksi Event '||c.id::text);
  IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Mutasi koreksi belum lengkap';END IF;
  UPDATE public.ce_transfer_correction_v1 SET status='dispatch',executed_by=a,executed_at=clock_timestamp(),return_transfer=req WHERE id=c.id;
  answer:=answer||jsonb_build_object('status','dispatch','case',c.id);
 END IF;
 IF answer IS NULL THEN RAISE EXCEPTION 'Status tindakan belum pasti';END IF;
 answer:=answer||jsonb_build_object('request',req);
 INSERT INTO public.ce_correction_requests_v1(id,event,actor,op,payload,result) VALUES(req,eid,a,op,p,answer);
 RETURN answer;
END
$f$;
REVOKE ALL ON FUNCTION public.wms_event_transfer_correction_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_transfer_correction_v1(text,jsonb) TO authenticated;
-- Action-center source is scoped identically to Refill Event; no stock or payment details.
CREATE FUNCTION public.ce_correction_actions_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id','event-correction:'||x.id,'module','Clearance Event','title',CASE x.status WHEN 'pending' THEN 'Koreksi kiriman menunggu persetujuan' WHEN 'approved' THEN 'Koreksi kiriman menunggu pemeriksaan fisik' WHEN 'confirmed' THEN 'Gudang asal sudah konfirmasi; selesaikan kiriman' ELSE 'Kiriman balik belum diterima' END,'detail',d.transfer_no||' · '||v.sku||' · '||l.qc||' · '||x.qty||' pcs','scope','Gudang Utama → Offline Store','state',CASE WHEN now()-x.requested_at>interval '1 day' THEN 'Terlambat' ELSE 'Menunggu' END,'at',x.requested_at,'pic',CASE WHEN x.status='pending' THEN 'Owner / Admin' WHEN x.status='approved' AND x.bucket<>'transit' THEN 'Tim Store' ELSE 'Tim Gudang Utama' END,'mine',CASE WHEN pr.role::text='operational_manager' THEN false WHEN x.status='pending' THEN pr.role::text IN ('owner','admin') WHEN x.status='approved' AND x.bucket<>'transit' THEN public.wms_can_operate(d.destination_warehouse_id) ELSE public.wms_can_operate(d.source_warehouse_id) END,'action','Buka koreksi','href','/event-refill/?koreksi=1','kind','event-correction')),'[]')
 FROM public.ce_transfer_correction_v1 x JOIN public.wms_interwarehouse_transfer_lines l ON l.id=x.line JOIN public.wms_interwarehouse_transfers d ON d.id=l.transfer_id JOIN public.product_variants v ON v.id=l.variant_id JOIN public.profiles pr ON pr.id=auth.uid() AND pr.is_active
 WHERE pr.role::text IN ('owner','admin','warehouse_manager','warehouse_staff','operational_manager') AND (public.wms_can_operate(d.source_warehouse_id) OR public.wms_can_operate(d.destination_warehouse_id)) AND (x.status IN ('pending','approved','confirmed') OR (x.status='dispatch' AND NOT EXISTS(SELECT FROM public.wms_interwarehouse_transfers t WHERE t.id=x.return_transfer AND t.status='RECEIVED')))
$f$;
REVOKE ALL ON FUNCTION public.ce_correction_actions_v1() FROM PUBLIC,anon,authenticated,service_role;
DO $action$
DECLARE f regprocedure:='public.wms_action_center_v1()'::regprocedure;s text:=pg_get_functiondef(f); needle text:='RETURN jsonb_build_object(''rows'',report,';
BEGIN IF length(s)-length(replace(s,needle,''))<>length(needle) THEN RAISE EXCEPTION 'Action center baseline changed';END IF;
 EXECUTE replace(s,needle,'RETURN jsonb_build_object(''rows'',report||public.ce_correction_actions_v1(),');
END $action$;
COMMIT;
