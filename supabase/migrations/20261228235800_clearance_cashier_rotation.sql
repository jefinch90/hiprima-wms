BEGIN;
SET LOCAL lock_timeout='3s';
-- A pool of 2–4 approved STORE cashiers; at most two concurrently open shifts.
DO $patch$
DECLARE c text; f regprocedure; src text; block text; newblock text;
BEGIN
 SELECT conname INTO STRICT c FROM pg_constraint WHERE conrelid='public.ce_r3_mode'::regclass AND contype='c'
 AND pg_get_constraintdef(oid)='CHECK (((cardinality(cashiers) = 2) AND (cashiers[1] <> cashiers[2])))';
 EXECUTE format('ALTER TABLE public.ce_r3_mode DROP CONSTRAINT %I',c);
 ALTER TABLE public.ce_r3_mode ADD CONSTRAINT ce_r3_cashiers_pool_check CHECK(
  cardinality(cashiers) BETWEEN 2 AND 4 AND array_ndims(cashiers)=1 AND array_lower(cashiers,1)=1
  AND array_position(cashiers,NULL) IS NULL AND cashiers[1]<>cashiers[2]
  AND (cardinality(cashiers)<3 OR (cashiers[3]<>cashiers[1] AND cashiers[3]<>cashiers[2]))
  AND (cardinality(cashiers)<4 OR (cashiers[4]<>cashiers[1] AND cashiers[4]<>cashiers[2] AND cashiers[4]<>cashiers[3])));
 -- All existing operation, role, warehouse, gate, stock, payment and audit checks are retained.
 FOR f,block,newblock IN VALUES
 ('public.wms_clearance_admin_v3(text,jsonb)'::regprocedure,
 $a$jsonb_array_length(p->'cashiers')<>2$a$,
 $b$jsonb_array_length(p->'cashiers') NOT BETWEEN 2 AND 4$b$),
 ('public.wms_clearance_admin_v3(text,jsonb)'::regprocedure,
 $a$ca[1]=ca[2] OR EXISTS(SELECT FROM unnest(ca) c WHERE public.ce_r3_cashier_eligible(c,w) IS NOT TRUE)$a$,
 $b$(SELECT count(DISTINCT c) FROM unnest(ca) c)<>cardinality(ca) OR EXISTS(SELECT FROM unnest(ca) c WHERE public.ce_r3_cashier_eligible(c,w) IS NOT TRUE)$b$),
 ('public.wms_clearance_admin_v3(text,jsonb)'::regprocedure,
 $a$Dua kasir STORE aktif berbeda wajib dipilih$a$,$b$Pilih 2–4 kasir STORE aktif yang berbeda$b$),
 ('public.wms_clearance_admin_v3(text,jsonb)'::regprocedure,
 $a$Dua kasir berbeda wajib dipilih$a$,$b$Pilih 2–4 kasir berbeda$b$),
 ('public.wms_clearance_admin_v3(text,jsonb)'::regprocedure,
 $a$'cashiers',m.cashiers,'selected',m.cashiers,$a$,
 $b$'cashiers',m.cashiers,'selected',m.cashiers,'active_cashiers',(SELECT coalesce(jsonb_agg(s.actor ORDER BY s.opened),'[]'::jsonb) FROM public.ce_shift s WHERE s.event=eid AND s.closed IS NULL),$b$),
 ('public.wms_clearance_readiness_v1(text,jsonb)'::regprocedure,
 $a$cardinality(m.cashiers)=2$a$,$b$cardinality(m.cashiers) BETWEEN 2 AND 4$b$),
 ('public.wms_clearance_v3(text,jsonb)'::regprocedure,
 $a$'cashier',desk->>'cashier_name','phase',m.phase)$a$,
 $b$'cashier',desk->>'cashier_name','phase',m.phase,'open_shifts',(SELECT count(*) FROM public.ce_shift cs WHERE cs.event=eid AND cs.closed IS NULL),'shift_limit',2)$b$),
 ('public.wms_clearance_v3(text,jsonb)'::regprocedure,
 $a$IF m.phase<>'active' OR req IS NULL THEN RAISE EXCEPTION 'Tidak dapat buka shift';END IF;$a$,
 $b$IF m.phase<>'active' OR req IS NULL THEN RAISE EXCEPTION 'Tidak dapat buka shift';END IF;
  -- The existing transaction-scoped ce-r3-checkout lock serializes all open/close requests.
  IF s.id IS NULL AND (SELECT count(*) FROM public.ce_shift cs WHERE cs.event=eid AND cs.closed IS NULL)>=2 THEN
   RAISE EXCEPTION 'Dua POS Event sedang digunakan. Tunggu kasir lama menutup shift, lalu muat ulang.';
  END IF;$b$)
 LOOP
  SELECT pg_get_functiondef(f) INTO STRICT src;
  IF length(src)-length(replace(src,block,''))<>length(block)*(CASE WHEN block IN ($a$jsonb_array_length(p->'cashiers')<>2$a$,$a$ca[1]=ca[2] OR EXISTS(SELECT FROM unnest(ca) c WHERE public.ce_r3_cashier_eligible(c,w) IS NOT TRUE)$a$) THEN 2 ELSE 1 END)
   THEN RAISE EXCEPTION 'Baseline fungsi tidak cocok: %',f; END IF;
  IF f='public.wms_clearance_v3(text,jsonb)'::regprocedure AND position($a$PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));$a$ IN src)=0 THEN RAISE EXCEPTION 'Lock checkout tidak ditemukan'; END IF;
  EXECUTE replace(src,block,newblock);
 END LOOP;
 IF has_function_privilege('authenticated','public.wms_clearance(text,jsonb)','EXECUTE') OR has_table_privilege('authenticated','public.ce_shift','INSERT') OR has_table_privilege('authenticated','public.ce_r3_mode','UPDATE') THEN RAISE EXCEPTION 'ACL legacy tidak sesuai'; END IF;
END
$patch$;
COMMIT;
