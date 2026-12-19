BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='25s';
DO $patch$
DECLARE src text; v text;
 a text:=$a$       ELSE '{}'::jsonb END AS outcome,e.at_time FROM public.pos_till_log e WHERE e.wh_id=wh$a$;
 b text:=$b$       WHEN e.action='execute' THEN jsonb_build_object('original_receipt_no',
         (SELECT s.receipt->>'receipt_no' FROM public.pos_store_sales s
          WHERE s.warehouse_id=e.wh_id AND s.request_id=CASE
            WHEN coalesce(e.outcome->>'sale','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN (e.outcome->>'sale')::uuid END))
       ELSE '{}'::jsonb END AS outcome,e.at_time FROM public.pos_till_log e WHERE e.wh_id=wh$b$;
 c text:=$c$WHEN btrim(p->>'id') ~* '^POS-STORE-[0-9]{8}-[0-9]{4,19}$' THEN e.id=(
           SELECT sale.request_id FROM public.pos_store_sales sale
           WHERE sale.warehouse_id=wh AND sale.receipt ? 'receipt_no' AND sale.receipt->>'receipt_no'=upper(btrim(p->>'id')))$c$;
 d text:=$d$WHEN btrim(p->>'id') ~* '^POS-STORE-[0-9]{8}-[0-9]{4,19}$' THEN (
           SELECT sale.request_id::text FROM public.pos_store_sales sale
           WHERE sale.warehouse_id=wh AND sale.receipt ? 'receipt_no' AND sale.receipt->>'receipt_no'=upper(btrim(p->>'id')))
           IN (e.id::text,CASE WHEN e.action='execute' THEN e.outcome->>'sale' END)$d$;
BEGIN
 src:=replace(pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure),chr(13),'');
 IF encode(sha256(convert_to(src,'UTF8')),'hex') IS DISTINCT FROM 'a1c6db4dc0621695dae9eea1187bfd9cf07e38bf79e1586f85e9b4769a7c2d6a'
 OR length(src)-length(replace(src,a,''))<>length(a)
 OR length(src)-length(replace(src,c,''))<>length(c)
 THEN RAISE EXCEPTION 'Baseline Riwayat POS berubah'; END IF;
 v:=replace(replace(src,a,b),c,d);
 EXECUTE v;
END;
$patch$;
COMMIT;
