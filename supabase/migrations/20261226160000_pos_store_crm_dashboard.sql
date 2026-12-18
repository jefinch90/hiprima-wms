BEGIN;
SET LOCAL lock_timeout='2s';
CREATE INDEX pos_crm_sales_customer_time ON public.pos_store_sales(warehouse_id,customer,created_at DESC,request_id) WHERE customer IS NOT NULL;
CREATE INDEX pos_crm_completed_case_sale ON public.pos_till_cases(sale_id) WHERE status='Selesai';

CREATE FUNCTION public.wms_store_crm_v1(p jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp
AS $crm$
DECLARE uid uuid:=auth.uid(); wh uuid; mode text; term text; digits text; target uuid;
 skip int; today date:=(statement_timestamp() AT TIME ZONE 'Asia/Jakarta')::date;
 birthday boolean; answer jsonb;
BEGIN
 IF uid IS NULL OR NOT EXISTS(SELECT FROM public.profiles r WHERE r.id=uid AND r.is_active AND r.role::text IN ('owner','admin')) THEN
  RAISE EXCEPTION 'Akses CRM STORE ditolak';
 END IF;
 SELECT c.warehouse_id INTO STRICT wh FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active;
 IF public.wms_can_operate(wh) IS NOT TRUE OR public.wms_v675_financial_read() IS NOT TRUE OR
    NOT EXISTS(SELECT FROM public.pos_store_control WHERE singleton AND crm) THEN
  RAISE EXCEPTION 'Akses CRM STORE ditolak';
 END IF;
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR coalesce(p->>'op','') NOT IN ('list','detail')
  OR coalesce(p->>'offset','0') !~ '^[0-9]{1,5}$' THEN RAISE EXCEPTION 'Filter CRM tidak sah'; END IF;
 mode:=p->>'op'; skip:=coalesce((p->>'offset')::int,0);
 IF skip>20000 OR skip%25<>0 THEN RAISE EXCEPTION 'Halaman CRM tidak sah'; END IF;
 IF mode='list' THEN
  IF p-ARRAY['op','offset','query','birthday']<>'{}'::jsonb OR (p ? 'query' AND jsonb_typeof(p->'query')<>'string')
    OR (p ? 'birthday' AND jsonb_typeof(p->'birthday')<>'boolean') THEN RAISE EXCEPTION 'Filter CRM tidak sah'; END IF;
  term:=btrim(coalesce(p->>'query',''));
  birthday:=coalesce((p->>'birthday')::boolean,false);
  IF char_length(term)>80 OR char_length(term)=1 THEN RAISE EXCEPTION 'Cari minimal 2 karakter'; END IF;
  digits:=regexp_replace(term,'[ ().-]','','g');
  IF digits~'^(0|[+]62|62)8[1-9][0-9]{7,10}$' THEN digits:=regexp_replace(digits,'^(0|[+]62)','62'); ELSE digits:=NULL; END IF;

  WITH active_sales AS MATERIALIZED (
   SELECT s.customer,count(*)::bigint visits,min(e.at_time) first_visit,max(e.at_time) last_visit
   FROM public.pos_store_sales s
   JOIN public.pos_store_customers c ON c.id=s.customer AND c.warehouse_id=wh
   JOIN public.pos_till_log e ON e.id=s.request_id AND e.wh_id=wh AND e.action='checkout'
   WHERE s.warehouse_id=wh AND s.customer IS NOT NULL
    AND NOT EXISTS(SELECT FROM public.pos_till_cases k JOIN public.pos_till_log x
             ON x.id=k.completion AND x.wh_id=wh AND x.action='execute'
             WHERE k.sale_id=s.request_id AND k.status='Selesai' AND k.kind='Void')
   GROUP BY s.customer
  ), scope AS MATERIALIZED (
    SELECT c.id,c.display_name name,c.phone,c.birthday_mmdd,c.created_at,coalesce(a.visits,0) visits,a.last_visit,a.first_visit,
     coalesce(left(c.birthday_mmdd,2)=to_char(today,'MM'),false) birthday_month
    FROM public.pos_store_customers c LEFT JOIN active_sales a ON a.customer=c.id WHERE c.warehouse_id=wh
  ), stats AS (
    SELECT count(*) profiles,count(*) FILTER(WHERE visits=1) single_visit,count(*) FILTER(WHERE visits>1) repeat_visit,
    count(*) FILTER(WHERE last_visit>=((today-30)::timestamp AT TIME ZONE 'Asia/Jakarta')) active_30,
    count(*) FILTER(WHERE last_visit<((today-30)::timestamp AT TIME ZONE 'Asia/Jakarta')) inactive_30,
    count(*) FILTER(WHERE birthday_month) birthdays
    FROM scope
  ), matching AS MATERIALIZED (
    SELECT * FROM scope WHERE (NOT birthday OR birthday_month)
      AND (term='' OR (digits IS NOT NULL AND phone=digits) OR (digits IS NULL AND strpos(lower(name),lower(term))>0))
  ), page AS MATERIALIZED (
    SELECT * FROM matching ORDER BY last_visit DESC NULLS LAST,created_at DESC,id LIMIT 25 OFFSET skip
  ), rows AS (
    SELECT a.id,a.name,
     '•••• '||right(a.phone,4) phone_hint,a.created_at,a.visits,a.last_visit,
     coalesce(m.net,0) net
    FROM page a LEFT JOIN LATERAL (
      SELECT sum(e.net+coalesce(c.delta,0)) net
      FROM public.pos_store_sales s JOIN public.pos_till_log e ON e.id=s.request_id AND e.wh_id=wh AND e.action='checkout'
      LEFT JOIN LATERAL (
       SELECT sum(x.net) delta FROM public.pos_till_cases k JOIN public.pos_till_log x
        ON x.id=k.completion AND x.wh_id=wh AND x.action='execute' WHERE k.sale_id=s.request_id AND k.status='Selesai'
      ) c ON true
      WHERE s.warehouse_id=wh AND s.customer=a.id
    ) m ON true
  )
  SELECT jsonb_build_object('stats',to_jsonb(stats),'total',(SELECT count(*) FROM matching),
    'rows',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.last_visit DESC NULLS LAST,r.created_at DESC,r.id) FROM rows r),'[]'))
  INTO answer FROM stats;
  RETURN answer;
 END IF;

 IF p-ARRAY['op','offset','id']<>'{}'::jsonb OR coalesce(p->>'id','') !~ '^[0-9a-fA-F-]{36}$' THEN RAISE EXCEPTION 'Profil tidak tersedia'; END IF;
 target:=(p->>'id')::uuid;
 IF NOT EXISTS(SELECT FROM public.pos_store_customers WHERE id=target AND warehouse_id=wh) THEN RAISE EXCEPTION 'Profil tidak tersedia'; END IF;
 WITH sale AS MATERIALIZED (
  SELECT s.request_id id,e.at_time,e.net paid,e.outcome,
    coalesce(e.outcome->>'receipt_no',s.receipt->>'receipt_no',s.request_id::text) receipt,
    coalesce(e.outcome->>'method',e.tender,'Tidak tercatat') method,
    coalesce(k.net,0) delta,coalesce(k.voided,false) voided
  FROM public.pos_store_sales s JOIN public.pos_till_log e ON e.id=s.request_id AND e.wh_id=wh AND e.action='checkout'
  LEFT JOIN LATERAL (
   SELECT sum(x.net) net,bool_or(k.kind='Void') voided
   FROM public.pos_till_cases k JOIN public.pos_till_log x ON x.id=k.completion AND x.wh_id=wh AND x.action='execute'
   WHERE k.sale_id=s.request_id AND k.status='Selesai'
  ) k ON true
  WHERE s.warehouse_id=wh AND s.customer=target
 ), summary AS (
   SELECT count(*) receipts,count(*) FILTER(WHERE NOT voided) visits,max(at_time) FILTER(WHERE NOT voided) last_visit,
    coalesce(sum(paid+delta),0) net FROM sale
 ), paypage AS (
  SELECT * FROM sale ORDER BY at_time DESC,id LIMIT 25 OFFSET skip
 ), detail AS (
  SELECT x.id,x.at_time,x.receipt,x.method,x.paid,x.delta,x.paid+x.delta net,
   coalesce((SELECT sum(coalesce((l->>'discount')::bigint,0)) FROM jsonb_array_elements(x.outcome->'lines') l),0)
      + coalesce((x.outcome->>'spent')::bigint,0)*coalesce(
         (SELECT pos.redeem_value FROM public.pos_store_ledger pos WHERE pos.sale_id=x.id AND pos.customer_id=target),0) discounts,
   coalesce((SELECT jsonb_agg(jsonb_build_object('sku',l->>'sku','product',l->>'product','qty',l->'qty'))
     FROM jsonb_array_elements(x.outcome->'lines') l),'[]') items,
   coalesce((SELECT jsonb_agg(jsonb_build_object('kind',k.kind,'at_time',e.at_time,'delta',e.net) ORDER BY e.at_time,e.id)
     FROM public.pos_till_cases k JOIN public.pos_till_log e ON e.id=k.completion AND e.wh_id=wh AND e.action='execute'
     WHERE k.sale_id=x.id AND k.status='Selesai'),'[]') corrections
  FROM paypage x
 )
 SELECT jsonb_build_object('profile',jsonb_build_object('name',c.display_name,'phone',c.phone,
    'birthday',c.birthday_mmdd,'registered',c.created_at,'whatsapp',c.whatsapp),
  'summary',to_jsonb(summary),
  'history',coalesce((SELECT jsonb_agg(to_jsonb(detail) ORDER BY at_time DESC,id) FROM detail),'[]'),
  'loyalty',jsonb_build_object(
    'active',(SELECT loyalty FROM public.pos_store_control WHERE singleton),
    'balance',m.balance,'joined',m.opted_in_at,
    'history',coalesce((SELECT jsonb_agg(to_jsonb(j) ORDER BY j.recorded_at DESC,j.id) FROM (
     SELECT s.request_id id,coalesce(s.receipt->>'receipt_no',s.request_id::text) receipt,
      l.earned,l.spent,l.balance_after,l.recorded_at FROM public.pos_store_ledger l
     JOIN public.pos_store_sales s ON s.request_id=l.sale_id AND s.warehouse_id=wh AND s.customer=target
     WHERE l.customer_id=target ORDER BY l.recorded_at DESC,s.request_id LIMIT 25
    ) j),'[]'))) INTO answer
 FROM summary CROSS JOIN public.pos_store_customers c
 LEFT JOIN public.pos_store_members m ON m.customer_id=c.id
 WHERE c.id=target AND c.warehouse_id=wh;
 RETURN answer;
END;
$crm$;

REVOKE ALL ON FUNCTION public.wms_store_crm_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_store_crm_v1(jsonb) TO authenticated;
COMMIT;
