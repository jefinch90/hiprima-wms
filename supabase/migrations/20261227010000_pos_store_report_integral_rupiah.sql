BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';

-- Report only: normalize exact integral DECIMAL/NUMERIC values without rounding.
-- Keep the original ACL, volatility, security definer, filters and reconciliation.
DO $patch$
DECLARE
 f regprocedure:='public.wms_pos_store_report_v1(jsonb)'::regprocedure;
 body text:=pg_get_functiondef(f);
 old_source text;
 revised text;
BEGIN
 SELECT prosrc INTO STRICT old_source FROM pg_proc WHERE oid=f;
 IF md5(old_source) IS DISTINCT FROM '509dd1b408271850d0ff6fcd007a4f49'
 OR NOT EXISTS(SELECT FROM pg_proc WHERE oid=f AND prosecdef AND provolatile='s')
 THEN RAISE EXCEPTION 'Baseline laporan STORE tidak cocok'; END IF;
 revised:=replace(body,$a$(part->>'qty')::bigint$a$,$b$public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'qty')::numeric))$b$);
 IF revised=body THEN RAISE EXCEPTION 'Anchor laporan qty tidak cocok'; END IF;
 body:=revised;
 revised:=replace(body,$a$(part->>'price')::bigint$a$,$b$public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'price')::numeric))$b$);
 IF revised=body THEN RAISE EXCEPTION 'Anchor laporan price tidak cocok'; END IF;
 body:=revised;
 revised:=replace(body,$a$(part->>'net')::bigint$a$,$b$CASE WHEN part->>'net' IS NOT NULL THEN public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'net')::numeric)) END$b$);
 IF revised=body THEN RAISE EXCEPTION 'Anchor laporan net tidak cocok'; END IF;
 body:=revised;
 revised:=replace(body,$a$(part->>'discount')::bigint$a$,$b$CASE WHEN part->>'discount' IS NOT NULL THEN public.wms_pos_promo_integral_rupiah_v1(to_jsonb((part->>'discount')::numeric)) END$b$);
 IF revised=body THEN RAISE EXCEPTION 'Anchor laporan discount tidak cocok'; END IF;
 body:=revised;
 EXECUTE body;
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '74fe35b74f98d6f062f508317c952103'
 THEN RAISE EXCEPTION 'Definisi laporan hasil patch tidak cocok'; END IF;
END;
$patch$;

COMMIT;
