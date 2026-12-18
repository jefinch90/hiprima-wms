BEGIN;
SET LOCAL lock_timeout='2s';

DO $corr$
DECLARE src text; revised text;
 anchor text:=$old$OR coalesce((doc->>'spent')::bigint,0)<>0 OR old.customer IS NOT NULL$old$;
BEGIN
 SELECT pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure) INTO STRICT src;
 IF md5(replace(src,chr(13)||chr(10),chr(10))) <> '55bcbdca1efbc0b54f1febcd7d6441e1'
  OR strpos(src,anchor)=0 OR (length(src)-length(replace(src,anchor,'')))<>length(anchor) THEN
  RAISE EXCEPTION 'Baseline koreksi STORE tidak cocok';
 END IF;
 revised:=replace(src,anchor,$new$OR coalesce((doc->>'spent')::bigint,0)<>0
          OR EXISTS (SELECT FROM public.pos_store_ledger l WHERE l.sale_id=old.request_id)
          OR (old.customer IS NOT NULL AND (cfg.loyalty
               OR NOT (doc ?& ARRAY['earned','spent','balance']) OR doc->'earned' NOT IN ('null'::jsonb,'0'::jsonb)
               OR doc->'balance' IS DISTINCT FROM 'null'::jsonb OR doc->'spent' IS DISTINCT FROM '0'::jsonb
               OR NOT EXISTS (SELECT FROM public.pos_store_customers c WHERE c.id=old.customer AND c.warehouse_id=wh)))$new$);
 EXECUTE revised;
END;
$corr$;
COMMIT;
