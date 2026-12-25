BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';

-- Single transaction, one Event row update, one existing audit entry per SKU × QC.
CREATE FUNCTION public.wms_clearance_batch_reprice_v1(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='1s' AS $body$
DECLARE a uuid:=auth.uid(); eid uuid; w uuid; e public.pos_event_p0; m public.ce_r3_mode;
 nxt bigint; why text; wanted jsonb; resolved jsonb; n int; matched int; ref uuid:=gen_random_uuid(); bad text;
BEGIN
 PERFORM public.wms_require_live();
 IF a IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-ARRAY['id','store','rows','price','reason']<>'{}'::jsonb THEN RAISE EXCEPTION 'Akses Event ditolak'; END IF;
 eid:=(p->>'id')::uuid;
 w:=(public.wms_pos_store_v1('access','{}'::jsonb)->>'store')::uuid;
 IF eid IS NULL OR w IS NULL OR w IS DISTINCT FROM (p->>'store')::uuid
 OR NOT EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text IN ('owner','admin'))
 OR public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION 'Hanya Owner/Admin STORE'; END IF;
 nxt:=public.wms_pos_promo_integral_rupiah_v1(p->'price'); why:=btrim(p->>'reason'); wanted:=p->'rows';
 IF nxt IS NULL OR nxt NOT BETWEEN 1 AND 1000000000 OR why IS NULL OR length(why) NOT BETWEEN 3 AND 200
 OR jsonb_typeof(wanted) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Periksa harga akhir dan alasan'; END IF;
 n:=jsonb_array_length(wanted);
 IF n NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Pilih 1 hingga 100 SKU × QC per batch'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(wanted) x WHERE jsonb_typeof(x)<>'object' OR x-ARRAY['variant','qc','previous']<>'{}'::jsonb
 OR (x->>'variant') IS NULL OR x->>'qc' IS NULL OR x->>'qc' NOT IN ('NORMAL','DEFECT') OR x->'previous' IS NULL
 OR public.wms_pos_promo_integral_rupiah_v1(x->'previous') NOT BETWEEN 1 AND 1000000000) THEN RAISE EXCEPTION 'Daftar SKU × QC tidak sah'; END IF;
 IF (SELECT count(DISTINCT ((x->>'variant')::uuid,x->>'qc')) FROM jsonb_array_elements(wanted) x)<>n THEN RAISE EXCEPTION 'SKU × QC duplikat'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w FOR UPDATE;
 SELECT * INTO m FROM public.ce_r3_mode WHERE event=eid FOR SHARE;
 IF e.state<>'approved' OR e.ends<=clock_timestamp() OR (m.event IS NOT NULL AND m.phase NOT IN ('prepared','active')) THEN RAISE EXCEPTION 'Harga hanya dapat dikoreksi sebelum penutupan Event'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('variant',(x->>'id')::uuid,'sku',x->>'sku','qc',x->>'qc','previous',(x->>'price')::bigint,'master',(x->>'master')::bigint,'asked',public.wms_pos_promo_integral_rupiah_v1(y->'previous')) ORDER BY x->>'sku',x->>'qc'),'[]') INTO resolved
 FROM jsonb_array_elements(e.lines) x JOIN jsonb_array_elements(wanted) y ON (x->>'id')::uuid=(y->>'variant')::uuid AND x->>'qc'=y->>'qc';
 IF jsonb_array_length(resolved)<>n THEN RAISE EXCEPTION 'SKU × QC tidak ditemukan atau daftar berubah; muat ulang'; END IF;
 SELECT string_agg(z.sku||' · '||z.qc,', ') INTO bad FROM
 jsonb_to_recordset(resolved) z(sku text,qc text,previous bigint,asked bigint,master bigint)
 WHERE z.previous IS DISTINCT FROM z.asked OR nxt=z.previous OR nxt>=z.master;
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'Harga berubah/tidak valid: %. Tidak ada harga diubah.',left(bad,250);END IF;
 PERFORM 1 FROM jsonb_to_recordset(resolved) z(variant uuid,sku text,master bigint)
 JOIN public.product_variants pv ON pv.id=z.variant AND pv.selling_price=z.master AND pv.sku=z.sku
 JOIN public.products b ON b.id=pv.product_id
 WHERE pv.is_active AND b.is_active AND NOT coalesce(pv.is_non_sale,false)
 ORDER BY pv.id FOR SHARE OF pv,b;
 GET DIAGNOSTICS matched=ROW_COUNT;
 IF matched<>n THEN RAISE EXCEPTION 'Master SKU berubah; periksa PIC. Tidak ada harga diubah.';END IF;
 SELECT string_agg(DISTINCT z.sku||' · '||z.qc,', ') INTO bad FROM public.ce_r3_attempt t
 CROSS JOIN LATERAL jsonb_to_recordset(t.draft->'lines') x(variant uuid,qc text)
 JOIN jsonb_to_recordset(resolved) z(variant uuid,qc text,sku text) ON z.variant=x.variant AND z.qc=x.qc
 WHERE t.event=eid AND t.state IN ('prepared','paid_pending');
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'Sedang dibayar: %. Selesaikan pembayaran dahulu; tidak ada harga diubah.',left(bad,250);END IF;
 UPDATE public.pos_event_p0 SET lines=(SELECT jsonb_agg(CASE WHEN z.variant IS NOT NULL THEN jsonb_set(x,ARRAY['price'],to_jsonb(nxt),false) ELSE x END ORDER BY ord)
 FROM jsonb_array_elements(e.lines) WITH ORDINALITY j(x,ord) LEFT JOIN jsonb_to_recordset(resolved) z(variant uuid,qc text) ON z.variant=(x->>'id')::uuid AND z.qc=x->>'qc') WHERE id=eid;
 INSERT INTO public.ce_r3_audit(event,actor,action,detail)
 SELECT eid,a,'price_correction',jsonb_build_object('variant',z.variant,'sku',z.sku,'qc',z.qc,'previous',z.previous,'price',nxt,'reason',why,'batch_id',ref)
 FROM jsonb_to_recordset(resolved) z(variant uuid,sku text,qc text,previous bigint);
 RETURN jsonb_build_object('count',n,'price',nxt,'batch_id',ref,'rows',resolved);
END
$body$;
REVOKE ALL ON FUNCTION public.wms_clearance_batch_reprice_v1(jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_batch_reprice_v1(jsonb) TO authenticated;
COMMIT;
