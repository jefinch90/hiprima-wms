BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='25s';

DO $guard$
BEGIN
 IF md5(replace(pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure),chr(13)||chr(10),chr(10))) IS DISTINCT FROM '33a7533cc7f408aa8f3d12c39777aa5e'
 OR NOT EXISTS(SELECT FROM public.pos_store_control WHERE singleton AND sales AND NOT store_reversals)
 THEN RAISE EXCEPTION 'Baseline POS atau flag koreksi berubah'; END IF;
END;
$guard$;

CREATE TABLE public.pos_transfer_correction_refs(
 warehouse_id uuid NOT NULL REFERENCES public.warehouses,
 ref_hash bytea NOT NULL CHECK(octet_length(ref_hash)=32),
 request_id uuid NOT NULL UNIQUE,
 case_id uuid NOT NULL UNIQUE REFERENCES public.pos_till_cases(id),
 actor_id uuid NOT NULL,
 PRIMARY KEY(warehouse_id,ref_hash)
);
ALTER TABLE public.pos_transfer_correction_refs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_transfer_correction_refs FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE src text; v text;
BEGIN
 src:=pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure);
 v:=replace(src,$a$OR doc->>'method' NOT IN ('Tunai','QRIS','Debit','Kredit') THEN RAISE EXCEPTION 'Kebijakan member belum tersedia'; END IF;$a$,
 $b$OR coalesce(doc->>'method','') NOT IN ('Tunai','QRIS','Debit','Kredit','Transfer','Gratis') THEN RAISE EXCEPTION 'Metode asal atau kebijakan member tidak didukung'; END IF;
         IF doc->>'method'='Gratis' AND ((doc->>'total')::bigint IS DISTINCT FROM 0 OR NOT doc ? 'promo') THEN RAISE EXCEPTION 'Struk gratis tidak sah'; END IF;$b$);
 IF v=src THEN RAISE EXCEPTION 'Gate metode tidak cocok'; END IF; src:=v;
 v:=replace(src,$a$IF op='request' THEN
           INSERT INTO public.pos_till_cases$a$,$b$IF doc->>'method'='Gratis' AND (memo='Tukar' OR diff IS DISTINCT FROM 0) THEN
           RAISE EXCEPTION 'Struk gratis: hanya retur atau void tanpa refund';
         END IF;
         IF op='request' THEN
           INSERT INTO public.pos_till_cases$b$);
 IF v=src THEN RAISE EXCEPTION 'Gate GIFT tidak cocok'; END IF; src:=v;
 v:=replace(src,$a$             INSERT INTO public.pos_store_evidence(ref,warehouse_id,method,amount,verified_at,source,verified_by_staff,card_type)
              VALUES(proof,wh,CASE WHEN pay='QRIS' THEN pay ELSE 'Kartu' END,abs(diff),clock_timestamp(),'staff',actor_id,CASE WHEN pay<>'QRIS' THEN pay END);$a$,
 $b$             IF pay='Transfer' THEN
               INSERT INTO public.pos_transfer_correction_refs(warehouse_id,ref_hash,request_id,case_id,actor_id)
               VALUES(wh,sha256(convert_to(proof,'UTF8')),req,job.id,actor_id);
             ELSE
               INSERT INTO public.pos_store_evidence(ref,warehouse_id,method,amount,verified_at,source,verified_by_staff,card_type)
                VALUES(proof,wh,CASE WHEN pay='QRIS' THEN pay ELSE 'Kartu' END,abs(diff),clock_timestamp(),'staff',actor_id,CASE WHEN pay<>'QRIS' THEN pay END);
             END IF;$b$);
 IF v=src THEN RAISE EXCEPTION 'Gate bukti tidak cocok'; END IF; src:=v;
 v:=replace(src,$a$'replacement',newitem,'style',style,'manual',true);$a$,
 $b$'replacement',newitem,'edc_bank',CASE WHEN pay='Debit' THEN doc->>'edc_bank' END,'cashier_name',cashier_name,'style',style,'manual',true);$b$);
 IF v=src THEN RAISE EXCEPTION 'Gate EDC tidak cocok'; END IF; src:=v;
 v:=replace(src,$a$VALUES(req,wh,actor_id,sid,op,stamp,result,pay,CASE WHEN op='execute' THEN diff ELSE 0 END);$a$,
 $b$VALUES(req,wh,actor_id,sid,op,stamp,result,NULLIF(pay,'Gratis'),CASE WHEN op='execute' THEN diff ELSE 0 END);$b$);
 IF v=src THEN RAISE EXCEPTION 'Gate rekonsiliasi tidak cocok'; END IF;
 EXECUTE v;
END;
$patch$;

CREATE FUNCTION public.wms_pos_store_report_v1(p jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp
AS $report$
DECLARE
 uid uuid:=auth.uid(); wh uuid; who text; start_day date; end_day date;
 lo timestamptz; hi timestamptz; snapshot timestamptz; cursor_pos integer;
 f_shift uuid; f_cashier text; f_method text; f_sku text; result jsonb;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=uid AND is_active IS TRUE;
 SELECT c.warehouse_id INTO STRICT wh FROM public.wms_warehouse_config c
 JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active IS TRUE WHERE c.warehouse_key='STORE';
 IF who IS NULL OR who NOT IN ('owner','admin','operational_manager')
 OR public.wms_can_operate(wh) IS NOT TRUE OR public.wms_v675_financial_read() IS NOT TRUE
 OR (who='operational_manager' AND NOT EXISTS(SELECT FROM public.wms_staff_warehouses WHERE profile_id=uid AND warehouse_id=wh))
 THEN RAISE EXCEPTION 'Akses laporan STORE ditolak'; END IF;
 IF p IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR (p->>'store')::uuid IS DISTINCT FROM wh
 OR p-ARRAY['store','from','to','cashier','shift','method','sku','offset','snapshot']<>'{}'::jsonb
 OR coalesce(p->>'from','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
 OR coalesce(p->>'to','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
 THEN RAISE EXCEPTION 'Filter laporan tidak sah'; END IF;
 start_day:=(p->>'from')::date; end_day:=(p->>'to')::date;
 IF start_day<date '2020-01-01' OR end_day-start_day NOT BETWEEN 0 AND 30
 OR end_day>(statement_timestamp() AT TIME ZONE 'Asia/Jakarta')::date
 THEN RAISE EXCEPTION 'Pilih maksimal 31 hari WIB'; END IF;
 lo:=start_day::timestamp AT TIME ZONE 'Asia/Jakarta'; hi:=(end_day+1)::timestamp AT TIME ZONE 'Asia/Jakarta';
 snapshot:=coalesce(nullif(p->>'snapshot','')::timestamptz,statement_timestamp());
 cursor_pos:=coalesce((p->>'offset')::int,0);
 f_shift:=nullif(btrim(p->>'shift'),'')::uuid; f_cashier:=nullif(lower(btrim(p->>'cashier')),'');
 f_sku:=nullif(upper(btrim(p->>'sku')),''); f_method:=nullif(p->>'method','');
 IF cursor_pos NOT BETWEEN 0 AND 20000 OR snapshot>statement_timestamp()
 OR coalesce(length(f_cashier),0)>100 OR coalesce(length(f_sku),0)>100
 OR (f_method IS NOT NULL AND f_method NOT IN ('Tunai','QRIS','Debit','Kredit','Transfer','Gratis'))
 THEN RAISE EXCEPTION 'Filter atau halaman laporan tidak sah'; END IF;

 WITH events AS MATERIALIZED (
   SELECT e.id,e.at_time,e.shift_id,e.action,e.net ledger,e.outcome data,
     coalesce(e.outcome->>'method',e.tender,'Tidak tercatat') method,
     coalesce(e.outcome->>'cashier_name',pr.full_name,left(e.actor_id::text,8)) cashier,
     coalesce(s.receipt->>'receipt_no',e.outcome->>'receipt_no',s.request_id::text,e.id::text) receipt,
     c.kind
   FROM public.pos_till_log e
   JOIN public.pos_store_sales s ON s.request_id=CASE WHEN e.action='checkout' THEN e.id ELSE (e.outcome->>'sale')::uuid END AND s.warehouse_id=wh
   LEFT JOIN public.pos_till_cases c ON c.completion=e.id AND c.sale_id=s.request_id AND c.status='Selesai'
   LEFT JOIN public.profiles pr ON pr.id=e.actor_id
   WHERE e.wh_id=wh AND e.at_time>=lo AND e.at_time<hi AND e.at_time<=snapshot
     AND (e.action='checkout' OR (e.action='execute' AND c.id IS NOT NULL))
     AND (f_shift IS NULL OR f_shift=e.shift_id)
 ), filtered AS MATERIALIZED (
   SELECT * FROM events WHERE (f_method IS NULL OR method=f_method)
     AND (f_cashier IS NULL OR strpos(lower(cashier),f_cashier)>0)
 ), raw AS (
   SELECT f.*,l.part,l.ord,CASE WHEN f.action='checkout' THEN 'Penjualan' ELSE f.kind END entry,
     CASE WHEN f.action='checkout' THEN 1 ELSE -1 END direction
   FROM filtered f CROSS JOIN LATERAL jsonb_array_elements(f.data->'lines') WITH ORDINALITY l(part,ord)
   UNION ALL
   SELECT f.*,f.data->'replacement',0::bigint,'Barang pengganti',1
   FROM filtered f WHERE f.action='execute' AND f.kind='Tukar' AND jsonb_typeof(f.data->'replacement')='object'
 ), lines AS MATERIALIZED (
   SELECT id,at_time,shift_id,method,cashier,receipt,entry,ord,
     part->>'sku' sku,part->>'product' product,(part->>'qty')::bigint qty,
     (part->>'price')::bigint*(part->>'qty')::bigint gross,
     CASE WHEN entry='Barang pengganti' THEN (part->>'price')::bigint*(part->>'qty')::bigint
          ELSE coalesce((part->>'net')::bigint,(part->>'price')::bigint*(part->>'qty')::bigint-coalesce((part->>'discount')::bigint,0)) END*direction net
   FROM raw
   WHERE f_sku IS NULL OR upper(part->>'sku')=f_sku
 ), totals AS (
   SELECT count(*) row_count,
     count(DISTINCT id) FILTER(WHERE entry='Penjualan') receipts,
     count(DISTINCT id) FILTER(WHERE entry IN ('Void','Retur','Tukar','Barang pengganti')) corrections,
     coalesce(sum(gross) FILTER(WHERE entry='Penjualan'),0) gross,
     coalesce(sum(gross-net) FILTER(WHERE entry='Penjualan'),0) discounts,
     coalesce(sum(-net) FILTER(WHERE entry IN ('Void','Retur','Tukar')),0) returns,
     coalesce(sum(net) FILTER(WHERE entry='Barang pengganti'),0) replacements,
     coalesce(sum(net),0) net,
     coalesce(sum(qty) FILTER(WHERE entry='Penjualan'),0) units_sold,
     coalesce(sum(qty) FILTER(WHERE entry IN ('Void','Retur','Tukar')),0) units_returned,
     coalesce(sum(qty) FILTER(WHERE entry='Barang pengganti'),0) units_replaced
   FROM lines
 ), methods AS (
   SELECT method,sum(net) net FROM lines GROUP BY method
 ), pg_rows AS (
   SELECT at_time,shift_id,method,cashier,receipt,entry,sku,product,qty,gross,net,id sort_id,ord sort_ord
   FROM lines ORDER BY at_time DESC,id,ord OFFSET cursor_pos LIMIT 200
 )
 SELECT jsonb_build_object('snapshot',snapshot,
   'totals',to_jsonb(t),
   'ledger_difference',CASE WHEN f_sku IS NULL THEN t.net-(SELECT coalesce(sum(ledger),0) FROM filtered) END,
   'methods',coalesce((SELECT jsonb_object_agg(method,net) FROM methods),'{}'::jsonb),
   'rows',coalesce((SELECT jsonb_agg(to_jsonb(pg_rows)-ARRAY['sort_id','sort_ord'] ORDER BY at_time DESC,sort_id,sort_ord) FROM pg_rows),'[]'::jsonb))
 INTO result FROM totals t;
 RETURN result;
END;
$report$;

REVOKE ALL ON FUNCTION public.wms_pos_store_report_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_pos_store_report_v1(jsonb) TO authenticated;
COMMIT;
