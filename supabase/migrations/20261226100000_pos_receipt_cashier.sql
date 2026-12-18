-- Snapshot the cashier and give new POS receipts an automatic STORE/WIB daily number. No backfill.
BEGIN;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='20s';
CREATE TABLE public.pos_store_receipt_daily(
 warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
 business_date date NOT NULL,
 last_no bigint NOT NULL CHECK(last_no>0),
 PRIMARY KEY(warehouse_id,business_date)
);
ALTER TABLE public.pos_store_receipt_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_store_receipt_daily FROM PUBLIC,anon,authenticated,service_role;
CREATE UNIQUE INDEX pos_store_sales_receipt_no_uq
 ON public.pos_store_sales ((receipt->>'receipt_no')) WHERE receipt ? 'receipt_no';
DO $migration$
DECLARE src text; next text;
BEGIN
 SELECT pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure) INTO STRICT src;
 IF md5(replace(src,chr(13)||chr(10),chr(10)))<>'156488f8348a3c93f02b331ac7b4aa6f'
  OR md5(replace(pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure),chr(13)||chr(10),chr(10)))<>'8c5a3d94699a72eef224b5316e6842ff'
 THEN RAISE EXCEPTION 'Baseline checkout atau promo tidak cocok'; END IF;
 next:=replace(src,$find$ who text; supervisor_ok boolean;$find$,$put$ who text; cashier_name text; supervisor_ok boolean;$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik snapshot kasir tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ SELECT role::text INTO STRICT who FROM public.profiles WHERE id=actor_id AND is_active FOR SHARE;$find$,$put$ SELECT role::text, nullif(left(btrim(regexp_replace(coalesce(full_name,''),'[[:cntrl:]]',' ','g')),80),'')
 INTO STRICT who,cashier_name FROM public.profiles WHERE id=actor_id AND is_active FOR SHARE;$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik snapshot kasir tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$'manager',manager,'supervisor',supervisor_ok,'shift',sid,'style',style,$find$,$put$'manager',manager,'supervisor',supervisor_ok,'shift',sid,'cashier_name',cashier_name,'style',style,$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik snapshot kasir tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$'operator',left(actor_id::text,8),'shift',sid,
    'method',pay$find$,$put$'operator',left(actor_id::text,8),'cashier_name',cashier_name,'shift',sid,
    'method',pay$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik snapshot kasir tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ amount integer; receipt_lines jsonb:='[]'; result jsonb;$find$,$put$ amount integer; receipt_lines jsonb:='[]'; result jsonb;
 receipt_at timestamptz; receipt_day date; receipt_seq bigint; public_receipt_no text;$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik nomor struk tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$AND e.action IN ('checkout','execute','close') AND (nullif(p->>'id','') IS NULL OR e.id=(p->>'id')::uuid)$find$,$put$AND e.action IN ('checkout','execute','close') AND (nullif(btrim(p->>'id'),'') IS NULL OR
        CASE WHEN btrim(p->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN e.id=btrim(p->>'id')::uuid
          WHEN btrim(p->>'id') ~* '^POS-STORE-[0-9]{8}-[0-9]{4,19}$' THEN e.id=(
           SELECT sale.request_id FROM public.pos_store_sales sale
           WHERE sale.warehouse_id=wh AND sale.receipt ? 'receipt_no' AND sale.receipt->>'receipt_no'=upper(btrim(p->>'id')))
          ELSE false END)$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik nomor struk tidak ditemukan'; END IF;
 src:=next;
 next:=replace(src,$find$ result:=result||jsonb_build_object('style',style,'time',clock_timestamp(),'operator'$find$,$put$ receipt_at:=clock_timestamp();
 receipt_day:=(receipt_at AT TIME ZONE 'Asia/Jakarta')::date;
 INSERT INTO public.pos_store_receipt_daily AS daily(warehouse_id,business_date,last_no)
 VALUES(wh,receipt_day,1)
 ON CONFLICT(warehouse_id,business_date) DO UPDATE SET last_no=daily.last_no+1
 RETURNING last_no INTO STRICT receipt_seq;
 public_receipt_no:='POS-STORE-'||to_char(receipt_day,'YYYYMMDD')||'-'||lpad(receipt_seq::text,greatest(4,length(receipt_seq::text)),'0');
 result:=result||jsonb_build_object('receipt_no',public_receipt_no,'style',style,'time',receipt_at,'operator'$put$);
 IF src=next THEN RAISE EXCEPTION 'Titik nomor struk tidak ditemukan'; END IF;
 src:=next;
 EXECUTE src;
END;
$migration$;
COMMIT;
