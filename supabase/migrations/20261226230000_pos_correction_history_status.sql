BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
DO $patch$
DECLARE
 f regprocedure:='public.wms_pos_store_v1(text,jsonb)'::regprocedure;
 s text:=replace(pg_get_functiondef(f),chr(13),'');
 a text:=$a$(SELECT e.outcome,e.at_time FROM public.pos_till_log e WHERE e.wh_id=wh$a$;
 b text:=$b$(SELECT e.outcome||CASE WHEN e.action='checkout' THEN jsonb_build_object(
       'correction',(SELECT jsonb_build_object('id',c.id,'kind',c.kind,'status',c.status) FROM public.pos_till_cases c
         WHERE c.sale_id=e.id ORDER BY (c.status IN ('Menunggu','Disetujui')) DESC,c.requested DESC,c.id DESC LIMIT 1),
       'remaining',(SELECT coalesce(jsonb_object_agg(x->>'movement',greatest(0,(x->>'qty')::int-
          (SELECT coalesce(sum(t.units),0) FROM public.pos_till_returns t JOIN public.stock_movements m ON m.id=t.original_id
            WHERE m.movement_no::text=x->>'movement' AND m.reference_no='POS-'||e.id::text))), '{}'::jsonb)
          FROM jsonb_array_elements(e.outcome->'lines') x WHERE nullif(x->>'movement','') IS NOT NULL))
       ELSE '{}'::jsonb END AS outcome,e.at_time FROM public.pos_till_log e WHERE e.wh_id=wh$b$;
 c text:=$c$           memo:=p->>'kind';
           IF memo='Void' THEN$c$;
 d text:=$d$           IF EXISTS (SELECT FROM public.pos_till_cases ac WHERE ac.sale_id=target AND ac.status IN ('Menunggu','Disetujui'))
           THEN RAISE EXCEPTION 'Pengajuan koreksi masih aktif. Buka Riwayat atau Persetujuan.'; END IF;
           memo:=p->>'kind';
           IF memo='Void' THEN$d$;
BEGIN
 IF encode(sha256(convert_to(s,'UTF8')),'hex')<>'83ae2841a733f40156135924946ec9916cc3ff8f4fea4cb74a267945d90b2314'
 OR length(s)-length(replace(s,a,''))<>length(a) OR length(s)-length(replace(s,c,''))<>length(c)
 OR NOT EXISTS(SELECT FROM pg_index i WHERE i.indexrelid=to_regclass('public.pos_till_one_case') AND i.indisunique AND i.indisvalid AND i.indisready)
 THEN RAISE EXCEPTION 'Baseline status koreksi POS berbeda'; END IF;
 EXECUTE replace(replace(s,a,b),c,d);
END $patch$;
COMMIT;
