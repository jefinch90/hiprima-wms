BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='25s';
DO $patch$
DECLARE src text; v text;
BEGIN
 src:=pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure);
 IF encode(sha256(convert_to(replace(src,chr(13),''),'UTF8')),'hex') IS DISTINCT FROM 'bd7db6c365f899ac90d192ae2c6d114b9df8151815b9620c0f39fe5a8ce739ad' THEN RAISE EXCEPTION 'Baseline koreksi berubah'; END IF;
 v:=replace(src,$a$           IF diff<>0 AND pay<>'Tunai' THEN
             proof:=p->>'evidence';
             IF NOT cfg.staff_payments OR proof IS NULL OR proof COLLATE "C" !~ '^[A-Z0-9]{8,32}$' OR proof !~ '[A-Z]' OR proof !~ '[0-9]' OR proof ~ '[0-9]{7}' THEN RAISE EXCEPTION 'Bukti wajib'; END IF;$a$,$b$           proof:=NULL;
           IF diff<>0 AND pay<>'Tunai' THEN
             IF NOT cfg.staff_payments THEN RAISE EXCEPTION 'Konfirmasi pembayaran staf belum aktif'; END IF;
             IF p->'evidence' IS NOT NULL AND p->'evidence'<>'null'::jsonb AND jsonb_typeof(p->'evidence')<>'string' THEN RAISE EXCEPTION 'Nomor bukti opsional tidak valid'; END IF;
             proof:=nullif(upper(btrim(p->>'evidence')),'');
             IF proof IS NOT NULL AND (proof COLLATE "C" !~ '^[A-Z0-9 -]{1,32}$' OR regexp_replace(proof,'[ -]','','g') ~ '[0-9]{7}') THEN RAISE EXCEPTION 'Nomor bukti opsional tidak valid'; END IF;
             IF proof IS NOT NULL THEN$b$);
 IF v=src THEN RAISE EXCEPTION 'Gate bukti tidak cocok'; END IF; src:=v;
 v:=replace(src,$a$             END IF;
           END IF;
           result:=jsonb_build_object('sale',target,'case',job.id,'kind',memo,'delta',diff,'method',pay,'lines',rec,'replacement',newitem,$a$,$b$             END IF;
             END IF;
           END IF;
           result:=jsonb_build_object('sale',target,'case',job.id,'kind',memo,'delta',diff,'method',pay,'lines',rec,'replacement',newitem,'manual_confirmation',CASE WHEN diff=0 THEN 'no_balance' ELSE 'staff_confirmed' END,'external_reference_provided',proof IS NOT NULL,$b$);
 IF v=src THEN RAISE EXCEPTION 'Gate audit bukti tidak cocok'; END IF;
 EXECUTE v;
END;
$patch$;
COMMIT;
