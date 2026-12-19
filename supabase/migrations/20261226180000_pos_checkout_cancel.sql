BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';

CREATE TABLE public.pos_checkout_cancel_requests (
 request_id uuid PRIMARY KEY,
 warehouse_id uuid NOT NULL,
 shift_id uuid NOT NULL,
 cashier_id uuid NOT NULL,
 fingerprint text NOT NULL CHECK (length(fingerprint)=64),
 method text NOT NULL CHECK (method IN ('Tunai','Debit','Kredit','QRIS','Transfer','Gratis')),
 amount bigint NOT NULL CHECK (amount BETWEEN 0 AND 9007199254740991),
 edc text CHECK (edc IN ('BCA','BNI')),
 reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 200),
 state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','cancelled','declined','recorded')),
 submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 decided_at timestamptz,
 decided_by uuid,
 decision_note text,
 CHECK ((state='pending')=(decided_at IS NULL)),
 CHECK ((state='pending')=(decided_by IS NULL)),
 CHECK (decided_by IS NULL OR decided_by<>cashier_id)
);
ALTER TABLE public.pos_checkout_cancel_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_checkout_cancel_requests FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX pos_checkout_cancel_queue ON public.pos_checkout_cancel_requests(warehouse_id,submitted_at) WHERE state='pending';

CREATE FUNCTION public.wms_pos_checkout_cancel_v1(op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $batal$
DECLARE
 actor uuid:=auth.uid(); w uuid; req_id uuid; sid uuid; checkout jsonb; cfg jsonb;
 z public.pos_checkout_cancel_requests%ROWTYPE;
 total bigint; way text; bank text; fingerprint text; explanation text; new_state text;
 is_supervisor boolean;
BEGIN
 IF actor IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object'
   OR op IS NULL OR op NOT IN ('submit','queue','approve','decline') THEN
   RAISE EXCEPTION 'Akses pembatalan ditolak';
 END IF;
 cfg:=public.wms_pos_store_v1('access','{}'::jsonb);
 w:=(cfg->>'store')::uuid;
 is_supervisor:=coalesce((cfg->>'supervisor')::boolean,false);
 IF w IS NULL OR (p->>'store')::uuid IS DISTINCT FROM w OR cfg->'sales' IS DISTINCT FROM 'true'::jsonb THEN
   RAISE EXCEPTION 'Akses STORE ditolak';
 END IF;
 IF op='queue' THEN
   IF NOT is_supervisor OR p-ARRAY['store']::text[]<>'{}'::jsonb THEN RAISE EXCEPTION 'Supervisor STORE wajib'; END IF;
   RETURN (SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.submitted_at,q.request_id),'[]'::jsonb)
     FROM (SELECT c.request_id,c.method,c.edc,c.amount,c.reason,c.submitted_at,
          coalesce(nullif(btrim(u.full_name),''),'Kasir STORE') cashier
          FROM public.pos_checkout_cancel_requests c LEFT JOIN public.profiles u ON u.id=c.cashier_id
          WHERE c.warehouse_id=w AND c.state='pending' ORDER BY c.submitted_at,c.request_id LIMIT 100) q);
 END IF;
 PERFORM public.wms_require_live();
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Isolasi transaksi tidak sah'; END IF;
 req_id:=(p->>'request')::uuid;
 IF req_id IS NULL THEN RAISE EXCEPTION 'Request wajib'; END IF;
 explanation:=btrim(coalesce(p->>'reason',''));
 IF length(explanation) NOT BETWEEN 5 AND 200 THEN RAISE EXCEPTION 'Alasan 5–200 karakter wajib'; END IF;
 IF op='submit' THEN
   checkout:=p->'checkout';
   IF p-ARRAY['store','request','checkout','reason']::text[]<>'{}'::jsonb
    OR jsonb_typeof(checkout) IS DISTINCT FROM 'object' OR octet_length(checkout::text)>120000
    OR checkout->>'request' IS DISTINCT FROM req_id::text OR checkout->>'store' IS DISTINCT FROM w::text
    OR jsonb_typeof(checkout->'lines') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Permintaan checkout tidak sah';
   END IF;
   IF jsonb_array_length(checkout->'lines') NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Baris tidak sah'; END IF;
   sid:=(checkout->>'shift')::uuid; total:=(checkout->>'total')::bigint;
   way:=checkout->>'method'; bank:=checkout->>'edc_bank';
   IF total IS NULL OR total NOT BETWEEN 0 AND 9007199254740991
    OR way IS NULL OR way NOT IN ('Tunai','Debit','Kredit','QRIS','Transfer','Gratis')
    OR (bank IS NOT NULL AND (way<>'Debit' OR bank NOT IN ('BCA','BNI'))) THEN RAISE EXCEPTION 'Detail pembayaran tidak sah'; END IF;
   IF NOT EXISTS(SELECT FROM public.pos_till_shifts s WHERE s.id=sid AND s.cashier=actor AND s.wh_id=w) THEN
      RAISE EXCEPTION 'Permintaan bukan milik shift kasir';
   END IF;
   fingerprint:=encode(sha256(convert_to(checkout::text,'UTF8')),'hex');
 ELSE
   IF NOT is_supervisor OR p-ARRAY['store','request','reason','checked']::text[]<>'{}'::jsonb
      OR (op='approve' AND p->'checked' IS DISTINCT FROM 'true'::jsonb) THEN
     RAISE EXCEPTION 'Supervisor harus memeriksa bukti pembayaran';
   END IF;
 END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pos:'||req_id::text,0)) THEN
   RETURN jsonb_build_object('request',req_id,'status','processing');
 END IF;
 SELECT * INTO z FROM public.pos_checkout_cancel_requests c WHERE c.request_id=req_id FOR UPDATE;
 IF op='submit' THEN
   IF z.request_id IS NOT NULL THEN
     IF z.warehouse_id IS DISTINCT FROM w OR z.cashier_id IS DISTINCT FROM actor OR z.fingerprint IS DISTINCT FROM fingerprint THEN
       RAISE EXCEPTION 'Konflik request';
     END IF;
     RETURN jsonb_build_object('request',req_id,'status',z.state);
   END IF;
 ELSE
   IF z.request_id IS NULL OR z.warehouse_id IS DISTINCT FROM w OR z.cashier_id IS NOT DISTINCT FROM actor THEN
     RAISE EXCEPTION 'Supervisor berbeda wajib';
   END IF;
   IF z.state<>'pending' THEN RETURN jsonb_build_object('request',req_id,'status',z.state); END IF;
 END IF;
 IF EXISTS (SELECT FROM public.pos_store_sales s WHERE s.request_id=req_id)
   OR EXISTS (SELECT FROM public.pos_till_log e WHERE e.id=req_id) THEN
   IF op<>'submit' THEN
     UPDATE public.pos_checkout_cancel_requests c SET state='recorded',decided_at=clock_timestamp(),
       decided_by=actor,decision_note=explanation WHERE c.request_id=req_id;
   END IF;
   RETURN jsonb_build_object('request',req_id,'status','recorded');
 END IF;
 IF op='submit' THEN
   INSERT INTO public.pos_checkout_cancel_requests(request_id,warehouse_id,shift_id,cashier_id,fingerprint,method,amount,edc,reason)
     VALUES(req_id,w,sid,actor,fingerprint,way,total,bank,explanation);
   RETURN jsonb_build_object('request',req_id,'status','pending');
 END IF;
 new_state:=CASE WHEN op='approve' THEN 'cancelled' ELSE 'declined' END;
 UPDATE public.pos_checkout_cancel_requests c SET state=new_state,decided_at=clock_timestamp(),
    decided_by=actor,decision_note=explanation WHERE c.request_id=req_id;
 RETURN jsonb_build_object('request',req_id,'status',new_state);
END
$batal$;
REVOKE ALL ON FUNCTION public.wms_pos_checkout_cancel_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_pos_checkout_cancel_v1(text,jsonb) TO authenticated;

DO $gate$
DECLARE
 src text:=pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure);
 old text:=$o$     SELECT * INTO evt FROM public.pos_till_log e WHERE e.id=req;$o$;
 lc text:=$l$       PERFORM pg_advisory_xact_lock(hashtextextended('pos:'||req::text,0));$l$;
 new text:=$n$     IF op='checkout' OR (op='status' AND p->>'action'='checkout') THEN
       IF op='checkout' AND current_setting('transaction_isolation')<>'read committed' THEN
         RAISE EXCEPTION 'Isolasi checkout tidak sah';
       END IF;
       SELECT jsonb_build_object('request',req,'status','cancel_'||c.state) INTO result
       FROM public.pos_checkout_cancel_requests c
       WHERE c.request_id=req AND c.warehouse_id=wh AND c.cashier_id=actor_id AND c.state IN ('pending','cancelled')
        AND c.fingerprint=CASE WHEN op='checkout' THEN stamp
          ELSE encode(sha256(convert_to((p->'payload')::text,'UTF8')),'hex') END;
       IF FOUND THEN RETURN result; END IF;
       IF EXISTS(SELECT FROM public.pos_checkout_cancel_requests c WHERE c.request_id=req AND c.state IN ('pending','cancelled')) THEN
         RAISE EXCEPTION 'Konflik request';
       END IF;
     END IF;
     SELECT * INTO evt FROM public.pos_till_log e WHERE e.id=req;$n$;
BEGIN
 IF (length(src)-length(replace(src,old,'')))<>length(old)
  OR position(lc IN src)=0 OR position(lc IN src)>position(old IN src)
  OR strpos(src,'pg_try_advisory_xact_lock(hashtextextended(''pos:''||req::text,0))')=0
  OR position('pos_checkout_cancel_requests' IN src)>0
 THEN RAISE EXCEPTION 'Baseline POS pending lock tidak cocok'; END IF;
 EXECUTE replace(src,old,new);
END
$gate$;
COMMIT;
