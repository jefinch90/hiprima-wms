-- Annual company growth plan; independent of operational six-channel KPI targets.
-- Historical source snapshots are inserted separately by an authorized server process,
-- not in this public migration. No transaction, payout, order, stock or KPI is rewritten.
create schema if not exists wms_growth_private;
revoke all on schema wms_growth_private from public, anon, authenticated;
grant usage on schema wms_growth_private to service_role;
create table if not exists wms_growth_private.history (
  id text primary key check (id='2025-2026-v1'),
  payload jsonb not null check(jsonb_typeof(payload)='object' and octet_length(payload::text)<1000000),
  captured_at timestamptz not null default clock_timestamp()
);
create table if not exists wms_growth_private.plans (
  id uuid primary key default gen_random_uuid(),
  year integer not null check(year=2027),
  payload jsonb not null,
  state text not null default 'DRAFT' check(state in('DRAFT','APPROVED')),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  approved_by uuid,
  approved_at timestamptz,
  check((state='DRAFT' and approved_by is null and approved_at is null) or
        (state='APPROVED' and approved_by is not null and approved_at is not null))
);
create index if not exists growth_plan_state_latest on wms_growth_private.plans(year,state,created_at desc);
alter table wms_growth_private.history enable row level security;
alter table wms_growth_private.plans enable row level security;
revoke all on all tables in schema wms_growth_private from public,anon,authenticated;
grant select,insert,update on wms_growth_private.history to service_role;
-- The existing performance supervisor permissions are the sole read boundary.
create or replace function wms_growth_private.role_v1() returns text
language plpgsql stable security definer set search_path='' as $$
declare r text;
begin
 select role::text into r from public.profiles where id=auth.uid() and is_active;
 if r is null or r not in('owner','admin','operational_manager','sales_coordinator')
   or coalesce(public.wms_sales_performance_access_v1()->>'supervisor','false')<>'true'
 then raise exception using errcode='42501',message='Akses Growth Intelligence ditolak'; end if;
 return r;
end $$;
revoke all on function wms_growth_private.role_v1() from public,anon,authenticated;
-- Exact integer validation for independently editable monthly/channel totals,
-- daily targets and matrix. Reject missing, invalid, oversized, or unequal data.
create or replace function wms_growth_private.validate_plan(p jsonb) returns bigint
language plpgsql immutable set search_path='' as $$
declare months jsonb; channels jsonb; matrix jsonb; daily jsonb;
  i int;j int;k int; d int; annual numeric:=0; r numeric; a numeric; cc numeric;
  n numeric; totals numeric[]:=array_fill(0::numeric,array[8]); offset0 int:=0;
  keys text[]:=array['shopee_hi','tiktok','bazar','store','event','whatsapp','website','shopee_pho'];
begin
 if jsonb_typeof(p) is distinct from 'object' or octet_length(p::text)>100000
  or p->>'year' is distinct from '2027'
  or p->>'basis' is distinct from 'SELLER_BEFORE_FEE'
  or p->>'method' is distinct from 'FESTIVE_H_MINUS_11'
  or jsonb_typeof(p->'months') is distinct from 'array'
  or jsonb_typeof(p->'channels') is distinct from 'array'
  or jsonb_typeof(p->'matrix') is distinct from 'array'
  or jsonb_typeof(p->'daily') is distinct from 'array' then raise exception 'Format rencana tidak sah'; end if;
 months:=p->'months';channels:=p->'channels';matrix:=p->'matrix';daily:=p->'daily';
 if jsonb_array_length(months)<>12 or jsonb_array_length(channels)<>8
  or jsonb_array_length(matrix)<>12 or jsonb_array_length(daily)<>365 then raise exception 'Lengkapi 12 bulan, 8 kanal, dan 365 hari'; end if;
 for i in 0..11 loop
  if jsonb_typeof(months->i) is distinct from 'number' or months->>i !~ '^[0-9]{1,15}$' then raise exception 'Target bulan tidak sah'; end if;
  n:=(months->>i)::numeric;
  if n>100000000000000 then raise exception 'Target terlalu besar';end if;
  annual:=annual+n;
  if jsonb_typeof(matrix->i) is distinct from 'array' or jsonb_array_length(matrix->i)<>8 then raise exception 'Matriks target belum lengkap';end if;
  r:=0;
  for j in 0..7 loop
   if jsonb_typeof(matrix->i->j) is distinct from 'number' or matrix->i->>j !~ '^[0-9]{1,15}$' then raise exception 'Nilai matriks tidak sah';end if;
   a:=(matrix->i->>j)::numeric;r:=r+a;totals[j+1]:=totals[j+1]+a;
  end loop;
  if r<>n then raise exception 'Jumlah kanal bulan % tidak sama dengan target',i+1;end if;
  d:=extract(day from (make_date(2027,i+1,1)+interval '1 month -1 day'))::int;r:=0;
  for k in 0..d-1 loop
    if jsonb_typeof(daily->(offset0+k)) is distinct from 'number' or daily->>(offset0+k) !~ '^[0-9]{1,15}$' then raise exception 'Target harian tidak sah';end if;
    r:=r+(daily->>(offset0+k))::numeric;
  end loop;
  if r<>n then raise exception 'Jumlah harian bulan % tidak sama dengan target',i+1;end if;
  offset0:=offset0+d;
 end loop;
 if annual<=0 or annual>100000000000000 then raise exception 'Total tahunan tidak sah';end if;
 for j in 0..7 loop
  if jsonb_typeof(channels->j) is distinct from 'object' or channels->j->>'key' is distinct from keys[j+1]
   or jsonb_typeof(channels->j->'amount') is distinct from 'number' or channels->j->>'amount' !~ '^[0-9]{1,15}$'
 then raise exception 'Target kanal tidak sah';end if;
 cc:=(channels->j->>'amount')::numeric;
 if totals[j+1]<>cc then raise exception 'Jumlah bulan kanal % tidak sama dengan target',keys[j+1];end if;
 end loop;
 return annual::bigint;
end $$;
revoke all on function wms_growth_private.validate_plan(jsonb) from public,anon,authenticated;
create or replace function public.wms_growth_plan_v1(p_op text default 'get',p_plan jsonb default null,p_expected uuid default null)
returns jsonb language plpgsql security definer set search_path='' set timezone='Asia/Jakarta' as $$
declare r text:=wms_growth_private.role_v1(); latest_draft uuid; latest_approved uuid; saved uuid; row0 record; draft0 jsonb; approved0 jsonb;
begin
 if p_op not in ('get','save','approve') or p_op is null then raise exception 'Tindakan tidak sah';end if;
 if p_op<>'get' then
  if r<>'owner' then raise exception using errcode='42501',message='Hanya Owner dapat menyimpan dan menyetujui target Growth';end if;
  perform pg_advisory_xact_lock(hashtextextended('wms-growth:2027',0));
  select id into latest_draft from wms_growth_private.plans where year=2027 order by created_at desc,id desc limit 1;
  if latest_draft is distinct from p_expected then raise exception 'Versi rencana berubah. Muat ulang sebelum menyimpan.';end if;
  if p_op='save' then
   perform wms_growth_private.validate_plan(p_plan);
   insert into wms_growth_private.plans(year,payload,created_by) values(2027,p_plan,auth.uid()) returning id into saved;
  else
   if p_expected is null then raise exception 'Simpan draf terlebih dahulu';end if;
   select * into row0 from wms_growth_private.plans where id=p_expected and year=2027 for update;
   if row0.state is distinct from 'DRAFT' then raise exception 'Versi draf sudah berubah atau disetujui';end if;
   perform wms_growth_private.validate_plan(row0.payload);
   update wms_growth_private.plans set state='APPROVED',approved_by=auth.uid(),approved_at=clock_timestamp() where id=p_expected and state='DRAFT';
  end if;
 end if;
 select jsonb_build_object('id',id,'state',state,'payload',payload,'created_at',created_at,'approved_at',approved_at) into draft0
  from wms_growth_private.plans where year=2027 order by created_at desc,id desc limit 1;
 select jsonb_build_object('id',id,'state',state,'payload',payload,'created_at',created_at,'approved_at',approved_at) into approved0
  from wms_growth_private.plans where year=2027 and state='APPROVED' order by approved_at desc,id desc limit 1;
 return jsonb_build_object('can_edit',r='owner','latest',draft0,'approved',approved0);
end $$;
revoke all on function public.wms_growth_plan_v1(text,jsonb,uuid) from public,anon;
grant execute on function public.wms_growth_plan_v1(text,jsonb,uuid) to authenticated;
-- Both revenue reports use the identical existing, permission-checked WMS source.
-- Missing YTD or missing history cannot become zero or a false growth percentage.
create or replace function public.wms_growth_report_v1()
returns jsonb language plpgsql stable security definer set search_path='' set timezone='Asia/Jakarta' as $$
declare r text:=wms_growth_private.role_v1(); baseline jsonb; current0 jsonb; previous0 jsonb; hist jsonb; stamp0 timestamptz; err0 text; y date:=least((current_date-1),date '2027-12-31');
begin
 baseline:=public.wms_combined_sales_report_v3(date '2026-01-01',date '2026-12-31');
 if y>=date '2027-01-01' then
  begin current0:=public.wms_combined_sales_report_v3(date '2027-01-01',y);
  exception when others then err0:='Realisasi 2027 belum dapat dimuat dari laporan resmi.'; end;
  begin previous0:=public.wms_combined_sales_report_v3(date '2026-01-01',(y-interval '1 year')::date);
  exception when others then previous0:=null;end;
 end if;
 select payload,captured_at into hist,stamp0 from wms_growth_private.history where id='2025-2026-v1';
 return jsonb_build_object('baseline',baseline,'current',current0,'previous_same_period',previous0,'current_error',err0,
  'history',hist,'history_captured_at',stamp0,'can_edit',r='owner','as_of',now());
end $$;
revoke all on function public.wms_growth_report_v1() from public,anon;
grant execute on function public.wms_growth_report_v1() to authenticated;
