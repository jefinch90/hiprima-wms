-- Optional cart subtotal threshold. No promo activation, flag, or ACL data changes.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $threshold$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.pos_pilot_promos'::regclass
   AND conname='pos_pilot_promos_check7' AND contype='c' AND convalidated
   AND pg_get_constraintdef(oid)='CHECK ((((threshold >= 0) AND (threshold <= ''9007199254740991''::bigint)) AND ((kind <> ''cart''::text) OR (threshold > 0))))')
 THEN RAISE EXCEPTION 'Constraint minimum promo tidak cocok'; END IF;
END;
$threshold$;
ALTER TABLE public.pos_pilot_promos
  DROP CONSTRAINT pos_pilot_promos_check7,
  ADD CONSTRAINT pos_pilot_promos_threshold_bounds
    CHECK (threshold BETWEEN 0 AND 9007199254740991);
-- Replace only the verified checkout definition. Preserve permissions and all
-- existing cart, state, HPP, price, access, shift and stock checks.
DO $migration$
DECLARE src text; next text;
BEGIN
 SELECT pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure) INTO STRICT src;
 IF md5(replace(src,chr(13)||chr(10),chr(10))) <> 'ea1347748e788d7e41064832c45df98b'
  OR md5(replace(pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure),chr(13)||chr(10),chr(10))) <> 'c52df0c217446b92e0957b288d43d0fb'
 THEN RAISE EXCEPTION 'POS promo/checkout baseline tidak cocok'; END IF;
 next:=replace(src,$find$ IF p ? 'payment_source' THEN
   proof:=p->>'evidence';$find$,$put$ IF pay='Gratis' THEN
   IF NOT cfg.promo_live OR sid IS NULL OR gross<=0 OR total<>0 OR paid<>0
      OR p ? 'payment_source' OR p->>'evidence' IS NOT NULL OR cust IS NOT NULL OR spend<>0
      OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR jsonb_typeof(p->'choice') IS DISTINCT FROM 'object'
      OR deal->>'mode' IS DISTINCT FROM 'selected' OR deal->>'scope' IS DISTINCT FROM 'receipt'
      OR (deal->>'saving')::bigint IS DISTINCT FROM gross
      OR NOT EXISTS(SELECT FROM public.pos_pilot_promos g JOIN public.pos_pilot_audit a
          ON a.promo=g.id AND a.rev=g.rev AND a.actor=g.reviewer AND a.action='approve'
         WHERE g.id=(deal->>'id')::uuid AND g.rev=(deal->>'rev')::int AND g.wh=(p->>'store')::uuid AND g.state='approved'
          AND g.kind='cart' AND a.actor_role IN ('owner','admin'))
   THEN RAISE EXCEPTION 'Nota gratis tidak sah'; END IF;
 ELSIF cfg.promo_live AND total=0 AND deal->>'scope'='receipt' THEN
   RAISE EXCEPTION 'Gunakan alur nota gratis tanpa pembayaran';
 ELSIF p ? 'payment_source' THEN
   proof:=p->>'evidence';$put$);
 IF next=src THEN RAISE EXCEPTION 'Titik validasi pembayaran tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ VALUES(req,wh,actor_id,sid,op,stamp,result,pay,total);$find$,
                   $put$ VALUES(req,wh,actor_id,sid,op,stamp,result,NULLIF(pay,'Gratis'),total);$put$);
 IF next=src THEN RAISE EXCEPTION 'Titik rekonsiliasi tidak ditemukan'; END IF;
 EXECUTE next;
END;
$migration$;
COMMIT;
