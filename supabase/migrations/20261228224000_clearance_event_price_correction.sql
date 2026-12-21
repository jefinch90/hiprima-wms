BEGIN;
CREATE FUNCTION public.wms_clearance_reprice_v1(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $body$
DECLARE a uuid:=auth.uid(); eid uuid:=(p->>'id')::uuid; w uuid; v uuid; q text; e public.pos_event_p0; m public.ce_r3_mode;
 prev bigint; nxt bigint; base bigint; asked bigint; why text; ix int;
BEGIN
 PERFORM public.wms_require_live();
 IF a IS NULL OR eid IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR op IS NULL THEN RAISE EXCEPTION 'Akses Event ditolak'; END IF;
 w:=(public.wms_pos_store_v1('access','{}'::jsonb)->>'store')::uuid;
 IF w IS NULL OR w IS DISTINCT FROM (p->>'store')::uuid THEN RAISE EXCEPTION 'Akses STORE ditolak'; END IF;
 IF op='cart' THEN
  SELECT mo.* INTO STRICT m FROM public.ce_r3_mode mo JOIN public.ce_gate g ON g.event=mo.event AND g.enabled JOIN public.pos_event_p0 ev ON ev.id=mo.event WHERE mo.event=eid AND mo.phase='active' AND ev.wh=w;
  IF NOT coalesce(a=ANY(m.cashiers),false) OR public.ce_r3_cashier_eligible(a,w) IS NOT TRUE
   OR NOT EXISTS(SELECT FROM public.ce_shift s WHERE s.event=eid AND s.actor=a AND s.id=(p->>'shift')::uuid AND s.closed IS NULL) THEN RAISE EXCEPTION 'Shift tidak aktif'; END IF;
  IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Keranjang tidak sah'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('variant',x.variant,'location',x.location,'qc',x.qc,'previous',x.price,'current',c.price) ORDER BY x.variant,x.location),'[]')
    FROM jsonb_to_recordset(p->'lines') x(variant uuid,location uuid,qc text,price bigint)
    JOIN public.ce_available c ON c.event=eid AND c.variant=x.variant AND c.location=x.location AND c.qc=x.qc
    WHERE x.price IS DISTINCT FROM c.price);
 END IF;
 IF op<>'change' OR p-ARRAY['id','store','variant','qc','previous','price','reason']<>'{}'::jsonb
  OR NOT EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text IN ('owner','admin'))
  OR public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION 'Hanya Owner/Admin STORE'; END IF;
 v:=(p->>'variant')::uuid;q:=p->>'qc';why:=btrim(p->>'reason');
 asked:=public.wms_pos_promo_integral_rupiah_v1(p->'previous');nxt:=public.wms_pos_promo_integral_rupiah_v1(p->'price');
 IF v IS NULL OR q IS NULL OR q NOT IN ('NORMAL','DEFECT') OR why IS NULL OR length(why) NOT BETWEEN 3 AND 200 OR nxt NOT BETWEEN 1 AND 1000000000 THEN RAISE EXCEPTION 'Periksa kondisi, harga akhir, dan alasan'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w FOR UPDATE;
 SELECT * INTO m FROM public.ce_r3_mode WHERE event=eid FOR SHARE;
 IF e.state<>'approved' OR e.ends<=clock_timestamp() OR (m.event IS NOT NULL AND m.phase NOT IN ('prepared','active')) THEN RAISE EXCEPTION 'Harga hanya dapat dikoreksi sebelum penutupan Event'; END IF;
 SELECT (i-1)::int,(x->>'price')::bigint,(x->>'master')::bigint INTO STRICT ix,prev,base FROM jsonb_array_elements(e.lines) WITH ORDINALITY j(x,i) WHERE x->>'id'=v::text AND x->>'qc'=q;
 IF prev IS DISTINCT FROM asked THEN RAISE EXCEPTION 'Harga sudah berubah. Muat ulang daftar sebelum mencoba lagi.'; END IF;
 IF nxt=prev OR nxt>=base THEN RAISE EXCEPTION 'Harga baru harus berbeda dan di bawah harga master yang disetujui'; END IF;
 PERFORM 1 FROM public.product_variants pv JOIN public.products b ON b.id=pv.product_id
 WHERE pv.id=v AND pv.selling_price=base AND pv.is_active AND b.is_active AND NOT coalesce(pv.is_non_sale,false) AND pv.sku=(e.lines->ix->>'sku') FOR SHARE OF pv,b;
 IF NOT FOUND THEN RAISE EXCEPTION 'Master SKU berubah; periksa PIC'; END IF;
 IF EXISTS(SELECT FROM public.ce_r3_attempt z CROSS JOIN LATERAL jsonb_to_recordset(z.draft->'lines') x(variant uuid,qc text)
  WHERE z.event=eid AND z.state IN ('prepared','paid_pending') AND x.variant=v AND x.qc=q)
  THEN RAISE EXCEPTION 'Barang ini sedang dibayar. Selesaikan pembayaran atau cek statusnya dahulu; jangan tagih ulang.'; END IF;
 UPDATE public.pos_event_p0 SET lines=jsonb_set(e.lines,ARRAY[ix::text,'price'],to_jsonb(nxt),false) WHERE id=eid;
 INSERT INTO public.ce_r3_audit(event,actor,action,detail) VALUES(eid,a,'price_correction',jsonb_build_object('variant',v,'sku',e.lines->ix->>'sku','qc',q,'previous',prev,'price',nxt,'reason',why));
 RETURN jsonb_build_object('previous',prev,'price',nxt);
END
$body$;
REVOKE ALL ON FUNCTION public.wms_clearance_reprice_v1(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_reprice_v1(text,jsonb) TO authenticated;
COMMIT;
