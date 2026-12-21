BEGIN;
SET LOCAL lock_timeout='3s';

CREATE TABLE public.ce_supplement_v1 (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event uuid NOT NULL REFERENCES public.pos_event_p0,
 author uuid NOT NULL, reviewer uuid, state text NOT NULL DEFAULT 'submitted' CHECK(state IN ('submitted','approved','rejected')),
 lines jsonb NOT NULL, submitted timestamptz NOT NULL DEFAULT clock_timestamp(), reviewed timestamptz
);
ALTER TABLE public.ce_supplement_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_supplement_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX ce_supplement_v1_event ON public.ce_supplement_v1(event,submitted DESC);
CREATE UNIQUE INDEX ce_supplement_v1_one_pending ON public.ce_supplement_v1(event) WHERE state='submitted';

CREATE FUNCTION public.wms_clearance_supplement_v1(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $body$
DECLARE a uuid:=auth.uid(); eid uuid:=(p->>'id')::uuid; w uuid; e public.pos_event_p0; m public.ce_r3_mode;
 d public.ce_supplement_v1; arr jsonb; n integer; r record; area uuid; loc uuid; st uuid; stem text; codes jsonb;
BEGIN
 PERFORM public.wms_require_live();
 IF a IS NULL OR eid IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR op IS NULL OR op NOT IN ('list','submit','approve','reject')
 OR NOT EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text IN ('owner','admin'))
 THEN RAISE EXCEPTION 'Hanya Owner/Admin STORE'; END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses x ON x.id=c.warehouse_id WHERE c.warehouse_key='STORE' AND x.is_active;
 IF w IS DISTINCT FROM (p->>'store')::uuid OR public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION 'Akses STORE ditolak'; END IF;
 IF op='list' THEN
   IF NOT EXISTS(SELECT FROM public.pos_event_p0 x WHERE x.id=eid AND x.wh=w) THEN RAISE EXCEPTION 'Event tidak ditemukan'; END IF;
   RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'state',x.state,'mine',x.author=a,'lines',x.lines,'submitted',x.submitted) ORDER BY x.submitted DESC),'[]')
           FROM (SELECT * FROM public.ce_supplement_v1 WHERE event=eid ORDER BY submitted DESC LIMIT 20) x);
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w FOR UPDATE;
 SELECT * INTO m FROM public.ce_r3_mode WHERE event=eid FOR UPDATE;
 IF e.state<>'approved' OR e.ends<=clock_timestamp() OR (m.event IS NOT NULL AND m.phase NOT IN ('prepared','active')) THEN RAISE EXCEPTION 'Event tidak menerima susulan'; END IF;
 IF op='submit' THEN
  IF EXISTS(SELECT FROM public.ce_supplement_v1 WHERE event=eid AND state='submitted') THEN RAISE EXCEPTION 'Selesaikan pengajuan susulan yang menunggu dahulu'; END IF;
  arr:=p->'lines';
 ELSE
  SELECT * INTO STRICT d FROM public.ce_supplement_v1 WHERE id=(p->>'batch')::uuid AND event=eid FOR UPDATE;
  IF d.state<>'submitted' OR d.author=a THEN RAISE EXCEPTION 'Pengajuan harus ditinjau Owner/Admin lain'; END IF;
  IF op='reject' THEN UPDATE public.ce_supplement_v1 SET state='rejected',reviewer=a,reviewed=clock_timestamp() WHERE id=d.id;
   RETURN jsonb_build_object('state','rejected'); END IF;
  arr:=d.lines;
 END IF;
 IF jsonb_typeof(arr) IS DISTINCT FROM 'array' OR jsonb_array_length(arr) NOT BETWEEN 1 AND 20000 OR jsonb_array_length(e.lines)+jsonb_array_length(arr)>20000 THEN RAISE EXCEPTION 'Jumlah baris susulan tidak sah'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(arr) AS j(x) WHERE jsonb_typeof(x) IS DISTINCT FROM 'object' OR jsonb_typeof(x->'price') IS DISTINCT FROM 'number' OR jsonb_typeof(x->'master') IS DISTINCT FROM 'number' OR x->'eligible' IS DISTINCT FROM 'true'::jsonb OR x-ARRAY['id','sku','master','qc','price','eligible']<>'{}'::jsonb) THEN RAISE EXCEPTION 'Format atau kelayakan harga tidak sah'; END IF;
 PERFORM 1 FROM jsonb_to_recordset(arr) AS x(id uuid) JOIN public.product_variants v ON v.id=x.id JOIN public.products b ON b.id=v.product_id ORDER BY v.id FOR SHARE OF v,b;
 SELECT count(DISTINCT (x.id,x.qc)) INTO n FROM jsonb_to_recordset(arr) AS x(id uuid,sku text,qc text,master numeric,price numeric)
 JOIN public.product_variants v ON v.id=x.id AND v.sku=x.sku AND v.selling_price=x.master JOIN public.products b ON b.id=v.product_id
 WHERE v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false) AND x.qc IN ('NORMAL','DEFECT')
 AND x.master=trunc(x.master) AND x.master BETWEEN 1 AND 1000000000 AND x.price=trunc(x.price) AND x.price BETWEEN 1 AND x.master-1;
 IF n<>jsonb_array_length(arr) THEN RAISE EXCEPTION 'Cek harga master, SKU, dan duplikat SKU × QC'; END IF;
 IF EXISTS(SELECT FROM jsonb_to_recordset(e.lines) AS old(id uuid,qc text) JOIN jsonb_to_recordset(arr) AS x(id uuid,qc text) USING(id,qc)) THEN RAISE EXCEPTION 'Susulan tidak boleh menimpa SKU × QC yang sudah disetujui'; END IF;
 IF EXISTS(SELECT FROM jsonb_to_recordset(e.lines||arr) AS x(id uuid,sku text) GROUP BY upper(btrim(x.sku)) HAVING count(DISTINCT x.id)>1) THEN RAISE EXCEPTION 'SKU ambigu'; END IF;
 IF op='submit' THEN
  INSERT INTO public.ce_supplement_v1(event,author,lines) VALUES(eid,a,arr) RETURNING * INTO d;
 ELSE
  IF m.event IS NOT NULL THEN
   FOR r IN SELECT DISTINCT x->>'qc' qc FROM jsonb_array_elements(arr) AS j(x)
     WHERE NOT EXISTS(SELECT FROM public.ce_rack k WHERE k.event=eid AND k.qc=x->>'qc') LOOP
    SELECT sa.id INTO STRICT area FROM public.stock_areas sa WHERE sa.warehouse_id=w AND sa.is_active AND upper(sa.area_type::text)=r.qc AND upper(sa.code)=r.qc;
    stem:='EVENT-'||upper(left(replace(eid::text,'-',''),8))||'-'||CASE WHEN r.qc='NORMAL' THEN 'N' ELSE 'D' END;
    IF EXISTS(SELECT FROM public.locations l WHERE l.area_id=area AND l.code IN (stem,stem||'-IN')) THEN RAISE EXCEPTION 'Kode rak susulan sudah dipakai'; END IF;
    codes:=public.wms_v676_rack_save(area,jsonb_build_array(jsonb_build_object('code',stem,'name',stem),jsonb_build_object('code',stem||'-IN','name',stem||'-IN')));
    SELECT (x->>'id')::uuid INTO STRICT loc FROM jsonb_array_elements(codes) x WHERE x->>'code'=stem;
    SELECT (x->>'id')::uuid INTO STRICT st FROM jsonb_array_elements(codes) x WHERE x->>'code'=stem||'-IN';
    INSERT INTO public.ce_rack VALUES(loc,eid,r.qc,st);
   END LOOP;
   INSERT INTO public.ce_r3_label(event,variant,qc,barcode)
    SELECT eid,(x->>'id')::uuid,x->>'qc','EV-'||upper(left(md5(eid::text||':'||(x->>'id')||':'||(x->>'qc')),18)) FROM jsonb_array_elements(arr) x;
  END IF;
  UPDATE public.pos_event_p0 SET lines=e.lines||arr WHERE id=eid;
  UPDATE public.ce_supplement_v1 SET state='approved',reviewer=a,reviewed=clock_timestamp() WHERE id=d.id RETURNING * INTO d;
 END IF;
 RETURN jsonb_build_object('id',d.id,'state',d.state,'count',n);
END
$body$;
REVOKE ALL ON FUNCTION public.wms_clearance_supplement_v1(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_supplement_v1(text,jsonb) TO authenticated;

CREATE FUNCTION public.wms_clearance_original_v1(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $body$
DECLARE a uuid:=auth.uid(); eid uuid:=(p->>'id')::uuid; w uuid; m public.ce_r3_mode; q text; ids uuid[]; hits jsonb;
BEGIN
 PERFORM public.wms_require_live();
 IF a IS NULL OR eid IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object'
 OR p-ARRAY['id','store','shift','q']<>'{}'::jsonb OR jsonb_typeof(p->'q') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Akses scan ditolak'; END IF;
 w:=(public.wms_pos_store_v1('access','{}')->>'store')::uuid;
 IF w IS NULL OR w IS DISTINCT FROM (p->>'store')::uuid THEN RAISE EXCEPTION 'Akses STORE ditolak'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 SELECT mo.* INTO STRICT m FROM public.ce_r3_mode mo JOIN public.ce_gate g ON g.event=mo.event AND g.enabled
 JOIN public.pos_event_p0 e ON e.id=mo.event WHERE mo.event=eid AND mo.phase='active' AND e.wh=w AND e.state='approved' AND clock_timestamp()>=e.starts AND clock_timestamp()<e.ends;
 IF NOT coalesce(a=ANY(m.cashiers),false) OR public.ce_r3_cashier_eligible(a,w) IS NOT TRUE
 OR NOT EXISTS(SELECT FROM public.ce_shift s WHERE s.event=eid AND s.actor=a AND s.id=(p->>'shift')::uuid AND s.closed IS NULL)
 OR NOT EXISTS(SELECT FROM public.pos_store_control WHERE singleton AND NOT sales AND NOT promo_live AND NOT loyalty AND NOT staff_payments)
 THEN RAISE EXCEPTION 'Shift atau Event tidak aktif'; END IF;
 q:=btrim(p->>'q');
 IF length(q) NOT BETWEEN 1 AND 80 THEN RETURN '{"status":"unknown","rows":[]}'; END IF;
 SELECT array_agg(v.id) INTO ids FROM (SELECT x.id FROM public.product_variants x
 WHERE upper(btrim(x.sku))=upper(q) OR upper(btrim(x.barcode))=upper(q) LIMIT 2) v;
 IF coalesce(cardinality(ids),0)=0 THEN RETURN '{"status":"unknown","rows":[]}'; END IF;
 IF cardinality(ids)<>1 THEN RETURN '{"status":"ambiguous","rows":[]}'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('variant',v.id,'location',r.rack,'barcode',l.barcode,'sku',v.sku,
 'product',b.name,'color',v.color,'size',v.size,'qc',x.qc,'rack',loc.code,'qty',greatest(0,coalesce(av.qty,0)-coalesce(h.qty,0)),
 'price',x.price,'master',x.master,'blocked',v.selling_price IS DISTINCT FROM x.master OR NOT v.is_active OR NOT b.is_active OR coalesce(v.is_non_sale,false)) ORDER BY x.qc DESC),'[]')
 INTO hits FROM public.pos_event_p0 e
 CROSS JOIN LATERAL jsonb_to_recordset(e.lines) AS x(id uuid,sku text,qc text,master bigint,price bigint)
 JOIN public.product_variants v ON v.id=x.id AND v.sku=x.sku JOIN public.products b ON b.id=v.product_id
 JOIN public.ce_r3_label l ON l.event=e.id AND l.variant=x.id AND l.qc=x.qc
 JOIN public.ce_rack r ON r.event=e.id AND r.qc=x.qc JOIN public.locations loc ON loc.id=r.rack
 LEFT JOIN public.ce_available av ON av.event=e.id AND av.location=r.rack AND av.variant=x.id AND av.qc=x.qc
 LEFT JOIN LATERAL (SELECT sum(k.qty) qty FROM public.ce_r3_attempt z CROSS JOIN LATERAL jsonb_to_recordset(z.draft->'lines') k(variant uuid,location uuid,qty bigint)
  WHERE z.event=e.id AND z.state IN ('prepared','paid_pending') AND k.variant=x.id AND k.location=r.rack) h ON true
 WHERE e.id=eid AND x.id=ids[1];
 RETURN jsonb_build_object('status',CASE WHEN jsonb_array_length(hits)>0 THEN 'match' ELSE 'not_ready' END,'rows',hits);
END
$body$;
REVOKE ALL ON FUNCTION public.wms_clearance_original_v1(jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_original_v1(jsonb) TO authenticated;

-- Preserve every live admin operation except the phase gate on inspected receipts.
DO $patch$
DECLARE d text; a text:=$old$IF m.phase IS DISTINCT FROM 'prepared' OR e.state<>'approved' OR e.ends<=now() OR p->'inspected' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Penerimaan event hanya saat persiapan dan wajib periksa fisik';END IF;$old$;
 b text:=$new$IF (m.phase IS DISTINCT FROM 'prepared' AND m.phase IS DISTINCT FROM 'active') OR e.state<>'approved' OR e.ends<=now() OR p->'inspected' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Penerimaan event hanya saat persiapan/aktif dan wajib periksa fisik';END IF;$new$;
BEGIN
 SELECT pg_get_functiondef('public.wms_clearance_admin_v3(text,jsonb)'::regprocedure) INTO STRICT d;
 IF (length(d)-length(replace(d,a,'')))<>length(a) THEN RAISE EXCEPTION 'Baseline penerimaan Event berbeda'; END IF;
 EXECUTE replace(d,a,b);
END
$patch$;
COMMIT;
