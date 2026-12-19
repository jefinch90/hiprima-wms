BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
ALTER TABLE public.wms_interwarehouse_transfer_lines
 ADD COLUMN partial_received_qty integer NOT NULL DEFAULT 0 CHECK (partial_received_qty BETWEEN 0 AND qty);
ALTER TABLE public.wms_interwarehouse_transfers DROP CONSTRAINT wms_interwarehouse_transfers_status_check;
ALTER TABLE public.wms_interwarehouse_transfers ADD CONSTRAINT wms_interwarehouse_transfers_status_check
 CHECK (status IN ('IN_TRANSIT','RECEIVED','CLOSED_SHORT'));
CREATE TABLE public.wms_transfer_partial_events (
 request_id uuid PRIMARY KEY,
 transfer_id uuid NOT NULL REFERENCES public.wms_interwarehouse_transfers(id),
 actor uuid NOT NULL REFERENCES auth.users(id),
 action text NOT NULL CHECK(action IN ('receive','close_short')),
 payload jsonb NOT NULL,
 result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wms_transfer_partial_events_doc_idx ON public.wms_transfer_partial_events(transfer_id);
CREATE TABLE public.wms_transfer_partial_movements (
 movement_no bigint PRIMARY KEY REFERENCES public.stock_movements(movement_no),
 transfer_id uuid NOT NULL REFERENCES public.wms_interwarehouse_transfers(id),
 line_id uuid NOT NULL REFERENCES public.wms_interwarehouse_transfer_lines(id),
 request_id uuid NOT NULL REFERENCES public.wms_transfer_partial_events(request_id) DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE public.wms_transfer_partial_movements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wms_transfer_partial_movements FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.wms_transfer_partial_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wms_transfer_partial_events FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_transfer_partial_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
BEGIN
 IF OLD.status='IN_TRANSIT' AND NEW.status='RECEIVED'
 AND EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=OLD.id AND l.partial_received_qty>0)
 AND EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=OLD.id AND l.qty>l.partial_received_qty)
 THEN RAISE EXCEPTION 'Gunakan penerimaan susulan, bukan posting normal'; END IF;
 RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION public.wms_transfer_partial_guard() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER wms_transfer_partial_guard BEFORE UPDATE OF status ON public.wms_interwarehouse_transfers
FOR EACH ROW EXECUTE FUNCTION public.wms_transfer_partial_guard();

CREATE FUNCTION public.wms_transfer_partial_state(p_transfer_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $state$
DECLARE d public.wms_interwarehouse_transfers%ROWTYPE; i public.wms_transfer_inspections_v63%ROWTYPE; started boolean; n integer; super_role boolean; ok boolean;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager','warehouse_staff']::public.app_user_role[]);
 SELECT * INTO STRICT d FROM public.wms_interwarehouse_transfers WHERE id=p_transfer_id;
 PERFORM public.wms_assert_warehouse_active(d.destination_warehouse_id);
 SELECT p.role::text IN ('owner','admin','warehouse_manager','operational_manager') INTO super_role
 FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active;
 SELECT * INTO i FROM public.wms_transfer_inspections_v63 WHERE transfer_id=d.id AND outcome='ISSUE' ORDER BY created_at DESC,request_id DESC LIMIT 1;
 SELECT EXISTS(SELECT FROM public.wms_transfer_partial_events WHERE transfer_id=d.id),
        (SELECT count(*) FROM public.wms_transfer_inspections_v63 WHERE transfer_id=d.id AND outcome='ISSUE' AND acknowledged_at IS NULL)
 INTO started,n;
 ok:=coalesce(super_role,false) AND d.status='IN_TRANSIT' AND n=0 AND (started OR i.acknowledged_at IS NOT NULL);
 RETURN (SELECT jsonb_build_object('status',d.status,'can_act',ok,'started',started,
 'open_issues',n,'review',i.request_id,'lines',coalesce(jsonb_agg(jsonb_build_object(
 'id',l.id,'variant',l.variant_id,'sku',v.sku,'qc',l.qc,'sent',l.qty,
 'received',CASE WHEN d.status='RECEIVED' THEN l.qty ELSE l.partial_received_qty END,
 'remaining',CASE WHEN d.status='IN_TRANSIT' THEN l.qty-l.partial_received_qty ELSE 0 END,
 'closed_short',CASE WHEN d.status='CLOSED_SHORT' THEN l.qty-l.partial_received_qty ELSE 0 END,
 'reviewed_qty',CASE WHEN NOT started AND i.acknowledged_at IS NOT NULL THEN
  (SELECT (x->>'actual_qty')::integer FROM jsonb_array_elements(i.payload) x WHERE x->>'line_id'=l.id::text)
 END) ORDER BY v.sku,l.id),'[]'::jsonb))
 FROM public.wms_interwarehouse_transfer_lines l JOIN public.product_variants v ON v.id=l.variant_id WHERE l.transfer_id=d.id);
END
$state$;

CREATE FUNCTION public.wms_post_transfer_partial(p_request_id uuid,p_transfer_id uuid,p_action text,p_lines jsonb,p_note text,p_expected_remaining bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $post$
DECLARE
 d public.wms_interwarehouse_transfers%ROWTYPE; prev public.wms_transfer_partial_events%ROWTYPE;
 i public.wms_transfer_inspections_v63%ROWTYPE; r record; a uuid:=auth.uid();
 memo text:=btrim(coalesce(p_note,'')); payload jsonb;
 started boolean; rem bigint; received bigint:=0; result jsonb; v_move bigint; moves jsonb:='[]';
BEGIN
 IF a IS NULL OR p_request_id IS NULL OR p_transfer_id IS NULL OR p_action IS NULL
 OR p_action NOT IN ('receive','close_short') OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array'
 OR jsonb_array_length(p_lines)>200 OR octet_length(p_lines::text)>85000 OR length(memo) NOT BETWEEN 5 AND 500
 THEN RAISE EXCEPTION 'Permintaan koreksi tidak sah'; END IF;
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','operational_manager']::public.app_user_role[]);
 PERFORM pg_advisory_xact_lock(hashtextextended('WMS:TRANSFER:PARTIAL:'||p_request_id::text,0));
 SELECT * INTO STRICT d FROM public.wms_interwarehouse_transfers WHERE id=p_transfer_id FOR UPDATE;
 PERFORM public.wms_assert_warehouse_active(d.destination_warehouse_id);
 payload:=jsonb_build_object('lines',p_lines,'note',memo,'expected_remaining',p_expected_remaining);
 SELECT * INTO prev FROM public.wms_transfer_partial_events WHERE request_id=p_request_id;
 IF FOUND THEN
   IF prev.actor IS DISTINCT FROM a OR prev.transfer_id IS DISTINCT FROM d.id OR prev.action IS DISTINCT FROM p_action OR prev.payload IS DISTINCT FROM payload THEN
     RAISE EXCEPTION 'Request ID sudah dipakai';
   END IF;
   RETURN prev.result;
 END IF;
 IF d.status IS DISTINCT FROM 'IN_TRANSIT' THEN RAISE EXCEPTION 'Transfer sudah selesai'; END IF;
 IF EXISTS(SELECT FROM public.wms_transfer_inspections_v63 WHERE transfer_id=d.id AND outcome='ISSUE' AND acknowledged_at IS NULL) THEN RAISE EXCEPTION 'Tinjau selisih terlebih dahulu'; END IF;
 SELECT * INTO i FROM public.wms_transfer_inspections_v63 WHERE transfer_id=d.id AND outcome='ISSUE' ORDER BY created_at DESC,request_id DESC LIMIT 1;
 SELECT EXISTS(SELECT FROM public.wms_transfer_partial_events WHERE transfer_id=d.id) INTO started;
 IF NOT started AND i.acknowledged_at IS NULL THEN RAISE EXCEPTION 'Tinjau selisih terlebih dahulu'; END IF;
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Isolasi penerimaan tidak didukung'; END IF;
 IF EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines WHERE transfer_id=d.id AND receive_movement_no IS NOT NULL AND partial_received_qty=0)
 THEN RAISE EXCEPTION 'Riwayat penerimaan butuh rekonsiliasi'; END IF;
 SELECT coalesce(sum(qty-partial_received_qty),0) INTO rem FROM public.wms_interwarehouse_transfer_lines WHERE transfer_id=d.id;
 IF rem IS DISTINCT FROM p_expected_remaining THEN RAISE EXCEPTION 'Sisa kiriman berubah. Muat ulang'; END IF;
 IF rem<=0 THEN RAISE EXCEPTION 'Tidak ada sisa kiriman'; END IF;
 IF p_action='close_short' THEN
   IF NOT started OR jsonb_array_length(p_lines)<>0 THEN RAISE EXCEPTION 'Simpan penerimaan fisik yang ada sebelum menutup sisa'; END IF;
   UPDATE public.wms_interwarehouse_transfers SET status='CLOSED_SHORT' WHERE id=d.id;
   result:=jsonb_build_object('status','CLOSED_SHORT','closed_short',rem,'received_now',0,'remaining',0);
 ELSE
   IF jsonb_array_length(p_lines)=0 OR EXISTS(SELECT FROM jsonb_array_elements(p_lines) j
      WHERE jsonb_typeof(j)<>'object' OR j-ARRAY['line_id','qty','location','confirmed']<>'{}'::jsonb
      OR jsonb_typeof(j->'qty') IS DISTINCT FROM 'number' OR (j->>'qty') !~ '^[1-9][0-9]{0,9}$'
      OR j->'confirmed' IS DISTINCT FROM 'true'::jsonb OR j->>'line_id' IS NULL OR j->>'location' IS NULL)
     OR EXISTS(SELECT FROM jsonb_to_recordset(p_lines) x(line_id uuid) GROUP BY line_id HAVING count(*)>1)
   THEN RAISE EXCEPTION 'Baris penerimaan tidak sah'; END IF;
   IF NOT started THEN
     IF EXISTS(SELECT FROM jsonb_array_elements(i.payload) j WHERE coalesce(j->>'issue','') NOT IN ('','Belum tiba'))
     THEN RAISE EXCEPTION 'Selisih QC/SKU perlu penyelesaian terpisah'; END IF;
     IF EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines l
       LEFT JOIN jsonb_to_recordset(i.payload) y(line_id uuid,actual_qty integer) ON y.line_id=l.id
       LEFT JOIN jsonb_to_recordset(p_lines) x(line_id uuid,qty integer) ON x.line_id=l.id
       WHERE l.transfer_id=d.id AND (y.actual_qty IS NULL OR y.actual_qty<>coalesce(x.qty,0)))
     THEN RAISE EXCEPTION 'Jumlah harus sama dengan fisik pada laporan yang ditinjau'; END IF;
   END IF;
   FOR r IN
     SELECT x.*,l.variant_id,l.qty sent,l.partial_received_qty prior,l.qc
     FROM jsonb_to_recordset(p_lines) x(line_id uuid,qty integer,location uuid)
     LEFT JOIN public.wms_interwarehouse_transfer_lines l ON l.id=x.line_id AND l.transfer_id=d.id
     ORDER BY l.variant_id,x.location,x.line_id
   LOOP
      IF r.variant_id IS NULL OR r.qty NOT BETWEEN 1 AND r.sent-r.prior THEN RAISE EXCEPTION 'Jumlah melebihi sisa atau baris bukan milik transfer'; END IF;
      PERFORM 1 FROM public.locations l JOIN public.stock_areas s ON s.id=l.area_id
      WHERE l.id=r.location AND l.is_active AND s.is_active AND s.warehouse_id=d.destination_warehouse_id
      AND upper(s.area_type::text)=r.qc FOR SHARE OF l,s;
      IF NOT FOUND THEN RAISE EXCEPTION 'Rak tujuan salah gudang atau kategori QC'; END IF;
      INSERT INTO public.inventory AS v(variant_id,location_id,qty_on_hand,updated_at)
      VALUES(r.variant_id,r.location,r.qty,now()) ON CONFLICT(variant_id,location_id)
      DO UPDATE SET qty_on_hand=v.qty_on_hand+EXCLUDED.qty_on_hand,updated_at=now();
      INSERT INTO public.stock_movements(movement_type,variant_id,to_location_id,quantity,reason,reference_no,notes,created_by)
      VALUES('transfer',r.variant_id,r.location,r.qty,'Inter-Warehouse Receipt',d.transfer_no,'Parsial '||p_request_id::text,a)
      RETURNING movement_no INTO v_move;
      UPDATE public.wms_interwarehouse_transfer_lines SET partial_received_qty=partial_received_qty+r.qty,
        to_location_id=r.location,receive_movement_no=v_move WHERE id=r.line_id;
      INSERT INTO public.wms_transfer_partial_movements VALUES(v_move,d.id,r.line_id,p_request_id);
      moves:=moves||jsonb_build_array(jsonb_build_object('line_id',r.line_id,'movement',v_move,'qty',r.qty,'rack',r.location));
      received:=received+r.qty;
   END LOOP;
   IF NOT started AND received>=rem THEN RAISE EXCEPTION 'Gunakan penerimaan normal untuk kiriman lengkap'; END IF;
   rem:=rem-received;
   IF rem=0 THEN
     UPDATE public.wms_interwarehouse_transfers SET status='RECEIVED',received_by=a,received_at=now(),
         received_payload=jsonb_build_object('partial',true) WHERE id=d.id;
   END IF;
   result:=jsonb_build_object('status',CASE WHEN rem=0 THEN 'RECEIVED' ELSE 'PARTIAL' END,
      'received_now',received,'remaining',rem,'movements',moves);
 END IF;
 result:=result||jsonb_build_object('request_id',p_request_id,'transfer_no',d.transfer_no);
 INSERT INTO public.wms_transfer_partial_events(request_id,transfer_id,actor,action,payload,result)
 VALUES(p_request_id,d.id,a,p_action,payload,result);
 RETURN result;
END
$post$;
REVOKE ALL ON FUNCTION public.wms_transfer_partial_state(uuid),public.wms_post_transfer_partial(uuid,uuid,text,jsonb,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_transfer_partial_state(uuid),public.wms_post_transfer_partial(uuid,uuid,text,jsonb,text,bigint) TO authenticated;

DO $report$
DECLARE f regprocedure; def text; src text; dst text;
BEGIN
 FOR f,src,dst IN SELECT to_regprocedure(name),needle,replacement FROM (VALUES
 ('public.wms_control_state()','sum(l.qty)','sum(l.qty-l.partial_received_qty)'),
 ('public.wms_operational_dashboard_v672(uuid)','sum(l.qty)','sum(l.qty-l.partial_received_qty)'),
 ('public.wms_warehouse_intelligence_v67(uuid,date,date)','z.qty,lower(z.qc)','(z.qty-z.partial_received_qty) qty,lower(z.qc)'),
 ('public.wms_warehouse_intelligence_v67(uuid,date,date)','SELECT z.receive_movement_no,z.transfer_id FROM public.wms_interwarehouse_transfer_lines z WHERE z.receive_movement_no=m.movement_no LIMIT 1','SELECT u.receive_movement_no,u.transfer_id FROM (SELECT z.receive_movement_no,z.transfer_id FROM public.wms_interwarehouse_transfer_lines z WHERE z.receive_movement_no=m.movement_no UNION ALL SELECT pm.movement_no,pm.transfer_id FROM public.wms_transfer_partial_movements pm WHERE pm.movement_no=m.movement_no) u LIMIT 1'),
 ('public.wms_warehouse_intelligence_v67(uuid,date,date)','WHERE t.status=''IN_TRANSIT'' AND (t.source_warehouse_id=ANY(v_scope)','WHERE t.status=''IN_TRANSIT'' AND z.qty>z.partial_received_qty AND (t.source_warehouse_id=ANY(v_scope)'),
 ('public.wms_transfer_list()','''qty'',l.qty','''qty'',l.qty,''remaining_qty'', CASE WHEN t.status=''IN_TRANSIT'' THEN l.qty-l.partial_received_qty ELSE 0 END,''received_qty'', CASE WHEN t.status=''RECEIVED'' THEN l.qty ELSE l.partial_received_qty END')
 ) t(name,needle,replacement)
 LOOP
   def:=pg_get_functiondef(f);
   IF def IS NULL OR length(def)-length(replace(def,src,''))<>length(src) THEN RAISE EXCEPTION 'Kontrak laporan berubah: %',f; END IF;
   EXECUTE replace(def,src,dst);
 END LOOP;
END
$report$;
COMMIT;
