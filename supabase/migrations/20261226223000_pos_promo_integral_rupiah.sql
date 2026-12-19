BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';

-- PostgREST can serialize integral numeric promo values with a decimal scale.
-- Validate them before converting; never round a non-integral amount.
CREATE FUNCTION public.wms_pos_promo_integral_rupiah_v1(amount jsonb)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $amount$
DECLARE n numeric;
BEGIN
 IF jsonb_typeof(amount) IS DISTINCT FROM 'number' THEN
   RAISE EXCEPTION 'Nilai rupiah promo tidak valid';
 END IF;
 n:=(amount #>> '{}')::numeric;
 IF n<0 OR n>9007199254740991 OR n<>trunc(n) THEN
   RAISE EXCEPTION 'Nilai rupiah promo harus bulat dan dalam batas';
 END IF;
 RETURN n::bigint;
END
$amount$;
REVOKE ALL ON FUNCTION public.wms_pos_promo_integral_rupiah_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE
 f regprocedure:='public.wms_pos_store_v1(text,jsonb)'::regprocedure;
 body text:=replace(pg_get_functiondef(f),chr(13),'');
 anchor text:=$a$ ELSIF p ?| ARRAY['choice','promo'] THEN RAISE EXCEPTION 'Promo terkunci'; END IF;
 FOR line IN SELECT value FROM jsonb_array_elements(p->'lines') ORDER BY (value->>'variant')::uuid,(value->>'location')::uuid LOOP$a$;
 fixed text:=$b$ ELSIF p ?| ARRAY['choice','promo'] THEN RAISE EXCEPTION 'Promo terkunci'; END IF;
 IF deal->>'id' IS NOT NULL THEN
   deal:=deal||jsonb_build_object(
     'gross',public.wms_pos_promo_integral_rupiah_v1(deal->'gross'),
     'saving',public.wms_pos_promo_integral_rupiah_v1(deal->'saving'),
     'allocation',(SELECT coalesce(jsonb_agg(z||jsonb_build_object(
       'net',public.wms_pos_promo_integral_rupiah_v1(z->'net'),
       'discount',public.wms_pos_promo_integral_rupiah_v1(z->'discount')) ORDER BY ord),'[]'::jsonb)
       FROM jsonb_array_elements(deal->'allocation') WITH ORDINALITY AS a(z,ord)));
 END IF;
 FOR line IN SELECT value FROM jsonb_array_elements(p->'lines') ORDER BY (value->>'variant')::uuid,(value->>'location')::uuid LOOP$b$;
BEGIN
 IF encode(sha256(convert_to(body,'UTF8')),'hex') IS DISTINCT FROM 'ae3c1b755abc2f15a665bff915cc297f3c7ff198feb297a1973ac2cb0aa7a5ad'
 OR length(body)-length(replace(body,anchor,''))<>length(anchor)
 OR strpos(body,'pos_checkout_cancel_requests')=0 OR strpos(body,'wms_store_access_allowed')=0
 OR NOT (SELECT prosecdef FROM pg_proc WHERE oid=f)
 OR has_function_privilege('anon',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE')
 THEN RAISE EXCEPTION 'Baseline POS tidak cocok untuk patch rupiah'; END IF;
 EXECUTE replace(body,anchor,fixed);
END
$patch$;
COMMIT;
