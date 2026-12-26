BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='40s';

-- Atomic Event-only receipt + reserve allocation. Reuse the existing audited
-- receipt and allocation RPCs; do not change regular transfer, stock or history.
CREATE TABLE public.wms_event_receive_allocate_request_v1(
 request_id uuid PRIMARY KEY, actor uuid NOT NULL REFERENCES auth.users(id),
 event uuid NOT NULL REFERENCES public.pos_event_p0(id),
 payload jsonb NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wms_event_receive_allocate_request_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_event_receive_allocate_request_v1 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_event_receive_allocate_state_v1(p_docs uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
DECLARE w uuid; eid uuid; who text; phase text;
BEGIN
 w:=public.wms_combined_receive_scope_v1(p_docs);
 SELECT role::text INTO who FROM public.profiles WHERE id=auth.uid() AND is_active;
 SELECT event INTO eid FROM public.ce_refill_origin_v1 WHERE transfer=p_docs[1];
 IF eid IS NULL OR who IS NULL OR who NOT IN ('owner','admin') THEN
  RETURN jsonb_build_object('available',false,'existing','[]'::jsonb);
 END IF;
 SELECT m.phase INTO phase FROM public.ce_r3_mode m JOIN public.pos_event_p0 e ON e.id=m.event
 WHERE m.event=eid AND e.wh=w AND e.state='approved' AND e.ends>now();
 IF phase IS NULL OR phase NOT IN ('prepared','active') OR EXISTS(SELECT FROM public.ce_rack WHERE event=eid AND reserve IS NULL) OR NOT EXISTS(SELECT FROM public.ce_rack WHERE event=eid) THEN
  RETURN jsonb_build_object('available',false,'existing','[]'::jsonb);
 END IF;
 RETURN jsonb_build_object('available',true,'event',eid,'existing',COALESCE((
  SELECT jsonb_agg(jsonb_build_object('line_id',x.line,'sku',x.sku,'qc',x.qc,'qty',x.qty,'no',x.transfer) ORDER BY x.transfer,x.sku,x.qc,x.line)
  FROM public.ce_r3_incoming(eid) x JOIN public.wms_interwarehouse_transfer_lines l ON l.id=x.line
  WHERE l.transfer_id=ANY(p_docs)),'[]'::jsonb));
END $f$;

CREATE FUNCTION public.wms_event_receive_allocate_v1(p_request uuid,p_docs uuid[],p_mode text,p_receive jsonb,p_existing jsonb,p_confirmed boolean,p_slow boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $f$
DECLARE a uuid:=auth.uid(); w uuid; eid uuid; who text; sorted uuid[]; prev public.wms_event_receive_allocate_request_v1%ROWTYPE;
 payload jsonb; basis jsonb; fresh jsonb; selected jsonb; alloc jsonb; receipt jsonb; posted jsonb; res jsonb; n bigint; q bigint;
BEGIN
 IF a IS NULL OR p_request IS NULL OR p_mode NOT IN ('single','combined') OR p_confirmed IS DISTINCT FROM true
 OR jsonb_typeof(p_receive) IS DISTINCT FROM 'object' OR jsonb_typeof(p_existing) IS DISTINCT FROM 'array'
 OR octet_length(p_receive::text)+octet_length(p_existing::text)>85000 THEN RAISE EXCEPTION 'Konfirmasi fisik dan permintaan wajib valid'; END IF;
 w:=public.wms_combined_receive_scope_v1(p_docs);
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF who IS NULL OR who NOT IN ('owner','admin') OR NOT EXISTS(SELECT FROM public.wms_warehouse_config WHERE warehouse_id=w AND warehouse_key='STORE')
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Alokasi Event hanya Owner/Admin berwenang'; END IF;
 SELECT event INTO eid FROM public.ce_refill_origin_v1 WHERE transfer=p_docs[1];
 IF eid IS NULL THEN RAISE EXCEPTION 'Bukan kiriman Event'; END IF;
 IF p_mode='single' AND cardinality(p_docs)<>1 THEN RAISE EXCEPTION 'Pilih satu dokumen'; END IF;
 SELECT array_agg(z ORDER BY z) INTO sorted FROM unnest(p_docs) z;
 payload:=jsonb_build_object('docs',sorted,'mode',p_mode,'receive',p_receive,'existing',p_existing,'confirmed',p_confirmed,'slow',p_slow);
 PERFORM pg_advisory_xact_lock(hashtextextended('WMS:EVENT:RECEIVE:ALLOCATE:'||p_request::text,0));
 SELECT * INTO prev FROM public.wms_event_receive_allocate_request_v1 WHERE request_id=p_request;
 IF FOUND THEN
  IF prev.actor IS DISTINCT FROM a OR prev.event IS DISTINCT FROM eid OR prev.payload IS DISTINCT FROM payload THEN RAISE EXCEPTION 'Request ID sudah digunakan'; END IF;
  RETURN prev.result;
 END IF;
 PERFORM 1 FROM public.wms_runtime_state WHERE id=1 FOR SHARE;
 PERFORM public.wms_require_live();
 -- Never queue behind an active checkout. Existing reserve RPC reuses these locks.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0))
 OR NOT pg_try_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0)) THEN
  RAISE EXCEPTION 'Event sedang memproses transaksi lain. Coba lagi setelah beberapa detik';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('WMS:COMBINED:RECEIVE:'||w::text,0));
 PERFORM 1 FROM public.wms_interwarehouse_transfers d WHERE d.id=ANY(sorted) ORDER BY d.id FOR UPDATE;
 basis:=public.wms_event_receive_allocate_state_v1(sorted);
 IF basis->'available' IS DISTINCT FROM 'true'::jsonb OR basis->>'event' IS DISTINCT FROM eid::text THEN RAISE EXCEPTION 'Event tidak siap alokasi'; END IF;
 IF p_mode='single' THEN
  IF p_receive-ARRAY['p_lines','p_expected_remaining']<>'{}'::jsonb OR jsonb_typeof(p_receive->'p_lines') IS DISTINCT FROM 'array'
  OR jsonb_typeof(p_receive->'p_expected_remaining') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Draf penerimaan tidak valid'; END IF;
  fresh:=p_receive->'p_lines';
 ELSE
  IF p_receive-ARRAY['confirmed','lines']<>'{}'::jsonb OR jsonb_typeof(p_receive->'lines') IS DISTINCT FROM 'array' OR p_receive->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Draf scan gabungan tidak valid'; END IF;
  fresh:=p_receive->'lines';
 END IF;
 IF jsonb_array_length(fresh)+jsonb_array_length(p_existing) NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Pilih 1–50 baris per konfirmasi cepat'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(p_existing) z WHERE jsonb_typeof(z)<>'object' OR z-ARRAY['line_id','qty']<>'{}'::jsonb
 OR jsonb_typeof(z->'qty') IS DISTINCT FROM 'number' OR (z->>'qty')!~'^[1-9][0-9]{0,8}$')
 OR EXISTS(SELECT FROM jsonb_array_elements(fresh||p_existing) z GROUP BY z->>'line_id' HAVING z->>'line_id' IS NULL OR count(*)>1) THEN RAISE EXCEPTION 'Baris atau qty tidak sah / ganda';END IF;
 IF EXISTS(SELECT FROM jsonb_to_recordset(p_existing) z(line_id uuid,qty int)
 LEFT JOIN jsonb_to_recordset(basis->'existing') x(line_id uuid,qty int) USING(line_id)
 WHERE x.line_id IS NULL OR x.qty IS DISTINCT FROM z.qty) THEN RAISE EXCEPTION 'Saldo alokasi berubah, muat ulang'; END IF;
 IF EXISTS(SELECT FROM jsonb_to_recordset(fresh||p_existing) z(line_id uuid,qty int)
 LEFT JOIN public.wms_interwarehouse_transfer_lines l ON l.id=z.line_id
 WHERE l.id IS NULL OR NOT(l.transfer_id=ANY(sorted)) OR z.qty IS NULL OR z.qty<=0) THEN RAISE EXCEPTION 'Baris bukan bagian kiriman Event'; END IF;
 IF p_slow IS DISTINCT FROM true AND EXISTS(SELECT FROM jsonb_to_recordset(fresh||p_existing) z(line_id uuid)
 JOIN public.wms_interwarehouse_transfer_lines l ON l.id=z.line_id WHERE upper(l.qc::text)='NORMAL') THEN RAISE EXCEPTION 'Konfirmasi Normal slow moving diperlukan'; END IF;
 -- Run original receipt only for new scanned rows. Existing stage balances are never received twice.
 IF jsonb_array_length(fresh)>0 THEN
  IF p_mode='single' THEN
   receipt:=public.wms_post_smart_receive_v1(md5(p_request::text||':receipt')::uuid,sorted[1],fresh,(p_receive->>'p_expected_remaining')::bigint);
  ELSE
   receipt:=public.wms_combined_receive_action_v1(md5(p_request::text||':receipt')::uuid,sorted,'post',p_receive);
  END IF;
 ELSE
  IF p_mode='single' THEN
   SELECT jsonb_build_object('transfer_no',d.transfer_no,'status',CASE WHEN d.status='RECEIVED' THEN 'RECEIVED' ELSE 'PARTIAL' END,
    'received_now',0,'remaining',COALESCE((SELECT sum(l.qty-l.partial_received_qty) FROM public.wms_interwarehouse_transfer_lines l WHERE l.transfer_id=d.id AND d.status='IN_TRANSIT'),0)) INTO STRICT receipt FROM public.wms_interwarehouse_transfers d WHERE d.id=sorted[1];
  ELSE receipt:=jsonb_build_object('status','POSTED','qty',0,'receipts','[]'::jsonb); END IF;
 END IF;
 selected:=fresh||p_existing;
 SELECT count(*),coalesce(sum(x.qty),0),jsonb_agg(jsonb_build_object('line',x.line,'rack',x.rack,'display_qty',0,'reserve_qty',x.qty,'inspected',true,'slow',p_slow) ORDER BY x.line)
 INTO n,q,alloc FROM jsonb_to_recordset(selected) z(line_id uuid,qty int)
 JOIN public.ce_r3_incoming(eid) x ON x.line=z.line_id AND x.qty=z.qty;
 IF n<>jsonb_array_length(selected) OR q<=0 THEN RAISE EXCEPTION 'Baris siap alokasi tidak cocok dengan penerimaan fisik; seluruh proses dibatalkan'; END IF;
 posted:=public.wms_event_reserve_v1('allocate',jsonb_build_object('id',eid,'request',md5(p_request::text||':allocate')::uuid,'lines',alloc));
 IF posted->>'status' IS DISTINCT FROM 'POSTED' OR jsonb_array_length(posted->'results') IS DISTINCT FROM n::int THEN RAISE EXCEPTION 'Alokasi belum lengkap; seluruh proses dibatalkan'; END IF;
 res:=receipt||jsonb_build_object('request_id',p_request,'allocated_qty',q,'allocated_rows',n,'destination','Cadangan Event Lt.3');
 INSERT INTO public.wms_event_receive_allocate_request_v1 VALUES(p_request,a,eid,payload,res,now());
 RETURN res;
END $f$;
REVOKE ALL ON FUNCTION public.wms_event_receive_allocate_state_v1(uuid[]),public.wms_event_receive_allocate_v1(uuid,uuid[],text,jsonb,jsonb,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_receive_allocate_state_v1(uuid[]),public.wms_event_receive_allocate_v1(uuid,uuid[],text,jsonb,jsonb,boolean,boolean) TO authenticated;
COMMIT;
