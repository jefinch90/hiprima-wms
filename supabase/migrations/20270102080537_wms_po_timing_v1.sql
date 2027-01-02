-- Candidate only: no execution against the production database before explicit approval.
-- The private system entry point is security-definer with a strict service_role check.
-- No grant or change to any existing public forecast function.

create schema wms_po_timing_private;
revoke all on schema wms_po_timing_private from public, anon, authenticated, service_role;
grant usage on schema wms_po_timing_private to service_role;

create table wms_po_timing_private.runs(
  day date primary key,
  captured_at timestamptz not null,
  source_date date not null,
  row_count integer not null check(row_count>0),
  constraint source_day check(source_date=day-1)
);
create table wms_po_timing_private.observations(
  day date not null references wms_po_timing_private.runs(day),
  variant_id uuid not null,
  sku text not null,
  vendor text,
  stock numeric,
  incoming numeric,
  forecast numeric,
  lead_days int,
  safety_days int,
  need numeric,
  due_date date,
  state text not null check(state in ('actionable','covered','unverified','incoming_uncertain')),
  reason text not null,
  primary key(day,variant_id),
  constraint actionable_due check((state='actionable')=(due_date is not null))
);
create index observations_variant_day on wms_po_timing_private.observations(variant_id,day desc);
alter table wms_po_timing_private.runs enable row level security;
alter table wms_po_timing_private.observations enable row level security;
revoke all on all tables in schema wms_po_timing_private from public, anon, authenticated, service_role;

-- Pure classifier; only valid H-1, 90-day regular demand and verified lead time.
-- Incoming PO dates are not confirmed arrivals by themselves; never penalize an employee
-- if unresolved incoming can change the deadline. No changes to existing forecast.
create function wms_po_timing_private.classify(p_day date,p jsonb)
returns table(state text, due_date date, reason text)
language plpgsql immutable set search_path='' as $$
declare
  stock numeric; incoming numeric; demand numeric; need numeric; lead int; safety int;
begin
  if p->>'v4_status' is distinct from 'SIMULATION_ONLY'
     or p->>'production_policy' is distinct from 'ACTIVE_SIMULATION_ONLY'
     or p->>'lead_time_source' is distinct from 'VERIFIED_VENDOR'
     or p->>'vendor_review_status' is distinct from 'VERIFIED'
     or nullif(btrim(p->>'vendor_name'),'') is null
     or p->>'demand_basis' is distinct from 'REGULAR_AFTER_VOID'
     or (p->>'demand_as_of_date')::date is distinct from p_day-1
     or (p->>'demand_source_days')::numeric is distinct from 90::numeric then
    return query select 'unverified'::text,null::date,'Forecast, vendor, kebijakan atau data H-1 belum valid'::text; return;
  end if;
  stock:=(p->>'v4_stock_normal_units')::numeric;
  incoming:=(p->>'v4_incoming_po_final_units')::numeric;
  demand:=(p->>'forecast_daily')::numeric;
  need:=(p->>'v4_net_need_before_moq')::numeric;
  lead:=(p->>'vendor_lead_time_days')::integer;
  safety:=(p->>'safety_days')::integer;
  if stock is null or stock<0 or stock<>trunc(stock)
     or incoming is null or incoming<0 or incoming<>trunc(incoming)
     or need is null or need<0 or need<>trunc(need)
     or demand is null or demand<=0 or demand='NaN'::numeric
     or lead is null or lead not between 1 and 365
     or safety is null or safety not between 0 and 365
     or stock='NaN'::numeric or incoming='NaN'::numeric or need='NaN'::numeric
     or stock='Infinity'::numeric or incoming='Infinity'::numeric or need='Infinity'::numeric or demand='Infinity'::numeric then
    return query select 'unverified'::text,null::date,'Stok, forecast, qty, lead time atau safety belum valid'::text; return;
  end if;
  if need=0 then return query select 'covered'::text,null::date,'Kebutuhan bersih nol menurut engine'::text; return; end if;
  if incoming>0 then return query select 'incoming_uncertain'::text,null::date,'PO berjalan; ETA belum cukup terkonfirmasi untuk penilaian tim'::text; return; end if;
  if abs(floor(stock/demand)-lead-safety)>730 then
    return query select 'unverified'::text,null::date,'Proyeksi di luar rentang penilaian'::text; return;
  end if;
  return query select 'actionable'::text,p_day+(floor(stock/demand)::int-lead-safety),'Batas masuk safety stock dikurangi lead time vendor'::text;
exception when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
  return query select 'unverified'::text,null::date,'Format sumber tidak valid'::text;
end $$;

-- A malformed metric does not block valid SKUs; it stays unknown for that SKU.
create function wms_po_timing_private.safe_number(p text)
returns numeric language plpgsql immutable set search_path='' as $$
declare n numeric; begin
  n:=p::numeric; if n in ('NaN'::numeric,'Infinity'::numeric,'-Infinity'::numeric) then return null;end if;return n;
exception when invalid_text_representation or numeric_value_out_of_range then return null;end $$;
create function wms_po_timing_private.safe_integer(p text)
returns int language plpgsql immutable set search_path='' as $$
begin return p::int;exception when invalid_text_representation or numeric_value_out_of_range then return null;end $$;

-- Only system worker may initiate capture. Entire statement is atomic: any invalid
-- page, duplicate or stale source rolls back the run. No backdating argument.
create function wms_po_timing_private.capture_current()
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  d date:=(statement_timestamp() at time zone 'Asia/Jakarta')::date;
  ts timestamptz:=statement_timestamp();
  n int:=0; count_page int; off int:=0; p jsonb; c record; done boolean:=false;
begin
  if current_setting('role',true) is distinct from 'service_role' then
    raise exception 'System capture only' using errcode='42501'; end if;
  if not pg_try_advisory_xact_lock(821270125) then
    return jsonb_build_object('status','BUSY','day',d); end if;
  if exists(select 1 from wms_po_timing_private.runs r where r.day=d) then
    return (select jsonb_build_object('status','ALREADY_CAPTURED','day',d,'rows',r.row_count,'captured_at',r.captured_at) from wms_po_timing_private.runs r where r.day=d);
  end if;
  -- Placeholder row lives only within this transaction, with positive check.
  insert into wms_po_timing_private.runs values(d,ts,d-1,1);
  while off<20000 loop
    count_page:=0;
    for p in select * from public.get_fashion_production_preview_v4(30,7,200,off) loop
      count_page:=count_page+1;
      if (p->>'demand_as_of_date')::date is distinct from d-1
         or (p->>'demand_source_days')::numeric is distinct from 90::numeric
         or p->>'demand_basis' is distinct from 'REGULAR_AFTER_VOID'
         or nullif(p->>'variant_id','') is null or nullif(p->>'sku_master','') is null then
        raise exception 'Forecast belum lengkap H-1 atau identitas SKU tidak valid'; end if;
      select * into c from wms_po_timing_private.classify(d,p);
      insert into wms_po_timing_private.observations(day,variant_id,sku,vendor,stock,incoming,forecast,lead_days,safety_days,need,due_date,state,reason)
      values(d,(p->>'variant_id')::uuid,p->>'sku_master',p->>'vendor_name',
        wms_po_timing_private.safe_number(p->>'v4_stock_normal_units'),wms_po_timing_private.safe_number(p->>'v4_incoming_po_final_units'),
        wms_po_timing_private.safe_number(p->>'forecast_daily'),wms_po_timing_private.safe_integer(p->>'vendor_lead_time_days'),
        wms_po_timing_private.safe_integer(p->>'safety_days'),wms_po_timing_private.safe_number(p->>'v4_net_need_before_moq'),c.due_date,c.state,c.reason);
      n:=n+1;
    end loop;
    if count_page>200 then raise exception 'Page size mismatch'; end if;
    if count_page<200 then done:=true;exit;end if;
    off:=off+200;
  end loop;
  if not done or n=0 then raise exception 'Forecast tidak lengkap'; end if;
  update wms_po_timing_private.runs set row_count=n where day=d;
  return jsonb_build_object('status','COMPLETE','day',d,'rows',n,'captured_at',ts);
end $$;

-- Freeze first deadline in the contiguous actionable period before review. Missing days
-- / uncertain supply cut the period. A first observed expired deadline is inherited risk,
-- not evidence of delay by staff. A current or previous calendar-day capture is required.
create function wms_po_timing_private.episode(p_variant uuid,p_at timestamptz)
returns table(first_day date,deadline date,first_captured_at timestamptz,baseline_risk boolean,latest_day date)
language sql stable set search_path='' as $$
with all_rows as (
 select o.day,o.state,o.due_date,o.vendor,o.lead_days,o.safety_days,r.captured_at from wms_po_timing_private.observations o
 join wms_po_timing_private.runs r using(day)
 where o.variant_id=p_variant and r.captured_at<=p_at
), latest as (
 select * from all_rows order by day desc limit 1
), ordered as (
 select a.*,row_number() over(order by a.day desc) rn from all_rows a cross join latest l
 where a.state='actionable' and a.vendor is not distinct from l.vendor and a.lead_days is not distinct from l.lead_days and a.safety_days is not distinct from l.safety_days
), continuous as (
 select a.*,l.day as last_day from ordered a cross join latest l
 where l.state='actionable' and l.day >= (p_at at time zone 'Asia/Jakarta')::date-1
 and a.day=l.day-(a.rn::int-1)
)
select day,due_date,captured_at,due_date<=day,last_day
from continuous order by day asc limit 1
$$;

-- Pure score: no fabricated timestamps, not a disciplinary score. Calendar dates WIB.
-- "baseline" excludes pre-existing risk; late stage is where the deadline was crossed,
-- not an assignment of fault. Manual/historical PO have no trusted conversion link.
create function wms_po_timing_private.score(p_first timestamptz,p_due date,p_baseline boolean,p_review timestamptz,p_submit timestamptz,p_approve timestamptz,p_final timestamptz)
returns jsonb language plpgsql immutable set search_path='' as $$
declare
  d date; late int; stage text;
begin
  if p_first is null or p_due is null or p_baseline is null
     or p_review is null or p_submit is null or p_approve is null or p_final is null
     or not (p_first<=p_review and p_review<=p_submit and p_submit<=p_approve and p_approve<=p_final)
  then return jsonb_build_object('status','unknown','late_days',null,'stage',null); end if;
  if p_baseline then return jsonb_build_object('status','baseline','late_days',null,'stage',null); end if;
  d:=(p_final at time zone 'Asia/Jakarta')::date;
  late:=greatest(0,d-p_due);
  if late=0 then return jsonb_build_object('status','on_time','late_days',0,'stage',null); end if;
  stage:=case when (p_review at time zone 'Asia/Jakarta')::date>p_due then 'review'
       when (p_submit at time zone 'Asia/Jakarta')::date>p_due then 'submit'
       when (p_approve at time zone 'Asia/Jakarta')::date>p_due then 'approval'
       else 'finalize' end;
  return jsonb_build_object('status','late','late_days',late,'stage',stage);
end $$;

-- Only existing production roles can view the aggregate and SKU-level timing; no actor PII.
-- Read paths use conversion lineage, not matching by SKU or historical import time.
create function public.wms_po_timing_report_v1()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  d date:=(statement_timestamp() at time zone 'Asia/Jakarta')::date;
  latest wms_po_timing_private.runs%rowtype;
  pending jsonb:='[]'::jsonb; results jsonb:='[]'::jsonb; counts jsonb:='{}'::jsonb; totals jsonb:='{}'::jsonb;
begin
  perform public.wms_v43c_assert_role(array['owner','admin','warehouse_manager','operational_manager']);
  select * into latest from wms_po_timing_private.runs where day<=d order by day desc limit 1;
  if latest.day=d then
    with p as (
      select o.*,e.first_day,e.deadline,e.baseline_risk
      from wms_po_timing_private.observations o
      cross join lateral wms_po_timing_private.episode(o.variant_id,statement_timestamp()) e
      where o.day=d and o.state='actionable'
    ), listed as (
      select variant_id,sku,vendor,need,first_day,deadline,
       case when baseline_risk then 'baseline' when deadline<d then 'overdue' when deadline=d then 'due_today' else 'upcoming' end as status
      from p
    )
    select coalesce((select jsonb_agg(to_jsonb(t)) from (select * from listed order by deadline,sku limit 30)t),'[]'::jsonb),
      jsonb_build_object('overdue',count(*) filter(where status='overdue'),'due_today',count(*) filter(where status='due_today'),'upcoming',count(*) filter(where status='upcoming'),'baseline',count(*) filter(where status='baseline'),'uncertain',(select count(*) from wms_po_timing_private.observations where day=d and state in ('unverified','incoming_uncertain'))) into pending,totals from listed;
  end if;
  with linked as (
    select l.id line_id,l.variant_id,o.status po_status,o.order_date,o.finalized_at,
      rl.created_at review_at,a.submitted_at,a.decided_at approved_at,
      e.first_day,e.deadline,e.first_captured_at,e.baseline_risk,
      case when o.status in ('FINAL','CLOSED') and a.status='APPROVED' and l.ordered_qty>l.cancelled_qty
       then wms_po_timing_private.score(e.first_captured_at,e.deadline,e.baseline_risk,rl.created_at,a.submitted_at,a.decided_at,o.finalized_at)
       else jsonb_build_object('status','unknown','late_days',null,'stage',null) end as score
    from public.wms_production_po_conversion_lines cl
    join public.wms_po_lines l on l.id=cl.po_line_id
    join public.wms_po_orders o on o.id=l.po_id
    join public.wms_production_po_conversion_orders co on co.id=cl.conversion_order_id and co.po_id=o.id
    join public.wms_production_po_conversions c on c.id=cl.conversion_id and c.id=co.conversion_id
    join public.wms_production_operational_approvals a on a.id=c.operational_approval_id and a.batch_id=c.source_batch_id
    join public.wms_production_review_lines rl on rl.id=cl.source_review_line_id and rl.batch_id=a.batch_id and rl.variant_id=l.variant_id
    left join lateral wms_po_timing_private.episode(l.variant_id,rl.created_at) e on true
    where o.status in ('DRAFT','FINAL','CLOSED') and coalesce(o.finalized_at,o.created_at)>=statement_timestamp()-interval '90 days'
  ), dedup as (
    select * from linked k where (select count(*) from linked j where j.line_id=k.line_id)=1
  )
  select coalesce(jsonb_agg(jsonb_build_object('line_id',line_id,'first_day',first_day,'deadline',deadline,'review_at',review_at,'submitted_at',submitted_at,'approved_at',approved_at,'finalized_at',finalized_at)||score order by line_id),'[]'::jsonb),
  jsonb_build_object('on_time',count(*) filter(where score->>'status'='on_time'),'late',count(*) filter(where score->>'status'='late'),'baseline',count(*) filter(where score->>'status'='baseline'),'unknown',count(*) filter(where score->>'status'='unknown'))
  into results,counts from dedup;
  return jsonb_build_object('day',d,'capture_status',case when latest.day=d then 'current' when latest.day is null then 'missing' else 'stale' end,'captured_at',latest.captured_at,'source_date',latest.source_date,'rows',latest.row_count,'pending',pending,'pending_counts',totals,'results',results,'score_counts',counts);
end $$;
revoke all on all functions in schema wms_po_timing_private from public, anon, authenticated, service_role;
grant execute on function wms_po_timing_private.capture_current() to service_role;
revoke all on function public.wms_po_timing_report_v1() from public, anon, authenticated, service_role;
grant execute on function public.wms_po_timing_report_v1() to authenticated;

-- No scheduler installed in this migration. Approved daily automation calls
-- BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL ROLE service_role; SELECT wms_po_timing_private.capture_current(); COMMIT;
-- at 06:15 WIB after 05:00 imports (retry 07:30 and 09:30 on failures).
-- Capture uses current database clock, no manual timestamp or backfill.
