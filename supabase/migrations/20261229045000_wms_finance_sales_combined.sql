BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
-- Combined reporting only. No writes, no checkout or inventory locks.
-- Reuse the exact Finance audit source for signed ledger, document lines and historical HPP.
CREATE FUNCTION public.wms_finance_sales_combined_v1(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $f$
DECLARE a uuid:=auth.uid(); who text; w uuid; lo date; hi date; t0 timestamptz; t1 timestamptz; m text; eid uuid;
        selected jsonb; ans jsonb;
BEGIN
 SELECT role::text INTO who FROM public.profiles WHERE id=a AND is_active;
 IF who IS NULL OR NOT (who IN ('owner','admin') OR (who='finance' AND public.wms_finance_can_access_v1() IS TRUE))
 OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>4000 THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses laporan Finance ditolak';
 END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses z ON z.id=c.warehouse_id AND z.is_active WHERE c.warehouse_key='STORE';
 m:=p->>'mode'; lo:=(p->>'from')::date; hi:=(p->>'to')::date;
 IF m IS NULL OR m NOT IN ('combined','regular','event') OR lo IS NULL OR hi IS NULL OR lo<date '2020-01-01'
 OR hi-lo NOT BETWEEN 0 AND 30 OR hi>current_date THEN RAISE EXCEPTION 'Pilih sumber dan periode maksimal 31 hari WIB'; END IF;
 IF m='event' THEN
  eid:=nullif(p->>'event','')::uuid;
  IF eid IS NOT NULL AND NOT EXISTS(SELECT FROM public.pos_event_p0 e WHERE e.id=eid AND e.wh=w) THEN RAISE EXCEPTION 'Event tidak tersedia';END IF;
 END IF;
 t0:=lo::timestamp AT TIME ZONE 'Asia/Jakarta';t1:=(hi+1)::timestamp AT TIME ZONE 'Asia/Jakarta';
 -- Only shifts with actual in-period posted entries, not opening/closing dates.
 SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]') INTO selected FROM (
  SELECT DISTINCT 'regular'::text mode,l.shift_id sid FROM public.pos_till_log l
   JOIN public.pos_till_shifts s ON s.id=l.shift_id AND s.wh_id=w
   WHERE m IN ('combined','regular') AND l.wh_id=w AND l.at_time>=t0 AND l.at_time<t1 AND l.action IN ('checkout','execute')
  UNION ALL
  SELECT DISTINCT 'event'::text,l.shift_id FROM public.ce_log l
   JOIN public.ce_shift s ON s.id=l.shift_id AND s.event=l.event JOIN public.pos_event_p0 e ON e.id=l.event AND e.wh=w
   WHERE m IN ('combined','event') AND (eid IS NULL OR l.event=eid) AND l.stamp>=t0 AND l.stamp<t1
    AND (l.action='checkout' OR EXISTS(SELECT FROM public.ce_void v WHERE v.approved=l.req))
 ) q;
 IF jsonb_array_length(selected)>200 THEN RAISE EXCEPTION 'Persempit periode: lebih dari 200 shift';END IF;
 WITH sources AS MATERIALIZED (
  SELECT x.mode,public.wms_finance_shift_source_v1(x.mode,x.sid,w) doc
  FROM jsonb_to_recordset(selected) x(mode text,sid uuid)
 ), docs AS MATERIALIZED (
  SELECT s.mode,(r->>'at_time')::timestamptz stamp,r
  FROM sources s CROSS JOIN LATERAL jsonb_array_elements(s.doc->'receipts') r
  WHERE (r->>'at_time')::timestamptz>=t0 AND (r->>'at_time')::timestamptz<t1
 ), facts AS (
  SELECT mode,(stamp AT TIME ZONE 'Asia/Jakarta')::date sale_date,
   (r->>'ledger')::numeric net,CASE WHEN r->>'entry'='Penjualan' THEN 1 WHEN r->>'entry'='Void' THEN -1 ELSE 0 END notes,
   CASE WHEN r->>'entry'='Penjualan' THEN 1 ELSE 0 END checkouts,
   CASE WHEN r->>'entry'='Void' THEN 1 ELSE 0 END voids,
   i.qty,i.hpp,
   (r->>'recorded' IS NULL OR r->>'ledger' IS NULL OR r->>'gross' IS NULL OR r->>'entry'='Koreksi tidak terhubung' OR
    (r->>'recorded')::numeric IS DISTINCT FROM (r->>'ledger')::numeric OR
    (SELECT coalesce(sum((v->>'net')::numeric),0) FROM jsonb_array_elements(r->'payments') v) IS DISTINCT FROM (r->>'ledger')::numeric OR i.lines=0) issue,
   (i.lines=0 OR i.qty_missing>0 OR r->>'entry'='Koreksi tidak terhubung') qty_unknown,
   (i.lines=0 OR i.qty_missing>0 OR i.hpp_missing>0 OR r->>'entry'='Koreksi tidak terhubung') hpp_unknown
  FROM docs CROSS JOIN LATERAL (
   SELECT count(*) lines,count(*) FILTER(WHERE j->>'qty' IS NULL) qty_missing,
    count(*) FILTER(WHERE j->>'hpp' IS NULL) hpp_missing,
    sum((j->>'qty')::numeric) qty,sum((j->>'qty')::numeric*(j->>'hpp')::numeric) hpp
   FROM jsonb_array_elements(r->'items') j
  ) i
 ), agg AS (
  SELECT mode,sale_date,grouping(mode) gm,grouping(sale_date) gd,
   coalesce(sum(net),0) net,coalesce(sum(notes),0) notes,coalesce(sum(checkouts),0) checkouts,coalesce(sum(voids),0) voids,
   CASE WHEN coalesce(bool_or(qty_unknown),false) THEN NULL ELSE coalesce(sum(qty),0) END qty,
   CASE WHEN coalesce(bool_or(hpp_unknown),false) THEN NULL ELSE coalesce(sum(hpp),0) END hpp,
   count(*) FILTER(WHERE issue) issues,count(*) postings
  FROM facts GROUP BY GROUPING SETS ((mode,sale_date),(mode),())
 ), result AS (
  SELECT mode,sale_date,gm,gd,jsonb_build_object('source',mode,'date',sale_date,'net',net,'notes',notes,'checkouts',checkouts,
   'voids',voids,'qty',qty,'hpp',hpp,'profit',CASE WHEN hpp IS NOT NULL THEN net-hpp END,
   'margin',CASE WHEN hpp IS NOT NULL AND net>0 THEN round(100*(net-hpp)/net,2) END,
   'aov',CASE WHEN notes>0 AND net>=0 THEN round(net/notes) END,'issues',issues,'postings',postings) j
  FROM agg
 )
 SELECT jsonb_build_object('total',(SELECT j FROM result WHERE gm=1 AND gd=1),
  'sources',coalesce((SELECT jsonb_agg(j ORDER BY mode) FROM result WHERE gm=0 AND gd=1),'[]'),
  'rows',coalesce((SELECT jsonb_agg(j ORDER BY sale_date DESC,mode) FROM result WHERE gm=0 AND gd=0),'[]'),
  'from',lo,'to',hi,'as_of',statement_timestamp(),'mode',m,'event',eid) INTO ans;
 RETURN ans;
END $f$;
REVOKE ALL ON FUNCTION public.wms_finance_sales_combined_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_finance_sales_combined_v1(jsonb) TO authenticated;
COMMIT;
