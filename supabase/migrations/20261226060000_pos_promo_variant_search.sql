BEGIN;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='25s';
DO $baseline$
DECLARE f regprocedure:='public.wms_pos_promo_pilot(text,jsonb)'::regprocedure;
BEGIN
 IF NOT EXISTS(SELECT FROM pg_proc p WHERE oid=f AND prosecdef AND proowner='postgres'::regrole
 AND proacl::text='{postgres=X/postgres,authenticated=X/postgres}'
 AND md5(replace(pg_get_functiondef(oid),chr(13)||chr(10),chr(10)))='b1fc37fcc31607504f033336bbd7f236')
 THEN RAISE EXCEPTION 'Hosted promo RPC drift'; END IF;
 IF NOT EXISTS(SELECT FROM pg_proc WHERE oid='public.wms_pos_store_v1(text,jsonb)'::regprocedure
 AND md5(replace(pg_get_functiondef(oid),chr(13)||chr(10),chr(10)))='ea1347748e788d7e41064832c45df98b')
 THEN RAISE EXCEPTION 'Hosted checkout drift'; END IF;
END $baseline$;
CREATE OR REPLACE FUNCTION public.wms_pos_promo_pilot(op text,p jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $$
DECLARE
 uid uuid:=auth.uid(); who text; whid uuid; boss boolean; t timestamptz;
 r public.pos_pilot_promos%ROWTYPE; k text; dest uuid[]; live_mode boolean; promos_mode boolean; facts jsonb; proposal jsonb; result jsonb;
BEGIN
 SELECT role::text INTO STRICT who FROM public.profiles WHERE id=uid AND is_active FOR SHARE;
 boss:=who IN ('owner','admin');
 IF who IS NULL OR who NOT IN ('sales_coordinator','operational_manager','owner','admin','warehouse_manager','warehouse_staff')
 OR (who IN ('warehouse_manager','warehouse_staff') AND op IS DISTINCT FROM 'quote')
 OR (who='sales_coordinator' AND op='quote') THEN RAISE EXCEPTION 'denied'; END IF;
 SELECT c.warehouse_id INTO STRICT whid FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active FOR SHARE OF c,w;
 IF who<>'sales_coordinator' THEN PERFORM public.wms_assert_warehouse_active(whid); END IF;
 -- Coordinator has only this narrow authoring capability, never an inventory permission.
 IF who<>'sales_coordinator' AND public.wms_can_operate(whid) IS NOT TRUE THEN RAISE EXCEPTION 'denied'; END IF;
 IF (boss OR who='operational_manager') AND public.wms_v675_financial_read() IS NOT TRUE THEN RAISE EXCEPTION 'denied'; END IF;
 IF op NOT IN ('quote','search','list') THEN PERFORM pg_advisory_xact_lock(hashtextextended('pos-promo:'||whid,0)); END IF;
 IF who='sales_coordinator' THEN
   IF (SELECT granted FROM public.pos_promo_access WHERE wh=whid AND person=uid ORDER BY seq DESC LIMIT 1) IS NOT TRUE THEN RAISE EXCEPTION 'assignment'; END IF;
 ELSIF NOT boss THEN
   PERFORM 1 FROM public.wms_staff_warehouses WHERE profile_id=uid AND warehouse_id=whid FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'denied'; END IF;
 END IF;
 SELECT sales,promo_live INTO live_mode,promos_mode FROM public.pos_store_control WHERE singleton AND loyalty IS FALSE
 AND ((NOT sales AND NOT promo_live) OR (sales
     AND NOT EXISTS (SELECT 1 FROM public.ce_gate WHERE enabled)
     AND ((promo_live AND op='quote') OR op IN ('list','search','assign','create','edit','submit','approve','reject','deactivate'))))
 FOR SHARE;
 IF NOT FOUND OR p IS NULL OR jsonb_typeof(p)<>'object' OR (op<>'list' AND (p->>'store')::uuid IS DISTINCT FROM whid)
 OR (p ? 'store' AND (p->>'store')::uuid IS DISTINCT FROM whid) THEN RAISE EXCEPTION 'denied'; END IF;
 t:=clock_timestamp();
 IF op='assign' AND boss THEN
   PERFORM 1 FROM public.profiles WHERE id=(p->>'person')::uuid AND role::text='sales_coordinator' AND is_active FOR SHARE;
   IF NOT FOUND OR jsonb_typeof(p->'granted') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'assignment'; END IF;
   INSERT INTO public.pos_promo_access(wh,person,actor,granted) VALUES(whid,(p->>'person')::uuid,uid,(p->>'granted')::boolean);
   RETURN '{}';
 END IF;
 IF op='search' THEN
   IF length(btrim(coalesce(p->>'q',''))) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'query'; END IF;
   IF p->>'view'='variants' THEN
     IF p->>'kind' IS DISTINCT FROM 'sku' OR length(btrim(p->>'q'))<2 OR (p-ARRAY['store','kind','q','view'])<>'{}'::jsonb
     THEN RAISE EXCEPTION 'query'; END IF;
     RETURN (
       WITH term AS (SELECT regexp_replace(lower(btrim(p->>'q')),'[[:space:]]+',' ','g') q),
       variants AS (
        SELECT v.id,v.sku label,b.id product_id,b.name product_name,b.product_code, pv.color,pv.size,
         CASE WHEN lower(v.sku)=t.q THEN 0 WHEN lower(b.product_code)=t.q THEN 1
              WHEN strpos(lower(v.sku),t.q)=1 THEN 2 WHEN strpos(lower(b.product_code),t.q)=1 THEN 3
              WHEN strpos(lower(b.name),t.q)=1 THEN 4 ELSE 5 END rank,
         lower(v.sku)=t.q exact_sku
        FROM public.pos_promo_catalog v
        JOIN public.product_variants pv ON pv.id=v.id
        JOIN public.products b ON b.id=pv.product_id CROSS JOIN term t
        WHERE v.wh=whid AND (strpos(lower(v.sku),t.q)>0 OR strpos(lower(b.product_code),t.q)>0
          OR strpos(regexp_replace(lower(b.name),'[[:space:]]+',' ','g'),t.q)>0)
        ORDER BY rank, product_name, label, v.id LIMIT 80)
       SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.rank,x.product_name,x.label,x.id),'[]'::jsonb) FROM variants x
     );
   END IF;
   RETURN (SELECT coalesce(jsonb_agg(z),'[]') FROM (
     SELECT DISTINCT CASE WHEN p->>'kind'='sku' THEN v.id ELSE v.category_id END id,
      CASE WHEN p->>'kind'='sku' THEN v.sku ELSE v.category END label
     FROM public.pos_promo_catalog v WHERE v.wh=whid AND strpos(lower(CASE WHEN p->>'kind'='sku' THEN v.sku ELSE v.category END),lower(p->>'q'))>0
     ORDER BY 2,1 LIMIT 30) z);
 END IF;
 IF op='quote' THEN
   IF jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 100 OR jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'cart'; END IF;
   WITH cart AS (
    SELECT v.id variant,l.id location,b.category_id,x.qty::numeric qty,x.price::numeric price,x.qty*v.selling_price subtotal
    FROM jsonb_to_recordset(p->'lines') x(variant uuid,location uuid,qty int,price bigint)
    JOIN public.inventory i ON i.variant_id=x.variant AND i.location_id=x.location
    JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
    JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
    WHERE a.warehouse_id=whid AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL'
      AND a.is_active AND l.is_active AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
      AND x.qty BETWEEN 1 AND least(9999,i.qty_on_hand) AND i.qty_on_hand>=x.qty
      AND v.selling_price=x.price AND x.price BETWEEN 1 AND 1000000000
   ), totals AS (
    SELECT sum(subtotal) gross FROM cart HAVING count(*)=jsonb_array_length(p->'lines')
      AND count(DISTINCT (variant,location))=count(*) AND sum(subtotal)<=9007199254740991
   ), marked AS (
    SELECT d.id,c.*,d.formula,d.components,d.pack,d.bonus,d.amount,d.gift_kind,
     (d.components->>c.variant::text)::numeric need,
     coalesce(d.kind='cart' OR (d.kind='sku' AND c.variant=ANY(d.targets)) OR (d.kind='category' AND c.category_id=ANY(d.targets)),false) buys,
     coalesce((d.gift_kind='sku' AND c.variant=ANY(d.gifts)) OR (d.gift_kind='category' AND c.category_id=ANY(d.gifts)),false) free
    FROM public.pos_pilot_promos d CROSS JOIN cart c
    WHERE d.wh=whid AND d.state='approved' AND d.starts<=t AND t<d.ends AND d.threshold<=(SELECT gross FROM totals)
   ), counts AS (
    SELECT m.*,sum(qty) OVER(PARTITION BY id,variant) sku_units,
     sum(qty) OVER(PARTITION BY id,variant ORDER BY location)-qty earlier,
     sum(qty) FILTER(WHERE buys) OVER(PARTITION BY id) bought,
     sum(qty) FILTER(WHERE free) OVER(PARTITION BY id) gifts_in,
     sum(qty) OVER(PARTITION BY id,free ORDER BY price DESC,variant,location)-qty earlier_free,
     bool_or(buys AND free) OVER(PARTITION BY id) overlap_found
    FROM marked m WHERE buys OR free
   ), packs AS (
    SELECT id,min(div(sku_units,need)) packs,sum(price*need) pack_value
    FROM counts WHERE need IS NOT NULL AND earlier=0 GROUP BY id
    HAVING count(*)=(SELECT cardinality(d.targets) FROM public.pos_pilot_promos d WHERE d.id=counts.id)
   ), picked AS (
    SELECT c.*,p.packs,p.pack_value,
     greatest(0,least(qty,CASE
       WHEN components<>'{}' THEN coalesce(p.packs,0)*need-earlier
       WHEN gift_kind<>'same' THEN CASE WHEN free AND gifts_in>=bonus AND bought>=pack
         THEN least(div(gifts_in,bonus),div(bought,pack))*bonus-earlier_free ELSE 0 END
       WHEN formula='gift' THEN div(sku_units,pack+bonus)*(pack+bonus)-earlier
       WHEN formula='bundle' THEN div(sku_units,pack)*pack-earlier ELSE qty END)) used
    FROM counts c LEFT JOIN packs p USING(id) WHERE NOT overlap_found
   ), weights AS (
    SELECT *,CASE
      WHEN formula='special' THEN greatest(0,price-amount)*used
      WHEN formula='bundle' AND components='{}' THEN greatest(0,price*pack-amount)*used
      ELSE price*used END part
    FROM picked
   ), amounts AS (
    SELECT id,sum(part) weight,sum(used*price) basis,max(bought) units,
     max(packs*greatest(0,pack_value-amount)) bundle_cut FROM weights GROUP BY id
   ), priced AS (
    SELECT d.id,d.rev,d.title,d.minimum,e.weight,
     least(e.basis,d.maximum,CASE
       WHEN d.components<>'{}' THEN e.bundle_cut
       WHEN d.formula='bundle' THEN div(e.weight,d.pack)
       WHEN d.formula='gift' AND d.gift_kind='same' THEN div(e.weight*d.bonus,d.pack+d.bonus)
       WHEN d.formula IN ('special','gift') THEN e.weight
       WHEN d.unit='Rp' THEN d.amount ELSE round(e.basis*d.amount/100) END) saving
    FROM amounts e JOIN public.pos_pilot_promos d USING(id) WHERE e.units>=d.min_qty
   ), options AS MATERIALIZED (
    SELECT c.*,CASE WHEN d.kind='cart' THEN 'receipt' ELSE 'sku' END scope
    FROM priced c JOIN public.pos_pilot_promos d USING(id)
    WHERE c.saving>0 AND c.saving>=c.minimum
      AND (NOT (p ? 'choice') OR (d.signature IS NOT NULL AND d.signature=public.pos_promo_margin(d)->>'signature'))
   ), best AS (
    SELECT * FROM options o WHERE NOT (p ? 'choice') OR p->'choice'='"best"'::jsonb
     OR p->'choice'=jsonb_build_object('id',o.id,'rev',o.rev)
    ORDER BY saving DESC,id LIMIT 1
   ), split AS (
    SELECT c.*,b.saving,b.weight,coalesce(w.used,0) used,coalesce(w.part,0) part
    FROM cart c CROSS JOIN best b LEFT JOIN weights w ON w.id=b.id AND w.variant=c.variant AND w.location=c.location
   ), cumulative AS (
    SELECT *,sum(part) OVER(ORDER BY variant,location) upto FROM split
   ), allocated AS (
    SELECT *,div(2*saving*upto+weight,2*weight)-div(2*saving*(upto-part)+weight,2*weight) cut FROM cumulative
   )
   SELECT jsonb_build_object('gross',gross,'saving',coalesce(best.saving,0),'title',best.title,
    'id',best.id,'rev',best.rev,'allocation',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'variant',variant,'location',location,'participants',used,'discount',cut,'net',subtotal-cut) ORDER BY variant,location) FROM allocated),'[]'),
    'ttl',least(30,extract(epoch FROM (SELECT min(boundary)-t FROM public.pos_pilot_promos d
     CROSS JOIN LATERAL (VALUES(d.starts),(d.ends)) z(boundary)
     WHERE d.wh=whid AND d.state='approved' AND boundary>t))))
   ||CASE WHEN p ? 'choice' THEN jsonb_build_object(
     'scope',best.scope,'mode',CASE WHEN p->'choice'='"best"'::jsonb THEN 'best' ELSE 'selected' END,
     'invalid',p->'choice'<>'"best"'::jsonb AND best.id IS NULL,
     'options',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'rev',rev,'title',title,'saving',saving,'scope',scope)
       ORDER BY saving DESC,id),'[]') FROM options)) ELSE '{}'::jsonb END
   INTO STRICT result FROM totals LEFT JOIN best ON true;
   IF live_mode AND EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j WHERE NOT EXISTS(
      SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND v.id=(j->>'variant')::uuid AND v.cost IS NOT NULL
   )) THEN
     IF p->'choice' IS DISTINCT FROM '"none"'::jsonb THEN RAISE SQLSTATE 'P7501'; END IF;
     RETURN result||jsonb_build_object('saving',0,'title',NULL,'id',NULL,'rev',NULL,'scope',NULL,'mode','none',
       'allocation','[]'::jsonb,'invalid',false,'options','[]'::jsonb);
   END IF;
   IF p->'choice'='"none"'::jsonb THEN
     IF NOT live_mode THEN RAISE EXCEPTION 'Pilihan harga normal hanya untuk POS Reguler aktif'; END IF;
     -- The preceding CTE strictly validates cart, stock and unit prices. Keep eligible choices visible.
     RETURN result||jsonb_build_object('saving',0,'title',NULL,'id',NULL,'rev',NULL,'scope',NULL,'mode','none',
       'allocation','[]'::jsonb,'invalid',false);
   END IF;
   IF live_mode AND result->>'id' IS NOT NULL THEN
     SELECT * INTO STRICT r FROM public.pos_pilot_promos WHERE id=(result->>'id')::uuid FOR SHARE;
     IF r.state<>'approved' OR r.wh<>whid OR r.rev<>(result->>'rev')::int OR r.starts>clock_timestamp() OR r.ends<=clock_timestamp() OR r.signature IS NULL OR r.signature IS DISTINCT FROM (public.pos_promo_margin(r)->>'signature')
       OR (SELECT sum((j->>'discount')::numeric) FROM jsonb_array_elements(result->'allocation') j) IS DISTINCT FROM (result->>'saving')::numeric
       OR EXISTS(SELECT FROM jsonb_array_elements(result->'allocation') j JOIN public.pos_promo_catalog v
          ON v.id=(j->>'variant')::uuid AND v.wh=whid
          WHERE (j->>'net')::numeric<0 OR (j->>'discount')::numeric>v.price*(j->>'participants')::int
          OR ((j->>'participants')::int>0 AND v.price-ceil((j->>'discount')::numeric/nullif((j->>'participants')::int,0))<v.cost
            AND NOT EXISTS(SELECT FROM public.pos_pilot_audit a WHERE a.promo=r.id AND a.rev=r.rev AND a.actor=r.reviewer AND a.action='approve' AND a.actor_role IN ('owner','admin'))))
       THEN RAISE EXCEPTION 'approval stale'; END IF;
   END IF;
   RETURN result;
 END IF;
 IF op='list' THEN
   RETURN jsonb_build_object('store',whid,'boss',boss,'manager',boss OR who='operational_manager','regular_sales',live_mode,'regular_promo_live',live_mode AND promos_mode,'rows',(SELECT coalesce(jsonb_agg(
    (to_jsonb(d)-'author'-'reviewer'-'wh'-'signature')||jsonb_build_object(
      'mine',d.author=uid,'choices',(SELECT jsonb_agg(jsonb_build_object('id',z.id,'label',z.label)) FROM
       (SELECT DISTINCT CASE WHEN d.kind='sku' THEN v.id ELSE v.category_id END id,CASE WHEN d.kind='sku' THEN v.sku ELSE v.category END label
        FROM public.pos_promo_catalog v WHERE v.wh=whid AND (CASE WHEN d.kind='sku' THEN v.id ELSE v.category_id END)=ANY(d.targets)) z),
      'rewards',(SELECT jsonb_agg(jsonb_build_object('id',z.id,'label',z.label)) FROM
       (SELECT DISTINCT CASE WHEN d.gift_kind='sku' THEN v.id ELSE v.category_id END id,CASE WHEN d.gift_kind='sku' THEN v.sku ELSE v.category END label
        FROM public.pos_promo_catalog v WHERE v.wh=whid AND (CASE WHEN d.gift_kind='sku' THEN v.id ELSE v.category_id END)=ANY(d.gifts)) z),
      'margin',CASE WHEN boss AND public.wms_v675_financial_read() THEN public.pos_promo_margin(d)->'margin' END,
      'hpp_issue',CASE WHEN d.ends>t AND d.state IN ('draft','submitted','approved') THEN missing.info END,
      'needs_reapproval',d.state='approved' AND d.ends>t AND d.signature IS DISTINCT FROM (public.pos_promo_margin(d)->>'signature'),
      'review',d.author<>uid AND d.state='submitted' AND d.ends>t AND
       (boss OR (who='operational_manager' AND d.author_role<>'operational_manager')),
      'phase',CASE WHEN d.state IN ('inactive','rejected') THEN d.state WHEN d.ends<=t THEN 'expired' WHEN d.state<>'approved' THEN d.state
       WHEN t<d.starts THEN 'scheduled' ELSE 'active' END,
      'starts',to_char(d.starts,'YYYY-MM-DD"T"HH24:MI'),'ends',to_char(d.ends,'YYYY-MM-DD"T"HH24:MI'))
     ORDER BY d.ends DESC,d.id),'[]') FROM public.pos_pilot_promos d
      LEFT JOIN LATERAL (
       SELECT CASE WHEN max(z.total_count)>0 THEN jsonb_build_object('count',max(z.total_count),'skus',jsonb_agg(z.sku ORDER BY z.sku)) END info
       FROM (
        SELECT x.sku,count(*) OVER() total_count FROM (
         SELECT DISTINCT v.sku FROM public.pos_promo_catalog v WHERE v.wh=d.wh AND v.cost IS NULL
         AND (d.kind='cart' OR (d.kind='sku' AND v.id=ANY(d.targets)) OR (d.kind='category' AND v.category_id=ANY(d.targets))
             OR (d.gift_kind='sku' AND v.id=ANY(d.gifts)) OR (d.gift_kind='category' AND v.category_id=ANY(d.gifts)))
        ) x ORDER BY x.sku LIMIT 15
       ) z
      ) missing ON d.ends>t AND d.state IN ('draft','submitted','approved')
      WHERE d.wh=whid AND (d.author=uid OR (d.state<>'draft' AND (boss OR (who='operational_manager' AND d.state='approved') OR
       (who='operational_manager' AND d.author_role IN ('sales_coordinator','owner','admin')))))));
 END IF;
 IF op IS NULL OR op NOT IN ('create','edit','submit','approve','reject','deactivate') OR
    (p-ARRAY['store','id','rev','terms'])<>'{}' OR (op='create' AND p ?| ARRAY['id','rev'])
    OR (op NOT IN ('create','edit') AND p ? 'terms') THEN RAISE EXCEPTION 'invalid'; END IF;
 IF op<>'create' THEN
   SELECT * INTO STRICT r FROM public.pos_pilot_promos d WHERE d.wh=whid AND d.id=(p->>'id')::uuid AND d.rev=(p->>'rev')::int
    AND ((op IN ('edit','submit') AND d.author=uid AND d.state<>'submitted'
         AND (op<>'edit' OR NOT live_mode OR d.state<>'approved'))
    OR (op='deactivate' AND d.state='approved' AND (boss OR who='operational_manager')) OR (op IN ('approve','reject') AND d.author<>uid AND d.state='submitted' AND
        (boss OR (who='operational_manager' AND d.author_role<>'operational_manager')))) FOR UPDATE;
 END IF;
 IF op IN ('create','edit') THEN
   proposal:=p->'terms'; k:=proposal->>'kind';
   IF jsonb_typeof(proposal) IS DISTINCT FROM 'object' OR jsonb_typeof(proposal->'title') IS DISTINCT FROM 'string'
    OR (proposal-ARRAY['title','kind','targets','gift_kind','gifts','components','formula','min_qty','pack','bonus','threshold','unit','amount','minimum','maximum','starts','ends'])<>'{}'
    OR EXISTS(SELECT FROM unnest(ARRAY['starts','ends']) f WHERE coalesce(proposal->>f,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]$')
    OR coalesce(proposal->>'amount','') !~ '^[0-9]{1,16}([.][0-9]{1,2})?$' THEN RAISE EXCEPTION 'terms'; END IF;
   IF jsonb_typeof(proposal->'targets') IS DISTINCT FROM 'array' OR jsonb_array_length(proposal->'targets')>100 THEN RAISE EXCEPTION 'targets'; END IF;
   dest:=ARRAY(SELECT DISTINCT x::uuid FROM jsonb_array_elements_text(proposal->'targets') x);
   IF cardinality(dest)<>jsonb_array_length(proposal->'targets') OR EXISTS(SELECT FROM unnest(dest) a WHERE NOT EXISTS(
     SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND a=CASE WHEN k='sku' THEN v.id ELSE v.category_id END)) THEN RAISE EXCEPTION 'target'; END IF;
   r.gift_kind:=coalesce(proposal->>'gift_kind','same');
   r.components:=coalesce(proposal->'components','{}');
   r.gifts:=ARRAY(SELECT DISTINCT x::uuid FROM jsonb_array_elements_text(proposal->'gifts') x);
   IF cardinality(r.gifts)<>coalesce(jsonb_array_length(proposal->'gifts'),0)
    OR EXISTS(SELECT FROM unnest(r.gifts) g WHERE NOT EXISTS(SELECT FROM public.pos_promo_catalog v
      WHERE v.wh=whid AND g=CASE WHEN r.gift_kind='sku' THEN v.id ELSE v.category_id END))
    OR (r.components<>'{}' AND (ARRAY(SELECT key FROM jsonb_object_keys(r.components) key ORDER BY key)
     IS DISTINCT FROM ARRAY(SELECT a::text FROM unnest(dest) a ORDER BY 1)
     OR EXISTS(SELECT FROM jsonb_each_text(r.components) WHERE coalesce(value,'') !~ '^[1-9][0-9]{0,3}$')))
   THEN RAISE EXCEPTION 'components'; END IF;
   r.formula:=proposal->>'formula';r.min_qty:=(proposal->>'min_qty')::int;r.pack:=(proposal->>'pack')::int;r.bonus:=(proposal->>'bonus')::int;r.signature:=NULL;
   r.title:=btrim(proposal->>'title'); r.kind:=k; r.targets:=dest; r.threshold:=(proposal->>'threshold')::bigint;
   r.unit:=proposal->>'unit'; r.amount:=(proposal->>'amount')::numeric;
   r.minimum:=(proposal->>'minimum')::bigint; r.maximum:=(proposal->>'maximum')::bigint;
   r.starts:=(proposal->>'starts')::timestamptz; r.ends:=(proposal->>'ends')::timestamptz;
   r.state:='draft'; r.reviewer:=NULL;
   IF op='create' THEN r.id:=gen_random_uuid(); r.wh:=whid; r.author:=uid; r.author_role:=who; r.rev:=0;
   ELSIF who='operational_manager' THEN r.author_role:=who; END IF;
 ELSIF op='submit' THEN
   IF r.state<>'draft' THEN RAISE EXCEPTION 'draft'; END IF;
   IF who='operational_manager' THEN r.author_role:=who; END IF;
   r.state:='submitted';
 ELSIF op='deactivate' THEN r.state:='inactive';
 ELSE
   IF op='approve' THEN
     IF EXISTS(SELECT FROM unnest(r.targets) id0 WHERE NOT EXISTS(SELECT FROM public.pos_promo_catalog v
       WHERE v.wh=whid AND id0=CASE WHEN r.kind='sku' THEN v.id ELSE v.category_id END)) THEN RAISE EXCEPTION 'target'; END IF;
     facts:=public.pos_promo_margin(r);
     IF facts->>'margin' IS NULL OR ((facts->>'margin')::numeric<0 AND NOT boss) THEN RAISE EXCEPTION 'margin'; END IF;
     r.signature:=facts->>'signature';
   END IF;
   r.state:=CASE WHEN op='approve' THEN 'approved' ELSE 'rejected' END; r.reviewer:=uid;
 END IF;
 IF op IN ('create','edit','submit','approve') AND r.gift_kind<>'same' AND (
  EXISTS(SELECT FROM unnest(r.gifts) g WHERE NOT EXISTS(SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND
    g=CASE WHEN r.gift_kind='sku' THEN v.id ELSE v.category_id END))
  OR EXISTS(SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND
    (CASE WHEN r.kind='sku' THEN v.id ELSE v.category_id END)=ANY(r.targets) AND
    (CASE WHEN r.gift_kind='sku' THEN v.id ELSE v.category_id END)=ANY(r.gifts)))
 THEN RAISE EXCEPTION 'overlap'; END IF;
 IF op<>'deactivate' AND r.ends<=clock_timestamp() THEN RAISE EXCEPTION 'expired'; END IF;
 r.rev:=r.rev+1;
 IF op='create' THEN INSERT INTO public.pos_pilot_promos SELECT r.*;
 ELSE UPDATE public.pos_pilot_promos SET (rev,state,reviewer,title,kind,targets,gift_kind,gifts,components,formula,min_qty,pack,bonus,signature,threshold,unit,amount,minimum,maximum,starts,ends,author_role)=
  (r.rev,r.state,r.reviewer,r.title,r.kind,r.targets,r.gift_kind,r.gifts,r.components,r.formula,r.min_qty,r.pack,r.bonus,r.signature,r.threshold,r.unit,r.amount,r.minimum,r.maximum,r.starts,r.ends,r.author_role)
  WHERE id=r.id AND wh=whid; END IF;
 INSERT INTO public.pos_pilot_audit VALUES(r.id,r.rev,uid,who,op,clock_timestamp(),to_jsonb(r));
 RETURN jsonb_build_object('id',r.id,'rev',r.rev);
EXCEPTION
 WHEN SQLSTATE 'P7501' THEN RAISE EXCEPTION 'POS_PROMO_HPP';
 WHEN SQLSTATE 'P7502' THEN RAISE EXCEPTION 'Promo berubah. Cek ulang harga dan promo.';
 WHEN OTHERS THEN RAISE EXCEPTION 'Akses, status, versi atau syarat promo tidak valid';
END $$;
COMMIT;
