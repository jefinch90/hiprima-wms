-- Explicit atomic Save & Publish. No draft is changed; GIFT checkout accepts audited Owner/Admin publication. Runtime flags unchanged.
BEGIN;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='20s';
DO $reviewer$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.pos_pilot_promos'::regclass
   AND conname='pos_pilot_promos_reviewer_guard' AND contype='c' AND convalidated
   AND pg_get_constraintdef(oid)=$old$CHECK (((reviewer <> author) OR ((author_role = 'owner'::text) AND (state = ANY (ARRAY['approved'::text, 'inactive'::text])) AND (formula = ANY (ARRAY['discount'::text, 'special'::text, 'bundle'::text, 'clearance'::text])) AND (NOT ((kind = 'cart'::text) AND (unit = '%'::text) AND (amount = (100)::numeric))))))$old$)
 THEN RAISE EXCEPTION 'Constraint reviewer tidak cocok'; END IF;
END;
$reviewer$;
ALTER TABLE public.pos_pilot_promos
 DROP CONSTRAINT pos_pilot_promos_reviewer_guard,
 ADD CONSTRAINT pos_pilot_promos_reviewer_guard CHECK (
  reviewer<>author OR (author_role IN ('owner','admin') AND state IN ('approved','inactive'))
 );
DO $migration$
DECLARE src text; next text;
BEGIN
 SELECT pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure) INTO STRICT src;
 IF md5(replace(src,chr(13)||chr(10),chr(10)))<>'9337c0f4580833aac9e0f61e9b456fdf'
  OR md5(replace(pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure),chr(13)||chr(10),chr(10)))<>'a74f6aa6a24f861339313aeaff34c120'
 THEN RAISE EXCEPTION 'Baseline promo atau checkout tidak cocok'; END IF;
 next:=replace(src,$find$uid uuid:=auth.uid(); who text;$find$,$put$uid uuid:=auth.uid(); direct boolean:=false; who text;$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik Save & Publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ IF op IS NULL OR op NOT IN ('create','edit','submit','approve','reject','deactivate','publish')$find$,$put$ direct:=op='publish' OR coalesce(p->'publish'='true'::jsonb,false);
 IF op IS NULL OR op NOT IN ('create','edit','submit','approve','reject','deactivate','publish')$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik Save & Publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$(p-ARRAY['store','id','rev','terms','confirmed'])<>'{}'
    OR (op='publish' AND p->'confirmed' IS DISTINCT FROM 'true'::jsonb) OR (op<>'publish' AND p ? 'confirmed')$find$,$put$(p-ARRAY['store','id','rev','terms','confirmed','publish'])<>'{}'
    OR (p ? 'publish' AND (op NOT IN ('create','edit') OR p->'publish' IS DISTINCT FROM 'true'::jsonb))
    OR (direct AND p->'confirmed' IS DISTINCT FROM 'true'::jsonb) OR (NOT direct AND p ? 'confirmed')$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik Save & Publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$AND (op<>'edit' OR NOT live_mode OR d.state<>'approved'))
    OR (op='publish' AND who='owner' AND d.author=uid AND d.author_role='owner' AND d.state='draft')$find$,$put$AND (op<>'edit' OR NOT live_mode OR d.state<>'approved') AND (NOT direct OR d.state='draft'))
    OR (op='publish' AND boss AND d.author=uid AND d.author_role IN ('owner','admin') AND d.state='draft')$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik Save & Publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ ELSIF op='publish' THEN
   IF r.formula NOT IN ('discount','special','bundle','clearance')
     OR (r.kind='cart' AND r.unit='%' AND r.amount=100)
     OR EXISTS(SELECT FROM unnest(r.targets) id0 WHERE NOT EXISTS(SELECT FROM public.pos_promo_catalog v
       WHERE v.wh=whid AND id0=CASE WHEN r.kind='sku' THEN v.id ELSE v.category_id END))
   THEN RAISE SQLSTATE 'P7503'; END IF;
   facts:=public.pos_promo_margin(r);
   IF facts->>'margin' IS NULL OR (facts->>'margin')::numeric<0 OR facts->>'signature' IS NULL
   THEN RAISE SQLSTATE 'P7503'; END IF;
   r.signature:=facts->>'signature'; r.reviewer:=uid; r.state:='approved';
 ELSE$find$,$put$ ELSIF op='publish' THEN NULL;
 ELSE$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik Save & Publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ IF op IN ('create','edit','submit','approve') AND r.gift_kind<>'same' AND ($find$,$put$ IF direct THEN
   IF NOT boss OR r.author IS DISTINCT FROM uid OR r.author_role NOT IN ('owner','admin') OR r.state<>'draft'
     OR EXISTS(SELECT FROM unnest(r.targets) id0 WHERE NOT EXISTS(SELECT FROM public.pos_promo_catalog v
       WHERE v.wh=whid AND id0=CASE WHEN r.kind='sku' THEN v.id ELSE v.category_id END))
   THEN RAISE SQLSTATE 'P7503'; END IF;
   facts:=public.pos_promo_margin(r);
   IF facts->>'margin' IS NULL OR facts->>'signature' IS NULL
   THEN RAISE SQLSTATE 'P7503'; END IF;
   r.signature:=facts->>'signature'; r.reviewer:=uid; r.state:='approved';
 END IF;
 IF op IN ('create','edit','submit','approve','publish') AND r.gift_kind<>'same' AND ($put$);
 IF src=next THEN RAISE EXCEPTION 'Titik Save & Publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$INSERT INTO public.pos_pilot_audit VALUES(r.id,r.rev,uid,who,op,clock_timestamp(),to_jsonb(r));
 RETURN jsonb_build_object('id',r.id,'rev',r.rev);$find$,$put$INSERT INTO public.pos_pilot_audit VALUES(r.id,r.rev,uid,who,CASE WHEN direct THEN 'publish' ELSE op END,clock_timestamp(),to_jsonb(r));
 RETURN jsonb_build_object('id',r.id,'rev',r.rev)||CASE WHEN direct THEN
  jsonb_build_object('phase',CASE WHEN r.starts>clock_timestamp() THEN 'scheduled' WHEN live_mode AND promos_mode THEN 'active' ELSE 'approved' END)
  ELSE '{}'::jsonb END;$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik Save & Publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,
 $find$a.actor=r.reviewer AND a.action='approve' AND a.actor_role IN ('owner','admin')$find$,
 $put$a.actor=r.reviewer AND a.action IN ('approve','publish') AND a.actor_role IN ('owner','admin')$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik audit promo tidak ditemukan'; END IF;
 EXECUTE next;
 SELECT pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure) INTO STRICT src;
 next:=replace(src,
 $checkout_find$a.promo=g.id AND a.rev=g.rev AND a.actor=g.reviewer AND a.action='approve'$checkout_find$,
 $checkout_put$a.promo=g.id AND a.rev=g.rev AND a.actor=g.reviewer AND a.action IN ('approve','publish')$checkout_put$);
 IF src=next THEN RAISE EXCEPTION 'Titik audit checkout GIFT tidak ditemukan'; END IF;
 EXECUTE next;
END;
$migration$;
COMMIT;
