BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE public.wms_return_out_documents
 ADD COLUMN defect_notes_at_post jsonb,
 ADD COLUMN defect_hpp_at_post jsonb,
 ADD CONSTRAINT wms_return_out_defect_snapshot_pair CHECK (
  (defect_notes_at_post IS NULL AND defect_hpp_at_post IS NULL) OR
  (jsonb_typeof(defect_notes_at_post)='object' AND jsonb_typeof(defect_hpp_at_post)='object'
   AND defect_notes_at_post IS NOT NULL AND defect_hpp_at_post IS NOT NULL));

CREATE TABLE public.wms_vendor_repair_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 request_id uuid NOT NULL REFERENCES public.wms_return_batches_v65(request_id),
 line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 200),
 repair_qty integer NOT NULL CHECK (repair_qty>=0),
 cannot_qty integer NOT NULL CHECK (cannot_qty>=0),
 repaired_qty integer NOT NULL CHECK (repaired_qty BETWEEN 0 AND repair_qty),
 back_repaired integer NOT NULL CHECK (back_repaired BETWEEN 0 AND repaired_qty),
 back_unrepaired integer NOT NULL CHECK (back_unrepaired BETWEEN 0 AND cannot_qty),
 eta date,
 vendor_evidence text NOT NULL CHECK (length(vendor_evidence) BETWEEN 1 AND 160),
 arrival_on date,
 arrival_reference text CHECK (arrival_reference IS NULL OR length(arrival_reference) BETWEEN 1 AND 100),
 actor uuid NOT NULL REFERENCES auth.users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wms_vendor_repair_latest ON public.wms_vendor_repair_events(request_id,line_no,id DESC);
ALTER TABLE public.wms_vendor_repair_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_vendor_repair_events FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_post_return_out_with_defects(p_request_id uuid,p_warehouse_id uuid,p_lines jsonb,
 p_reason text,p_notes text,p_vendor_doc text,p_vendor_id uuid,p_defect_notes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE d public.wms_return_out_documents%ROWTYPE; posted jsonb; costs jsonb;
BEGIN
 IF auth.uid() IS NULL OR p_request_id IS NULL OR
  NOT coalesce((public.wms_return_capability_v65(p_warehouse_id)->>'can_return')::boolean,false)
 THEN RAISE EXCEPTION 'Akses retur ditolak'; END IF;
 IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_typeof(p_defect_notes) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Baris atau keterangan defect tidak valid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 OR octet_length(p_defect_notes::text)>150000 THEN RAISE EXCEPTION 'Terlalu banyak baris atau keterangan'; END IF;
 IF EXISTS(SELECT FROM jsonb_each(p_defect_notes) t(k,v)
   WHERE jsonb_typeof(v) IS DISTINCT FROM 'string' OR length(v#>>'{}') NOT BETWEEN 1 AND 160
     OR (v#>>'{}')<>btrim(v#>>'{}') OR (v#>>'{}')~'[[:cntrl:]]'
     OR NOT EXISTS(SELECT FROM jsonb_array_elements(p_lines) x WHERE x->>'qc'='DEFECT' AND k=(x->>'variant_id')||':'||(x->>'location_id')))
 THEN RAISE EXCEPTION 'Keterangan hanya boleh untuk baris DEFECT dan maksimal 160 karakter'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('wms_return_auto:'||p_request_id::text,0));
 SELECT * INTO d FROM public.wms_return_out_documents x WHERE x.request_id=p_request_id;
 IF FOUND AND (d.actor IS DISTINCT FROM auth.uid() OR d.warehouse_id IS DISTINCT FROM p_warehouse_id
   OR d.vendor_id IS DISTINCT FROM p_vendor_id OR d.defect_notes_at_post IS DISTINCT FROM p_defect_notes)
 THEN RAISE EXCEPTION 'Request retur sudah tercatat dengan data berbeda'; END IF;
 IF p_vendor_id IS NULL THEN
   posted:=public.wms_post_return_out_auto(p_request_id,p_warehouse_id,p_lines,p_reason,p_notes,p_vendor_doc);
 ELSE
   posted:=public.wms_post_return_out_with_vendor(p_request_id,p_warehouse_id,p_lines,p_reason,p_notes,p_vendor_doc,p_vendor_id);
 END IF;
 IF d.request_id IS NOT NULL THEN RETURN posted; END IF;
 SELECT coalesce(jsonb_object_agg((x->>'variant_id')||':'||(x->>'location_id'),pv.hpp) FILTER(WHERE pv.hpp>0),'{}'::jsonb)
 INTO costs FROM jsonb_array_elements(posted->'lines') x JOIN public.product_variants pv ON pv.id=(x->>'variant_id')::uuid
 WHERE x->>'qc'='DEFECT';
 UPDATE public.wms_return_out_documents x SET defect_notes_at_post=p_defect_notes,defect_hpp_at_post=costs
 WHERE x.request_id=p_request_id AND x.actor=auth.uid() AND x.warehouse_id=p_warehouse_id AND x.defect_notes_at_post IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Bukti retur belum lengkap; posting dibatalkan'; END IF;
 RETURN posted;
END;
$fn$;

-- Resolve the batch only after the established print RPC has authorized the warehouse and verified every movement.
CREATE FUNCTION public.wms_vendor_repair_batch_for(p_movement_id uuid,p_reference text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
 SELECT b.request_id FROM public.wms_return_batches_v65 b
 JOIN public.stock_movements m ON m.id=p_movement_id AND m.created_by=b.actor
 WHERE m.reference_no=p_reference AND m.movement_type::text='return_out'
 AND b.payload->>'direction'='OUT' AND b.payload->>'reference'=p_reference
 AND EXISTS(SELECT FROM jsonb_array_elements(b.result->'lines') x WHERE x->>'new_movement_no'=m.movement_no::text)
$fn$;

-- Operational default, not a vendor SLA. Age and due dates use WIB calendar days.
CREATE FUNCTION public.wms_vendor_repair_timing(p_posted timestamptz,p_qty integer,p_waiting bigint,p_repair_open bigint,
 p_cannot_open bigint,p_back bigint,p_eta date,p_approved timestamptz,p_cannot_at timestamptz,p_arrived date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=''
AS $fn$
 WITH dates AS (
  SELECT timezone('Asia/Jakarta',statement_timestamp())::date today,
    timezone('Asia/Jakarta',p_posted)::date posted,
    timezone('Asia/Jakarta',p_approved)::date approved,
    timezone('Asia/Jakarta',p_cannot_at)::date cannot_at
 ), d AS (
  SELECT dates.*, CASE WHEN p_back<p_qty THEN least(
    CASE WHEN p_waiting>0 THEN posted+3 END,
    CASE WHEN p_repair_open>0 THEN coalesce(p_eta,coalesce(approved,posted)+3) END,
    CASE WHEN p_cannot_open>0 THEN coalesce(cannot_at,posted)+3 END) END due
  FROM dates
 )
 SELECT jsonb_build_object('age_days',greatest(0,(CASE WHEN p_back>=p_qty THEN coalesce(p_arrived,today) ELSE today END)-posted),
   'approved_days',CASE WHEN approved IS NOT NULL THEN greatest(0,today-approved) END,
   'follow_on',due,'follow_due',coalesce(due<=today,false))
 FROM d
$fn$;

CREATE FUNCTION public.wms_print_vendor_from_movement_v4(p_movement_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE doc jsonb; request uuid; official jsonb; costs jsonb; lines jsonb; fin boolean;
BEGIN
 doc:=public.wms_print_vendor_from_movement_v3(p_movement_id);
 request:=public.wms_vendor_repair_batch_for(p_movement_id,doc->>'reference');
 IF request IS NULL THEN RAISE EXCEPTION 'Dokumen retur belum terverifikasi'; END IF;
 SELECT x.defect_notes_at_post,x.defect_hpp_at_post INTO official,costs FROM public.wms_return_out_documents x WHERE x.request_id=request;
 fin:=public.wms_v675_financial_read();
 SELECT jsonb_agg(a.item||CASE WHEN a.item->>'qc'='DEFECT' THEN jsonb_build_object(
   'source_rack',(SELECT l.code FROM public.locations l WHERE l.id=(z.item->>'location_id')::uuid),
   'defect_note',official->>((z.item->>'variant_id')||':'||(z.item->>'location_id')),
   'hpp',CASE WHEN fin THEN costs->((z.item->>'variant_id')||':'||(z.item->>'location_id')) END,
   'repair',CASE WHEN e.id IS NULL THEN null ELSE
    (to_jsonb(e)-'id'-'request_id'-'line_no')||jsonb_build_object('revision',e.id::text,'actor_name',
       (SELECT nullif(btrim(p.full_name),'') FROM public.profiles p WHERE p.id=e.actor)) END,
   'timing',public.wms_vendor_repair_timing((doc->>'posted_at')::timestamptz,(a.item->>'quantity')::integer,
      (a.item->>'quantity')::bigint-coalesce(e.repair_qty,0)-coalesce(e.cannot_qty,0),
      coalesce(e.repair_qty,0)-coalesce(e.back_repaired,0),coalesce(e.cannot_qty,0)-coalesce(e.back_unrepaired,0),
      coalesce(e.back_repaired,0)+coalesce(e.back_unrepaired,0),e.eta,dates.approved,dates.cannot_at,dates.arrived),
   'repair_history',coalesce((SELECT jsonb_agg(
      (to_jsonb(h)-'id'-'request_id'-'line_no')||jsonb_build_object('revision',h.id::text,'actor_name',
       (SELECT nullif(btrim(p.full_name),'') FROM public.profiles p WHERE p.id=h.actor)) ORDER BY h.id DESC)
     FROM (SELECT k.* FROM public.wms_vendor_repair_events k
       WHERE k.request_id=request AND k.line_no=a.ord ORDER BY k.id DESC LIMIT 10) h),'[]'::jsonb))
  ELSE '{}'::jsonb END ORDER BY a.ord)
 INTO lines FROM jsonb_array_elements(doc->'lines') WITH ORDINALITY a(item,ord)
 JOIN public.wms_return_batches_v65 b ON b.request_id=request
 JOIN LATERAL jsonb_array_elements(b.result->'lines') WITH ORDINALITY z(item,ord) ON z.ord=a.ord
 LEFT JOIN LATERAL(SELECT h.* FROM public.wms_vendor_repair_events h WHERE h.request_id=request AND h.line_no=a.ord ORDER BY h.id DESC LIMIT 1) e ON true
 LEFT JOIN LATERAL(SELECT min(k.created_at) FILTER(WHERE k.repair_qty>0) approved,
    min(k.created_at) FILTER(WHERE k.cannot_qty>0) cannot_at,max(k.arrival_on) arrived
    FROM public.wms_vendor_repair_events k WHERE k.request_id=request AND k.line_no=a.ord) dates ON true
 WHERE z.item->>'qc'=a.item->>'qc'  AND z.item->>'quantity'=a.item->>'quantity';
 IF jsonb_array_length(lines) IS DISTINCT FROM jsonb_array_length(doc->'lines') THEN RAISE EXCEPTION 'Detail retur tidak lengkap'; END IF;
 RETURN doc||jsonb_build_object('lines',lines,'defect_saved_at_post',official IS NOT NULL,'can_view_hpp',fin);
END;
$fn$;

CREATE FUNCTION public.wms_update_vendor_repair(p_movement_id uuid,p_line_no integer,p_expected_revision text,
 p_repair_qty integer,p_cannot_qty integer,p_repaired_qty integer,p_back_repaired integer,p_back_unrepaired integer,
 p_eta date,p_vendor_evidence text,p_arrival_reference text,p_arrival_on date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE doc jsonb; item jsonb; request uuid; previous public.wms_vendor_repair_events%ROWTYPE;
 evidence text:=btrim(coalesce(p_vendor_evidence,'')); arrival text:=nullif(btrim(coalesce(p_arrival_reference,'')),'');
BEGIN
 PERFORM public.wms_require_live();
 doc:=public.wms_print_vendor_from_movement_v4(p_movement_id);
 request:=public.wms_vendor_repair_batch_for(p_movement_id,doc->>'reference');
 IF request IS NULL OR p_line_no IS NULL OR p_line_no NOT BETWEEN 1 AND jsonb_array_length(doc->'lines')
 THEN RAISE EXCEPTION 'Baris retur tidak ditemukan'; END IF;
 item:=doc->'lines'->(p_line_no-1);
 IF auth.uid() IS NULL OR item->>'qc' IS DISTINCT FROM 'DEFECT'
 OR p_repair_qty IS NULL OR p_cannot_qty IS NULL OR p_repaired_qty IS NULL OR p_back_repaired IS NULL OR p_back_unrepaired IS NULL
 OR p_repair_qty<0 OR p_cannot_qty<0 OR p_repair_qty::bigint+p_cannot_qty>(item->>'quantity')::integer
 OR p_repaired_qty NOT BETWEEN 0 AND p_repair_qty OR p_back_repaired NOT BETWEEN 0 AND p_repaired_qty OR p_back_unrepaired NOT BETWEEN 0 AND p_cannot_qty
 OR length(evidence) NOT BETWEEN 1 AND 160 OR evidence~'[[:cntrl:]]'
 OR length(coalesce(arrival,''))>100 OR coalesce(arrival,'')~'[[:cntrl:]]'
 OR (p_arrival_on IS NOT NULL AND (NOT isfinite(p_arrival_on) OR p_arrival_on<'2000-01-01'::date OR p_arrival_on>timezone('Asia/Jakarta',statement_timestamp())::date))
 OR (p_eta IS NOT NULL AND (NOT isfinite(p_eta) OR p_eta<'2000-01-01'::date OR p_eta>'2100-01-01'::date
   OR p_repair_qty<=p_back_repaired))
 THEN RAISE EXCEPTION 'Qty, estimasi atau bukti tidak valid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('wms_vendor_repair:'||request::text||':'||p_line_no::text,0));
 SELECT * INTO previous FROM public.wms_vendor_repair_events x WHERE x.request_id=request AND x.line_no=p_line_no ORDER BY x.id DESC LIMIT 1;
 IF previous.id::text IS DISTINCT FROM nullif(p_expected_revision,'') THEN RAISE EXCEPTION 'Status berubah; buka ulang dokumen sebelum menyimpan'; END IF;
 IF p_back_repaired<coalesce(previous.back_repaired,0) OR p_back_unrepaired<coalesce(previous.back_unrepaired,0)
 THEN RAISE EXCEPTION 'Qty yang sudah diterima tidak boleh dikurangi lewat tracking'; END IF;
 IF (p_back_repaired>coalesce(previous.back_repaired,0) OR p_back_unrepaired>coalesce(previous.back_unrepaired,0)) AND (arrival IS NULL OR p_arrival_on IS NULL OR NOT isfinite(p_arrival_on)
   OR p_arrival_on>timezone('Asia/Jakarta',statement_timestamp())::date OR p_arrival_on<'2000-01-01'::date)
 THEN RAISE EXCEPTION 'Isi tanggal dan referensi bukti terima fisik'; END IF;
 INSERT INTO public.wms_vendor_repair_events(request_id,line_no,repair_qty,cannot_qty,repaired_qty,back_repaired,
 back_unrepaired,eta,vendor_evidence,arrival_reference,arrival_on,actor)
 VALUES(request,p_line_no,p_repair_qty,p_cannot_qty,p_repaired_qty,p_back_repaired,p_back_unrepaired,p_eta,evidence,
 CASE WHEN p_back_repaired>coalesce(previous.back_repaired,0) OR p_back_unrepaired>coalesce(previous.back_unrepaired,0)
      THEN arrival ELSE previous.arrival_reference END,
 CASE WHEN p_back_repaired>coalesce(previous.back_repaired,0) OR p_back_unrepaired>coalesce(previous.back_unrepaired,0)
      THEN p_arrival_on ELSE previous.arrival_on END,auth.uid());
 RETURN public.wms_print_vendor_from_movement_v4(p_movement_id);
END;
$fn$;
REVOKE ALL ON FUNCTION public.wms_post_return_out_with_defects(uuid,uuid,jsonb,text,text,text,uuid,jsonb),
 public.wms_vendor_repair_batch_for(uuid,text), public.wms_vendor_repair_timing(timestamptz,integer,bigint,bigint,bigint,bigint,date,timestamptz,timestamptz,date), public.wms_print_vendor_from_movement_v4(uuid),
 public.wms_update_vendor_repair(uuid,integer,text,integer,integer,integer,integer,integer,date,text,text,date)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_post_return_out_with_defects(uuid,uuid,jsonb,text,text,text,uuid,jsonb),
 public.wms_print_vendor_from_movement_v4(uuid),
 public.wms_update_vendor_repair(uuid,integer,text,integer,integer,integer,integer,integer,date,text,text,date) TO authenticated;
-- Compact dashboard across the selected warehouse (or all warehouses allowed for this account).
CREATE FUNCTION public.wms_vendor_repair_queue(p_warehouse_id uuid,p_offset integer,p_status text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE result jsonb;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager','warehouse_staff']::public.app_user_role[]);
 IF p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 OR coalesce(p_status,'') NOT IN ('all','follow','waiting','late','open','cannot','closed') THEN RAISE EXCEPTION 'Halaman tracking tidak valid'; END IF;
 IF p_warehouse_id IS NOT NULL AND NOT coalesce((public.wms_return_capability_v65(p_warehouse_id)->>'can_return')::boolean,false)
 THEN RAISE EXCEPTION 'Akses tracking gudang ditolak'; END IF;
 WITH allowed AS MATERIALIZED (
  SELECT w.id,w.name FROM public.warehouses w WHERE w.is_active AND (p_warehouse_id IS NULL OR w.id=p_warehouse_id)
  AND public.wms_can_operate(w.id)
 ), docs AS (
  SELECT b.request_id,b.created_at,b.payload->>'reference' reference,b.result, w.name warehouse,
   d.vendor_name_at_post vendor,d.defect_hpp_at_post costs, m.id movement_id
  FROM public.wms_return_batches_v65 b JOIN allowed w ON w.id=b.warehouse_id
  LEFT JOIN public.wms_return_out_documents d ON d.request_id=b.request_id
  JOIN LATERAL (
   SELECT a.id FROM jsonb_array_elements(b.result->'lines') j
   JOIN public.stock_movements a ON a.movement_no=(j->>'new_movement_no')::bigint
    AND a.reference_no=b.payload->>'reference' AND a.created_by=b.actor AND a.movement_type::text='return_out'
   WHERE j->>'qc'='DEFECT' ORDER BY a.movement_no LIMIT 1
  ) m ON true
  WHERE b.payload->>'direction'='OUT'
 ), assembled AS (
  SELECT d.*,coalesce(t.qty,0) qty,coalesce(t.waiting,0) waiting,coalesce(t.repair,0) repair,
   coalesce(t.cannot,0) cannot,coalesce(t.repaired,0) repaired,coalesce(t.back,0) back,t.eta,
   coalesce(t.value_open,0) value_open,coalesce(t.unknown_open,0) unknown_open,t.follow_on,
   greatest(0,(CASE WHEN t.back=t.qty THEN coalesce(t.arrived,timezone('Asia/Jakarta',statement_timestamp())::date) ELSE timezone('Asia/Jakarta',statement_timestamp())::date END)-timezone('Asia/Jakarta',d.created_at)::date) age_days
  FROM docs d CROSS JOIN LATERAL (
   SELECT sum(q.n) qty, sum(q.n-coalesce(e.repair_qty,0)-coalesce(e.cannot_qty,0)) waiting,
    sum(e.repair_qty) repair,sum(e.cannot_qty) cannot,sum(e.repaired_qty) repaired,
    sum(coalesce(e.back_repaired,0)+coalesce(e.back_unrepaired,0)) back,
    min(e.eta) FILTER(WHERE e.repair_qty>e.back_repaired) eta,
    max(dates.arrived) arrived,min((timing.v->>'follow_on')::date) follow_on,
    sum(q.h * (q.n-coalesce(e.back_repaired,0)-coalesce(e.back_unrepaired,0))) value_open,
    sum(q.n-coalesce(e.back_repaired,0)-coalesce(e.back_unrepaired,0)) FILTER(WHERE q.h IS NULL) unknown_open
   FROM jsonb_array_elements(d.result->'lines') WITH ORDINALITY j(item,ord)
   CROSS JOIN LATERAL (SELECT (j.item->>'quantity')::integer n,
    (d.costs->>((j.item->>'variant_id')||':'||(j.item->>'location_id')))::numeric h) q
   LEFT JOIN LATERAL(SELECT h.* FROM public.wms_vendor_repair_events h WHERE h.request_id=d.request_id AND h.line_no=j.ord ORDER BY h.id DESC LIMIT 1)e ON true
   LEFT JOIN LATERAL (SELECT min(k.created_at) FILTER(WHERE k.repair_qty>0) approved,
     min(k.created_at) FILTER(WHERE k.cannot_qty>0) cannot_at,max(k.arrival_on) arrived
     FROM public.wms_vendor_repair_events k WHERE k.request_id=d.request_id AND k.line_no=j.ord) dates ON true
   CROSS JOIN LATERAL (SELECT public.wms_vendor_repair_timing(d.created_at,q.n,
     q.n::bigint-coalesce(e.repair_qty,0)-coalesce(e.cannot_qty,0),
     coalesce(e.repair_qty,0)-coalesce(e.back_repaired,0),coalesce(e.cannot_qty,0)-coalesce(e.back_unrepaired,0),
     coalesce(e.back_repaired,0)+coalesce(e.back_unrepaired,0),e.eta,dates.approved,dates.cannot_at,dates.arrived) v) timing
   WHERE j.item->>'qc'='DEFECT'
  ) t
 ), page AS (
  SELECT * FROM assembled a WHERE CASE p_status
    WHEN 'follow' THEN a.follow_on<=timezone('Asia/Jakarta',statement_timestamp())::date
    WHEN 'waiting' THEN a.waiting>0 WHEN 'late' THEN a.eta<timezone('Asia/Jakarta',statement_timestamp())::date
    WHEN 'open' THEN a.back<a.qty WHEN 'cannot' THEN a.cannot>0 WHEN 'closed' THEN a.back=a.qty ELSE true END
  ORDER BY (CASE WHEN p_status='follow' THEN a.follow_on END) ASC,a.created_at DESC,a.request_id DESC LIMIT 41 OFFSET p_offset
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('reference',reference,'warehouse',warehouse,'vendor',vendor,
  'movement_id',movement_id,'posted_at',created_at,'qty',qty,'waiting',waiting,'repair',repair,
  'cannot',cannot,'repaired',repaired,'back',back,'eta',eta,'age_days',age_days,'follow_on',follow_on,
  'follow_due',coalesce(follow_on<=timezone('Asia/Jakarta',statement_timestamp())::date,false),
  'value_open',CASE WHEN public.wms_v675_financial_read() AND unknown_open=0 THEN value_open END,
  'hpp_missing_qty',CASE WHEN public.wms_v675_financial_read() THEN unknown_open END)
  ORDER BY (CASE WHEN p_status='follow' THEN follow_on END) ASC,created_at DESC,request_id DESC),'[]'::jsonb) INTO result FROM page;
 RETURN result;
END;
$fn$;
REVOKE ALL ON FUNCTION public.wms_vendor_repair_queue(uuid,integer,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_vendor_repair_queue(uuid,integer,text) TO authenticated;

COMMIT;
