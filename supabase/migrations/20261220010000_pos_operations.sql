BEGIN;
DO $$BEGIN
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.wms_pos_store_v1(text,jsonb)'::regprocedure) IS DISTINCT FROM '9cc50107c024adb6a9bee3c33849b779'
 OR EXISTS(SELECT FROM public.pos_store_control WHERE sales OR crm OR loyalty OR staff_payments)
 OR EXISTS(SELECT FROM public.pos_store_sales) THEN RAISE EXCEPTION 'Baseline POS berubah'; END IF;
END$$;
-- Independent interlock. Pilot stays locked until separate cutover approval.
-- Compare the parsed original view on this server, including its existing types.
CREATE TEMP VIEW expected_online_before AS
SELECT m.id, m.movement_no, m.created_at, m.variant_id, m.reference_no, m.sales_channel,
       m.quantity, a.warehouse_id,
       (SELECT coalesce(sum(r.quantity),0) FROM public.wms_online_returns r WHERE r.outbound_id=m.id) AS returned,
       EXISTS (SELECT 1 FROM public.stock_movements h
               WHERE h.movement_type='return_in' AND h.variant_id=m.variant_id AND h.created_at>=m.created_at
               AND NOT EXISTS (SELECT 1 FROM public.wms_online_returns r WHERE r.return_id=h.id)) AS needs_review
FROM public.stock_movements m
JOIN public.locations l ON l.id=m.from_location_id
JOIN public.stock_areas a ON a.id=l.area_id
WHERE m.movement_type='outbound' AND m.transaction_type='sale' AND m.quantity>0
  AND m.sales_channel IN ('TikTok Shop','Shopee','Tokopedia','Lazada','Website','WhatsApp');
DO $baseline$
BEGIN
 IF pg_get_viewdef('public.wms_online_sources'::regclass,false) IS DISTINCT FROM pg_get_viewdef('pg_temp.expected_online_before'::regclass,false)
 OR EXISTS(SELECT FROM pg_class WHERE oid='public.wms_online_sources'::regclass AND (relkind<>'v' OR reloptions IS NOT NULL))
 THEN RAISE EXCEPTION 'Online view drift'; END IF;
END;$baseline$;
DROP VIEW pg_temp.expected_online_before;
ALTER TABLE public.pos_store_control ADD COLUMN store_reversals boolean NOT NULL DEFAULT false;
CREATE TABLE public.pos_till_settings(
 wh_id uuid PRIMARY KEY REFERENCES public.warehouses, style jsonb NOT NULL, editor uuid NOT NULL, changed timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE public.pos_till_shifts(
 id uuid PRIMARY KEY, wh_id uuid NOT NULL REFERENCES public.warehouses, cashier uuid NOT NULL, opened timestamptz NOT NULL DEFAULT clock_timestamp(),
 float_cash bigint NOT NULL CHECK(float_cash BETWEEN 0 AND 999999999999),closed timestamptz, reconciliation jsonb);
CREATE UNIQUE INDEX pos_till_one_open ON public.pos_till_shifts(cashier) WHERE closed IS NULL;
CREATE TABLE public.pos_till_log(
 id uuid PRIMARY KEY, wh_id uuid NOT NULL REFERENCES public.warehouses, actor_id uuid NOT NULL, at_time timestamptz NOT NULL DEFAULT clock_timestamp(),
 shift_id uuid REFERENCES public.pos_till_shifts, action text NOT NULL, fingerprint text NOT NULL, outcome jsonb NOT NULL,
 tender text CHECK(tender IN ('Tunai','QRIS','Debit','Kredit')), net bigint NOT NULL DEFAULT 0);
CREATE INDEX pos_till_by_shift ON public.pos_till_log(shift_id);
CREATE TABLE public.pos_till_cases(
 id uuid PRIMARY KEY, sale_id uuid NOT NULL REFERENCES public.pos_store_sales, requester uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('Retur','Tukar','Void')), reason text NOT NULL, parts jsonb NOT NULL, replacement jsonb,
 delta bigint NOT NULL, requested timestamptz NOT NULL DEFAULT clock_timestamp(), supervisor uuid, decided timestamptz,
 status text NOT NULL DEFAULT 'Menunggu' CHECK(status IN ('Menunggu','Disetujui','Ditolak','Selesai')),
 completion uuid UNIQUE REFERENCES public.pos_till_log, CHECK(supervisor<>requester));
CREATE UNIQUE INDEX pos_till_one_case ON public.pos_till_cases(sale_id) WHERE status IN ('Menunggu','Disetujui');
CREATE TABLE public.pos_till_returns(
 movement_id uuid PRIMARY KEY REFERENCES public.stock_movements(id), case_id uuid NOT NULL REFERENCES public.pos_till_cases,
 original_id uuid NOT NULL REFERENCES public.stock_movements(id), units integer NOT NULL CHECK(units>0),
 qc text NOT NULL CHECK(qc IN ('NORMAL','DEFECT','REJECT')), UNIQUE(case_id,original_id));
CREATE INDEX pos_till_return_source ON public.pos_till_returns(original_id);
ALTER TABLE public.pos_till_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_till_settings FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.pos_till_shifts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_till_shifts FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.pos_till_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_till_log FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.pos_till_cases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_till_cases FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.pos_till_returns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_till_returns FROM PUBLIC,anon,authenticated,service_role;

-- Exclude only a proven final STORE reversal. All unmatched history still requires review.
CREATE OR REPLACE VIEW public.wms_online_sources AS
SELECT m.id, m.movement_no, m.created_at, m.variant_id, m.reference_no, m.sales_channel,
       m.quantity, a.warehouse_id,
       (SELECT coalesce(sum(r.quantity),0) FROM public.wms_online_returns r WHERE r.outbound_id=m.id) AS returned,
       EXISTS (SELECT 1 FROM public.stock_movements h
               WHERE h.movement_type='return_in' AND h.variant_id=m.variant_id AND h.created_at>=m.created_at
               AND NOT EXISTS (SELECT 1 FROM public.wms_online_returns r WHERE r.return_id=h.id)
               AND NOT EXISTS (
                 SELECT 1
                 FROM public.pos_till_returns pr
                 JOIN public.pos_till_cases c ON c.id=pr.case_id
                 JOIN public.pos_store_sales s ON s.request_id=c.sale_id
                 JOIN public.pos_till_log sale ON sale.id=s.request_id AND sale.action='checkout'
                 JOIN public.pos_till_log done ON done.id=c.completion AND done.action='execute'
                 JOIN public.stock_movements o ON o.id=pr.original_id
                 JOIN public.locations dst ON dst.id=h.to_location_id
                 JOIN public.stock_areas da ON da.id=dst.area_id
                 JOIN public.locations src ON src.id=o.from_location_id
                 JOIN public.stock_areas sa ON sa.id=src.area_id
                 JOIN public.wms_warehouse_config wc ON wc.warehouse_id=s.warehouse_id AND wc.warehouse_key='STORE'
                 WHERE pr.movement_id=h.id AND pr.units=h.quantity AND h.from_location_id IS NULL
                   AND h.created_by=c.requester AND c.status='Selesai' AND c.supervisor<>c.requester AND c.decided IS NOT NULL
                   AND da.warehouse_id=s.warehouse_id AND sa.warehouse_id=s.warehouse_id AND upper(da.area_type::text)=pr.qc
                   AND done.wh_id=s.warehouse_id AND done.actor_id=c.requester AND done.outcome->>'case'=c.id::text
                   AND done.outcome->>'sale'=s.request_id::text AND done.outcome->'lines'=c.parts
                   AND sale.wh_id=s.warehouse_id AND sale.actor_id=s.actor AND sale.outcome=s.receipt
                   AND o.variant_id=h.variant_id AND o.movement_type='outbound' AND o.transaction_type='sale'
                   AND o.sales_channel='Offline Store' AND o.created_by=s.actor AND o.quantity>=pr.units
                   AND EXISTS (SELECT FROM jsonb_array_elements(s.receipt->'lines') sl
                       WHERE sl->>'movement'=o.movement_no::text AND sl->>'location'=o.from_location_id::text
                         AND sl->>'variant'=o.variant_id::text AND sl->>'qty'=o.quantity::text)
                   AND EXISTS (SELECT FROM jsonb_array_elements(c.parts) part
                       WHERE part->>'movement'=o.movement_no::text AND part->>'location'=h.to_location_id::text
                         AND part->>'variant'=h.variant_id::text AND part->>'qty'=h.quantity::text AND part->>'qc'=pr.qc)
               )) AS needs_review
FROM public.stock_movements m
JOIN public.locations l ON l.id=m.from_location_id
JOIN public.stock_areas a ON a.id=l.area_id
WHERE m.movement_type='outbound' AND m.transaction_type='sale' AND m.quantity>0
  AND m.sales_channel IN ('TikTok Shop','Shopee','Tokopedia','Lazada','Website','WhatsApp');

CREATE OR REPLACE FUNCTION public.wms_pos_store_v1(op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $pos$
DECLARE
 points bigint; spend bigint; earned bigint; gross bigint; member boolean:=false;
 wh uuid; actor_id uuid:=auth.uid(); cfg public.pos_store_control%ROWTYPE;
 tel text; dob text; cust uuid; req uuid; old public.pos_store_sales%ROWTYPE;
 line jsonb; item record; moved record; total bigint:=0; paid bigint; pay text; proof text;
 amount integer; receipt_lines jsonb:='[]'; result jsonb;
 who text; supervisor_ok boolean; manager boolean; sid uuid; till public.pos_till_shifts%ROWTYPE;
 evt public.pos_till_log%ROWTYPE; job public.pos_till_cases%ROWTYPE;
 style jsonb; stamp text; breakdown jsonb; expected bigint; counted bigint; rec jsonb;
 parts jsonb; repl jsonb; diff bigint; original uuid; ret uuid; dest uuid; doc jsonb; lin jsonb; src record;
 units integer; quality text; target uuid; memo text; hist jsonb; newitem jsonb; orig_line jsonb;
BEGIN
 SELECT role::text INTO STRICT who FROM public.profiles WHERE id=actor_id AND is_active FOR SHARE;
 manager:=who IN ('owner','admin');
 supervisor_ok:=manager OR who='operational_manager';
 IF who IS NULL OR who NOT IN ('owner','admin','operational_manager','warehouse_manager','warehouse_staff')
   OR (supervisor_ok AND public.wms_v675_financial_read() IS NOT TRUE) THEN RAISE EXCEPTION 'Akses POS ditolak'; END IF;
 SELECT c.warehouse_id INTO STRICT wh FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active FOR SHARE OF c,w;
 PERFORM public.wms_assert_warehouse_active(wh);
 IF public.wms_can_operate(wh) IS NOT TRUE THEN RAISE EXCEPTION 'Akses STORE ditolak'; END IF;
 IF NOT manager THEN
   PERFORM 1 FROM public.wms_staff_warehouses sw WHERE sw.profile_id=actor_id AND sw.warehouse_id=wh FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Penugasan STORE wajib'; END IF;
 END IF;
 SELECT * INTO STRICT cfg FROM public.pos_store_control WHERE singleton FOR SHARE;
 SELECT * INTO till FROM public.pos_till_shifts t WHERE t.cashier=actor_id AND t.wh_id=wh AND t.closed IS NULL;
 sid:=till.id;
 SELECT s.style INTO style FROM public.pos_till_settings s WHERE s.wh_id=wh;
 style:=coalesce(style,'{"logo":true,"header":"OFFLINE STORE","footer":"Terima kasih sudah belanja!"}'::jsonb);
 IF op='access' THEN RETURN jsonb_build_object('store',wh,'sales',cfg.sales,'staff_payments',cfg.sales AND cfg.staff_payments,
 'crm',cfg.crm AND supervisor_ok,'loyalty',cfg.loyalty AND supervisor_ok,'earn_step',cfg.earn_step,'redeem_value',cfg.redeem_value,
 'manager',manager,'supervisor',supervisor_ok,'shift',sid,'style',style,'reversals',cfg.sales AND cfg.store_reversals); END IF;
 IF (p->>'store')::uuid IS DISTINCT FROM wh THEN RAISE EXCEPTION 'Gudang berubah'; END IF;
 IF op IN ('find','create','join') AND NOT supervisor_ok THEN RAISE EXCEPTION 'CRM terkunci'; END IF;
 IF op='history' THEN
   RETURN (SELECT coalesce(jsonb_agg(h.outcome ORDER BY h.at_time DESC),'[]') FROM
     (SELECT e.outcome,e.at_time FROM public.pos_till_log e WHERE e.wh_id=wh AND (supervisor_ok OR e.actor_id=auth.uid())
      AND e.action IN ('checkout','execute','close') AND (nullif(p->>'id','') IS NULL OR e.id=(p->>'id')::uuid)
      ORDER BY e.at_time DESC LIMIT 50) h);
 END IF;
 IF op='queue' THEN
   RETURN (SELECT coalesce(jsonb_agg(to_jsonb(c)-'requester'-'supervisor'||jsonb_build_object('mine',c.requester=actor_id,'method',s.receipt->>'method')),'[]')
     FROM public.pos_till_cases c JOIN public.pos_store_sales s ON s.request_id=c.sale_id
     WHERE s.warehouse_id=wh AND (supervisor_ok OR c.requester=actor_id) AND c.status IN ('Menunggu','Disetujui'));
 END IF;
 IF op='racks' THEN
   RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('location',l.id,'rack',l.code,'qc',upper(a.area_type::text)) ORDER BY l.code),'[]')
    FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id WHERE a.warehouse_id=wh AND a.is_active AND l.is_active AND upper(a.area_type::text) IN ('NORMAL','DEFECT','REJECT'));
 END IF;
 IF op IN ('status','open','close','request','approve','decline','execute','settings','checkout','summary') THEN
   IF op<>'summary' THEN
     req:=(p->>'request')::uuid;
     IF req IS NULL THEN RAISE EXCEPTION 'Request wajib'; END IF;
     stamp:=encode(sha256(convert_to(p::text,'UTF8')),'hex');
     IF op='status' THEN
       IF NOT pg_try_advisory_xact_lock(hashtextextended('pos:'||req::text,0)) THEN RETURN '{"status":"unknown"}'; END IF;
     ELSE
       PERFORM pg_advisory_xact_lock(hashtextextended('pos:'||req::text,0));
     END IF;
     SELECT * INTO evt FROM public.pos_till_log e WHERE e.id=req;
     IF FOUND THEN
       IF evt.actor_id<>actor_id OR evt.wh_id<>wh OR evt.action IS DISTINCT FROM (CASE WHEN op='status' THEN p->>'action' ELSE op END)
          OR evt.fingerprint IS DISTINCT FROM (CASE WHEN op='status' THEN encode(sha256(convert_to((p->'payload')::text,'UTF8')),'hex') ELSE stamp END)
       THEN RAISE EXCEPTION 'Konflik request'; END IF;
       RETURN evt.outcome;
     END IF;
     IF op='status' THEN RETURN '{"status":"unknown"}'; END IF;
   END IF;
   IF op='settings' THEN
     style:=p->'style';
     IF NOT manager OR jsonb_typeof(style->'logo') IS DISTINCT FROM 'boolean' OR jsonb_typeof(style->'header') IS DISTINCT FROM 'string'
       OR jsonb_typeof(style->'footer') IS DISTINCT FROM 'string' OR length(style->>'header') NOT BETWEEN 1 AND 48 OR length(style->>'footer')>100
       OR (style ? 'bits' AND (jsonb_typeof(style->'bits') IS DISTINCT FROM 'string'
          OR octet_length(style->>'bits')<>6144 OR (style->>'bits') COLLATE "C" ~ '[^0-9a-f]'
          OR style->>'bits' ~ '^(0+|f+)$'))
       OR style-ARRAY['logo','header','footer','bits']::text[]<>'{}' THEN RAISE EXCEPTION 'Pengaturan ditolak'; END IF;
     INSERT INTO public.pos_till_settings VALUES(wh,style,actor_id,clock_timestamp())
       ON CONFLICT(wh_id) DO UPDATE SET style=excluded.style,editor=excluded.editor,changed=excluded.changed;
     result:=jsonb_build_object('style',style);
   ELSE
     IF op<>'summary' THEN
       IF NOT cfg.sales THEN RAISE EXCEPTION 'Pilot terkunci'; END IF;
       PERFORM public.wms_require_live();
     END IF;
     IF op='open' THEN
       sid:=req;
       INSERT INTO public.pos_till_shifts(id,wh_id,cashier,float_cash) VALUES(req,wh,actor_id,(p->>'cash')::bigint);
       result:=jsonb_build_object('shift',sid,'cash',(p->>'cash')::bigint);
     ELSIF op NOT IN ('approve','decline') THEN
       SELECT * INTO STRICT till FROM public.pos_till_shifts t WHERE t.id=(p->>'shift')::uuid AND t.cashier=actor_id AND t.wh_id=wh AND t.closed IS NULL FOR UPDATE;
       sid:=till.id;
     END IF;
     IF op IN ('close','summary') THEN
       SELECT jsonb_object_agg(k,coalesce(z.n,0)) INTO breakdown FROM unnest(ARRAY['Tunai','QRIS','Debit','Kredit']) k
         LEFT JOIN (SELECT e.tender,sum(e.net) n FROM public.pos_till_log e WHERE e.shift_id=sid GROUP BY e.tender) z ON z.tender=k;
       expected:=till.float_cash+(breakdown->>'Tunai')::bigint;
       result:=jsonb_build_object('shift',sid,'opened',till.opened,'float',till.float_cash,'expected',expected,'net',breakdown);
       IF op='summary' THEN RETURN result; END IF;
       counted:=(p->>'cash')::bigint;
       IF counted IS NULL OR counted NOT BETWEEN 0 AND 9007199254740991 OR p->'summary' IS DISTINCT FROM result
         OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Periksa rekonsiliasi'; END IF;
       result:=result||jsonb_build_object('counted',counted,'difference',counted-expected);
       UPDATE public.pos_till_shifts SET closed=clock_timestamp(),reconciliation=result WHERE id=sid;
     END IF;
     IF op IN ('request','approve','decline','execute') THEN
       IF NOT cfg.store_reversals OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Koreksi terkunci'; END IF;
       IF op='request' THEN target:=(p->>'sale')::uuid;
       ELSE
         SELECT c.* INTO STRICT job FROM public.pos_till_cases c JOIN public.pos_store_sales s ON c.sale_id=s.request_id
           WHERE c.id=(p->>'case')::uuid AND s.warehouse_id=wh FOR UPDATE OF c;
         target:=job.sale_id;
       END IF;
       SELECT * INTO STRICT old FROM public.pos_store_sales s WHERE s.request_id=target AND s.warehouse_id=wh FOR UPDATE;
       doc:=old.receipt;
       IF op IN ('approve','decline') THEN
         IF NOT supervisor_ok OR job.requester=actor_id OR job.status<>'Menunggu' THEN RAISE EXCEPTION 'Supervisor berbeda wajib'; END IF;
         UPDATE public.pos_till_cases SET supervisor=actor_id,decided=clock_timestamp(),status=CASE WHEN op='approve' THEN 'Disetujui' ELSE 'Ditolak' END WHERE id=job.id;
         result:=jsonb_build_object('case',job.id);
       ELSE
         IF coalesce((doc->>'earned')::bigint,0)<>0 OR coalesce((doc->>'spent')::bigint,0)<>0 OR old.customer IS NOT NULL
          OR doc->>'method' NOT IN ('Tunai','QRIS','Debit','Kredit') THEN RAISE EXCEPTION 'Kebijakan member belum tersedia'; END IF;
         IF op='request' THEN
           IF (old.actor<>actor_id AND NOT supervisor_ok) OR p->>'reason' IS NULL OR p->>'reason' NOT IN ('Ukuran','Kondisi','Salah transaksi','Berubah pikiran')
             OR p->>'kind' IS NULL OR p->>'kind' NOT IN ('Void','Retur','Tukar') THEN RAISE EXCEPTION 'Permintaan ditolak'; END IF;
           memo:=p->>'kind';
           IF memo='Void' THEN
             SELECT jsonb_agg(jsonb_build_object('movement',x->>'movement','qty',x->'qty','location',x->'location','qc','NORMAL')) INTO parts FROM jsonb_array_elements(doc->'lines') x;
           ELSE parts:=p->'parts'; END IF;
           IF memo='Tukar' THEN repl:=p->'replacement'; END IF;
         ELSE
           IF job.requester<>actor_id OR job.supervisor IS NULL OR job.supervisor=actor_id OR job.status<>'Disetujui'
             OR p->'physical' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Belum disetujui atau belum diterima'; END IF;
           memo:=job.kind;parts:=job.parts;repl:=job.replacement;
         END IF;
         IF jsonb_typeof(parts) IS DISTINCT FROM 'array' OR jsonb_array_length(parts) NOT BETWEEN 1 AND 100
           OR EXISTS(SELECT FROM jsonb_array_elements(parts) x GROUP BY x->>'movement' HAVING count(*)>1)
           OR (memo='Tukar' AND jsonb_array_length(parts)<>1) THEN RAISE EXCEPTION 'Baris tidak sah'; END IF;
         diff:=0; rec:='[]';
         FOR lin IN SELECT value FROM jsonb_array_elements(parts) ORDER BY value->>'movement' LOOP
           SELECT x INTO STRICT orig_line FROM jsonb_array_elements(doc->'lines') x WHERE x->>'movement'=lin->>'movement';
           SELECT m.id INTO STRICT original FROM public.stock_movements m
             JOIN public.locations l ON l.id=m.from_location_id JOIN public.stock_areas a ON a.id=l.area_id
             WHERE m.movement_no=(orig_line->>'movement')::bigint AND m.reference_no='POS-'||target::text
              AND m.movement_type='outbound' AND m.sales_channel='Offline Store' AND m.transaction_type='sale'
              AND m.variant_id=(orig_line->>'variant')::uuid AND m.from_location_id=(orig_line->>'location')::uuid
              AND a.warehouse_id=wh AND m.quantity=(orig_line->>'qty')::int FOR UPDATE OF m;
           units:=(lin->>'qty')::int;quality:=lin->>'qc';dest:=(lin->>'location')::uuid;
           IF units IS NULL OR units<1 OR units+(SELECT coalesce(sum(z.units),0) FROM public.pos_till_returns z WHERE z.original_id=original)>(orig_line->>'qty')::int
             OR quality IS NULL OR quality NOT IN ('NORMAL','DEFECT','REJECT') OR (memo='Void' AND dest<>(orig_line->>'location')::uuid)
             THEN RAISE EXCEPTION 'Sisa tidak cukup'; END IF;
           SELECT l.code INTO STRICT proof FROM public.locations l JOIN public.stock_areas a ON a.id=l.area_id
             WHERE l.id=dest AND l.is_active AND a.is_active AND a.warehouse_id=wh AND upper(a.area_type::text)=quality FOR SHARE OF l,a;
           diff:=diff-units*(orig_line->>'price')::bigint;
           rec:=rec||jsonb_build_array(orig_line||jsonb_build_object('qty',units,'qc',quality,'location',dest,'destination',proof));
           IF op='execute' THEN
             -- STORE-only counterpart of v65 stock pair. Standard inventory and movement triggers remain active.
             PERFORM 1 FROM public.product_variants v JOIN public.products b ON b.id=v.product_id WHERE v.id=(orig_line->>'variant')::uuid AND v.is_active AND b.is_active FOR SHARE OF v,b;
             IF NOT FOUND THEN RAISE EXCEPTION 'SKU tidak aktif'; END IF;
             INSERT INTO public.inventory(variant_id,location_id,qty_on_hand,updated_at) VALUES((orig_line->>'variant')::uuid,dest,units,clock_timestamp())
             ON CONFLICT(variant_id,location_id) DO UPDATE SET qty_on_hand=public.inventory.qty_on_hand+excluded.qty_on_hand,updated_at=clock_timestamp();
             INSERT INTO public.stock_movements(movement_type,variant_id,to_location_id,quantity,reason,reference_no,notes,created_by)
              VALUES('return_in',(orig_line->>'variant')::uuid,dest,units,'Return customer','STORE-'||job.id::text,memo||' POS '||target::text,actor_id) RETURNING id INTO ret;
             INSERT INTO public.pos_till_returns VALUES(ret,job.id,original,units,quality);
           END IF;
         END LOOP;
         IF memo='Tukar' THEN
           SELECT i.variant_id,i.location_id,i.qty_on_hand,v.selling_price,v.sku,b.name,l.code INTO STRICT src
            FROM public.inventory i JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
            JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
            WHERE i.variant_id=(repl->>'variant')::uuid AND i.location_id=(repl->>'location')::uuid AND a.warehouse_id=wh
            AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL' AND l.is_active AND a.is_active AND v.is_active AND b.is_active
            AND NOT coalesce(v.is_non_sale,false) AND v.selling_price BETWEEN 1 AND 1000000000 AND v.selling_price=trunc(v.selling_price)
            AND v.selling_price=(repl->>'price')::numeric AND i.qty_on_hand>=units AND v.id<>(orig_line->>'variant')::uuid FOR UPDATE OF i FOR SHARE OF l,a,v,b;
           diff:=diff+units*src.selling_price::bigint;
           newitem:=jsonb_build_object('variant',src.variant_id,'location',src.location_id,'price',src.selling_price,'qty',units,'sku',src.sku,'product',src.name,'rack',src.code);
           IF op='execute' THEN
             SELECT * INTO STRICT moved FROM public.post_outbound_transaction(src.variant_id,src.location_id,units,'STORE-X-'||job.id::text,'sale','Offline Store',0,'Tukar POS');
             IF moved.new_movement_no IS NULL OR moved.source_qty_after IS DISTINCT FROM src.qty_on_hand-units THEN RAISE EXCEPTION 'Stok berubah'; END IF;
             newitem:=newitem||jsonb_build_object('movement',moved.new_movement_no::text);
           END IF;
         END IF;
         IF op='request' THEN
           INSERT INTO public.pos_till_cases(id,sale_id,requester,kind,reason,parts,replacement,delta)
            VALUES(req,target,actor_id,memo,p->>'reason',rec,newitem,diff);
           result:=jsonb_build_object('case',req,'delta',diff);
         ELSE
           IF job.delta<>diff OR (p->>'delta')::bigint IS DISTINCT FROM diff OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
            OR job.parts IS DISTINCT FROM rec OR job.replacement IS DISTINCT FROM (newitem-'movement') THEN RAISE EXCEPTION 'Periksa selisih'; END IF;
           pay:=doc->>'method';
           IF diff<>0 AND pay<>'Tunai' THEN
             proof:=p->>'evidence';
             IF NOT cfg.staff_payments OR proof IS NULL OR proof COLLATE "C" !~ '^[A-Z0-9]{8,32}$' OR proof !~ '[A-Z]' OR proof !~ '[0-9]' OR proof ~ '[0-9]{7}' THEN RAISE EXCEPTION 'Bukti wajib'; END IF;
             INSERT INTO public.pos_store_evidence(ref,warehouse_id,method,amount,verified_at,source,verified_by_staff,card_type)
              VALUES(proof,wh,CASE WHEN pay='QRIS' THEN pay ELSE 'Kartu' END,abs(diff),clock_timestamp(),'staff',actor_id,CASE WHEN pay<>'QRIS' THEN pay END);
           END IF;
           result:=jsonb_build_object('sale',target,'case',job.id,'kind',memo,'delta',diff,'method',pay,'lines',rec,'replacement',newitem,'style',style,'manual',true);
         END IF;
       END IF;
     END IF;
   END IF;
   IF op<>'checkout' THEN
     result:=result||jsonb_build_object('request',req,'action',op,'time',clock_timestamp(),'operator',left(actor_id::text,8));
     INSERT INTO public.pos_till_log(id,wh_id,actor_id,shift_id,action,fingerprint,outcome,tender,net)
      VALUES(req,wh,actor_id,sid,op,stamp,result,pay,CASE WHEN op='execute' THEN diff ELSE 0 END);
     IF op='execute' THEN UPDATE public.pos_till_cases SET status='Selesai',completion=req WHERE id=job.id; END IF;
     RETURN result;
   END IF;
 END IF;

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
 IF NOT supervisor_ok AND (cust IS NOT NULL OR coalesce((p->>'redeem')::bigint,0)<>0) THEN RAISE EXCEPTION 'CRM terkunci'; END IF;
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
   SELECT i.variant_id,i.location_id,i.qty_on_hand,v.selling_price,b.name,v.sku,v.color,v.size,l.code INTO STRICT item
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
   receipt_lines:=receipt_lines||jsonb_build_array(jsonb_build_object('movement',moved.new_movement_no::text,'variant',item.variant_id,'location',item.location_id,
    'qty',amount,'price',item.selling_price,'sku',item.sku,'size',item.size,'color',item.color,'product',item.name,'rack',item.code));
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
 IF (p->>'paid') !~ '^[0-9]+$' OR (p->>'total') !~ '^[0-9]+$' THEN RAISE EXCEPTION 'Rupiah harus bulat'; END IF;
 IF p ? 'payment_source' THEN
   proof:=p->>'evidence';
   IF p->>'payment_source' IS DISTINCT FROM 'staff' OR NOT cfg.staff_payments
      OR pay IS NULL OR pay NOT IN ('QRIS','Debit','Kredit') OR paid<>total OR total<=0
      OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR proof IS NULL OR jsonb_typeof(p->'evidence')<>'string'
      OR proof COLLATE "C" !~ '^[A-Z0-9]{8,32}$' OR proof !~ '[A-Z]' OR proof !~ '[0-9]' OR proof ~ '[0-9]{7}'
      OR p - ARRAY['request','shift','store','customer','redeem','earn_step','redeem_value','total','paid','confirmed','payment_source','method','evidence','lines']::text[] <> '{}'::jsonb
      OR EXISTS (SELECT FROM jsonb_array_elements(p->'lines') AS x WHERE x - ARRAY['variant','location','price','qty']::text[] <> '{}'::jsonb)
   THEN RAISE EXCEPTION 'Konfirmasi staf tidak sah'; END IF;
   INSERT INTO public.pos_store_evidence(ref,warehouse_id,method,amount,verified_at,source,verified_by_staff,card_type)
   VALUES(proof,wh,CASE WHEN pay='QRIS' THEN pay ELSE 'Kartu' END,total,clock_timestamp(),'staff',actor_id,
          CASE WHEN pay<>'QRIS' THEN pay END);
 ELSIF pay='Tunai' AND p->'confirmed'='true'::jsonb AND p->>'evidence' IS NULL THEN NULL;
 ELSIF supervisor_ok AND pay IN ('QRIS','Kartu') AND paid=total THEN
   SELECT ref INTO STRICT proof FROM public.pos_store_evidence e WHERE e.source='legacy' AND ref=p->>'evidence' AND warehouse_id=wh AND method=pay AND e.amount=total FOR UPDATE;
 ELSE RAISE EXCEPTION 'Bukti pembayaran belum sah'; END IF;
 result:=jsonb_build_object('request',req,'gross',gross,'spent',spend,'earned',earned,'balance',points,'total',total,'change',paid-total,'lines',receipt_lines);
 IF p->>'payment_source'='staff' THEN
   result:=result||jsonb_build_object('method',pay,'payment_source','staff');
 END IF;
 result:=result||jsonb_build_object('style',style,'time',clock_timestamp(),'operator',left(actor_id::text,8),'shift',sid,
    'method',pay,'paid',paid,'action','checkout');
 INSERT INTO public.pos_till_log(id,wh_id,actor_id,shift_id,action,fingerprint,outcome,tender,net)
 VALUES(req,wh,actor_id,sid,op,stamp,result,pay,total);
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


