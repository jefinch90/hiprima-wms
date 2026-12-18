-- Open-ended promo and explicitly confirmed Owner-only publishing for eligible ordinary promos.
BEGIN;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='20s';
DO $reviewer$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.pos_pilot_promos'::regclass
   AND conname='pos_pilot_promos_check' AND contype='c' AND convalidated
   AND pg_get_constraintdef(oid)='CHECK ((reviewer <> author))')
 THEN RAISE EXCEPTION 'Constraint reviewer tidak cocok'; END IF;
END;
$reviewer$;
ALTER TABLE public.pos_pilot_promos
 DROP CONSTRAINT pos_pilot_promos_check,
 ADD CONSTRAINT pos_pilot_promos_reviewer_guard CHECK (
  reviewer<>author OR (author_role='owner' AND state IN ('approved','inactive')
   AND formula IN ('discount','special','bundle','clearance')
   AND NOT (kind='cart' AND unit='%' AND amount=100))
 );
DO $migration$
DECLARE src text; next text;
BEGIN
 SELECT pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure) INTO STRICT src;
 IF md5(replace(src,chr(13)||chr(10),chr(10)))<>'c52df0c217446b92e0957b288d43d0fb'
  OR md5(replace(pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure),chr(13)||chr(10),chr(10)))<>'a74f6aa6a24f861339313aeaff34c120'
 THEN RAISE EXCEPTION 'Baseline promo atau checkout tidak cocok'; END IF;
 next:=replace(src,$find$AND boundary>t))))$find$,$put$AND boundary>t AND isfinite(boundary)))))$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik perubahan promo tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$'ends',to_char(d.ends,'YYYY-MM-DD"T"HH24:MI')$find$,$put$'ends',CASE WHEN d.ends='infinity'::timestamptz THEN 'infinity' ELSE to_char(d.ends,'YYYY-MM-DD"T"HH24:MI') END$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik perubahan promo tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$f WHERE coalesce(proposal->>f,'') !~$find$,$put$f WHERE NOT (f='ends' AND coalesce(proposal->>f,'')='infinity') AND coalesce(proposal->>f,'') !~$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik perubahan promo tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$op IN ('list','search','assign','create','edit','submit','approve','reject','deactivate')$find$,$put$op IN ('list','search','assign','create','edit','submit','approve','reject','deactivate','publish')$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik perubahan publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$jsonb_build_object('store',whid,'boss',boss,'manager',$find$,$put$jsonb_build_object('store',whid,'owner',who='owner','boss',boss,'manager',$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik perubahan publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$op NOT IN ('create','edit','submit','approve','reject','deactivate')$find$,$put$op NOT IN ('create','edit','submit','approve','reject','deactivate','publish')$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik perubahan publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$(p-ARRAY['store','id','rev','terms'])<>'{}' OR (op='create'$find$,$put$(p-ARRAY['store','id','rev','terms','confirmed'])<>'{}'
    OR (op='publish' AND p->'confirmed' IS DISTINCT FROM 'true'::jsonb) OR (op<>'publish' AND p ? 'confirmed')
    OR (op='create'$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik perubahan publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$OR (op='deactivate' AND d.state='approved'$find$,$put$OR (op='publish' AND who='owner' AND d.author=uid AND d.author_role='owner' AND d.state='draft')
    OR (op='deactivate' AND d.state='approved'$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik perubahan publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ ELSIF op='deactivate' THEN r.state:='inactive';
 ELSE$find$,$put$ ELSIF op='deactivate' THEN r.state:='inactive';
 ELSIF op='publish' THEN
   IF r.formula NOT IN ('discount','special','bundle','clearance')
     OR (r.kind='cart' AND r.unit='%' AND r.amount=100)
     OR EXISTS(SELECT FROM unnest(r.targets) id0 WHERE NOT EXISTS(SELECT FROM public.pos_promo_catalog v
       WHERE v.wh=whid AND id0=CASE WHEN r.kind='sku' THEN v.id ELSE v.category_id END))
   THEN RAISE SQLSTATE 'P7503'; END IF;
   facts:=public.pos_promo_margin(r);
   IF facts->>'margin' IS NULL OR (facts->>'margin')::numeric<0 OR facts->>'signature' IS NULL
   THEN RAISE SQLSTATE 'P7503'; END IF;
   r.signature:=facts->>'signature'; r.reviewer:=uid; r.state:='approved';
 ELSE$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik perubahan publish tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$WHEN SQLSTATE 'P7502' THEN RAISE EXCEPTION 'Promo berubah. Cek ulang harga dan promo.';$find$,$put$WHEN SQLSTATE 'P7502' THEN RAISE EXCEPTION 'Promo berubah. Cek ulang harga dan promo.';
 WHEN SQLSTATE 'P7503' THEN RAISE;$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik perubahan publish tidak ditemukan'; END IF;
 src:=next;
 EXECUTE src;
END;
$migration$;
COMMIT;
