BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
-- Normalize representation only after existing integral-rupiah validation.
-- Current operational snapshots are numerically identical; no audit, checkout or stock writes.
DO $patch$
DECLARE f regprocedure; d text; anchor text; clause text; w text;
BEGIN
 clause:=$c$
 SELECT jsonb_agg(jsonb_set(jsonb_set(x,'{master}',to_jsonb((x->>'master')::numeric::bigint),false),'{price}',to_jsonb((x->>'price')::numeric::bigint),false) ORDER BY i)
 INTO arr FROM jsonb_array_elements(arr) WITH ORDINALITY j(x,i);
$c$;
 FOREACH f IN ARRAY ARRAY['public.wms_clearance_supplement_v1(text,jsonb)'::regprocedure,'public.wms_event_p0(text,jsonb)'::regprocedure] LOOP
  d:=pg_get_functiondef(f);
  IF f='public.wms_clearance_supplement_v1(text,jsonb)'::regprocedure THEN
   anchor:=$a$IF n<>jsonb_array_length(arr) THEN RAISE EXCEPTION 'Cek harga master, SKU, dan duplikat SKU × QC'; END IF;$a$;
  ELSE
   anchor:=$a$IF n<>jsonb_array_length(arr) THEN RAISE EXCEPTION 'catalog or stock';END IF;$a$;
  END IF;
  IF length(d)-length(replace(d,anchor,''))<>length(anchor) OR strpos(d,'x.master=trunc(x.master)')=0 OR strpos(d,'x.price=trunc(x.price)')=0 THEN RAISE EXCEPTION 'Unexpected integral validation baseline %',f;END IF;
  d:=replace(d,anchor,anchor||clause);
  IF f='public.wms_event_p0(text,jsonb)'::regprocedure THEN
   w:=$a$UPDATE public.pos_event_p0 SET state='approved',reviewer=uid,owner_self_approved=(batch.author=uid) WHERE id=batch.id;$a$;
   IF length(d)-length(replace(d,w,''))<>length(w) THEN RAISE EXCEPTION 'Unexpected Owner approval baseline';END IF;
   d:=replace(d,w,replace(w,'SET state=','SET lines=arr,state='));
  END IF;
  EXECUTE d;
 END LOOP;
END $patch$;
DO $repair$
DECLARE r record; old_lines jsonb; new_lines jsonb;
BEGIN
 FOR r IN SELECT e.id,e.wh FROM public.pos_event_p0 e JOIN public.ce_r3_mode m ON m.event=e.id
 WHERE e.state='approved' AND m.phase IN ('active','prepared') ORDER BY e.wh,e.id LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||r.wh,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||r.id,0));
  SELECT lines INTO STRICT old_lines FROM public.pos_event_p0 WHERE id=r.id FOR UPDATE;
  IF EXISTS(SELECT FROM jsonb_array_elements(old_lines) j(x) WHERE jsonb_typeof(x->'master') IS DISTINCT FROM 'number' OR jsonb_typeof(x->'price') IS DISTINCT FROM 'number'
    OR (x->>'master')::numeric<>trunc((x->>'master')::numeric) OR (x->>'price')::numeric<>trunc((x->>'price')::numeric)
    OR (x->>'master')::numeric NOT BETWEEN 1 AND 1000000000 OR (x->>'price')::numeric NOT BETWEEN 1 AND (x->>'master')::numeric-1) THEN RAISE EXCEPTION 'Event has non-integral/invalid approved prices; no rounding allowed';END IF;
  SELECT jsonb_agg(jsonb_set(jsonb_set(x,'{master}',to_jsonb((x->>'master')::numeric::bigint),false),'{price}',to_jsonb((x->>'price')::numeric::bigint),false) ORDER BY i)
   INTO new_lines FROM jsonb_array_elements(old_lines) WITH ORDINALITY j(x,i);
  IF new_lines IS DISTINCT FROM old_lines THEN RAISE EXCEPTION 'Nominal price or another field would change';END IF;
  IF new_lines::text IS DISTINCT FROM old_lines::text THEN
   UPDATE public.pos_event_p0 SET lines=new_lines WHERE id=r.id;
  END IF;
  IF EXISTS(SELECT FROM public.pos_event_p0 e CROSS JOIN LATERAL jsonb_to_recordset(e.lines) AS x(master bigint,price bigint) WHERE e.id=r.id AND (x.master IS NULL OR x.price IS NULL)) THEN RAISE EXCEPTION 'Noncanonical price';END IF;
 END LOOP;
END $repair$;
COMMIT;
