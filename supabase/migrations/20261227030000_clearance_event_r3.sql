BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='45s';
-- R3 is a preparation-only release. Never activate or provision event during migration.
DO $guard$ BEGIN
 IF EXISTS(SELECT 1 FROM public.ce_gate WHERE enabled)
 OR EXISTS(SELECT 1 FROM public.ce_log) OR EXISTS(SELECT 1 FROM public.ce_rack) OR EXISTS(SELECT 1 FROM public.ce_shift)
 OR md5(pg_get_functiondef('public.wms_event_p0(text,jsonb)'::regprocedure))<>'0693440901bae915901d5153dd7b9083'
 OR md5(pg_get_functiondef('public.wms_clearance(text,jsonb)'::regprocedure))<>'c880166be5b3e44167c312027da0b4d6'
 OR md5(pg_get_functiondef('public.ce_guard()'::regprocedure))<>'471085737c2ce6eadb8d8581b4a7d4da'
 THEN RAISE EXCEPTION 'Clearance R2 baseline or existing operational data requires review'; END IF;
END $guard$;
CREATE TABLE public.ce_r3_mode(event uuid PRIMARY KEY REFERENCES public.pos_event_p0,phase text NOT NULL CHECK(phase IN ('prepared','active','closing','closed')),cashiers uuid[] NOT NULL CHECK(cardinality(cashiers)=2 AND cashiers[1]<>cashiers[2]),prior jsonb,created_by uuid NOT NULL,activated_by uuid,closed_by uuid,activated_at timestamptz,closed_at timestamptz);
CREATE TABLE public.ce_r3_label(event uuid REFERENCES public.pos_event_p0,variant uuid REFERENCES public.product_variants,qc text CHECK(qc IN ('NORMAL','DEFECT')),barcode text NOT NULL UNIQUE,PRIMARY KEY(event,variant,qc));
CREATE TABLE public.ce_r3_attempt(request uuid PRIMARY KEY,event uuid NOT NULL REFERENCES public.pos_event_p0,actor uuid NOT NULL,shift uuid NOT NULL REFERENCES public.ce_shift,draft jsonb NOT NULL,state text NOT NULL CHECK(state IN ('prepared','paid_pending','posted','cancelled')),result jsonb,error_code text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),decided_by uuid);
CREATE UNIQUE INDEX ce_r3_attempt_one ON public.ce_r3_attempt(event,actor) WHERE state IN ('prepared','paid_pending');
CREATE TABLE public.ce_r3_counter(day date PRIMARY KEY,last_no integer NOT NULL CHECK(last_no>0));
CREATE TABLE public.ce_r3_audit(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event uuid NOT NULL REFERENCES public.pos_event_p0,actor uuid NOT NULL,action text NOT NULL,detail jsonb NOT NULL,stamp timestamptz DEFAULT clock_timestamp());
DO $acl$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['ce_r3_mode','ce_r3_label','ce_r3_attempt','ce_r3_counter','ce_r3_audit'] LOOP
 EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated,service_role',t);
END LOOP; END $acl$;
CREATE OR REPLACE VIEW public.ce_available WITH(security_invoker=true) AS
 SELECT r.event,r.rack location,l.code rack,r.qc,v.id variant,v.sku,lab.barcode,b.name product,v.color,v.size,x.master,x.price,i.qty_on_hand qty
 FROM public.ce_rack r JOIN public.pos_event_p0 e ON r.event=e.id
 CROSS JOIN LATERAL jsonb_to_recordset(e.lines) x(id uuid,sku text,qc text,master bigint,price bigint)
 JOIN public.product_variants v ON v.id=x.id AND v.sku=x.sku AND v.selling_price=x.master
 JOIN public.products b ON b.id=v.product_id
 JOIN public.ce_r3_label lab ON lab.event=e.id AND lab.variant=v.id AND lab.qc=x.qc
 JOIN public.locations l ON l.id=r.rack JOIN public.stock_areas a ON a.id=l.area_id
 JOIN public.inventory i ON i.location_id=l.id AND i.variant_id=v.id
 WHERE x.qc=r.qc AND upper(a.area_type::text)=r.qc AND a.warehouse_id=e.wh AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false) AND l.is_active AND a.is_active;
-- The two established public entry points are redefined from their exact approved R2 source below.
CREATE OR REPLACE FUNCTION public.wms_event_p0(op text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'Asia/Jakarta'
AS $function$
DECLARE uid uuid:=auth.uid(); scope_data jsonb; w uuid; boss boolean; batch public.pos_event_p0%ROWTYPE;
 arr jsonb; n integer; matched integer; gross bigint; alloc jsonb; t timestamptz; token text;
BEGIN
 IF uid IS NULL OR op IS NULL OR op NOT IN ('catalog','list','submit','detail','approve','reject','stop') THEN RAISE EXCEPTION 'denied'; END IF;
 PERFORM 1 FROM public.pos_store_control WHERE singleton AND NOT loyalty FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'pilot only'; END IF;

  IF (p->>'actor')::uuid IS DISTINCT FROM uid THEN RAISE EXCEPTION 'session'; END IF;
  scope_data:=public.wms_pos_promo_pilot('list','{}'::jsonb);
 w:=(scope_data->>'store')::uuid;boss:=coalesce((scope_data->>'boss')::boolean,false);
 IF w IS NULL OR w IS DISTINCT FROM (p->>'store')::uuid THEN RAISE EXCEPTION 'store'; END IF;
 IF op='catalog' THEN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'model',b.id,'name',b.name,'sku',v.sku,'master',v.selling_price,
   'regular',c.id IS NOT NULL) ORDER BY v.sku),'[]'::jsonb)
   FROM public.product_variants v JOIN public.products b ON b.id=v.product_id
   LEFT JOIN public.pos_promo_catalog c ON c.id=v.id AND c.wh=w
   WHERE v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false) AND length(trim(v.sku))>0
    AND v.selling_price BETWEEN 1 AND 1000000000 AND v.selling_price=trunc(v.selling_price)
    );
 END IF;
 IF op='list' THEN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'name',e.name,'starts',to_char(e.starts,'DD Mon YYYY HH24:MI'),
   'ends',to_char(e.ends,'DD Mon YYYY HH24:MI'),'size',jsonb_array_length(e.lines),'state',e.state,'mine',e.author=uid) ORDER BY e.starts DESC),'[]'::jsonb)
   FROM public.pos_event_p0 e WHERE e.wh=w AND (e.author=uid OR boss));
 END IF;
 IF op IN ('approve','stop','reject') THEN
  IF NOT boss THEN RAISE EXCEPTION 'owner/admin only'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('event-p0:'||w,0));
 END IF;
 IF op<>'submit' THEN
  SELECT * INTO STRICT batch FROM public.pos_event_p0 e WHERE e.wh=w AND e.id=(p->>'id')::uuid FOR SHARE;
 END IF;
 t:=clock_timestamp();
 IF op='detail' AND (boss OR batch.author=uid) THEN RETURN batch.lines; END IF;
 IF op='stop' AND batch.state='approved' THEN
  IF EXISTS(SELECT FROM public.ce_r3_mode WHERE event=batch.id) THEN RAISE EXCEPTION 'Gunakan penutupan event resmi';END IF;
  IF EXISTS(SELECT FROM public.ce_shift WHERE event=batch.id AND closed IS NULL) THEN RAISE EXCEPTION 'shift';END IF; UPDATE public.pos_event_p0 SET state='inactive' WHERE id=batch.id;RETURN '{}';
 END IF;
 IF op IN ('approve','reject') THEN
  IF batch.state<>'submitted' OR batch.author=uid THEN RAISE EXCEPTION 'review';END IF;
  IF op='reject' THEN UPDATE public.pos_event_p0 SET state='rejected',reviewer=uid WHERE id=batch.id;RETURN '{}';END IF;
  arr:=batch.lines;
 ELSIF op='submit' THEN
  IF coalesce(p->>'starts','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$' OR coalesce(p->>'ends','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$' THEN RAISE EXCEPTION 'period';END IF;
  batch.starts:=(p->>'starts')::timestamptz;batch.ends:=(p->>'ends')::timestamptz;
  arr:=p->'lines';
 ELSE RAISE EXCEPTION 'denied'; END IF;
 IF batch.ends<=t OR batch.ends<=batch.starts OR jsonb_typeof(arr) IS DISTINCT FROM 'array' OR jsonb_array_length(arr) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'invalid';END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(arr) j WHERE jsonb_typeof(j->'price') IS DISTINCT FROM 'number' OR jsonb_typeof(j->'master') IS DISTINCT FROM 'number' OR j->'eligible' IS DISTINCT FROM 'true'::jsonb OR j-ARRAY['id','sku','master','qc','price','eligible']<>'{}'::jsonb) THEN RAISE EXCEPTION 'schema';END IF;
 SELECT count(DISTINCT (x.id,x.qc)) INTO n FROM jsonb_to_recordset(arr) x(id uuid,sku text,qc text,price numeric,master numeric)
 JOIN public.product_variants v ON v.id=x.id AND x.sku=v.sku JOIN public.products b ON b.id=v.product_id
 WHERE v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false) AND v.selling_price=x.master AND x.master=trunc(x.master)
 AND x.master BETWEEN 1 AND 1000000000 AND x.price BETWEEN 1 AND x.master-1 AND x.price=trunc(x.price)
 AND x.qc IN ('NORMAL','DEFECT');
 IF EXISTS(SELECT FROM jsonb_to_recordset(arr) x(sku text,price numeric,id uuid) GROUP BY upper(trim(x.sku)) HAVING count(distinct x.id)>1) THEN RAISE EXCEPTION 'SKU ambigu'; END IF;
 IF n<>jsonb_array_length(arr) THEN RAISE EXCEPTION 'catalog or stock';END IF;
 IF op='submit' THEN
 INSERT INTO public.pos_event_p0(wh,author,name,starts,ends,lines) VALUES(w,uid,btrim(p->>'name'),batch.starts,batch.ends,arr);
 ELSE
 IF EXISTS(SELECT FROM public.pos_event_p0 e WHERE e.wh=w AND e.state='approved' AND e.starts<batch.ends AND batch.starts<e.ends) THEN RAISE EXCEPTION 'overlap'; END IF;
 UPDATE public.pos_event_p0 SET state='approved',reviewer=uid WHERE id=batch.id;
 END IF;RETURN '{}';
END;$function$;

CREATE OR REPLACE FUNCTION public.wms_clearance(op text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'Asia/Jakarta'
AS $function$
declare
 u uuid:=auth.uid(); eid uuid:=(p->>'id')::uuid; req uuid:=(p->>'request')::uuid; a jsonb; e public.pos_event_p0; s public.ce_shift; old public.ce_log;
 boss boolean; live boolean; outp jsonb; j jsonb; v public.ce_available; items jsonb:='[]'; moves jsonb:='[]'; total bigint:=0; paid bigint:=0; cash bigint:=0;
 n int; receipt_n integer; receipt_day date; mv uuid; target uuid:=(p->>'target')::uuid; z record; incoming record; t timestamptz;
begin
 perform public.wms_require_live();
 a:=public.wms_pos_store_v1('access','{}'); boss:=coalesce((a->>'manager')::boolean,false);
 if u is null or op is null or jsonb_typeof(p) is distinct from 'object' or (p->>'store')::uuid is distinct from (a->>'store')::uuid then raise exception 'scope';end if;
 if op not in ('receive','report') then
  perform 1 from public.pos_store_control where singleton and not sales and not promo_live and not loyalty and not staff_payments for share;
  if not found then raise exception 'mode';end if;
 end if;
 select * into strict e from public.pos_event_p0 where id=eid and wh=(a->>'store')::uuid for share;
 perform pg_advisory_xact_lock(hashtextextended('ce:'||u,0));
 select * into s from public.ce_shift where actor=u and closed is null for update;
 if s.id is not null and s.event<>eid then raise exception 'shift';end if;
 if req is not null then
  perform pg_advisory_xact_lock(hashtextextended('ce:req:'||req,0));
  select * into old from public.ce_log where ce_log.req=(p->>'request')::uuid;
  if found then
   if old.actor<>u or old.event<>eid or (op<>'status' and (old.action<>op or old.body<>p)) then raise exception 'request';end if;
   return old.result;
  end if;
 end if;
 if op='status' then return '{"unknown":true}';end if;
 perform 1 from public.ce_gate where event=eid and enabled for share;
 live:=found and e.state='approved' and ((clock_timestamp()>=e.starts and clock_timestamp()<e.ends) OR (op='checkout' AND EXISTS(SELECT FROM public.ce_r3_attempt x WHERE x.request=req AND x.event=eid AND x.actor=u AND x.state='paid_pending' AND x.draft-ARRAY['paid','method','edc']=p)));
 if op='desk' then return jsonb_build_object('active',live,'boss',boss,'shift',s.id,'summary',public.ce_summary(s.id),'name',e.name,
 'holds',(select coalesce(jsonb_agg(h.id),'[]') from public.ce_hold h join public.ce_log b on b.req=h.id where b.shift_id=s.id and h.used is null),
 'receipts',(select coalesce(jsonb_agg(b.result||jsonb_build_object('void_status',CASE WHEN EXISTS(SELECT FROM public.ce_void cv WHERE cv.sale=b.req AND cv.approved IS NOT NULL) THEN 'Selesai' WHEN EXISTS(SELECT FROM public.ce_void cv WHERE cv.sale=b.req) THEN 'Menunggu' ELSE NULL END) order by b.stamp desc),'[]') from public.ce_log b where b.actor=u and b.event=eid and b.action='checkout'),
 'pending',(select coalesce(jsonb_agg(jsonb_build_object('sale',c.sale,'reason',d.body->>'reason','amount',b.result->'total','methods',b.result->'payments')),'[]') from public.ce_void c join public.ce_log b on b.req=c.sale join public.ce_log d on d.req=c.asked where b.event=eid and c.approved is null and (boss or b.actor=u)));end if;
 if op='report' and boss then
 return jsonb_build_object('omzet',(select coalesce(sum(net),0) from public.ce_log join public.ce_tender using(req) where event=eid),'target',75000000,
 'shifts',(select coalesce(jsonb_agg(public.ce_summary(id)||jsonb_build_object('actor',coalesce((SELECT to_jsonb(pp)->>'full_name' FROM public.profiles pp WHERE pp.id=ce_shift.actor),actor::text),'counted',counted)),'[]') from public.ce_shift where event=eid),
 'stock',(select coalesce(jsonb_agg(jsonb_build_object('sku',pv.sku,'qc',r.qc,'rack',l.code,'qty',i.qty_on_hand)),'[]') from public.ce_rack r join public.locations l on l.id=r.rack join public.inventory i on i.location_id=r.rack join public.product_variants pv on pv.id=i.variant_id where r.event=eid));end if;
 if op='search' and live and s.id is not null then return (select coalesce(jsonb_agg(to_jsonb(x) order by qc,rack),'[]') from public.ce_available x where event=eid and qty>0 and barcode=btrim(p->>'q') and length(btrim(p->>'q'))>0);end if;
 if op not in ('resume','quote') and req is null then raise exception 'request';end if;
 if op='receive' and boss and e.state='approved' and e.ends>clock_timestamp() then
  select r.*,b.variant_id,b.qty,d.id transfer,i.request_id inspection into strict incoming
  from public.ce_rack r join public.locations l on l.id=r.rack join public.stock_areas sa on sa.id=l.area_id
  join public.wms_interwarehouse_transfer_lines b on b.id=target and upper(b.qc::text)=r.qc
  join public.wms_interwarehouse_transfers d on d.id=b.transfer_id and d.destination_warehouse_id=e.wh and d.status='RECEIVED'
  join public.wms_warehouse_config w on w.warehouse_id=d.source_warehouse_id and w.warehouse_key='UTAMA'
  join public.wms_transfer_inspections_v63 i on i.transfer_id=d.id and i.outcome='RECEIVED'
  cross join lateral jsonb_to_recordset(i.payload) jn(line_id uuid,to_location_id uuid,actual_qty int,confirmed boolean)
  where r.event=eid and r.rack=(p->>'rack')::uuid and jn.line_id=target and jn.confirmed and jn.actual_qty=b.qty and jn.to_location_id=r.stage
  and sa.warehouse_id=e.wh and upper(sa.area_type::text)=r.qc and exists(select from jsonb_to_recordset(e.lines) k(id uuid,qc text) where k.id=b.variant_id and k.qc=r.qc) for share of d,b,i,r;
  n:=(p->>'qty')::int;
  if n is null or n<>incoming.qty or n<1 or p->'inspected' is distinct from 'true'::jsonb or (incoming.qc='NORMAL' and p->'slow' is distinct from 'true'::jsonb) then raise exception 'inspection';end if;
  insert into public.ce_pass values(target,req);
  insert into public.ce_permit values(txid_current(),incoming.rack,incoming.variant_id,n),(txid_current(),incoming.stage,incoming.variant_id,-n);
  outp:=public.wms_post_rack_transfer_v63(req,e.wh,jsonb_build_array(jsonb_build_object('variant_id',incoming.variant_id,'qty',n,'from_location_id',incoming.stage,'to_location_id',incoming.rack,'confirmed',true)),null,'Clearance')||jsonb_build_object('inspection',incoming.inspection,'held',incoming.qty-n);
  if exists(select from public.ce_permit where tx=txid_current()) then raise exception 'missing transfer';end if;
 elsif op='open' and live and s.id is null and p->>'cash' ~ '^[0-9]{1,12}$' then
  insert into public.ce_shift(id,actor,event,cash) values(req,u,eid,(p->>'cash')::bigint) returning * into s;
  outp:=jsonb_build_object('shift',s.id);
 elsif op='void' and boss and p->'confirmed'='true'::jsonb then
  select b.* into strict old from public.ce_log b join public.ce_void c on c.sale=b.req where c.sale=target and c.approved is null and b.actor<>u and b.event=eid for update of c;
  select * into strict s from public.ce_shift where id=old.shift_id and closed is null for update;
  update public.ce_void set approved=req where sale=target;
  for z in select * from public.ce_tender d where d.req=target loop
    insert into public.ce_tender values(req,z.kind,-z.net,null);
  end loop;
  for j in select value from jsonb_array_elements(old.result->'items') loop
   n:=(j->>'qty')::int;
   insert into public.ce_permit values(txid_current(),(j->>'location')::uuid,(j->>'variant')::uuid,n);
   update public.inventory set qty_on_hand=qty_on_hand+n,updated_at=now() where variant_id=(j->>'variant')::uuid and location_id=(j->>'location')::uuid;
   if not found then raise exception 'rack';end if;
   insert into public.stock_movements(movement_type,variant_id,to_location_id,quantity,reference_no,created_by,reason) values('inbound',(j->>'variant')::uuid,(j->>'location')::uuid,n,req::text,u,'Clearance void') returning id into mv;
   moves:=moves||jsonb_build_array(mv);
  end loop;
  outp:=jsonb_build_object('void',target,'moves',moves);
 else
  if s.id is null or (p->>'shift')::uuid is distinct from s.id then raise exception 'shift';end if;
  if op='close' and p->'summary'=public.ce_summary(s.id) and p->'confirmed'='true'::jsonb and p->>'counted' ~ '^[0-9]{1,12}$' then
   if exists(select from public.ce_hold h join public.ce_log b on b.req=h.id where b.shift_id=s.id and h.used is null) or exists(select from public.ce_void c join public.ce_log b on b.req=c.sale where b.shift_id=s.id and c.approved is null) then raise exception 'pending';end if;
   update public.ce_shift set closed=clock_timestamp(),counted=(p->>'counted')::bigint where id=s.id;
   outp:=public.ce_summary(s.id)||jsonb_build_object('difference',(p->>'counted')::bigint-(public.ce_summary(s.id)->>'expected')::bigint);
  elsif op='ask' and length(btrim(p->>'reason')) between 4 and 120 then
   insert into public.ce_void select target,(p->>'request')::uuid,null from public.ce_log where ce_log.req=target and shift_id=s.id and action='checkout';
   if not found then raise exception 'sale';end if;outp:='{"pending":true}';
  elsif op='cancel' then
   if target is not null then update public.ce_hold set used=req where id=target and used is null and exists(select from public.ce_log b where b.req=target and b.shift_id=s.id);if not found then raise exception 'hold';end if;end if;
   outp:='{"cancelled":true}';
  elsif op in ('hold','resume','checkout','quote') and live then
   if target is not null then
    select b.* into strict old from public.ce_hold h join public.ce_log b on b.req=h.id where h.id=target and h.used is null and b.shift_id=s.id for update of h;
    if op='resume' then p:=old.body;elsif op<>'checkout' or p->'lines' is distinct from old.body->'lines' then raise exception 'hold';end if;
   elsif op='resume' then raise exception 'hold';end if;
   if p-array['id','store','shift','request','target','lines','payments','total','confirmed','name','phone']::text[]<>'{}' or jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') not between 1 and 100 then raise exception 'lines';end if;
   for j in select value from jsonb_array_elements(p->'lines') order by value->>'variant',value->>'location' loop
    if j-array['variant','location','qty','price','qc','barcode','label']::text[]<>'{}' or j->'label' is distinct from 'true'::jsonb or coalesce(j->>'qty','') !~ '^[1-9][0-9]{0,4}$' then raise exception 'label';end if;
    select x.* into strict v from public.ce_available x join public.inventory i on i.variant_id=x.variant and i.location_id=x.location join public.product_variants pv on pv.id=x.variant join public.locations l on l.id=x.location join public.stock_areas ar on ar.id=l.area_id join public.products b on b.id=pv.product_id
    where x.event=eid and x.variant=(j->>'variant')::uuid and x.location=(j->>'location')::uuid and x.qc=j->>'qc' and x.price=(j->>'price')::bigint and x.barcode=j->>'barcode' and length(trim(x.barcode))>0 for update of i for share of pv,l,ar,b;
    n:=(j->>'qty')::int;
    if n>v.qty or exists(select from jsonb_to_recordset(items) k(variant uuid,location uuid) where k.variant=v.variant and k.location=v.location) then raise exception 'stock';end if;
    total:=total+n*v.price;
    items:=items||jsonb_build_array(to_jsonb(v)||jsonb_build_object('qty',n,'cut',v.master-v.price));
   end loop;
   if clock_timestamp()>=e.ends AND op<>'checkout' then raise exception 'expired';end if;
   outp:=jsonb_build_object('total',total,'items',items);
   if op in ('quote','resume') then return outp;end if;
   if op='hold' then insert into public.ce_hold values(req,null);
   else
    if p->'total' is distinct from to_jsonb(total) or p->'confirmed' is distinct from 'true'::jsonb or jsonb_typeof(p->'payments') is distinct from 'array' or jsonb_array_length(p->'payments')<>1 OR NOT EXISTS(SELECT FROM public.ce_r3_attempt x WHERE x.request=req AND x.event=eid AND x.actor=u AND x.state='paid_pending' AND x.draft-ARRAY['paid','method','edc']=p) then raise exception 'tender or prepare';end if;
    for j in select value from jsonb_array_elements(p->'payments') loop
     if coalesce(j->>'kind','') not in ('Tunai','QRIS','Debit BCA','Debit BNI','Kredit','Transfer') or coalesce(j->>'amount','') !~ '^[1-9][0-9]{0,12}$' then raise exception 'payment';end if;
     paid:=paid+(j->>'amount')::bigint;
     if j->>'kind'='Tunai' then cash:=(j->>'amount')::bigint;end if;
    end loop;
    if paid<total or paid-total>=cash and paid>total then raise exception 'total';end if;
    for j in select value from jsonb_array_elements(p->'payments') loop
     insert into public.ce_tender values(req,j->>'kind',(j->>'amount')::bigint-case when j->>'kind'='Tunai' then paid-total else 0 end,null);
    end loop;
    for v in select * from jsonb_populate_recordset(null::public.ce_available,items) loop
     insert into public.ce_permit values(txid_current(),v.location,v.variant,-v.qty);
     update public.inventory set qty_on_hand=qty_on_hand-v.qty,updated_at=now() where variant_id=v.variant and location_id=v.location and qty_on_hand>=v.qty;
     if not found then raise exception 'stock';end if;
     insert into public.stock_movements(movement_type,variant_id,from_location_id,quantity,reference_no,transaction_type,sales_channel,created_by,reason) values('outbound',v.variant,v.location,v.qty,req::text,'sale','Offline Store',u,'Clearance') returning id into mv;
     moves:=moves||jsonb_build_array(mv);
    end loop;
    if target is not null then update public.ce_hold set used=req where id=target;end if;
    receipt_day:=(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date;
    INSERT INTO public.ce_r3_counter(day,last_no) VALUES(receipt_day,1) ON CONFLICT(day) DO UPDATE SET last_no=public.ce_r3_counter.last_no+1 RETURNING last_no INTO receipt_n;
    outp:=outp||jsonb_build_object('request',req,'event',eid,'event_name',e.name,'actor',u,'cashier',coalesce(a->>'cashier_name',u::text),'receipt_no','POS-EVENT-'||to_char(receipt_day,'YYYYMMDD')||'-'||lpad(receipt_n::text,greatest(4,length(receipt_n::text)),'0'),'shift',s.id,'time',clock_timestamp(),'payments',p->'payments','change',paid-total,'moves',moves);
   end if;
  else raise exception 'denied';end if;
 end if;
 insert into public.ce_log values(req,eid,u,s.id,op,p,outp,clock_timestamp());
 return outp;
end$function$;

REVOKE ALL ON FUNCTION public.wms_clearance(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- Event stage is not regular sellable inventory, including direct checkout calls.
CREATE OR REPLACE FUNCTION public.ce_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE st uuid; d integer; phase text;
BEGIN
 IF tg_op<>'INSERT' AND EXISTS(SELECT FROM public.ce_rack WHERE rack=old.location_id OR stage=old.location_id)
  AND (tg_op='DELETE' OR new.location_id<>old.location_id OR new.variant_id<>old.variant_id) THEN RAISE EXCEPTION 'EVENT protected'; END IF;
 IF tg_op<>'DELETE' THEN
  d:=new.qty_on_hand-coalesce(old.qty_on_hand,0);
  IF EXISTS(SELECT FROM public.ce_rack WHERE rack=new.location_id) THEN
   DELETE FROM public.ce_permit WHERE tx=txid_current() AND rack=new.location_id AND variant=new.variant_id AND delta=d;
   IF NOT FOUND THEN RAISE EXCEPTION 'EVENT protected'; END IF;
  ELSIF d<0 AND EXISTS(SELECT FROM public.ce_rack WHERE stage=new.location_id) THEN
   DELETE FROM public.ce_permit WHERE tx=txid_current() AND rack=new.location_id AND variant=new.variant_id AND delta=d;
   IF NOT FOUND THEN RAISE EXCEPTION 'EVENT staging protected'; END IF;
  END IF;
 END IF; RETURN NULL;
END $$;
-- Dedicated EVENT data cannot change after activation, including between terminal approval and posting.
CREATE FUNCTION public.ce_r3_master_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r record;
BEGIN
 IF TG_TABLE_NAME='product_variants' THEN
  IF NEW.sku IS NOT DISTINCT FROM OLD.sku AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id AND NEW.selling_price IS NOT DISTINCT FROM OLD.selling_price AND NEW.is_active IS NOT DISTINCT FROM OLD.is_active AND NEW.is_non_sale IS NOT DISTINCT FROM OLD.is_non_sale AND NEW.color IS NOT DISTINCT FROM OLD.color AND NEW.size IS NOT DISTINCT FROM OLD.size THEN RETURN NEW;END IF;
  FOR r IN SELECT m.phase FROM public.ce_r3_label l JOIN public.ce_r3_mode m ON m.event=l.event WHERE l.variant=OLD.id FOR SHARE OF m LOOP
   IF r.phase IN ('active','closing') THEN RAISE EXCEPTION 'Master SKU terkunci selama EVENT aktif';END IF;
  END LOOP;
 ELSE
  IF NEW.is_active IS NOT DISTINCT FROM OLD.is_active THEN RETURN NEW;END IF;
  FOR r IN SELECT m.phase FROM public.ce_r3_label l JOIN public.ce_r3_mode m ON m.event=l.event JOIN public.product_variants v ON v.id=l.variant WHERE v.product_id=OLD.id FOR SHARE OF m LOOP
   IF r.phase IN ('active','closing') THEN RAISE EXCEPTION 'Produk terkunci selama EVENT aktif';END IF;
  END LOOP;
 END IF;RETURN NEW;
END$$;
REVOKE ALL ON FUNCTION public.ce_r3_master_guard() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER ce_r3_variant_master BEFORE UPDATE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.ce_r3_master_guard();
CREATE TRIGGER ce_r3_product_master BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.ce_r3_master_guard();


CREATE FUNCTION public.ce_r3_cashier_eligible(a uuid,w uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT FROM public.profiles p WHERE p.id=a AND p.is_active AND
 (p.role::text IN ('owner','admin') OR (p.role::text IN ('warehouse_staff','warehouse_manager','operational_manager') AND EXISTS(SELECT FROM public.wms_staff_warehouses sw WHERE sw.profile_id=a AND sw.warehouse_id=w))))
$$;
REVOKE ALL ON FUNCTION public.ce_r3_cashier_eligible(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ce_r3_incoming(eid uuid) RETURNS TABLE(line uuid,variant uuid,sku text,qty integer,qc text,rack uuid,stage uuid,transfer text,kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT b.id,b.variant_id,pv.sku,b.qty,r.qc,r.rack,r.stage,d.transfer_no::text,'full'::text
 FROM public.ce_rack r JOIN public.pos_event_p0 e ON e.id=r.event
 JOIN public.wms_interwarehouse_transfer_lines b ON upper(b.qc::text)=r.qc AND b.partial_received_qty=0
 JOIN public.wms_interwarehouse_transfers d ON d.id=b.transfer_id AND d.status='RECEIVED' AND d.destination_warehouse_id=e.wh
 JOIN public.wms_warehouse_config wc ON wc.warehouse_id=d.source_warehouse_id AND wc.warehouse_key='UTAMA'
 JOIN public.wms_transfer_inspections_v63 ins ON ins.transfer_id=d.id AND ins.outcome='RECEIVED'
 CROSS JOIN LATERAL jsonb_to_recordset(ins.payload) z(line_id uuid,to_location_id uuid,actual_qty int,confirmed boolean)
 JOIN public.product_variants pv ON pv.id=b.variant_id
 JOIN public.ce_r3_label lb ON lb.event=r.event AND lb.variant=b.variant_id AND lb.qc=r.qc
 WHERE r.event=eid AND z.line_id=b.id AND z.to_location_id=r.stage AND z.confirmed AND z.actual_qty=b.qty
 AND NOT EXISTS(SELECT FROM public.ce_pass cp WHERE cp.line=b.id)
 UNION ALL
 SELECT b.id,b.variant_id,pv.sku,b.partial_received_qty,r.qc,r.rack,r.stage,d.transfer_no::text,'partial-final'::text
 FROM public.ce_rack r JOIN public.pos_event_p0 e ON e.id=r.event
 JOIN public.wms_interwarehouse_transfer_lines b ON upper(b.qc::text)=r.qc AND b.partial_received_qty>0
 JOIN public.wms_interwarehouse_transfers d ON d.id=b.transfer_id AND d.status IN ('RECEIVED','CLOSED_SHORT') AND d.destination_warehouse_id=e.wh
 JOIN public.wms_warehouse_config wc ON wc.warehouse_id=d.source_warehouse_id AND wc.warehouse_key='UTAMA'
 JOIN public.product_variants pv ON pv.id=b.variant_id
 JOIN public.ce_r3_label lb ON lb.event=r.event AND lb.variant=b.variant_id AND lb.qc=r.qc
 WHERE r.event=eid AND NOT EXISTS(SELECT FROM public.ce_pass cp WHERE cp.line=b.id)
 AND (SELECT coalesce(sum(sm.quantity),0)=b.partial_received_qty AND bool_and(sm.to_location_id=r.stage AND sm.variant_id=b.variant_id AND pe.action='receive' AND pe.transfer_id=d.id AND pm.transfer_id=d.id)
 FROM public.wms_transfer_partial_movements pm JOIN public.stock_movements sm ON sm.movement_no=pm.movement_no JOIN public.wms_transfer_partial_events pe ON pe.request_id=pm.request_id
 WHERE pm.line_id=b.id)
$$;
REVOKE ALL ON FUNCTION public.ce_r3_incoming(uuid) FROM PUBLIC,anon,authenticated,service_role;


-- Admin works while Reguler ON; actual mode switch is a separate, explicit operation.
CREATE FUNCTION public.wms_clearance_admin_v3(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $$
DECLARE a uuid:=auth.uid(); w uuid; eid uuid:=(p->>'id')::uuid; e public.pos_event_p0; m public.ce_r3_mode; cfg public.pos_store_control; who text; ca uuid[]; rr record; area uuid; codes jsonb; stem text; request_key uuid; q int; loc uuid; st uuid; v uuid; n integer; target uuid; answer jsonb; lines jsonb; cnt int;
BEGIN
 PERFORM public.wms_require_live();
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses x ON x.id=c.warehouse_id WHERE c.warehouse_key='STORE' AND x.is_active;
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF a IS NULL OR who IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Akses event ditolak'; END IF;
 IF op='route' THEN
   IF public.wms_pos_store_v1('access','{}')->>'store' IS DISTINCT FROM w::text THEN RAISE EXCEPTION 'Akses STORE ditolak';END IF;
   SELECT mo.* INTO m FROM public.ce_r3_mode mo JOIN public.ce_gate g ON g.event=mo.event AND g.enabled;
   RETURN jsonb_build_object('event',m.event,'phase',m.phase,'cashier',coalesce(a=ANY(m.cashiers),false),'boss',who IN ('owner','admin'));
 END IF;
 IF who NOT IN ('owner','admin') OR (p->>'store')::uuid IS DISTINCT FROM w OR public.wms_can_operate(w) IS NOT TRUE THEN RAISE EXCEPTION 'Owner/Admin STORE saja'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w FOR UPDATE;
 SELECT * INTO m FROM public.ce_r3_mode WHERE event=eid FOR UPDATE;
 IF op='plan' THEN
  RETURN jsonb_build_object('phase',coalesce(m.phase,'unprepared'),'cashiers',m.cashiers,'selected',m.cashiers,
   'candidates',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',coalesce(to_jsonb(x)->>'full_name',x.id::text),'role',x.role::text) ORDER BY coalesce(to_jsonb(x)->>'full_name',x.id::text)),'[]') FROM public.profiles x WHERE public.ce_r3_cashier_eligible(x.id,w)),
   'racks',(SELECT coalesce(jsonb_agg(jsonb_build_object('rack',l.id,'rack_code',l.code,'stage',s.id,'stage_code',s.code,'qc',r.qc)),'[]') FROM public.ce_rack r JOIN public.locations l ON l.id=r.rack JOIN public.locations s ON s.id=r.stage WHERE r.event=eid),
   'labels',(SELECT coalesce(jsonb_agg(jsonb_build_object('sku',pv.sku,'qc',l.qc,'barcode',l.barcode,'price',(x->>'price')::bigint) ORDER BY pv.sku,l.qc),'[]') FROM public.ce_r3_label l JOIN public.product_variants pv ON pv.id=l.variant JOIN LATERAL jsonb_array_elements(e.lines) x ON x->>'id'=l.variant::text AND x->>'qc'=l.qc WHERE l.event=eid),
   'incoming',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM public.ce_r3_incoming(eid) x),
   'stock',(SELECT coalesce(jsonb_agg(jsonb_build_object('sku',pv.sku,'variant',i.variant_id,'rack',r.rack,'rack_code',l.code,'qc',r.qc,'qty',i.qty_on_hand)),'[]') FROM public.ce_rack r JOIN public.inventory i ON i.location_id=r.rack AND i.qty_on_hand>0 JOIN public.product_variants pv ON pv.id=i.variant_id JOIN public.locations l ON l.id=r.rack WHERE r.event=eid),
   'stage_stock',(SELECT coalesce(jsonb_agg(jsonb_build_object('sku',pv.sku,'variant',i.variant_id,'stage',r.stage,'rack_code',l.code,'qty',i.qty_on_hand,'qc',r.qc)),'[]') FROM public.ce_rack r JOIN public.inventory i ON i.location_id=r.stage AND i.qty_on_hand<>0 JOIN public.product_variants pv ON pv.id=i.variant_id JOIN public.locations l ON l.id=r.stage WHERE r.event=eid),
   'return_transfers',(SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('transfer',d.transfer_no,'status',d.status)),'[]') FROM public.ce_rack r JOIN public.wms_interwarehouse_transfer_lines b ON b.from_location_id=r.stage JOIN public.wms_interwarehouse_transfers d ON d.id=b.transfer_id WHERE r.event=eid),
   'voids',(SELECT coalesce(jsonb_agg(jsonb_build_object('sale',c.sale,'receipt',l.result->>'receipt_no','amount',l.result->'total','reason',asked.body->>'reason','payments',l.result->'payments')),'[]') FROM public.ce_void c JOIN public.ce_log l ON l.req=c.sale JOIN public.ce_log asked ON asked.req=c.asked WHERE l.event=eid AND c.approved IS NULL),
   'receipts',(SELECT coalesce(jsonb_agg(l.result||jsonb_build_object('voided',EXISTS(SELECT FROM public.ce_void cv WHERE cv.sale=l.req AND cv.approved IS NOT NULL)) ORDER BY l.stamp),'[]') FROM public.ce_log l WHERE l.event=eid AND l.action='checkout'),
   'methods',(SELECT coalesce(jsonb_object_agg(kind,net),'{}') FROM (SELECT t.kind,sum(t.net) net FROM public.ce_tender t JOIN public.ce_log l ON l.req=t.req WHERE l.event=eid GROUP BY t.kind) tt),
   'attempts',(SELECT coalesce(jsonb_agg(jsonb_build_object('request',x.request,'actor',coalesce(to_jsonb(y)->>'full_name',x.actor::text),'state',x.state,'total',x.draft->'total','method',x.draft->'method')),'[]') FROM public.ce_r3_attempt x JOIN public.profiles y ON y.id=x.actor WHERE x.event=eid AND x.state IN ('prepared','paid_pending')),
   'report',public.wms_clearance('report',jsonb_build_object('id',eid,'store',w)));
 END IF;
 IF op='setup' THEN
  IF m.event IS NOT NULL OR e.state<>'approved' OR e.ends<=clock_timestamp() OR jsonb_typeof(p->'cashiers') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'cashiers')<>2 THEN RAISE EXCEPTION 'Event belum disetujui / sudah disiapkan';END IF;
  SELECT array_agg(value::uuid) INTO ca FROM jsonb_array_elements_text(p->'cashiers');
  IF ca[1]=ca[2] OR EXISTS(SELECT FROM unnest(ca) c WHERE public.ce_r3_cashier_eligible(c,w) IS NOT TRUE) THEN RAISE EXCEPTION 'Dua kasir STORE aktif berbeda wajib dipilih';END IF;
  INSERT INTO public.ce_r3_mode(event,phase,cashiers,created_by) VALUES(eid,'prepared',ca,a);
  INSERT INTO public.ce_r3_label(event,variant,qc,barcode)
  SELECT eid,(x->>'id')::uuid,x->>'qc','EV-'||upper(left(md5(eid::text||':'||(x->>'id')||':'||(x->>'qc')),18)) FROM jsonb_array_elements(e.lines) x;
  FOR rr IN SELECT DISTINCT x->>'qc' qc FROM jsonb_array_elements(e.lines) x LOOP
   SELECT sa.id INTO STRICT area FROM public.stock_areas sa WHERE sa.warehouse_id=w AND sa.is_active AND upper(sa.area_type::text)=rr.qc AND upper(sa.code)=rr.qc;
   stem:='EVENT-'||upper(left(replace(eid::text,'-',''),8))||'-'||case when rr.qc='NORMAL' then 'N' else 'D' end;
   codes:=public.wms_v676_rack_save(area,jsonb_build_array(jsonb_build_object('code',stem,'name',stem),jsonb_build_object('code',stem||'-IN','name',stem||'-IN')));
   SELECT (x->>'id')::uuid INTO STRICT loc FROM jsonb_array_elements(codes) x WHERE x->>'code'=stem;
   SELECT (x->>'id')::uuid INTO STRICT st FROM jsonb_array_elements(codes) x WHERE x->>'code'=stem||'-IN';
   INSERT INTO public.ce_rack VALUES(loc,eid,rr.qc,st);
  END LOOP;
  INSERT INTO public.ce_gate(event,enabled) VALUES(eid,false);
  answer:=jsonb_build_object('phase','prepared');
 ELSIF op='change_cashiers' THEN
  IF m.phase IS DISTINCT FROM 'prepared' OR jsonb_typeof(p->'cashiers') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'cashiers')<>2 THEN RAISE EXCEPTION 'Penugasan hanya sebelum aktivasi';END IF;
  SELECT array_agg(value::uuid) INTO ca FROM jsonb_array_elements_text(p->'cashiers');
  IF ca[1]=ca[2] OR EXISTS(SELECT FROM unnest(ca) c WHERE public.ce_r3_cashier_eligible(c,w) IS NOT TRUE) THEN RAISE EXCEPTION 'Dua kasir berbeda wajib dipilih';END IF;
  UPDATE public.ce_r3_mode SET cashiers=ca WHERE event=eid;answer:='{"phase":"prepared"}';
 ELSIF op='receive' THEN
  IF m.phase IS DISTINCT FROM 'prepared' OR e.state<>'approved' OR e.ends<=now() OR p->'inspected' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Penerimaan event hanya saat persiapan dan wajib periksa fisik';END IF;
  request_key:=(p->>'request')::uuid;target:=(p->>'line')::uuid;loc:=(p->>'rack')::uuid;q:=(p->>'qty')::int;
  IF request_key IS NULL OR target IS NULL OR loc IS NULL OR q IS NULL OR q<1 THEN RAISE EXCEPTION 'Data penerimaan tidak sah';END IF;
  SELECT result INTO answer FROM public.ce_log WHERE ce_log.req=request_key AND event=eid AND actor=a AND action='receive' AND body=p;
  IF FOUND THEN RETURN answer;END IF;
  SELECT x.* INTO STRICT rr FROM public.ce_r3_incoming(eid) x WHERE x.line=target AND x.rack=loc;
  IF q<>rr.qty OR (rr.qc='NORMAL' AND p->'slow' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'Jumlah aktual atau konfirmasi slow moving tidak cocok';END IF;
  INSERT INTO public.ce_pass VALUES(target,request_key);
  INSERT INTO public.ce_permit VALUES(txid_current(),loc,rr.variant,q),(txid_current(),rr.stage,rr.variant,-q);
  answer:=public.wms_post_rack_transfer_v63(request_key,w,jsonb_build_array(jsonb_build_object('variant_id',rr.variant,'qty',q,'from_location_id',rr.stage,'to_location_id',loc,'confirmed',true)),null,'Clearance penerimaan terverifikasi');
  IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Transfer belum lengkap';END IF;
  INSERT INTO public.ce_log(req,event,actor,shift_id,action,body,result) VALUES(request_key,eid,a,NULL,'receive',p,answer);
 ELSIF op='void' THEN
  IF m.phase NOT IN ('active','closing') OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR p->'physical' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Periksa barang dan bukti refund';END IF;
  request_key:=(p->>'request')::uuid;target:=(p->>'target')::uuid;
  IF request_key IS NULL OR target IS NULL THEN RAISE EXCEPTION 'Request tidak sah';END IF;
  answer:=public.wms_clearance('void',jsonb_build_object('id',eid,'store',w,'request',request_key,'target',target,'confirmed',true,'refs','{}'::jsonb));
 ELSIF op='activate' THEN
  IF m.phase IS DISTINCT FROM 'prepared' OR e.state<>'approved' OR now()<e.starts OR now()>=e.ends OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Event belum siap atau di luar jadwal';END IF;
  SELECT * INTO STRICT cfg FROM public.pos_store_control WHERE singleton FOR UPDATE;
  IF NOT cfg.sales OR cfg.loyalty OR EXISTS(SELECT FROM public.ce_gate WHERE enabled)
   OR EXISTS(SELECT FROM public.pos_till_shifts WHERE wh_id=w AND closed IS NULL)
   OR EXISTS(SELECT FROM public.pos_payment_attempts_v1 WHERE warehouse_id=w AND state IN ('prepared','paid_pending'))
   OR EXISTS(SELECT FROM public.pos_checkout_cancel_requests WHERE warehouse_id=w AND state='pending')
   OR EXISTS(SELECT FROM public.pos_till_cases c JOIN public.pos_store_sales s ON s.request_id=c.sale_id WHERE s.warehouse_id=w AND c.status IN ('Menunggu','Disetujui'))
   OR EXISTS(SELECT FROM unnest(m.cashiers) c WHERE public.ce_r3_cashier_eligible(c,w) IS NOT TRUE)
   THEN RAISE EXCEPTION 'Tutup shift reguler, permintaan pembayaran/koreksi, dan cek akses kasir';END IF;
  PERFORM 1 FROM public.ce_r3_label z JOIN public.product_variants pv ON pv.id=z.variant JOIN public.products b ON b.id=pv.product_id WHERE z.event=eid FOR SHARE OF pv,b;
  IF NOT EXISTS(SELECT FROM public.ce_available WHERE event=eid AND qty>0)
   OR EXISTS(SELECT FROM public.ce_rack r JOIN public.inventory i ON i.location_id=r.rack WHERE r.event=eid AND i.qty_on_hand>0 AND NOT EXISTS(SELECT FROM public.ce_available v WHERE v.event=eid AND v.location=i.location_id AND v.variant=i.variant_id))
   OR EXISTS(SELECT FROM public.ce_rack r JOIN public.inventory i ON i.location_id=r.stage WHERE r.event=eid AND i.qty_on_hand<>0)
   THEN RAISE EXCEPTION 'Stok event belum valid / staging belum kosong';END IF;
  UPDATE public.ce_r3_mode SET prior=to_jsonb(cfg),phase='active',activated_by=a,activated_at=now() WHERE event=eid;
  UPDATE public.pos_store_control SET sales=false,promo_live=false,staff_payments=false,loyalty=false WHERE singleton;
  UPDATE public.ce_gate SET enabled=true WHERE event=eid;
  answer:='{"phase":"active"}';
 ELSIF op='begin_close' THEN
  IF m.phase IS DISTINCT FROM 'active' OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Event tidak aktif';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
  UPDATE public.ce_r3_mode SET phase='closing' WHERE event=eid;answer:='{"phase":"closing"}';
 ELSIF op='cancel_unpaid' THEN
  request_key:=(p->>'request')::uuid;
  IF m.phase NOT IN ('active','closing') OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Konfirmasi bukti pembayaran tidak diterima';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
  UPDATE public.ce_r3_attempt SET state='cancelled',decided_by=a,updated_at=now() WHERE event=eid AND request=request_key AND state='prepared' AND actor<>a;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request tidak dapat dibatalkan; pembayaran tercatat wajib direkonsiliasi';END IF;answer:='{"cancelled":true}';
 ELSIF op='return_stage' THEN
  IF m.phase IS DISTINCT FROM 'closing' OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR EXISTS(SELECT FROM public.ce_shift WHERE event=eid AND closed IS NULL) OR EXISTS(SELECT FROM public.ce_r3_attempt WHERE event=eid AND state IN ('prepared','paid_pending')) THEN RAISE EXCEPTION 'Selesaikan seluruh shift dan pembayaran dulu';END IF;
  request_key:=(p->>'request')::uuid;loc:=(p->>'rack')::uuid;v:=(p->>'variant')::uuid;q:=(p->>'qty')::int;
  IF request_key IS NULL OR q IS NULL OR q<1 THEN RAISE EXCEPTION 'Jumlah tidak sah';END IF;
  SELECT result INTO answer FROM public.ce_log WHERE ce_log.req=request_key AND event=eid AND actor=a AND action='return_stage' AND body=p;
  IF FOUND THEN RETURN answer;END IF;
  SELECT stage INTO STRICT st FROM public.ce_rack WHERE event=eid AND rack=loc FOR SHARE;
  SELECT qty_on_hand INTO STRICT n FROM public.inventory WHERE location_id=loc AND variant_id=v FOR UPDATE;
  IF q>n THEN RAISE EXCEPTION 'Stok kurang';END IF;
  INSERT INTO public.ce_permit VALUES(txid_current(),loc,v,-q);
  answer:=public.wms_post_rack_transfer_v63(request_key,w,jsonb_build_array(jsonb_build_object('variant_id',v,'qty',q,'from_location_id',loc,'to_location_id',st,'confirmed',true)),null,'Clearance kembali ke staging');
  IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Transfer belum lengkap';END IF;
  INSERT INTO public.ce_log(req,event,actor,shift_id,action,body,result) VALUES(request_key,eid,a,NULL,'return_stage',p,answer);
 ELSIF op='dispatch_return' THEN
  IF m.phase IS DISTINCT FROM 'closing' OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR EXISTS(SELECT FROM public.ce_shift WHERE event=eid AND closed IS NULL) OR EXISTS(SELECT FROM public.ce_r3_attempt WHERE event=eid AND state IN ('prepared','paid_pending')) THEN RAISE EXCEPTION 'Selesaikan seluruh shift dan pembayaran dulu';END IF;
  request_key:=(p->>'request')::uuid;loc:=(p->>'stage')::uuid;v:=(p->>'variant')::uuid;q:=(p->>'qty')::int;
  IF request_key IS NULL OR loc IS NULL OR v IS NULL OR q IS NULL OR q<1 THEN RAISE EXCEPTION 'Data pengiriman sisa tidak sah';END IF;
  SELECT result INTO answer FROM public.ce_log WHERE ce_log.req=request_key AND event=eid AND actor=a AND action='dispatch_return' AND body=p;
  IF FOUND THEN RETURN answer;END IF;
  PERFORM 1 FROM public.ce_rack WHERE event=eid AND stage=loc FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rak staging bukan milik event';END IF;
  SELECT qty_on_hand INTO STRICT n FROM public.inventory WHERE location_id=loc AND variant_id=v FOR UPDATE;
  IF q<>n THEN RAISE EXCEPTION 'Qty fisik harus cocok dengan seluruh saldo SKU di staging';END IF;
  SELECT warehouse_id INTO STRICT target FROM public.wms_warehouse_config WHERE warehouse_key='UTAMA';
  IF target=w THEN RAISE EXCEPTION 'Gudang asal tidak sah';END IF;
  INSERT INTO public.ce_permit VALUES(txid_current(),loc,v,-q);
  answer:=public.wms_dispatch_transfer_v63(request_key,w,target,jsonb_build_array(jsonb_build_object('variant_id',v,'from_location_id',loc,'qty',q,'confirmed',true)),'Sisa EVENT '||eid::text);
  IF EXISTS(SELECT FROM public.ce_permit WHERE tx=txid_current()) THEN RAISE EXCEPTION 'Pengiriman belum lengkap';END IF;
  INSERT INTO public.ce_log(req,event,actor,shift_id,action,body,result) VALUES(request_key,eid,a,NULL,'dispatch_return',p,answer);
 ELSIF op='finish' THEN
  IF m.phase IS DISTINCT FROM 'closing' OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR m.prior IS NULL
   OR EXISTS(SELECT FROM public.ce_shift WHERE event=eid AND closed IS NULL)
   OR EXISTS(SELECT FROM public.ce_r3_attempt WHERE event=eid AND state IN ('prepared','paid_pending'))
   OR EXISTS(SELECT FROM public.ce_void c JOIN public.ce_log l ON l.req=c.sale WHERE l.event=eid AND c.approved IS NULL)
   OR EXISTS(SELECT FROM public.ce_rack r JOIN public.inventory i ON i.location_id IN (r.rack,r.stage) WHERE r.event=eid AND i.qty_on_hand<>0)
   OR EXISTS(SELECT FROM public.wms_interwarehouse_transfer_lines b JOIN public.wms_interwarehouse_transfers d ON d.id=b.transfer_id JOIN public.ce_rack r ON b.from_location_id=r.stage WHERE r.event=eid AND d.status<>'RECEIVED')
   THEN RAISE EXCEPTION 'Shift, pembayaran, retur atau sisa stok belum tuntas';END IF;
  PERFORM 1 FROM public.pos_store_control WHERE singleton FOR UPDATE;
  UPDATE public.ce_gate SET enabled=false WHERE event=eid;
  UPDATE public.pos_store_control SET sales=(m.prior->>'sales')::boolean,promo_live=(m.prior->>'promo_live')::boolean,staff_payments=(m.prior->>'staff_payments')::boolean,loyalty=(m.prior->>'loyalty')::boolean WHERE singleton;
  UPDATE public.ce_r3_mode SET phase='closed',closed_by=a,closed_at=now() WHERE event=eid;
  UPDATE public.pos_event_p0 SET state='inactive' WHERE id=eid;
  answer:='{"phase":"closed"}';
 ELSE RAISE EXCEPTION 'Operasi event tidak diizinkan';END IF;
 INSERT INTO public.ce_r3_audit(event,actor,action,detail) VALUES(eid,a,op,p||jsonb_build_object('result',answer));
 RETURN answer;
END$$;
REVOKE ALL ON FUNCTION public.wms_clearance_admin_v3(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_admin_v3(text,jsonb) TO authenticated;
-- Durable prepare/pay: one attempt per cashier, reserved stock, no new request after payment.
CREATE FUNCTION public.wms_clearance_v3(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $$
DECLARE a uuid:=auth.uid(); eid uuid:=(p->>'id')::uuid; w uuid; req uuid:=(p->>'request')::uuid; m public.ce_r3_mode; e public.pos_event_p0; x public.ce_r3_attempt; s public.ce_shift; desk jsonb; draft jsonb; result jsonb; receipt_result jsonb; r record; reserved bigint; due bigint; paid bigint; method text; kind text; err text; boss boolean;
BEGIN
 PERFORM public.wms_require_live();
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 desk:=public.wms_pos_store_v1('access','{}');
 w:=(desk->>'store')::uuid;boss:=coalesce((desk->>'manager')::boolean,false);
 IF a IS NULL OR w IS NULL OR (p->>'store')::uuid IS DISTINCT FROM w OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Akses STORE ditolak';END IF;
 SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w;
 SELECT * INTO STRICT m FROM public.ce_r3_mode WHERE event=eid;
 IF NOT (a=ANY(m.cashiers) AND public.ce_r3_cashier_eligible(a,w)) AND NOT (boss AND op IN ('desk','report','void')) THEN RAISE EXCEPTION 'Bukan kasir event';END IF;
 IF op='report' AND boss THEN RETURN public.wms_clearance('report',jsonb_build_object('id',eid,'store',w));END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-checkout:'||eid,0));
 SELECT * INTO STRICT m FROM public.ce_r3_mode WHERE event=eid FOR SHARE;
 IF m.phase NOT IN ('active','closing') OR NOT EXISTS(SELECT FROM public.ce_gate WHERE event=eid AND enabled) THEN RAISE EXCEPTION 'Event belum aktif';END IF;
 SELECT * INTO s FROM public.ce_shift WHERE event=eid AND actor=a AND closed IS NULL FOR UPDATE;
 IF op='desk' THEN
  result:=public.wms_clearance('desk',jsonb_build_object('id',eid,'store',w,'shift',s.id));
  SELECT * INTO x FROM public.ce_r3_attempt WHERE event=eid AND actor=a AND state IN ('prepared','paid_pending');
  RETURN result||jsonb_build_object('active',(result->>'active')::boolean AND m.phase='active','attempt',CASE WHEN x.request IS NULL THEN NULL ELSE to_jsonb(x) END,'cashier',desk->>'cashier_name','phase',m.phase);
 END IF;
 IF op='recover' THEN
  SELECT * INTO x FROM public.ce_r3_attempt WHERE event=eid AND actor=a AND state IN ('prepared','paid_pending');
  RETURN jsonb_build_object('attempt',CASE WHEN x.request IS NULL THEN NULL ELSE to_jsonb(x) END);
 END IF;
 IF op='search' THEN
  IF m.phase<>'active' THEN RETURN '[]'::jsonb;END IF;
  RETURN public.wms_clearance('search',jsonb_build_object('id',eid,'store',w,'shift',s.id,'q',p->>'q'));
 END IF;
 IF op='open' THEN
  IF m.phase<>'active' OR req IS NULL THEN RAISE EXCEPTION 'Tidak dapat buka shift';END IF;
  RETURN public.wms_clearance('open',jsonb_build_object('id',eid,'store',w,'request',req,'cash',p->'cash'));
 END IF;
 IF op='void' AND boss THEN
  IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR p->'physical' IS DISTINCT FROM 'true'::jsonb OR req IS NULL THEN RAISE EXCEPTION 'Periksa barang dan refund';END IF;
  RETURN public.wms_clearance('void',jsonb_build_object('id',eid,'store',w,'request',req,'target',p->>'target','confirmed',true,'refs','{}'::jsonb));
 END IF;
 IF op='status' THEN
  SELECT * INTO x FROM public.ce_r3_attempt WHERE request=req AND event=eid AND actor=a;
  IF NOT FOUND THEN RETURN '{"unknown":true}';END IF;
  RETURN jsonb_build_object('attempt',to_jsonb(x),'receipt',x.result);
 END IF;
 IF s.id IS NULL OR (p->>'shift')::uuid IS DISTINCT FROM s.id THEN RAISE EXCEPTION 'Shift tidak aktif';END IF;
 IF op='close' THEN
  IF EXISTS(SELECT FROM public.ce_r3_attempt WHERE shift=s.id AND state IN ('prepared','paid_pending')) THEN RAISE EXCEPTION 'Selesaikan pembayaran tertunda';END IF;
  RETURN public.wms_clearance('close',jsonb_build_object('id',eid,'store',w,'shift',s.id,'request',req,'summary',p->'summary','counted',p->'counted','confirmed',p->'confirmed'));
 END IF;
 IF op='ask' THEN RETURN public.wms_clearance('ask',jsonb_build_object('id',eid,'store',w,'shift',s.id,'request',req,'target',p->>'target','reason',p->>'reason'));END IF;
 IF req IS NULL THEN RAISE EXCEPTION 'Request tidak tersedia';END IF;
 SELECT * INTO x FROM public.ce_r3_attempt WHERE request=req FOR UPDATE;
 IF op='prepare' THEN
  IF m.phase<>'active' OR clock_timestamp()<e.starts OR clock_timestamp()>=e.ends THEN RAISE EXCEPTION 'Di luar jadwal event';END IF;
  method:=p->>'method';kind:=method;
  IF method NOT IN ('Tunai','QRIS','Debit','Kredit','Transfer') OR (method='Debit' AND coalesce(p->>'edc','') NOT IN ('BCA','BNI')) OR (method<>'Debit' AND p->>'edc' IS NOT NULL) THEN RAISE EXCEPTION 'Metode tidak sah'; END IF;
  IF method='Debit' THEN kind:='Debit '||(p->>'edc');END IF;
  due:=public.wms_pos_promo_integral_rupiah_v1(p->'total');paid:=public.wms_pos_promo_integral_rupiah_v1(p->'paid');
  IF due<=0 OR paid<due OR (method<>'Tunai' AND paid<>due) THEN RAISE EXCEPTION 'Nominal tidak cocok';END IF;
  draft:=jsonb_build_object('id',eid,'store',w,'shift',s.id,'request',req,'lines',p->'lines','total',due,'paid',paid,'method',method,'edc',p->>'edc','payments',jsonb_build_array(jsonb_build_object('kind',kind,'amount',paid)),'confirmed',true,'name','Tamu','phone','');
  IF x.request IS NOT NULL THEN
   IF x.event<>eid OR x.actor<>a OR x.draft<>draft THEN RAISE EXCEPTION 'Request berbeda';END IF;
   RETURN jsonb_build_object('attempt',to_jsonb(x),'receipt',x.result);
  END IF;
  IF EXISTS(SELECT FROM public.ce_r3_attempt WHERE event=eid AND actor=a AND state IN ('prepared','paid_pending')) THEN RAISE EXCEPTION 'Selesaikan request sebelumnya';END IF;
  result:=public.wms_clearance('quote',jsonb_build_object('id',eid,'store',w,'shift',s.id,'lines',p->'lines'));
  IF due IS DISTINCT FROM (result->>'total')::bigint THEN RAISE EXCEPTION 'Harga berubah';END IF;
  FOR r IN SELECT * FROM jsonb_to_recordset(result->'items') z(variant uuid,location uuid,qty integer) LOOP
   SELECT coalesce(sum(l.qty),0) INTO reserved FROM public.ce_r3_attempt at CROSS JOIN LATERAL jsonb_to_recordset(at.draft->'lines') l(variant uuid,location uuid,qty int) WHERE at.event=eid AND at.state IN ('prepared','paid_pending') AND l.variant=r.variant AND l.location=r.location;
   IF NOT EXISTS(SELECT FROM public.inventory i WHERE i.variant_id=r.variant AND i.location_id=r.location AND i.qty_on_hand>=r.qty+reserved) THEN RAISE EXCEPTION 'Stok sudah dipesan kasir lain';END IF;
  END LOOP;
  INSERT INTO public.ce_r3_attempt(request,event,actor,shift,draft,state) VALUES(req,eid,a,s.id,draft,'prepared') RETURNING * INTO x;
  RETURN jsonb_build_object('attempt',to_jsonb(x));
 ELSIF op='commit_payment' THEN
  IF x.request IS NULL OR x.actor<>a OR x.event<>eid OR x.shift<>s.id OR x.state='cancelled' OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Request atau konfirmasi tidak sah';END IF;
  IF x.state='posted' THEN RETURN jsonb_build_object('attempt',to_jsonb(x),'receipt',x.result);END IF;
  UPDATE public.ce_r3_attempt SET state='paid_pending',updated_at=now() WHERE request=req;
  BEGIN
   receipt_result:=public.wms_clearance('checkout',x.draft-ARRAY['paid','method','edc']);
   UPDATE public.ce_r3_attempt SET state='posted',result=receipt_result,error_code=NULL,updated_at=now() WHERE request=req RETURNING * INTO x;
   RETURN jsonb_build_object('attempt',to_jsonb(x),'receipt',receipt_result);
  EXCEPTION WHEN OTHERS THEN
   GET STACKED DIAGNOSTICS err=RETURNED_SQLSTATE;
  END;
  UPDATE public.ce_r3_attempt SET error_code=err,updated_at=now() WHERE request=req RETURNING * INTO x;
  RETURN jsonb_build_object('attempt',to_jsonb(x),'receipt',NULL);
 ELSE RAISE EXCEPTION 'Operasi kasir event tidak sah';END IF;
END$$;
REVOKE ALL ON FUNCTION public.wms_clearance_v3(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_v3(text,jsonb) TO authenticated;
COMMIT;
