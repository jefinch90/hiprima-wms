BEGIN;
-- No activation RPC. Each capability requires a subsequent reviewed DB change.
CREATE TABLE public.pos_store_control(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 sales boolean NOT NULL DEFAULT false, crm boolean NOT NULL DEFAULT false,
 loyalty boolean NOT NULL DEFAULT false,
 earn_step integer CHECK(earn_step>0), redeem_value integer CHECK(redeem_value>0),
 CHECK(NOT loyalty OR (crm AND earn_step IS NOT NULL AND redeem_value IS NOT NULL))
);
INSERT INTO public.pos_store_control DEFAULT VALUES;
CREATE TABLE public.pos_store_customers(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), warehouse_id uuid NOT NULL REFERENCES public.warehouses,
 phone text UNIQUE NOT NULL CHECK(phone ~ '^628[1-9][0-9]{7,10}$'),
 display_name text NOT NULL CHECK(length(btrim(display_name)) BETWEEN 1 AND 80),
 birthday_mmdd text CHECK(birthday_mmdd ~ '^[0-9]{2}-[0-9]{2}$'),
 whatsapp boolean NOT NULL DEFAULT false, created_by uuid NOT NULL, created_at timestamptz DEFAULT now()
);
-- Only verified settlements may be consumed. No client grants or provider integration.
CREATE TABLE public.pos_store_evidence(
 ref text PRIMARY KEY, warehouse_id uuid NOT NULL REFERENCES public.warehouses,
 method text NOT NULL CHECK(method IN ('QRIS','Kartu')), amount bigint NOT NULL CHECK(amount>0),
 verified_at timestamptz NOT NULL
);
CREATE TABLE public.pos_store_sales(
 request_id uuid PRIMARY KEY, warehouse_id uuid NOT NULL REFERENCES public.warehouses,
 actor uuid NOT NULL, customer uuid REFERENCES public.pos_store_customers,
 evidence text UNIQUE REFERENCES public.pos_store_evidence, payload jsonb NOT NULL,
 receipt jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.pos_store_members(
 customer_id uuid PRIMARY KEY REFERENCES public.pos_store_customers,
 enrolled_by uuid NOT NULL, opted_in_at timestamptz NOT NULL DEFAULT now(),
 balance bigint NOT NULL DEFAULT 0 CHECK(balance BETWEEN 0 AND 9007199254740991)
);
CREATE TABLE public.pos_store_ledger(
 sale_id uuid PRIMARY KEY REFERENCES public.pos_store_sales,
 customer_id uuid NOT NULL REFERENCES public.pos_store_members,
 earned bigint NOT NULL CHECK(earned>=0), spent bigint NOT NULL CHECK(spent>=0),
 balance_after bigint NOT NULL CHECK(balance_after>=0),
 earn_step integer NOT NULL, redeem_value integer NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pos_store_member_history ON public.pos_store_ledger(customer_id,recorded_at);
ALTER TABLE public.pos_store_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_store_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_store_control ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_store_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_store_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_store_sales ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_store_members,public.pos_store_ledger,public.pos_store_control,public.pos_store_customers,public.pos_store_evidence,public.pos_store_sales FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_pos_store_v1(op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $pos$
DECLARE
 points bigint; spend bigint; earned bigint; gross bigint; member boolean:=false;
 wh uuid; actor_id uuid:=auth.uid(); cfg public.pos_store_control%ROWTYPE;
 tel text; dob text; cust uuid; req uuid; old public.pos_store_sales%ROWTYPE;
 line jsonb; item record; moved record; total bigint:=0; paid bigint; pay text; proof text;
 amount integer; receipt_lines jsonb:='[]'; result jsonb;
BEGIN
 IF NOT EXISTS(SELECT FROM public.profiles WHERE id=actor_id AND is_active AND role::text IN ('owner','admin','operational_manager'))
    OR public.wms_v675_financial_read() IS NOT TRUE THEN RAISE EXCEPTION 'Akses POS ditolak' USING ERRCODE='42501'; END IF;
 SELECT c.warehouse_id INTO STRICT wh FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active FOR SHARE OF c,w;
 PERFORM public.wms_assert_warehouse_active(wh);
 SELECT * INTO STRICT cfg FROM public.pos_store_control WHERE singleton FOR SHARE;
 IF op='access' THEN RETURN jsonb_build_object('store',wh,'sales',cfg.sales,'crm',cfg.crm,'loyalty',cfg.loyalty,'earn_step',cfg.earn_step,'redeem_value',cfg.redeem_value); END IF;
 IF (p->>'store')::uuid IS DISTINCT FROM wh THEN RAISE EXCEPTION 'Gudang berubah'; END IF;
 IF op='search' THEN
   IF length(btrim(coalesce(p->>'q',''))) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Masukkan SKU atau barcode'; END IF;
   RETURN (SELECT coalesce(jsonb_agg(x),'[]') FROM (
    SELECT v.id variant,l.id location,v.sku,v.barcode,b.name product,v.color,v.size,
      l.code rack,l.name source,i.qty_on_hand qty,v.selling_price price
    FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id
    JOIN public.products b ON b.id=v.product_id JOIN public.locations l ON l.id=i.location_id
    JOIN public.stock_areas a ON a.id=l.area_id
    WHERE a.warehouse_id=wh AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL'
      AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
      AND i.qty_on_hand>0 AND v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price
      AND (v.barcode=p->>'q' OR strpos(lower(v.sku),lower(p->>'q'))>0 OR strpos(lower(b.name),lower(p->>'q'))>0)
    ORDER BY coalesce(v.barcode=p->>'q',false) DESC, lower(v.sku)=lower(p->>'q') DESC,v.sku,l.code LIMIT 60
   ) x);
 END IF;
 IF op='join' THEN
   IF NOT cfg.crm OR NOT cfg.loyalty OR p->'opt_in' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Persetujuan anggota wajib'; END IF;
   PERFORM public.wms_require_live();
   cust:=(p->>'customer')::uuid;
   IF NOT EXISTS(SELECT FROM public.pos_store_customers WHERE id=cust AND warehouse_id=wh) THEN RAISE EXCEPTION 'Profil tidak tersedia'; END IF;
   INSERT INTO public.pos_store_members(customer_id,enrolled_by) VALUES(cust,actor_id) ON CONFLICT DO NOTHING;
   SELECT balance INTO STRICT points FROM public.pos_store_members WHERE customer_id=cust;
   RETURN jsonb_build_object('id',cust,'balance',points);
 END IF;
 IF op IN ('find','create') THEN
   IF NOT cfg.crm THEN RAISE EXCEPTION 'CRM belum aktif'; END IF;
   tel:=regexp_replace(p->>'phone','[ ().-]','','g');
   IF coalesce(tel,'') !~ '^(0|\+62|62)8[1-9][0-9]{7,10}$' THEN RAISE EXCEPTION 'Nomor HP tidak valid'; END IF;
   tel:=regexp_replace(tel,'^(0|\+62)','62');
   IF op='create' THEN
     PERFORM public.wms_require_live();
     dob:=nullif(p->>'birthday','');
     IF dob IS NOT NULL THEN PERFORM ('2000-'||dob)::date; END IF;
     INSERT INTO public.pos_store_customers(warehouse_id,phone,display_name,birthday_mmdd,whatsapp,created_by)
     VALUES(wh,tel,btrim(p->>'name'),dob,coalesce(p->'consent'='true'::jsonb,false),actor_id)
     ON CONFLICT(phone) DO NOTHING;
     IF NOT FOUND THEN RAISE EXCEPTION 'Nomor terdaftar. Gunakan Cari.'; END IF;
   END IF;
   RETURN coalesce((SELECT jsonb_build_object('id',c.id,'name',c.display_name,'balance',CASE WHEN cfg.loyalty THEN m.balance END) FROM public.pos_store_customers c LEFT JOIN public.pos_store_members m ON m.customer_id=c.id WHERE c.phone=tel AND c.warehouse_id=wh),'{}');
 END IF;
 IF op IS DISTINCT FROM 'checkout' OR NOT cfg.sales THEN RAISE EXCEPTION 'Penjualan POS terkunci'; END IF;
 PERFORM public.wms_require_live();
 req:=(p->>'request')::uuid;
 IF req IS NULL THEN RAISE EXCEPTION 'Request wajib'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pos:'||req::text,0));
 SELECT * INTO old FROM public.pos_store_sales WHERE request_id=req;
 IF FOUND THEN
   IF old.actor<>actor_id OR old.warehouse_id<>wh OR old.payload<>p THEN RAISE EXCEPTION 'Konflik request'; END IF;
   RETURN old.receipt;
 END IF;
 cust:=(p->>'customer')::uuid;
 IF cust IS NOT NULL AND (NOT cfg.crm OR NOT EXISTS(SELECT FROM public.pos_store_customers WHERE id=cust AND warehouse_id=wh)) THEN RAISE EXCEPTION 'Pelanggan tidak tersedia'; END IF;
 spend:=coalesce((p->>'redeem')::bigint,0);
 IF cfg.loyalty AND cust IS NOT NULL THEN
   SELECT balance INTO points FROM public.pos_store_members WHERE customer_id=cust FOR UPDATE;
   member:=FOUND;
 END IF;
 IF spend<0 OR spend>coalesce(points,0) OR (spend>0 AND NOT member)
 OR (member AND ((p->>'earn_step')::integer IS DISTINCT FROM cfg.earn_step
             OR (p->>'redeem_value')::integer IS DISTINCT FROM cfg.redeem_value)) THEN
   RAISE EXCEPTION 'Periksa saldo atau aturan poin'; END IF;
 IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 100
 OR EXISTS(SELECT FROM jsonb_array_elements(p->'lines') x GROUP BY (x->>'variant')::uuid,(x->>'location')::uuid HAVING count(*)>1)
 THEN RAISE EXCEPTION 'Keranjang tidak valid'; END IF;
 FOR line IN SELECT value FROM jsonb_array_elements(p->'lines') ORDER BY (value->>'variant')::uuid,(value->>'location')::uuid LOOP
   amount:=(line->>'qty')::integer;
   SELECT i.variant_id,i.location_id,i.qty_on_hand,v.selling_price INTO STRICT item
   FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
   JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
   WHERE i.variant_id=(line->>'variant')::uuid AND i.location_id=(line->>'location')::uuid
   AND a.warehouse_id=wh AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL'
   AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
   AND v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price
   FOR UPDATE OF i FOR SHARE OF v,b,l,a;
   IF amount IS NULL OR amount NOT BETWEEN 1 AND 9999 OR item.qty_on_hand<amount
      OR item.selling_price IS DISTINCT FROM (line->>'price')::numeric THEN RAISE EXCEPTION 'Stok atau harga berubah'; END IF;
   total:=total+amount*item.selling_price::bigint;
   SELECT * INTO STRICT moved FROM public.post_outbound_transaction(item.variant_id,item.location_id,amount,'POS-'||req::text,'sale','Offline Store',0,'POS Store');
   IF moved.new_movement_no IS NULL OR moved.source_qty_after IS DISTINCT FROM item.qty_on_hand-amount THEN RAISE EXCEPTION 'Movement tidak sesuai'; END IF;
   receipt_lines:=receipt_lines||jsonb_build_array(line||jsonb_build_object('movement',moved.new_movement_no::text));
 END LOOP;
 gross:=total;
 IF member THEN
   IF spend>gross/cfg.redeem_value THEN RAISE EXCEPTION 'Penukaran melebihi belanja'; END IF;
   total:=gross-spend*cfg.redeem_value;
   earned:=total/cfg.earn_step;
   points:=points-spend+earned;
 END IF;
 pay:=p->>'method';paid:=(p->>'paid')::bigint;
 IF total IS DISTINCT FROM (p->>'total')::bigint OR paid IS NULL OR paid<total OR paid>9007199254740991 THEN RAISE EXCEPTION 'Jumlah tidak sesuai'; END IF;
 IF pay='Tunai' AND p->'confirmed'='true'::jsonb AND p->>'evidence' IS NULL THEN NULL;
 ELSIF pay IN ('QRIS','Kartu') AND paid=total THEN
   SELECT ref INTO STRICT proof FROM public.pos_store_evidence e WHERE ref=p->>'evidence' AND warehouse_id=wh AND method=pay AND e.amount=total FOR UPDATE;
 ELSE RAISE EXCEPTION 'Bukti pembayaran belum sah'; END IF;
 result:=jsonb_build_object('request',req,'gross',gross,'spent',spend,'earned',earned,'balance',points,'total',total,'change',paid-total,'lines',receipt_lines);
 INSERT INTO public.pos_store_sales VALUES(req,wh,actor_id,cust,proof,p,result,now());
 IF member THEN
   UPDATE public.pos_store_members SET balance=points WHERE customer_id=cust;
   INSERT INTO public.pos_store_ledger(sale_id,customer_id,earned,spent,balance_after,earn_step,redeem_value)
     VALUES(req,cust,earned,spend,points,cfg.earn_step,cfg.redeem_value);
 END IF;
 RETURN result;
END;$pos$;
REVOKE ALL ON FUNCTION public.wms_pos_store_v1(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_pos_store_v1(text,jsonb) TO authenticated;
COMMIT;


