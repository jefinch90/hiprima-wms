BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='25s';
-- STORE regular corrections only. Privilege is derived from the locked active profile,
-- never from the browser. The case records the role at the decision alongside actor/time.
DO $guard$
BEGIN
 IF encode(sha256(convert_to(replace(pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure),chr(13),''),'UTF8')),'hex')
    IS DISTINCT FROM 'cc054132aa136d59f0229671e5ffabadf93c6edb41ec0d852072a623585d3a85'
 OR encode(sha256(convert_to(pg_get_viewdef('public.wms_online_sources'::regclass,false),'UTF8')),'hex')
    NOT IN ('c719a0d78d14eadc6bf1d65d4f7bc0749907cdacf60977b75b721740bf3ec1f5',
    '1f00ac67bcdd9490291a162c2a0022ffe51f1ec33caf0801cf193cfc555d0e87') -- production enum cast; isolated fixture text
 OR NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.pos_till_cases'::regclass
    AND conname='pos_till_cases_check' AND convalidated AND pg_get_constraintdef(oid)='CHECK ((supervisor <> requester))')
 OR EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.pos_till_cases'::regclass AND attname='self_approval_role' AND NOT attisdropped)
 OR EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) u WHERE
    has_table_privilege(u,'public.pos_till_cases','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER'))
 THEN RAISE EXCEPTION 'Baseline approval STORE berubah'; END IF;
END;
$guard$;

ALTER TABLE public.pos_till_cases ADD COLUMN self_approval_role text;
ALTER TABLE public.pos_till_cases DROP CONSTRAINT pos_till_cases_check;
ALTER TABLE public.pos_till_cases ADD CONSTRAINT pos_till_cases_check CHECK (
 (self_approval_role IS NULL AND (supervisor IS NULL OR supervisor<>requester))
 OR (self_approval_role IS NOT NULL AND self_approval_role IN ('owner','admin')
     AND supervisor IS NOT NULL AND supervisor=requester AND decided IS NOT NULL
     AND status IN ('Disetujui','Ditolak','Selesai'))
);
COMMENT ON COLUMN public.pos_till_cases.self_approval_role IS 'Owner/Admin role at own correction decision, recorded by STORE RPC; NULL for independent approval.';

DO $patch$
DECLARE src text; v text; old_view text; new_view text;
BEGIN
 src:=pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure);
 v:=replace(src,$a$'manager',manager,'supervisor',supervisor_ok,'shift',sid,$a$,$b$'manager',manager,'supervisor',supervisor_ok,'self_approval',manager AND supervisor_ok,'shift',sid,$b$);
 IF v=src THEN RAISE EXCEPTION 'Anchor access'; END IF;src:=v;
 v:=replace(src,$a$IF NOT supervisor_ok OR job.requester=actor_id OR job.status<>'Menunggu' THEN RAISE EXCEPTION 'Supervisor berbeda wajib'; END IF;
         UPDATE public.pos_till_cases SET supervisor=actor_id,decided=clock_timestamp(),status=CASE WHEN op='approve' THEN 'Disetujui' ELSE 'Ditolak' END WHERE id=job.id;
         result:=jsonb_build_object('case',job.id);$a$,$b$IF NOT supervisor_ok OR (job.requester=actor_id AND NOT manager) OR job.status<>'Menunggu' THEN RAISE EXCEPTION 'Supervisor berbeda wajib'; END IF;
         UPDATE public.pos_till_cases SET supervisor=actor_id,decided=clock_timestamp(),status=CASE WHEN op='approve' THEN 'Disetujui' ELSE 'Ditolak' END,
          self_approval_role=CASE WHEN job.requester=actor_id AND manager THEN who END WHERE id=job.id;
         result:=jsonb_build_object('case',job.id,'self_approved',op='approve' AND job.requester=actor_id AND manager,
          'self_approval_role',CASE WHEN job.requester=actor_id AND manager THEN who END);$b$);
 IF v=src THEN RAISE EXCEPTION 'Anchor decide'; END IF;src:=v;
 v:=replace(src,$a$IF job.requester<>actor_id OR job.supervisor IS NULL OR job.supervisor=actor_id OR job.status<>'Disetujui'$a$,$b$IF job.requester<>actor_id OR job.supervisor IS NULL
             OR (job.supervisor=actor_id AND (manager AND job.self_approval_role IN ('owner','admin')) IS NOT TRUE)
             OR job.status<>'Disetujui'$b$);
 IF v=src THEN RAISE EXCEPTION 'Anchor execute'; END IF;src:=v;
 v:=replace(src,$a$         IF op='request' THEN
           INSERT INTO public.pos_till_cases(id,sale_id,requester,kind,reason,parts,replacement,delta)
            VALUES(req,target,actor_id,memo,p->>'reason',rec,newitem,diff);
           result:=jsonb_build_object('case',req,'delta',diff);$a$,$b$         IF op='request' THEN
           IF p ? 'self_approve' AND (jsonb_typeof(p->'self_approve') IS DISTINCT FROM 'boolean'
              OR (p->'self_approve'='true'::jsonb AND (manager AND supervisor_ok) IS NOT TRUE))
           THEN RAISE EXCEPTION 'Persetujuan sendiri hanya Owner/Admin'; END IF;
           IF manager AND supervisor_ok AND p->'self_approve'='true'::jsonb THEN
             INSERT INTO public.pos_till_cases(id,sale_id,requester,kind,reason,parts,replacement,delta,supervisor,decided,status,self_approval_role)
              VALUES(req,target,actor_id,memo,p->>'reason',rec,newitem,diff,actor_id,clock_timestamp(),'Disetujui',who);
             result:=jsonb_build_object('case',req,'delta',diff,'self_approved',true,'self_approval_role',who);
           ELSE
             INSERT INTO public.pos_till_cases(id,sale_id,requester,kind,reason,parts,replacement,delta)
              VALUES(req,target,actor_id,memo,p->>'reason',rec,newitem,diff);
             result:=jsonb_build_object('case',req,'delta',diff);
           END IF;$b$);
 IF v=src THEN RAISE EXCEPTION 'Anchor request'; END IF;
 EXECUTE v;
 -- Online return guard must still recognize a proven STORE reversal: independent approval
 -- OR a documented privileged self-decision. All other provenance checks remain exact.
 old_view:=pg_get_viewdef('public.wms_online_sources'::regclass,false);
 new_view:=replace(old_view,'c.supervisor <> c.requester','(c.supervisor <> c.requester OR (c.supervisor = c.requester AND c.self_approval_role IN (''owner'', ''admin'')))');
 IF new_view=old_view THEN RAISE EXCEPTION 'Anchor provenance'; END IF;
 EXECUTE 'CREATE OR REPLACE VIEW public.wms_online_sources AS '||new_view;
END;
$patch$;
COMMIT;
