BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
-- The Event page needs authorization, not the full Reguler promotion calculation.
-- Clone ONLY the exact current list access prefix; leave the original promo RPC untouched.
DO $patch$
DECLARE old_promo text; old_event text; src text; needle text; k integer; board_prefix text;
BEGIN
 IF to_regprocedure('public.wms_event_price_access_v1(text,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Access function already exists';END IF;
 old_promo:=pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure);
 IF strpos(old_promo,'wms_can_operate(whid)')=0 OR strpos(old_promo,'wms_v675_financial_read()')=0 OR strpos(old_promo,'pos_promo_access')=0 OR strpos(old_promo,'pos_store_control')=0 OR strpos(old_promo,'FOR SHARE')=0 OR strpos(old_promo,'IF op=''list'' THEN')=0 THEN RAISE EXCEPTION 'Promo ACL baseline differs';END IF;
 needle:=' IF op=''assign'' AND boss THEN';
 k:=strpos(old_promo,needle);
 IF k=0 OR (length(old_promo)-length(replace(old_promo,needle,'')))<>length(needle) THEN RAISE EXCEPTION 'Promo scope prefix differs';END IF;
 src:=left(old_promo,k-1);
 needle:='FUNCTION public.wms_pos_promo_pilot(op text, p jsonb';
 IF (length(src)-length(replace(src,needle,'')))<>length(needle) THEN RAISE EXCEPTION 'Promo function signature differs';END IF;
 src:=replace(src,needle,'FUNCTION public.wms_event_price_access_v1(op text, p jsonb');
 IF strpos(src,'AS $function$')=0 OR strpos(src,E'\nBEGIN\n')=0 THEN RAISE EXCEPTION 'Promo function delimiter differs';END IF;
 src:=replace(src,E'\nBEGIN\n',$a$
BEGIN
 IF op IS DISTINCT FROM 'list' OR p IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Akses Event saja';END IF;
$a$);
 -- Preserve the exact board metadata projection of the installed regular list.
 board_prefix:=substring(old_promo from strpos(old_promo,' IF op=''list'' THEN'));
 k:=strpos(board_prefix,'''rows'',');
 IF k=0 OR strpos(board_prefix,'RETURN jsonb_build_object(')=0 THEN RAISE EXCEPTION 'Promo board projection differs';END IF;
 src:=src||left(board_prefix,k+length('''rows'',')-1)||$end$'[]'::jsonb);
 END IF;
 RAISE EXCEPTION 'Akses Event saja';
END
$function$;
$end$;
 EXECUTE src;
 old_event:=pg_get_functiondef('public.wms_event_p0(text,jsonb)'::regprocedure);
 needle:=$x$scope_data:=public.wms_pos_promo_pilot('list','{}'::jsonb);$x$;
 IF (length(old_event)-length(replace(old_event,needle,'')))<>length(needle) THEN RAISE EXCEPTION 'Event scope baseline differs';END IF;
 -- Mutation paths retain their existing full authorization/approval code.
 src:=replace(old_event,needle,$x$scope_data:=CASE WHEN op IN ('catalog','list','detail') THEN public.wms_event_price_access_v1('list','{}'::jsonb) ELSE public.wms_pos_promo_pilot('list','{}'::jsonb) END;$x$);
 EXECUTE src;
 IF old_promo IS DISTINCT FROM pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure) THEN RAISE EXCEPTION 'Promo original changed';END IF;
END $patch$;
REVOKE ALL ON FUNCTION public.wms_event_price_access_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_price_access_v1(text,jsonb) TO authenticated;
COMMIT;
