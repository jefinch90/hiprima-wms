BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
DO $patch$
DECLARE
 f regprocedure:='public.wms_pos_store_v1(text,jsonb)'::regprocedure;
 g regprocedure:='public.wms_pos_store_supervisor_v1(text,jsonb)'::regprocedure;
 s text:=replace(pg_get_functiondef(f),chr(13),'');
 t text:=replace(pg_get_functiondef(g),chr(13),'');
 a text:=$a$to_jsonb(c)-'requester'-'supervisor'||jsonb_build_object('mine',c.requester=actor_id,'method',s.receipt->>'method')$a$;
 b text:=$b$to_jsonb(c)-'requester'-'supervisor'||jsonb_build_object('mine',c.requester=actor_id,'method',s.receipt->>'method',
     'receipt_no',s.receipt->>'receipt_no','sale_time',s.receipt->>'time','edc_bank',s.receipt->>'edc_bank',
     'requester_name',(SELECT nullif(btrim(u.full_name),'') FROM public.profiles u WHERE u.id=c.requester))$b$;
 c text:=$c$'sale_id',coalesce(s.receipt->>'receipt_no',s.request_id::text),'method',s.receipt->>'method',$c$;
 d text:=$d$'sale_id',coalesce(s.receipt->>'receipt_no',s.request_id::text),'method',s.receipt->>'method',
        'receipt_no',s.receipt->>'receipt_no','sale_time',s.receipt->>'time','edc_bank',s.receipt->>'edc_bank','requested',c.requested,
        'requester_name',(SELECT nullif(btrim(u.full_name),'') FROM public.profiles u WHERE u.id=c.requester),$d$;
BEGIN
 IF encode(sha256(convert_to(s,'UTF8')),'hex')<>'9fcbe49f53cf22e16e380630efef87c0bf87718a98617388680e27bbbb84bd9f'
 OR encode(sha256(convert_to(t,'UTF8')),'hex')<>'325305c2454eace20f5538fa6c873154d6b195715530dd6a1c1ff2e25c07883e'
 OR length(s)-length(replace(s,a,''))<>length(a) OR length(t)-length(replace(t,c,''))<>length(c)
 OR EXISTS(SELECT FROM pg_proc WHERE oid IN(f,g) AND NOT prosecdef)
 OR has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('anon',g,'EXECUTE')
 THEN RAISE EXCEPTION 'Baseline kartu persetujuan berubah'; END IF;
 EXECUTE replace(s,a,b);
 EXECUTE replace(t,c,d);
END $patch$;
COMMIT;
