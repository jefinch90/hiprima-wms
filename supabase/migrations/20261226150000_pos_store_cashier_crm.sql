BEGIN;
DO $crm$
DECLARE src text; v text;
BEGIN
 SELECT pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure) INTO STRICT src;
 IF md5(replace(src,chr(13)||chr(10),chr(10))) <> '86d437eb85d77f25dad89add06b840c0' THEN
  RAISE EXCEPTION 'Baseline POS STORE tidak cocok';
 END IF;
 v:=replace(src,$a$'crm',cfg.crm AND supervisor_ok,$a$,$b$'crm',cfg.crm AND (supervisor_ok OR (cfg.sales AND NOT cfg.loyalty)),$b$);
 IF v=src THEN RAISE EXCEPTION 'CRM access'; END IF; src:=v;
 v:=replace(src,$a$ IF op IN ('find','create','join') AND NOT supervisor_ok THEN RAISE EXCEPTION 'CRM terkunci'; END IF;$a$,
 $b$ IF NOT supervisor_ok AND (op='join' OR (op IN ('find','create') AND NOT (cfg.sales AND cfg.crm AND NOT cfg.loyalty))) THEN
   RAISE EXCEPTION 'CRM terkunci';
 END IF;$b$);
 IF v=src THEN RAISE EXCEPTION 'CRM role'; END IF; src:=v;
 v:=replace(src,$a$   IF NOT cfg.crm THEN RAISE EXCEPTION 'CRM belum aktif'; END IF;
   tel:=$a$,$b$   IF NOT cfg.crm THEN RAISE EXCEPTION 'CRM belum aktif'; END IF;
   IF jsonb_typeof(p->'phone') IS DISTINCT FROM 'string' OR char_length(p->>'phone')>32
      OR (op='find' AND p-ARRAY['store','phone']<>'{}'::jsonb)
      OR (op='create' AND p-ARRAY['store','phone','name','birthday','profile_consent']<>'{}'::jsonb)
   THEN RAISE EXCEPTION 'Data pelanggan tidak valid'; END IF;
   tel:=$b$);
 IF v=src THEN RAISE EXCEPTION 'CRM exact phone'; END IF; src:=v;
 v:=replace(src,$a$     dob:=nullif(p->>'birthday','');
     IF dob IS NOT NULL THEN PERFORM ('2000-'||dob)::date; END IF;
     INSERT INTO public.pos_store_customers(warehouse_id,phone,display_name,birthday_mmdd,whatsapp,created_by)
     VALUES(wh,tel,btrim(p->>'name'),dob,coalesce(p->'consent'='true'::jsonb,false),actor_id)$a$,
 $b$     IF p->'profile_consent' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Persetujuan simpan profil wajib'; END IF;
     IF jsonb_typeof(p->'name') IS DISTINCT FROM 'string' OR char_length(btrim(p->>'name')) NOT BETWEEN 1 AND 80
        OR p->>'name' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Nama pelanggan tidak valid'; END IF;
     dob:=nullif(p->>'birthday','');
     IF dob IS NOT NULL THEN
       IF dob !~ '^[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'Tanggal lahir tidak valid'; END IF;
       BEGIN PERFORM ('2000-'||dob)::date;
       EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'Tanggal lahir tidak valid'; END;
     END IF;
     INSERT INTO public.pos_store_customers(warehouse_id,phone,display_name,birthday_mmdd,whatsapp,created_by)
     VALUES(wh,tel,btrim(p->>'name'),dob,false,actor_id)$b$);
 IF v=src THEN RAISE EXCEPTION 'CRM write'; END IF; src:=v;
 v:=replace(src,$a$ IF NOT supervisor_ok AND (cust IS NOT NULL OR coalesce((p->>'redeem')::bigint,0)<>0) THEN RAISE EXCEPTION 'CRM terkunci'; END IF;$a$,
 $b$ IF NOT supervisor_ok AND (coalesce((p->>'redeem')::bigint,0)<>0 OR
       (cust IS NOT NULL AND NOT (cfg.crm AND NOT cfg.loyalty))) THEN RAISE EXCEPTION 'CRM terkunci'; END IF;$b$);
 IF v=src THEN RAISE EXCEPTION 'CRM checkout'; END IF;
 src:=v;
 v:=replace(src,$a$IF cfg.loyalty OR member OR cust IS NOT NULL THEN RAISE EXCEPTION 'Kebijakan kombinasi belum tersedia'; END IF;$a$,
 $b$IF cfg.loyalty OR member THEN RAISE EXCEPTION 'Kebijakan kombinasi belum tersedia'; END IF;$b$);
 IF v=src THEN RAISE EXCEPTION 'CRM promo identity only'; END IF;
 EXECUTE v;
END
$crm$;
COMMIT;
