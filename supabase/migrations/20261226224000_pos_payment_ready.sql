BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='25s';

-- "Prepare" follows the same checkout calculations, without moving stock,
-- allocating receipt numbers, or writing the sales/payment ledger.
DO $patch$
DECLARE
 f regprocedure:='public.wms_pos_store_v1(text,jsonb)'::regprocedure;
 s text:=replace(pg_get_functiondef(f),chr(13),'');
 r record;
BEGIN
 IF encode(sha256(convert_to(s,'UTF8')),'hex')<>'babcc072881cea37f2145cd37fee140eefb861c5a75381a9f0ef8e81e3c71e94'
 THEN RAISE EXCEPTION 'Baseline checkout berubah'; END IF;
 FOR r IN SELECT * FROM (VALUES
  ($a$op NOT IN ('access','search','open','summary','status','checkout','close','history','find','create')$a$,
   $b$op NOT IN ('access','search','open','summary','status','checkout','prepare_payment','close','history','find','create')$b$,2),
  ($a$IF op IN ('open','close','checkout','find','create') THEN$a$,$b$IF op IN ('open','close','checkout','prepare_payment','find','create') THEN$b$,2),
  ($a$IF op IN ('status','open','close','request','approve','decline','execute','settings','checkout','summary') THEN$a$,
   $b$IF op IN ('status','open','close','request','approve','decline','execute','settings','checkout','prepare_payment','summary') THEN$b$,1),
  ($a$IF op<>'checkout' THEN
     result:=result||jsonb_build_object('request',req,'action',op,$a$,
   $b$IF op NOT IN ('checkout','prepare_payment') THEN
     result:=result||jsonb_build_object('request',req,'action',op,$b$,1),
  ($a$IF op IS DISTINCT FROM 'checkout' OR NOT cfg.sales THEN$a$,$b$IF op NOT IN ('checkout','prepare_payment') OR op IS NULL OR NOT cfg.sales THEN$b$,1),
  ($a$   IF who='sales_coordinator' THEN
     INSERT INTO public.wms_sc_checkout_context$a$,
   $b$   IF op='checkout' THEN
   IF who='sales_coordinator' THEN
     INSERT INTO public.wms_sc_checkout_context$b$,1),
  ($a$THEN RAISE EXCEPTION 'Movement tidak sesuai'; END IF;
   receipt_lines:=$a$,
   $b$THEN RAISE EXCEPTION 'Movement tidak sesuai'; END IF;
   ELSE
     SELECT NULL::bigint AS new_movement_no INTO moved;
   END IF;
   receipt_lines:=$b$,1),
  ($a$ IF pay='Gratis' THEN
$a$,
   $b$ IF op='prepare_payment' AND (p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR p->>'evidence' IS NOT NULL
    OR pay IS NULL OR pay NOT IN ('Tunai','Debit','Kredit','QRIS','Transfer','Gratis')
    OR (pay IN ('Tunai','Gratis') AND p ? 'payment_source')
    OR ((pay IN ('Debit','Kredit','QRIS','Transfer')) AND p->>'payment_source' IS DISTINCT FROM 'staff_confirmed'))
   THEN RAISE EXCEPTION 'Metode belum siap'; END IF;
 IF pay='Gratis' THEN
$b$,1),
  ($a$ result:=jsonb_build_object('request',req,'gross',gross,'spent',spend,$a$,
   $b$ IF op='prepare_payment' THEN
   RETURN jsonb_build_object('request',req,'total',total,'shift',sid,'status','ready');
 END IF;
 result:=jsonb_build_object('request',req,'gross',gross,'spent',spend,$b$,1)
 ) x(old,new,expected) LOOP
  IF length(s)-length(replace(s,r.old,''))<>length(r.old)*r.expected
  THEN RAISE EXCEPTION 'Kontrak prepare POS tidak cocok'; END IF;
  s:=replace(s,r.old,r.new);
 END LOOP;
 EXECUTE s;
END $patch$;

CREATE TABLE public.pos_payment_attempts_v1(
 request_id uuid PRIMARY KEY, warehouse_id uuid NOT NULL, cashier_id uuid NOT NULL,
 browser_id uuid NOT NULL, draft jsonb NOT NULL, paid_order jsonb,
 state text NOT NULL CHECK(state IN ('prepared','replaced','paid_pending','posted')),
 valid_until timestamptz NOT NULL, changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 error_code text CHECK(error_code IS NULL OR error_code ~ '^[A-Z0-9]{5}$'),
 CHECK ((state IN ('prepared','replaced'))=(paid_order IS NULL))
);
CREATE UNIQUE INDEX pos_one_live_payment_attempt_v1 ON public.pos_payment_attempts_v1(cashier_id,warehouse_id) WHERE state='prepared';
ALTER TABLE public.pos_payment_attempts_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_payment_attempts_v1 FROM PUBLIC,anon,authenticated,service_role;

-- No cancellation while staff-confirmed payment is stored for reconciliation.
DO $cancel_guard$
DECLARE
 f regprocedure:='public.wms_pos_checkout_cancel_v1(text,jsonb)'::regprocedure;
 s text:=pg_get_functiondef(f);
 a text:=$a$ SELECT * INTO z FROM public.pos_checkout_cancel_requests c WHERE c.request_id=req_id FOR UPDATE;$a$;
 b text:=$b$ IF op IN ('submit','approve') AND EXISTS(
   SELECT FROM public.pos_payment_attempts_v1 pmt WHERE pmt.request_id=req_id
    AND pmt.warehouse_id=w AND pmt.state='paid_pending') THEN
   RAISE EXCEPTION 'Pembayaran telah dikonfirmasi. Perlu rekonsiliasi, bukan pembatalan.';
 END IF;
 SELECT * INTO z FROM public.pos_checkout_cancel_requests c WHERE c.request_id=req_id FOR UPDATE;$b$;
BEGIN
 IF length(s)-length(replace(s,a,''))<>length(a) OR strpos(s,'pg_try_advisory_xact_lock')=0
 OR NOT (SELECT prosecdef FROM pg_proc WHERE oid=f) THEN RAISE EXCEPTION 'Baseline pembatalan POS berbeda'; END IF;
 EXECUTE replace(s,a,b);
END
$cancel_guard$;

CREATE FUNCTION public.wms_pos_payment_attempt_v1(op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE a uuid:=auth.uid(); w uuid; r uuid; device uuid; x public.pos_payment_attempts_v1%ROWTYPE;
 d jsonb; actual jsonb; ready jsonb; sale jsonb; err text; stop_at timestamptz;
BEGIN
 IF a IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>120000
 OR op IS NULL OR op NOT IN ('prepare','recover','submit') THEN RAISE EXCEPTION 'Permintaan kasir tidak sah'; END IF;
 w:=(p->>'store')::uuid;
 IF w IS NULL THEN RAISE EXCEPTION 'Gudang wajib'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pos-prepare-v1:'||a||':'||w,0));
 IF op='recover' THEN
   SELECT * INTO x FROM public.pos_payment_attempts_v1 y WHERE y.cashier_id=a AND y.warehouse_id=w AND y.state='paid_pending' ORDER BY y.changed_at,y.request_id LIMIT 1;
   IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
   RETURN jsonb_build_object('order',x.paid_order,'state',x.state,'error',x.error_code);
 END IF;
 IF op='prepare' THEN
   d:=p->'draft'; device:=(p->>'browser')::uuid;
   IF device IS NULL OR jsonb_typeof(d) IS DISTINCT FROM 'object' OR (d->>'store')::uuid IS DISTINCT FROM w
   OR d ?| ARRAY['request','paid','confirmed'] OR d->>'evidence' IS NOT NULL
   THEN RAISE EXCEPTION 'Rancangan pembayaran tidak sah'; END IF;
   SELECT * INTO x FROM public.pos_payment_attempts_v1 y WHERE y.cashier_id=a AND y.warehouse_id=w AND y.state IN ('prepared','paid_pending') ORDER BY (y.state='paid_pending') DESC,y.changed_at,y.request_id LIMIT 1 FOR UPDATE;
   IF x.state='paid_pending' THEN RETURN jsonb_build_object('order',x.paid_order,'state',x.state,'error',x.error_code); END IF;
   IF x.state='prepared' AND x.browser_id<>device AND x.valid_until>clock_timestamp()
   THEN RAISE EXCEPTION 'Pesanan sedang dibuka di perangkat lain'; END IF;
   -- Do not invalidate an earlier browser request when this validation fails.
   r:=CASE WHEN x.state='prepared' AND x.draft=d AND x.browser_id=device THEN x.request_id ELSE gen_random_uuid() END;
   ready:=public.wms_pos_store_v1('prepare_payment',d||jsonb_build_object('request',r,'paid',d->'total','confirmed',true));
   IF ready->>'status' IS DISTINCT FROM 'ready' THEN RAISE EXCEPTION 'Belum siap menerima pembayaran'; END IF;
   stop_at:=clock_timestamp()+interval '90 seconds';
   IF x.request_id=r THEN
     UPDATE public.pos_payment_attempts_v1 SET valid_until=stop_at,changed_at=clock_timestamp() WHERE request_id=r;
   ELSE
     -- Keep the old immutable draft long enough to reconcile tender confirmed on an old screen.
     -- Expired drafts are no longer eligible to advertise readiness.
     IF x.state='prepared' THEN
       -- A draft that changes before tender is never marked paid automatically.
       UPDATE public.pos_payment_attempts_v1 SET state='replaced',changed_at=clock_timestamp() WHERE request_id=x.request_id AND state='prepared';
     END IF;
     INSERT INTO public.pos_payment_attempts_v1(request_id,warehouse_id,cashier_id,browser_id,draft,state,valid_until)
     VALUES(r,w,a,device,d,'prepared',stop_at);
   END IF;
   RETURN ready||jsonb_build_object('state','prepared','ttl',90);
 END IF;
 actual:=p->'order'; r:=(actual->>'request')::uuid;
 SELECT * INTO x FROM public.pos_payment_attempts_v1 y WHERE y.request_id=r AND y.cashier_id=a AND y.warehouse_id=w FOR UPDATE;
 IF NOT FOUND OR jsonb_typeof(actual) IS DISTINCT FROM 'object' OR actual->'confirmed' IS DISTINCT FROM 'true'::jsonb
 OR (actual-ARRAY['request','paid','confirmed']) IS DISTINCT FROM x.draft
 OR jsonb_typeof(actual->'paid') IS DISTINCT FROM 'number'
 OR public.wms_pos_promo_integral_rupiah_v1(actual->'paid')<public.wms_pos_promo_integral_rupiah_v1(x.draft->'total')
 OR (x.draft->>'method'<>'Tunai' AND actual->'paid' IS DISTINCT FROM x.draft->'total')
 OR (x.paid_order IS NOT NULL AND x.paid_order IS DISTINCT FROM actual)
 THEN RAISE EXCEPTION 'Pembayaran tidak cocok dengan request asli'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pos:'||r::text,0));
 UPDATE public.pos_payment_attempts_v1 SET state='paid_pending',paid_order=actual,changed_at=clock_timestamp()
 WHERE request_id=r AND state IN ('prepared','replaced');
 -- Save the staff confirmation in this transaction even if nested checkout rolls back.
 -- The existing function still decides stock, promo, shift and receipt atomically.
 BEGIN
   sale:=public.wms_pos_store_v1('checkout',actual);
   IF sale->>'receipt_no' IS NOT NULL AND sale->>'request'=r::text THEN
     UPDATE public.pos_payment_attempts_v1 SET state='posted',error_code=NULL,changed_at=clock_timestamp() WHERE request_id=r;
     RETURN sale;
   END IF;
   IF sale->>'status' IN ('cancel_pending','cancel_cancelled') THEN RETURN sale; END IF;
   RAISE EXCEPTION 'Status checkout belum pasti';
 EXCEPTION WHEN OTHERS THEN
   GET STACKED DIAGNOSTICS err=RETURNED_SQLSTATE;
 END;
 UPDATE public.pos_payment_attempts_v1 SET error_code=err,changed_at=clock_timestamp() WHERE request_id=r AND state='paid_pending';
 RETURN jsonb_build_object('request',r,'status','paid_pending','code',err);
END
$fn$;
REVOKE ALL ON FUNCTION public.wms_pos_payment_attempt_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_pos_payment_attempt_v1(text,jsonb) TO authenticated;
COMMIT;
