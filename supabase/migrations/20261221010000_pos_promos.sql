-- Isolated pilot. No checkout integration.
BEGIN;
CREATE TABLE public.pos_pilot_promos(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), wh uuid NOT NULL REFERENCES public.warehouses,
 author uuid NOT NULL REFERENCES public.profiles, author_role text NOT NULL,
 rev int NOT NULL DEFAULT 1, state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','submitted','approved','rejected','inactive')),
 reviewer uuid REFERENCES public.profiles CHECK(reviewer<>author),
 CHECK((state IN ('approved','rejected','inactive'))=(reviewer IS NOT NULL)),
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 80 AND title !~ '[[:cntrl:]]'),
 kind text NOT NULL CHECK(kind IN ('sku','category','cart')), targets uuid[] NOT NULL,
 CHECK((kind='cart' AND cardinality(targets)=0) OR (kind<>'cart' AND cardinality(targets) BETWEEN 1 AND 100)),
 gift_kind text NOT NULL CHECK(gift_kind IN ('same','sku','category')),
 gifts uuid[] NOT NULL, components jsonb NOT NULL,
 CHECK((gift_kind='same' AND cardinality(gifts)=0) OR (formula='gift' AND kind<>'cart' AND gift_kind<>'same' AND cardinality(gifts) BETWEEN 1 AND 100)),
 CHECK(components='{}' OR (formula='bundle' AND kind='sku' AND cardinality(targets)>=2)),
 formula text NOT NULL CHECK(formula IN ('discount','special','clearance','gift','bundle')),
 min_qty int NOT NULL CHECK(min_qty BETWEEN 1 AND 9999),pack int NOT NULL CHECK(pack BETWEEN 1 AND 9999),
 bonus int NOT NULL CHECK(bonus BETWEEN 1 AND 9999),signature text,
 CHECK(formula IN ('discount','clearance') OR unit='Rp'),
 CHECK(formula<>'bundle' OR pack>=2),
 threshold bigint NOT NULL CHECK(threshold BETWEEN 0 AND 9007199254740991 AND (kind<>'cart' OR threshold>0)),
 unit text NOT NULL CHECK(unit IN ('Rp','%')), amount numeric NOT NULL
 CHECK(amount>0 AND ((unit='Rp' AND amount=trunc(amount) AND amount<=9007199254740991)
 OR (unit='%' AND amount<=100 AND amount=round(amount,2)))),
 minimum bigint NOT NULL CHECK(minimum>=0), maximum bigint NOT NULL
 CHECK(maximum BETWEEN greatest(1,minimum) AND 9007199254740991 AND (formula NOT IN ('discount','clearance') OR unit<>'Rp' OR amount>=minimum)),
 starts timestamptz NOT NULL, ends timestamptz NOT NULL CHECK(ends>starts)
);
CREATE TABLE public.pos_pilot_audit(
 promo uuid REFERENCES public.pos_pilot_promos, rev int, PRIMARY KEY(promo,rev),
 actor uuid NOT NULL, actor_role text NOT NULL, action text NOT NULL, stamp timestamptz NOT NULL DEFAULT clock_timestamp(),
 snapshot jsonb NOT NULL
);
ALTER TABLE public.pos_pilot_promos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_pilot_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_pilot_promos,public.pos_pilot_audit FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE public.pos_promo_access(
 wh uuid REFERENCES public.warehouses, person uuid REFERENCES public.profiles,
 actor uuid NOT NULL, granted boolean NOT NULL, stamp timestamptz NOT NULL DEFAULT clock_timestamp(),
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY);
REVOKE ALL ON SEQUENCE public.pos_promo_access_seq_seq FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.pos_promo_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_promo_access FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.pos_store_control ADD COLUMN promo_live boolean NOT NULL DEFAULT false;

CREATE VIEW public.pos_promo_catalog WITH (security_invoker=true) AS
 SELECT DISTINCT a.warehouse_id wh,v.id,v.sku,b.category_id,c.name category,v.selling_price price,
 CASE WHEN v.hpp>0 AND v.hpp=v.cost_price AND v.hpp<='9007199254740991'::numeric AND v.hpp=(
  SELECT h.hpp FROM public.product_variant_price_history h WHERE h.variant_id=v.id ORDER BY h.created_at DESC LIMIT 1)
 THEN v.hpp END cost
 FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id JOIN public.products b ON b.id=v.product_id
 LEFT JOIN public.categories c ON c.id=b.category_id JOIN public.locations l ON l.id=i.location_id
 JOIN public.stock_areas a ON a.id=l.area_id
 WHERE upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL' AND a.is_active AND l.is_active
 AND v.is_active AND b.is_active AND NOT coalesce(v.is_non_sale,false)
 AND v.selling_price BETWEEN 1 AND 1000000000 AND trunc(v.selling_price)=v.selling_price;
REVOKE ALL ON public.pos_promo_catalog FROM PUBLIC,anon,authenticated,service_role;

-- Conservative lowest per-unit net for any qualified quantity, before caps.
CREATE FUNCTION public.pos_promo_margin(d public.pos_pilot_promos) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
 WITH scope AS (
 SELECT v.*,sum(price*(d.components->>v.id::text)::numeric) OVER() pack_gross
 FROM public.pos_promo_catalog v WHERE v.wh=d.wh AND
  (d.kind='cart' OR (d.kind='category' AND v.category_id=ANY(d.targets)) OR (d.kind='sku' AND v.id=ANY(d.targets))
   OR (d.gift_kind='category' AND v.category_id=ANY(d.gifts)) OR (d.gift_kind='sku' AND v.id=ANY(d.gifts)))
 ), catalog AS (
 SELECT v.*,greatest(0,CASE d.formula
  WHEN 'special' THEN least(price,d.amount)
  WHEN 'bundle' THEN least(price,CASE WHEN d.components='{}' THEN floor(d.amount/d.pack)
    ELSE div(price*d.amount,pack_gross) END)
  WHEN 'gift' THEN CASE WHEN d.gift_kind='same' THEN floor(price*d.pack/(d.pack+d.bonus))
    WHEN (d.gift_kind='category' AND category_id=ANY(d.gifts)) OR (d.gift_kind='sku' AND id=ANY(d.gifts)) THEN 0 ELSE price END
  ELSE price-ceil(CASE WHEN d.unit='%' THEN price*d.amount/100 ELSE d.amount END) END) floor_net
 FROM scope v)
 SELECT jsonb_build_object('margin',CASE WHEN count(*)=count(cost) THEN min(floor_net-cost) END,
 'signature',encode(sha256(convert_to(jsonb_agg(jsonb_build_array(id,category_id,price,cost) ORDER BY id)::text,'UTF8')),'hex'))
 FROM catalog
$$;
REVOKE ALL ON FUNCTION public.pos_promo_margin(public.pos_pilot_promos) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_pos_promo_pilot(op text,p jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='Asia/Jakarta' AS $$
DECLARE
 uid uuid:=auth.uid(); who text; whid uuid; boss boolean; t timestamptz;
 r public.pos_pilot_promos%ROWTYPE; k text; dest uuid[]; live_mode boolean; facts jsonb; proposal jsonb; result jsonb;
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
 SELECT sales INTO live_mode FROM public.pos_store_control WHERE singleton AND loyalty IS FALSE
 AND ((sales IS FALSE AND NOT promo_live) OR (sales AND promo_live AND op='quote')) FOR SHARE;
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
   ), best AS (
    SELECT * FROM priced WHERE saving>0 AND saving>=minimum ORDER BY saving DESC,id LIMIT 1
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
   INTO STRICT result FROM totals LEFT JOIN best ON true;
   IF live_mode AND EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j WHERE NOT EXISTS(
      SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND v.id=(j->>'variant')::uuid AND v.cost IS NOT NULL
   )) THEN RAISE EXCEPTION 'cost'; END IF;
   IF live_mode AND result->>'id' IS NOT NULL THEN
     SELECT * INTO STRICT r FROM public.pos_pilot_promos WHERE id=(result->>'id')::uuid FOR SHARE;
     IF r.ends<=clock_timestamp() OR r.signature IS NULL OR r.signature IS DISTINCT FROM (public.pos_promo_margin(r)->>'signature')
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
   RETURN jsonb_build_object('store',whid,'boss',boss,'manager',boss OR who='operational_manager','rows',(SELECT coalesce(jsonb_agg(
    (to_jsonb(d)-'author'-'reviewer'-'wh'-'signature')||jsonb_build_object(
      'mine',d.author=uid,'choices',(SELECT jsonb_agg(jsonb_build_object('id',z.id,'label',z.label)) FROM
       (SELECT DISTINCT CASE WHEN d.kind='sku' THEN v.id ELSE v.category_id END id,CASE WHEN d.kind='sku' THEN v.sku ELSE v.category END label
        FROM public.pos_promo_catalog v WHERE v.wh=whid AND (CASE WHEN d.kind='sku' THEN v.id ELSE v.category_id END)=ANY(d.targets)) z),
      'rewards',(SELECT jsonb_agg(jsonb_build_object('id',z.id,'label',z.label)) FROM
       (SELECT DISTINCT CASE WHEN d.gift_kind='sku' THEN v.id ELSE v.category_id END id,CASE WHEN d.gift_kind='sku' THEN v.sku ELSE v.category END label
        FROM public.pos_promo_catalog v WHERE v.wh=whid AND (CASE WHEN d.gift_kind='sku' THEN v.id ELSE v.category_id END)=ANY(d.gifts)) z),
      'margin',CASE WHEN boss AND public.wms_v675_financial_read() THEN public.pos_promo_margin(d)->'margin' END,
      'review',d.author<>uid AND d.state='submitted' AND d.ends>t AND
       (boss OR (who='operational_manager' AND d.author_role<>'operational_manager')),
      'phase',CASE WHEN d.state IN ('inactive','rejected') THEN d.state WHEN d.ends<=t THEN 'expired' WHEN d.state<>'approved' THEN d.state
       WHEN t<d.starts THEN 'scheduled' ELSE 'active' END,
      'starts',to_char(d.starts,'YYYY-MM-DD"T"HH24:MI'),'ends',to_char(d.ends,'YYYY-MM-DD"T"HH24:MI'))
     ORDER BY d.ends DESC,d.id),'[]') FROM public.pos_pilot_promos d
      WHERE d.wh=whid AND (d.author=uid OR (d.state<>'draft' AND (boss OR (who='operational_manager' AND d.state='approved') OR
       (who='operational_manager' AND d.author_role IN ('sales_coordinator','owner','admin')))))));
 END IF;
 IF op IS NULL OR op NOT IN ('create','edit','submit','approve','reject','deactivate') OR
    (p-ARRAY['store','id','rev','terms'])<>'{}' OR (op='create' AND p ?| ARRAY['id','rev'])
    OR (op NOT IN ('create','edit') AND p ? 'terms') THEN RAISE EXCEPTION 'invalid'; END IF;
 IF op<>'create' THEN
   SELECT * INTO STRICT r FROM public.pos_pilot_promos d WHERE d.wh=whid AND d.id=(p->>'id')::uuid AND d.rev=(p->>'rev')::int
    AND ((op IN ('edit','submit') AND d.author=uid AND d.state<>'submitted')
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
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Akses, status, versi atau syarat promo tidak valid';
END $$;
REVOKE ALL ON FUNCTION public.wms_pos_promo_pilot(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wms_pos_promo_pilot(text,jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.wms_pos_store_v1(op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $pos$
DECLARE
 deal jsonb; detail jsonb; prior_qty int; credit bigint;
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
 IF op='access' THEN RETURN jsonb_build_object('store',wh,'sales',cfg.sales,'promo_live',cfg.promo_live AND cfg.sales,'staff_payments',cfg.sales AND cfg.staff_payments,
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
           SELECT coalesce(sum(z.units),0) INTO prior_qty FROM public.pos_till_returns z WHERE z.original_id=original;
           credit:=units*(orig_line->>'price')::bigint;
           IF doc ? 'promo' THEN
             IF (orig_line->>'participants')::int>0 THEN
               -- Sale snapshot consumes discounted units first. Remaining units refund at list.
               credit:=credit-ceil((orig_line->>'discount')::numeric*least(prior_qty+units,(orig_line->>'participants')::int)/(orig_line->>'participants')::int)
                           +ceil((orig_line->>'discount')::numeric*least(prior_qty,(orig_line->>'participants')::int)/(orig_line->>'participants')::int);
             ELSE
             credit:=floor((orig_line->>'net')::numeric*(prior_qty+units)/(orig_line->>'qty')::int)
                    -floor((orig_line->>'net')::numeric*prior_qty/(orig_line->>'qty')::int);
             END IF;
             IF credit IS NULL OR credit<0 THEN RAISE EXCEPTION 'Snapshot harga tidak sah'; END IF;
             orig_line:=orig_line||jsonb_build_object('net',credit,'discount',units*(orig_line->>'price')::bigint-credit,'offset',prior_qty);
           END IF;
           diff:=diff-credit;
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
         IF doc ? 'promo' AND op='execute' THEN result:=result||jsonb_build_object('promo',doc->'promo'); END IF;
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
 IF cfg.promo_live THEN
   IF cfg.loyalty OR member OR cust IS NOT NULL THEN RAISE EXCEPTION 'Kebijakan kombinasi belum tersedia'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('pos-promo:'||wh,0));
   PERFORM i.variant_id FROM public.inventory i JOIN public.product_variants v ON v.id=i.variant_id
    JOIN public.products b ON b.id=v.product_id JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
    JOIN jsonb_to_recordset(p->'lines') j(variant uuid,location uuid) ON i.variant_id=j.variant AND i.location_id=j.location
    WHERE a.warehouse_id=wh ORDER BY i.variant_id,i.location_id FOR UPDATE OF i FOR SHARE OF v,b,l,a;
   deal:=public.wms_pos_promo_pilot('quote',p);
   IF (deal-ARRAY['ttl','allocation']) IS DISTINCT FROM p->'promo' THEN RAISE EXCEPTION 'Promo berubah'; END IF;
 ELSIF p ? 'promo' THEN RAISE EXCEPTION 'Promo terkunci'; END IF;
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
   IF deal->>'id' IS NOT NULL THEN
     SELECT z INTO STRICT detail FROM jsonb_array_elements(deal->'allocation') z
      WHERE (z->>'variant')::uuid=item.variant_id AND (z->>'location')::uuid=item.location_id;
     receipt_lines:=jsonb_set(receipt_lines,'{-1}',(receipt_lines->-1)||detail);
   END IF;
 END LOOP;
 gross:=total;
 IF deal->>'id' IS NOT NULL THEN
   total:=gross-(deal->>'saving')::bigint;
   IF total<>(SELECT sum((x->>'net')::bigint) FROM jsonb_array_elements(receipt_lines) x) OR total<0 THEN RAISE EXCEPTION 'Alokasi gagal'; END IF;
 END IF;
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
      OR p - ARRAY['request','shift','store','customer','redeem','earn_step','redeem_value','total','paid','confirmed','payment_source','method','evidence','lines','promo']::text[] <> '{}'::jsonb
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
 IF deal->>'id' IS NOT NULL THEN result:=result||jsonb_build_object('promo',p->'promo'); END IF;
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
COMMIT;
