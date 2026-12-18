-- Staff acknowledgement without external IDs. Legacy references and paid receipts remain intact.
BEGIN;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='20s';
DO $tender$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.pos_till_log'::regclass
  AND conname='pos_till_log_tender_check' AND contype='c' AND convalidated
  AND pg_get_constraintdef(oid)=$spec$CHECK ((tender = ANY (ARRAY['Tunai'::text, 'QRIS'::text, 'Debit'::text, 'Kredit'::text])))$spec$)
 THEN RAISE EXCEPTION 'Baseline metode shift tidak cocok'; END IF;
END;
$tender$;
ALTER TABLE public.pos_till_log DROP CONSTRAINT pos_till_log_tender_check,
 ADD CONSTRAINT pos_till_log_tender_check CHECK(tender IN ('Tunai','QRIS','Debit','Kredit','Transfer'));
DO $migration$
DECLARE src text; next text;
BEGIN
 SELECT pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure) INTO STRICT src;
 IF md5(replace(src,chr(13)||chr(10),chr(10)))<>'308e2b6785efec4920ef607120e2979f'
 OR md5(replace(pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure),chr(13)||chr(10),chr(10)))<>'8c5a3d94699a72eef224b5316e6842ff'
 THEN RAISE EXCEPTION 'Baseline checkout atau promo tidak cocok'; END IF;
 next:=replace(src,$find$breakdown jsonb; expected bigint;$find$,$put$breakdown jsonb; debit_edc jsonb; expected bigint;$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik pembayaran atau rekonsiliasi tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$FROM unnest(ARRAY['Tunai','QRIS','Debit','Kredit']) k$find$,$put$FROM unnest(ARRAY['Tunai','QRIS','Debit','Kredit','Transfer']) k$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik pembayaran atau rekonsiliasi tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$       expected:=till.float_cash+(breakdown->>'Tunai')::bigint;
       result:=jsonb_build_object('shift',sid,'opened',till.opened,'float',till.float_cash,'expected',expected,'net',breakdown);$find$,$put$       SELECT jsonb_object_agg(k,coalesce(z.n,0)) INTO debit_edc FROM unnest(ARRAY['BCA','BNI','Tidak tercatat']) k
        LEFT JOIN (SELECT coalesce(e.outcome->>'edc_bank','Tidak tercatat') bank,sum(e.net) n FROM public.pos_till_log e
           WHERE e.shift_id=sid AND e.tender='Debit' GROUP BY 1) z ON z.bank=k;
       expected:=till.float_cash+(breakdown->>'Tunai')::bigint;
       result:=jsonb_build_object('shift',sid,'opened',till.opened,'float',till.float_cash,'expected',expected,'net',breakdown,'debit_edc',debit_edc);$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik pembayaran atau rekonsiliasi tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$'payment_source','method','evidence','lines','promo','choice'] <> '{}'$find$,$put$'payment_source','method','evidence','edc_bank','lines','promo','choice'] <> '{}'$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik pembayaran atau rekonsiliasi tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ pay:=p->>'method';paid:=(p->>'paid')::bigint;$find$,$put$ pay:=p->>'method';paid:=(p->>'paid')::bigint;
 IF p ? 'edc_bank' AND (p->>'payment_source' IS DISTINCT FROM 'staff_confirmed' OR pay IS DISTINCT FROM 'Debit')
 THEN RAISE EXCEPTION 'Mesin EDC hanya untuk Debit yang dikonfirmasi staf'; END IF;$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik pembayaran atau rekonsiliasi tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ ELSIF p ? 'payment_source' THEN
   proof:=p->>'evidence';$find$,$put$ ELSIF p->>'payment_source'='staff_confirmed' THEN
   IF NOT cfg.staff_payments OR sid IS NULL OR pay IS NULL OR pay NOT IN ('QRIS','Debit','Kredit','Transfer')
      OR paid<>total OR total<=0 OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR p->>'evidence' IS NOT NULL
      OR (pay='Debit' AND (jsonb_typeof(p->'edc_bank') IS DISTINCT FROM 'string' OR coalesce(p->>'edc_bank','') NOT IN ('BCA','BNI')))
      OR p - ARRAY['request','shift','store','customer','redeem','earn_step','redeem_value','total','paid','confirmed','payment_source','method','evidence','edc_bank','lines','promo','choice']::text[] <> '{}'::jsonb
      OR EXISTS (SELECT FROM jsonb_array_elements(p->'lines') AS x WHERE x - ARRAY['variant','location','price','qty']::text[] <> '{}'::jsonb)
   THEN RAISE EXCEPTION 'Konfirmasi pembayaran staf atau pilihan EDC tidak sah'; END IF;
 ELSIF p ? 'payment_source' THEN
   proof:=p->>'evidence';$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik pembayaran atau rekonsiliasi tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ IF p->>'payment_source'='staff' THEN
   result:=result||jsonb_build_object('method',pay,'payment_source','staff');
 END IF;$find$,$put$ IF p->>'payment_source'='staff_confirmed' THEN
   result:=result||jsonb_build_object('method',pay,'payment_source','staff_confirmed','edc_bank',p->>'edc_bank');
 ELSIF p->>'payment_source'='staff' THEN
   result:=result||jsonb_build_object('method',pay,'payment_source','staff');
 END IF;$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik pembayaran atau rekonsiliasi tidak ditemukan'; END IF;
 src:=next;
 EXECUTE src;
END;
$migration$;
COMMIT;
