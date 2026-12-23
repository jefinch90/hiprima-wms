BEGIN;
SET LOCAL lock_timeout='3s';
-- Explicit, audited Owner-only exception. No approval, event activation or stock write on install.
DO $patch$
DECLARE c text; src text; updated text; target regprocedure; old_gate text; new_gate text; old_write text; new_write text;
BEGIN
 SELECT conname INTO STRICT c FROM pg_constraint WHERE conrelid='public.pos_event_p0'::regclass AND contype='c'
 AND pg_get_constraintdef(oid)='CHECK (((reviewer IS NULL) OR (reviewer <> author)))';
 ALTER TABLE public.pos_event_p0 ADD COLUMN owner_self_approved boolean NOT NULL DEFAULT false;
 EXECUTE format('ALTER TABLE public.pos_event_p0 DROP CONSTRAINT %I',c);
 ALTER TABLE public.pos_event_p0 ADD CONSTRAINT pos_event_p0_owner_review_check CHECK(
   (owner_self_approved AND reviewer IS NOT NULL AND reviewer=author AND state IN ('approved','inactive'))
   OR (NOT owner_self_approved AND (reviewer IS NULL OR reviewer<>author)));
 ALTER TABLE public.ce_supplement_v1 ADD COLUMN owner_self_approved boolean NOT NULL DEFAULT false;
 ALTER TABLE public.ce_supplement_v1 ADD CONSTRAINT ce_supplement_owner_review_check CHECK(
   (owner_self_approved AND reviewer IS NOT NULL AND reviewer=author AND state='approved')
   OR (NOT owner_self_approved AND (reviewer IS NULL OR reviewer<>author)));
 FOR target,old_gate,new_gate,old_write,new_write IN VALUES
 ('public.wms_event_p0(text,jsonb)'::regprocedure,
 $a$IF batch.state<>'submitted' OR batch.author=uid THEN RAISE EXCEPTION 'review';END IF;$a$,
 $b$IF batch.state<>'submitted' OR (batch.author=uid AND NOT (op='approve' AND EXISTS(SELECT FROM public.profiles x WHERE x.id=uid AND x.is_active AND x.role::text='owner'))) THEN RAISE EXCEPTION 'review';END IF;$b$,
 $a$UPDATE public.pos_event_p0 SET state='approved',reviewer=uid WHERE id=batch.id;$a$,
 $b$UPDATE public.pos_event_p0 SET state='approved',reviewer=uid,owner_self_approved=(batch.author=uid) WHERE id=batch.id;$b$),
 ('public.wms_clearance_supplement_v1(text,jsonb)'::regprocedure,
 $a$IF d.state<>'submitted' OR d.author=a THEN RAISE EXCEPTION 'Pengajuan harus ditinjau Owner/Admin lain'; END IF;$a$,
 $b$IF d.state<>'submitted' OR (d.author=a AND NOT (op='approve' AND EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text='owner'))) THEN RAISE EXCEPTION 'Pengajuan harus ditinjau Owner/Admin lain'; END IF;$b$,
 $a$UPDATE public.ce_supplement_v1 SET state='approved',reviewer=a,reviewed=clock_timestamp() WHERE id=d.id RETURNING * INTO d;$a$,
 $b$UPDATE public.ce_supplement_v1 SET state='approved',reviewer=a,reviewed=clock_timestamp(),owner_self_approved=(d.author=a) WHERE id=d.id RETURNING * INTO d;$b$)
 LOOP
  SELECT pg_get_functiondef(target) INTO STRICT src;
  IF length(src)-length(replace(src,old_gate,''))<>length(old_gate) OR length(src)-length(replace(src,old_write,''))<>length(old_write)
   THEN RAISE EXCEPTION 'Baseline persetujuan berbeda: %',target; END IF;
  updated:=replace(replace(src,old_gate,new_gate),old_write,new_write);
  EXECUTE updated;
 END LOOP;
END
$patch$;
COMMIT;
