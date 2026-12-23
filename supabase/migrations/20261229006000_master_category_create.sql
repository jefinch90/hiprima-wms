BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='30s';
-- Explicitly scoped to category creation; never edit or merge existing categories.
CREATE FUNCTION public.wms_mp_create_category_v1(p_name text)
RETURNS TABLE(id uuid,name text,created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE v_name text:=btrim(regexp_replace(coalesce(p_name,''),'[[:space:]]+',' ','g'));
 v_key text; v_count integer; v_row public.categories%ROWTYPE;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin']::public.app_user_role[]);
 IF auth.uid() IS NULL OR public.current_user_role() IS NULL OR public.current_user_role() NOT IN ('owner','admin') THEN
  RAISE EXCEPTION 'Hanya Owner/Admin yang boleh menambah kategori' USING ERRCODE='42501';
 END IF;
 IF length(v_name) NOT BETWEEN 1 AND 80 OR v_name ~ '[[:cntrl:]]' THEN
  RAISE EXCEPTION 'Nama kategori harus 1–80 karakter' USING ERRCODE='22023';
 END IF;
 v_key:=lower(v_name);
 -- This serializes against any concurrent category insertion, including existing permitted writers.
 LOCK TABLE public.categories IN SHARE ROW EXCLUSIVE MODE;
 SELECT count(*) INTO v_count FROM public.categories c
 WHERE lower(btrim(regexp_replace(c.name,'[[:space:]]+',' ','g')))=v_key;
 IF v_count>1 THEN RAISE EXCEPTION 'Ada beberapa kategori dengan nama ini. Pilih kategori yang sudah ada.' USING ERRCODE='23505'; END IF;
 IF v_count=1 THEN
  SELECT c.* INTO STRICT v_row FROM public.categories c WHERE lower(btrim(regexp_replace(c.name,'[[:space:]]+',' ','g')))=v_key;
  RETURN QUERY SELECT v_row.id,v_row.name,false; RETURN;
 END IF;
 INSERT INTO public.categories(name) VALUES(v_name) RETURNING * INTO v_row;
 INSERT INTO public.wms_mp674_audit(actor,action,entity_id,before_data,after_data)
 VALUES(auth.uid(),'CREATE_CATEGORY',v_row.id,NULL,to_jsonb(v_row));
 RETURN QUERY SELECT v_row.id,v_row.name,true;
END;
$function$;
REVOKE ALL ON FUNCTION public.wms_mp_create_category_v1(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_mp_create_category_v1(text) TO authenticated;
-- Seed the user-approved Box category only; preserve any existing equivalent ID/name.
LOCK TABLE public.categories IN SHARE ROW EXCLUSIVE MODE;
DO $seed$
BEGIN
 IF (SELECT count(*) FROM public.categories c WHERE lower(btrim(regexp_replace(c.name,'[[:space:]]+',' ','g')))='box')>1 THEN
  RAISE EXCEPTION 'Kategori Box ambigu; jangan gabungkan otomatis';
 END IF;
 INSERT INTO public.categories(name) SELECT 'Box'
 WHERE NOT EXISTS(SELECT 1 FROM public.categories c WHERE lower(btrim(regexp_replace(c.name,'[[:space:]]+',' ','g')))='box');
END;
$seed$;
COMMIT;
