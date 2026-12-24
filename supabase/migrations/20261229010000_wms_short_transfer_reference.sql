BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
-- Numbering only: UUID request keys, historical references and inventory logic are unchanged.
CREATE TABLE public.wms_transfer_ref_counter_v1 (
 prefix text NOT NULL CHECK(prefix IN ('EVT','TRF','RFL')),
 business_day date NOT NULL,
 last_no bigint NOT NULL CHECK(last_no>0),
 PRIMARY KEY(prefix,business_day)
);
ALTER TABLE public.wms_transfer_ref_counter_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_transfer_ref_counter_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_next_transfer_ref_v1(p_prefix text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $f$
DECLARE d date:=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date; n bigint;
BEGIN
 IF p_prefix IS NULL OR p_prefix NOT IN ('EVT','TRF','RFL') THEN RAISE EXCEPTION 'Jenis referensi tidak valid'; END IF;
 INSERT INTO public.wms_transfer_ref_counter_v1 AS c(prefix,business_day,last_no)
 VALUES(p_prefix,d,1) ON CONFLICT(prefix,business_day)
 DO UPDATE SET last_no=c.last_no+1 RETURNING last_no INTO n;
 RETURN p_prefix||'-'||to_char(d,'DDMMYY')||'-'||lpad(n::text,greatest(3,length(n::text)),'0');
END $f$;
REVOKE ALL ON FUNCTION public.wms_next_transfer_ref_v1(text) FROM PUBLIC,anon,authenticated,service_role;
DO $patch$
DECLARE f regprocedure:='public.wms_dispatch_transfer(uuid,uuid,uuid,jsonb,text)'::regprocedure; s text:=pg_get_functiondef(f);
 needle text:=$q$v_no[[:space:]]*:=[[:space:]]*'TRF-'[[:space:]]*\|\|[[:space:]]*upper\(left\(replace\(p_request_id::text,[[:space:]]*'-',[[:space:]]*''\),[[:space:]]*16\)\)[[:space:]]*;$q$;
BEGIN
 IF (SELECT count(*) FROM regexp_matches(s,needle,'g'))<>1 THEN RAISE EXCEPTION 'Baseline nomor transfer berbeda';END IF;
 EXECUTE regexp_replace(s,needle,$q$v_no:=public.wms_next_transfer_ref_v1(CASE WHEN EXISTS(SELECT FROM public.ce_refill_origin_v1 WHERE transfer=p_request_id) THEN 'EVT' ELSE 'TRF' END);$q$);
END $patch$;
DO $patch$
DECLARE f regprocedure:='public.wms_post_rack_transfer_v63(uuid,uuid,jsonb,text,text)'::regprocedure; s text:=pg_get_functiondef(f);
 n text:=$q$'TRR-'[[:space:]]*\|\|[[:space:]]*p_request_id::text$q$;
 anchor text:=$q$FOR[[:space:]]+r[[:space:]]+IN[[:space:]]+SELECT[[:space:]]+\*[[:space:]]+FROM[[:space:]]+jsonb_to_recordset\(p_lines\)[[:space:]]+AS[[:space:]]+x\(variant_id[[:space:]]+uuid,[[:space:]]*from_location_id[[:space:]]+uuid,[[:space:]]*to_location_id[[:space:]]+uuid,[[:space:]]*qty[[:space:]]+integer\)[[:space:]]+ORDER[[:space:]]+BY[[:space:]]+variant_id,[[:space:]]*from_location_id,[[:space:]]*to_location_id[[:space:]]+LOOP$q$;
 decl text:=$q$DECLARE[[:space:]]+old_row$q$;
 at_anchor text;
BEGIN
 IF (SELECT count(*) FROM regexp_matches(s,n,'g'))<>2 OR (SELECT count(*) FROM regexp_matches(s,anchor,'g'))<>1 OR (SELECT count(*) FROM regexp_matches(s,decl,'g'))<>1 THEN RAISE EXCEPTION 'Baseline nomor refill berbeda';END IF;
 s:=regexp_replace(s,decl,'DECLARE v_post_ref text; old_row');
 s:=regexp_replace(s,n,'v_post_ref','g');
 at_anchor:=substring(s FROM anchor);
 s:=replace(s,at_anchor,$q$ v_post_ref:=CASE WHEN v_note='Event refill Cadangan Lt. 3 ke Display Lt. 1' THEN public.wms_next_transfer_ref_v1('RFL') ELSE 'TRR-'||p_request_id::text END;
$q$||at_anchor);
 EXECUTE s;
END $patch$;
COMMIT;
