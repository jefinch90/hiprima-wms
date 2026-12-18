-- Isolated candidate. Activation requires separate provisioning.
BEGIN;
CREATE TABLE public.pos_event_p0(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), wh uuid NOT NULL REFERENCES public.warehouses,
 author uuid NOT NULL REFERENCES public.profiles, reviewer uuid REFERENCES public.profiles,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80), starts timestamptz NOT NULL, ends timestamptz NOT NULL CHECK(ends>starts),
 state text NOT NULL DEFAULT 'submitted' CHECK(state IN ('submitted','approved','rejected','inactive')),
 lines jsonb NOT NULL CHECK(jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 1 AND 20000),
 CHECK(reviewer IS NULL OR reviewer<>author), CHECK((state='submitted')=(reviewer IS NULL)));
ALTER TABLE public.pos_event_p0 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_event_p0 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_event_p0(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $body$
DECLARE uid uuid:=auth.uid(); scope_data jsonb; w uuid; boss boolean; batch public.pos_event_p0%ROWTYPE;
 arr jsonb; n integer; matched integer; gross bigint; alloc jsonb; t timestamptz; token text;
BEGIN
 IF uid IS NULL OR op IS NULL OR op NOT IN ('catalog','list','submit','detail','approve','reject','stop') THEN RAISE EXCEPTION 'denied'; END IF;
 PERFORM 1 FROM public.pos_store_control WHERE singleton AND NOT sales AND NOT promo_live AND NOT loyalty FOR SHARE;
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
 IF EXISTS(SELECT FROM jsonb_to_recordset(arr) x(sku text,price numeric,id uuid) GROUP BY upper(trim(x.sku)) HAVING count(distinct x.price)>1 OR count(distinct x.id)>1) THEN RAISE EXCEPTION 'Harga SKU harus sama'; END IF;
 IF n<>jsonb_array_length(arr) THEN RAISE EXCEPTION 'catalog or stock';END IF;
 IF op='submit' THEN
 INSERT INTO public.pos_event_p0(wh,author,name,starts,ends,lines) VALUES(w,uid,btrim(p->>'name'),batch.starts,batch.ends,arr);
 ELSE
 IF EXISTS(SELECT FROM public.pos_event_p0 e WHERE e.wh=w AND e.state='approved' AND e.starts<batch.ends AND batch.starts<e.ends) THEN RAISE EXCEPTION 'overlap'; END IF;
 UPDATE public.pos_event_p0 SET state='approved',reviewer=uid WHERE id=batch.id;
 END IF;RETURN '{}';
END;$body$;
REVOKE ALL ON FUNCTION public.wms_event_p0(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_event_p0(text,jsonb) TO authenticated;

-- Protected configuration, populated only during separately reviewed offline provisioning.
create table public.ce_rack(rack uuid primary key references public.locations,event uuid not null references public.pos_event_p0,qc text not null check(qc in ('NORMAL','DEFECT')),stage uuid not null references public.locations,check(stage<>rack));
create table public.ce_gate(event uuid primary key references public.pos_event_p0,enabled boolean not null default false);
create table public.ce_permit(tx bigint, rack uuid,variant uuid,delta integer,primary key(tx,rack,variant));
create table public.ce_shift(id uuid primary key,event uuid not null references public.pos_event_p0,actor uuid not null,opened timestamptz default clock_timestamp(),cash bigint not null check(cash>=0),closed timestamptz,counted bigint);
create unique index ce_single on public.ce_shift(actor) where closed is null;
create table public.ce_log(req uuid primary key,event uuid not null references public.pos_event_p0,actor uuid not null,shift_id uuid references public.ce_shift,action text not null,body jsonb not null,result jsonb not null,stamp timestamptz default clock_timestamp());
create table public.ce_tender(req uuid references public.ce_log deferrable initially deferred,kind text not null,net bigint not null,ref text unique,primary key(req,kind));
create table public.ce_void(sale uuid primary key references public.ce_log,asked uuid unique references public.ce_log deferrable initially deferred,approved uuid unique references public.ce_log deferrable initially deferred);
create table public.ce_hold(id uuid primary key references public.ce_log deferrable initially deferred,used uuid unique references public.ce_log deferrable initially deferred);
create table public.ce_pass(line uuid primary key references public.wms_interwarehouse_transfer_lines,req uuid unique references public.ce_log deferrable initially deferred);
do $$declare n text;begin foreach n in array array['ce_rack','ce_gate','ce_permit','ce_shift','ce_log','ce_tender','ce_void','ce_hold','ce_pass'] loop
 execute format('alter table public.%I enable row level security',n);
 execute format('revoke all on public.%I from public,anon,authenticated,service_role',n);
end loop;end$$;
create function public.ce_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op<>'INSERT' and exists(select from public.ce_rack where rack=old.location_id) and (tg_op='DELETE' or new.location_id<>old.location_id or new.variant_id<>old.variant_id) then raise exception 'EVENT';end if;
 if tg_op<>'DELETE' and exists(select from public.ce_rack where rack=new.location_id) then
  delete from public.ce_permit where tx=txid_current() and rack=new.location_id and variant=new.variant_id and delta=new.qty_on_hand-coalesce(old.qty_on_hand,0);
  if not found then raise exception 'EVENT protected';end if;
 end if;return null;
end$$;
create trigger ce_stock after insert or update or delete on public.inventory for each row execute function public.ce_guard();
create function public.ce_exclusive() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if (new.sales or new.promo_live or new.loyalty) and exists(select from public.ce_gate where enabled) then raise exception 'EVENT';end if;return new;
end$$;
create trigger ce_block before insert or update on public.pos_store_control for each row execute function public.ce_exclusive();
create view public.ce_available with(security_invoker=true) as
 select r.event,r.rack location,l.code rack,r.qc,v.id variant,v.sku,v.barcode,b.name product,v.color,v.size,x.master,x.price,i.qty_on_hand qty
 from public.ce_rack r join public.pos_event_p0 e on r.event=e.id
 cross join lateral jsonb_to_recordset(e.lines) x(id uuid,sku text,qc text,master bigint,price bigint)
 join public.product_variants v on v.id=x.id and v.sku=x.sku and v.selling_price=x.master
 join public.products b on b.id=v.product_id
 join public.locations l on l.id=r.rack join public.stock_areas a on a.id=l.area_id
 join public.inventory i on i.location_id=l.id and i.variant_id=v.id
 where x.qc=r.qc and upper(a.area_type::text)=r.qc and a.warehouse_id=e.wh and v.is_active and b.is_active and not coalesce(v.is_non_sale,false) and l.is_active and a.is_active;
revoke all on public.ce_available from public,anon,authenticated,service_role;
create function public.ce_summary(s uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('shift',s,'opening',cash,'net',coalesce(sum(net),0),'expected',cash+coalesce(sum(net) filter(where kind='Tunai'),0),'methods',coalesce(jsonb_object_agg(kind,net) filter(where kind is not null),'{}'))
 from public.ce_shift left join (select kind,sum(net) net from public.ce_tender join public.ce_log using(req) where shift_id=s group by kind) t on true where id=s group by cash
$$;
revoke all on function public.ce_summary(uuid),public.ce_guard(),public.ce_exclusive() from public,anon,authenticated,service_role;
create function public.wms_clearance(op text,p jsonb) returns jsonb language plpgsql security definer set search_path='' set timezone='Asia/Jakarta' as $$
declare
 u uuid:=auth.uid(); eid uuid:=(p->>'id')::uuid; req uuid:=(p->>'request')::uuid; a jsonb; e public.pos_event_p0; s public.ce_shift; old public.ce_log;
 boss boolean; live boolean; outp jsonb; j jsonb; v public.ce_available; items jsonb:='[]'; moves jsonb:='[]'; total bigint:=0; paid bigint:=0; cash bigint:=0;
 n int; mv uuid; target uuid:=(p->>'target')::uuid; z record; incoming record; t timestamptz;
begin
 perform public.wms_require_live();
 a:=public.wms_pos_store_v1('access','{}'); boss:=coalesce((a->>'manager')::boolean,false);
 if u is null or op is null or jsonb_typeof(p) is distinct from 'object' or (p->>'store')::uuid is distinct from (a->>'store')::uuid then raise exception 'scope';end if;
 perform 1 from public.pos_store_control where singleton and not sales and not promo_live and not loyalty and not staff_payments for share;
 if not found then raise exception 'mode';end if;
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
 live:=found and e.state='approved' and clock_timestamp()>=e.starts and clock_timestamp()<e.ends;
 if op='desk' then return jsonb_build_object('active',live,'boss',boss,'shift',s.id,'summary',public.ce_summary(s.id),'name',e.name,
 'holds',(select coalesce(jsonb_agg(h.id),'[]') from public.ce_hold h join public.ce_log b on b.req=h.id where b.shift_id=s.id and h.used is null),
 'receipts',(select coalesce(jsonb_agg(b.result order by b.stamp desc),'[]') from public.ce_log b where b.actor=u and b.event=eid and b.action='checkout'),
 'pending',(select coalesce(jsonb_agg(jsonb_build_object('sale',c.sale,'reason',d.body->>'reason','amount',b.result->'total','methods',b.result->'payments')),'[]') from public.ce_void c join public.ce_log b on b.req=c.sale join public.ce_log d on d.req=c.asked where b.event=eid and c.approved is null and (boss or b.actor=u)));end if;
 if op='report' and boss then
 return jsonb_build_object('omzet',(select coalesce(sum(net),0) from public.ce_log join public.ce_tender using(req) where event=eid),'target',75000000,
 'shifts',(select coalesce(jsonb_agg(public.ce_summary(id)||jsonb_build_object('actor',actor,'counted',counted)),'[]') from public.ce_shift where event=eid),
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
  if n is null or n not between 1 and incoming.qty or p->'inspected' is distinct from 'true'::jsonb or (incoming.qc='NORMAL' and p->'slow' is distinct from 'true'::jsonb) then raise exception 'inspection';end if;
  insert into public.ce_pass values(target,req);
  insert into public.ce_permit values(txid_current(),incoming.rack,incoming.variant_id,n);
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
    insert into public.ce_tender values(req,z.kind,-z.net,case when z.kind<>'Tunai' then upper(p->'refs'->>z.kind) end);
    if z.kind<>'Tunai' and coalesce(p->'refs'->>z.kind,'') !~ '^[A-Z0-9]{8,32}$' then raise exception 'ref';end if;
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
   if clock_timestamp()>=e.ends then raise exception 'expired';end if;
   outp:=jsonb_build_object('total',total,'items',items);
   if op in ('quote','resume') then return outp;end if;
   if op='hold' then insert into public.ce_hold values(req,null);
   else
    if p->'total' is distinct from to_jsonb(total) or p->'confirmed' is distinct from 'true'::jsonb or length(trim(coalesce(p->>'name',''))) not between 2 and 80 or coalesce(p->>'phone','') !~ '^(0|[+]62)8[1-9][0-9]{7,10}$' or jsonb_typeof(p->'payments') is distinct from 'array' or jsonb_array_length(p->'payments') not between 1 and 5 then raise exception 'tender';end if;
    for j in select value from jsonb_array_elements(p->'payments') loop
     if coalesce(j->>'kind','') not in ('Tunai','QRIS','Debit','Kredit','Transfer') or coalesce(j->>'amount','') !~ '^[1-9][0-9]{0,12}$' then raise exception 'payment';end if;
     paid:=paid+(j->>'amount')::bigint;
     if j->>'kind'='Tunai' then cash:=(j->>'amount')::bigint;
     elsif coalesce(j->>'ref','') !~ '^[A-Z0-9]{8,32}$' or j->>'ref' ~ '[0-9]{7}' or j->>'ref' !~ '[A-Z]' or j->>'ref' !~ '[0-9]' then raise exception 'ref';end if;
    end loop;
    if paid<total or paid-total>=cash and paid>total then raise exception 'total';end if;
    for j in select value from jsonb_array_elements(p->'payments') loop
     insert into public.ce_tender values(req,j->>'kind',(j->>'amount')::bigint-case when j->>'kind'='Tunai' then paid-total else 0 end,case when j->>'kind'<>'Tunai' then j->>'ref' end);
    end loop;
    for v in select * from jsonb_populate_recordset(null::public.ce_available,items) loop
     insert into public.ce_permit values(txid_current(),v.location,v.variant,-v.qty);
     update public.inventory set qty_on_hand=qty_on_hand-v.qty,updated_at=now() where variant_id=v.variant and location_id=v.location and qty_on_hand>=v.qty;
     if not found then raise exception 'stock';end if;
     insert into public.stock_movements(movement_type,variant_id,from_location_id,quantity,reference_no,transaction_type,sales_channel,created_by,reason) values('outbound',v.variant,v.location,v.qty,req::text,'sale','Offline Store',u,'Clearance') returning id into mv;
     moves:=moves||jsonb_build_array(mv);
    end loop;
    if target is not null then update public.ce_hold set used=req where id=target;end if;
    outp:=outp||jsonb_build_object('request',req,'event',eid,'actor',u,'shift',s.id,'time',clock_timestamp(),'payments',p->'payments','change',paid-total,'moves',moves);
   end if;
  else raise exception 'denied';end if;
 end if;
 insert into public.ce_log values(req,eid,u,s.id,op,p,outp,clock_timestamp());
 return outp;
end$$;
revoke all on function public.wms_clearance(text,jsonb) from public,anon,service_role;
grant execute on function public.wms_clearance(text,jsonb) to authenticated;
-- Protect the legacy search path as well as physical writes. Fail closed on schema drift.
do $check$
declare baseline text:=replace(pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure),chr(13)||chr(10),chr(10));
 needle text:='WHERE a.warehouse_id=wh AND upper(a.area_type::text)=''NORMAL'' AND upper(a.code)=''NORMAL''';
begin
 if md5(baseline)<>'b2f55350b298c180bb86f758eb60629e' or array_length(string_to_array(baseline,needle),1)<>2 then raise exception 'POS preimage mismatch';end if;
 execute replace(baseline,needle,needle||' AND NOT EXISTS (SELECT FROM public.ce_rack cr WHERE l.id IN (cr.rack,cr.stage)) AND NOT EXISTS (SELECT FROM public.ce_gate cg JOIN public.pos_event_p0 pe ON pe.id=cg.event WHERE pe.wh=a.warehouse_id AND cg.enabled AND pe.state=''approved'' AND clock_timestamp()>=pe.starts AND clock_timestamp()<pe.ends)');
end $check$;
create function public.ce_provision_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='ce_gate' then
  if new.enabled then
   perform 1 from public.pos_store_control where singleton and not sales and not staff_payments and not promo_live and not loyalty for update;
   if not found or not exists(select from public.ce_rack where event=new.event) or exists(select from public.ce_gate where enabled and event<>new.event) then raise exception 'mode';end if;
  end if;
 else
  lock table public.inventory in share row exclusive mode;
  if exists(select from public.inventory where location_id in (new.rack,new.stage) and qty_on_hand<>0) or exists(select from public.ce_rack where rack=new.stage or stage=new.rack) or not exists(
   select from public.locations l join public.locations st on st.area_id=l.area_id join public.stock_areas a on a.id=l.area_id join public.pos_event_p0 e on e.wh=a.warehouse_id
   where l.id=new.rack and st.id=new.stage and e.id=new.event and e.state='approved' and upper(a.area_type::text)=new.qc and l.is_active and st.is_active and a.is_active)
  then raise exception 'EVENT expected empty dedicated racks';end if;
 end if;
 return new;
end $$;
revoke all on function public.ce_provision_guard() from public,anon,authenticated,service_role;
create trigger ce_rack_provision before insert or update on public.ce_rack for each row execute function public.ce_provision_guard();
create trigger ce_gate_provision before insert or update on public.ce_gate for each row execute function public.ce_provision_guard();
commit;
