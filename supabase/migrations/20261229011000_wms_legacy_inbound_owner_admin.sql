BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
-- Preserve all old receipt records and permit exact, actor-bound retries.
-- Restrict only a NEW legacy receipt to Owner/Admin after the existing replay guard.
DO $patch$
DECLARE f regprocedure:='public.wms_receive_legacy_inbound_ev7(uuid,text,text,date,text,jsonb,boolean)'::regprocedure;
 s text:=pg_get_functiondef(f);
 anchor text:=$q$IF[[:space:]]+p_received_date[[:space:]]+IS[[:space:]]+DISTINCT[[:space:]]+FROM[[:space:]]+\(now\(\)[[:space:]]+AT[[:space:]]+TIME[[:space:]]+ZONE[[:space:]]+'Asia/Jakarta'\)::date[[:space:]]+THEN$q$;
 guard text:='RETURN v_existing.result;';
 at_anchor text;
BEGIN
 IF (SELECT count(*) FROM regexp_matches(s,anchor,'g'))<>1
 OR length(s)-length(replace(s,guard,''))<>length(guard)
 OR strpos(s,'v_existing.created_by IS DISTINCT FROM v_user')=0
 OR strpos(s,'v_existing.request_lines IS DISTINCT FROM p_lines')=0
 THEN RAISE EXCEPTION 'Baseline penerimaan lama berbeda'; END IF;
 at_anchor:=substring(s FROM anchor);
 IF strpos(s,guard)>=strpos(s,at_anchor) THEN RAISE EXCEPTION 'Urutan replay berbeda';END IF;
 EXECUTE replace(s,at_anchor,$q$IF v_role NOT IN ('owner','admin') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Penerimaan transaksi sebelum Go Live hanya oleh Owner/Admin. Hubungi Admin untuk memeriksa draf lama.';
  END IF;

  $q$||at_anchor);
END $patch$;
COMMIT;
