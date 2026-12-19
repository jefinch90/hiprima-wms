BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='25s';

CREATE TABLE public.pos_receipt_promo_scope_v1 (
 promo uuid NOT NULL REFERENCES public.pos_pilot_promos(id),
 rev int NOT NULL CHECK (rev>0),
 wh uuid NOT NULL,
 signature text NOT NULL CHECK (length(signature)=64),
 catalog jsonb NOT NULL CHECK (jsonb_typeof(catalog)='object' AND catalog<>'{}'::jsonb),
 captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(promo,rev)
);
ALTER TABLE public.pos_receipt_promo_scope_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_receipt_promo_scope_v1 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.pos_receipt_promo_partial_v1(d public.pos_pilot_promos)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(d.kind='cart' AND d.formula IN ('discount','clearance') AND d.gift_kind='same'
     AND d.components='{}'::jsonb,false)
$$;
CREATE FUNCTION public.pos_receipt_promo_facts_v1(d public.pos_pilot_promos)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN public.pos_receipt_promo_partial_v1(d) THEN (
  SELECT jsonb_build_object(
    'margin',min(greatest(0,price-ceil(CASE WHEN d.unit='%' THEN price*d.amount/100 ELSE d.amount END))-cost),
    'signature',encode(sha256(convert_to(jsonb_agg(jsonb_build_array(id,category_id,price,cost) ORDER BY id)::text,'UTF8')),'hex'),
    'catalog',jsonb_object_agg(id::text,jsonb_build_array(category_id,price,cost)))
  FROM public.pos_promo_catalog WHERE wh=d.wh AND cost IS NOT NULL
 ) ELSE public.pos_promo_margin(d) END
$$;
CREATE FUNCTION public.pos_receipt_capture_approval_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE f jsonb;
BEGIN
 IF NEW.state<>'approved' OR NOT public.pos_receipt_promo_partial_v1(NEW) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
   IF OLD.state='approved' AND OLD.rev=NEW.rev THEN RETURN NEW; END IF;
 END IF;
 f:=public.pos_receipt_promo_facts_v1(NEW);
 IF f->>'margin' IS NULL OR f->>'signature' IS NULL OR f->>'signature' IS DISTINCT FROM NEW.signature
 THEN RAISE SQLSTATE 'P7503'; END IF;
 INSERT INTO public.pos_receipt_promo_scope_v1(promo,rev,wh,signature,catalog)
 VALUES(NEW.id,NEW.rev,NEW.wh,NEW.signature,f->'catalog');
 RETURN NEW;
END
$fn$;
CREATE TRIGGER pos_receipt_capture_approval_v1 AFTER INSERT OR UPDATE ON public.pos_pilot_promos
 FOR EACH ROW EXECUTE FUNCTION public.pos_receipt_capture_approval_v1();
REVOKE ALL ON FUNCTION public.pos_receipt_promo_partial_v1(public.pos_pilot_promos),
 public.pos_receipt_promo_facts_v1(public.pos_pilot_promos),public.pos_receipt_capture_approval_v1()
 FROM PUBLIC,anon,authenticated,service_role;

-- Require the exact routine anchors before changing the production body.
DO $patch$
DECLARE src text; step record; hits int;
BEGIN
 SELECT pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure) INTO STRICT src;
 IF position('pos_receipt_promo_scope_v1' IN src)>0 THEN RAISE EXCEPTION 'Patch receipt scope sudah ada'; END IF;
 FOR step IN SELECT * FROM (VALUES
(1,$old$facts:=public.pos_promo_margin(r);$old$,$new$facts:=public.pos_receipt_promo_facts_v1(r);$new$,2),
(2,$old$v.selling_price subtotal
    FROM jsonb_to_recordset(p->'lines')$old$,$new$v.selling_price subtotal, hpp.cost promo_cost
    FROM jsonb_to_recordset(p->'lines')$new$,1),
(3,$old$JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
    WHERE a.warehouse_id=whid$old$,$new$JOIN public.locations l ON l.id=i.location_id JOIN public.stock_areas a ON a.id=l.area_id
    LEFT JOIN public.pos_promo_catalog hpp ON hpp.wh=whid AND hpp.id=v.id
    WHERE a.warehouse_id=whid$new$,1),
(4,$old$coalesce(d.kind='cart' OR (d.kind='sku' AND c.variant=ANY(d.targets)) OR (d.kind='category' AND c.category_id=ANY(d.targets)),false) buys$old$,$new$coalesce(CASE WHEN ss.promo IS NOT NULL THEN c.promo_cost IS NOT NULL AND ss.signature=d.signature
       AND ss.catalog->c.variant::text = jsonb_build_array(c.category_id,c.price,c.promo_cost)
       ELSE d.kind='cart' OR (d.kind='sku' AND c.variant=ANY(d.targets)) OR (d.kind='category' AND c.category_id=ANY(d.targets)) END,false) buys$new$,1),
(5,$old$FROM public.pos_pilot_promos d CROSS JOIN cart c
    WHERE d.wh=whid AND d.state='approved' AND d.starts<=t AND t<d.ends AND d.threshold<=(SELECT gross FROM totals)$old$,$new$FROM public.pos_pilot_promos d CROSS JOIN cart c
    LEFT JOIN public.pos_receipt_promo_scope_v1 ss ON ss.promo=d.id AND ss.rev=d.rev AND ss.wh=d.wh
    WHERE d.wh=whid AND d.state='approved' AND d.starts<=t AND t<d.ends
      AND (ss.promo IS NOT NULL OR d.threshold<=(SELECT gross FROM totals))$new$,1),
(6,$old$FROM priced c JOIN public.pos_pilot_promos d USING(id)
    WHERE c.saving>0 AND c.saving>=c.minimum
      AND (NOT (p ? 'choice') OR (d.signature IS NOT NULL AND d.signature=public.pos_promo_margin(d)->>'signature'))$old$,$new$FROM priced c JOIN public.pos_pilot_promos d USING(id)
    LEFT JOIN public.pos_receipt_promo_scope_v1 ss ON ss.promo=d.id AND ss.rev=d.rev AND ss.wh=d.wh
    WHERE c.saving>0 AND c.saving>=c.minimum
      AND (CASE WHEN ss.promo IS NULL THEN
         (NOT (p ? 'choice') OR (d.signature IS NOT NULL AND d.signature=public.pos_promo_margin(d)->>'signature'))
         AND (NOT live_mode OR NOT EXISTS(SELECT FROM cart WHERE promo_cost IS NULL))
       ELSE d.signature=ss.signature
         AND d.threshold<=(SELECT coalesce(sum(m.subtotal),0) FROM marked m WHERE m.id=c.id AND m.buys)
         AND (NOT (d.unit='%' AND d.amount=100)
           OR (c.saving=(SELECT gross FROM totals) AND NOT EXISTS(SELECT FROM marked m WHERE m.id=c.id AND NOT m.buys))) END)$new$,1),
(7,$old$IF live_mode AND EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j WHERE NOT EXISTS(
      SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND v.id=(j->>'variant')::uuid AND v.cost IS NOT NULL
   )) THEN
     IF p->'choice' IS DISTINCT FROM '"none"'::jsonb THEN RAISE SQLSTATE 'P7501'; END IF;
     RETURN result||jsonb_build_object('saving',0,'title',NULL,'id',NULL,'rev',NULL,'scope',NULL,'mode','none',
       'allocation','[]'::jsonb,'invalid',false,'options','[]'::jsonb);
   END IF;$old$,$new$IF live_mode AND result->>'id' IS NULL AND p->'choice' IS DISTINCT FROM '"none"'::jsonb
     AND EXISTS(SELECT FROM jsonb_array_elements(p->'lines') j WHERE NOT EXISTS(
       SELECT FROM public.pos_promo_catalog v WHERE v.wh=whid AND v.id=(j->>'variant')::uuid AND v.cost IS NOT NULL))
   THEN RAISE SQLSTATE 'P7501'; END IF;$new$,1),
(8,$old$r.signature IS NULL OR r.signature IS DISTINCT FROM (public.pos_promo_margin(r)->>'signature')$old$,$new$r.signature IS NULL OR r.signature IS DISTINCT FROM coalesce(
         (SELECT s.signature FROM public.pos_receipt_promo_scope_v1 s WHERE s.promo=r.id AND s.rev=r.rev AND s.wh=r.wh),
         public.pos_promo_margin(r)->>'signature')
       OR EXISTS(SELECT FROM public.pos_receipt_promo_scope_v1 s
         CROSS JOIN LATERAL jsonb_array_elements(result->'allocation') j
         LEFT JOIN public.pos_promo_catalog v ON v.wh=r.wh AND v.id=(j->>'variant')::uuid
         WHERE s.promo=r.id AND s.rev=r.rev AND s.wh=r.wh
           AND (j->>'participants')::int>0
           AND (v.cost IS NULL OR s.catalog->v.id::text IS DISTINCT FROM jsonb_build_array(v.category_id,v.price,v.cost)))$new$,1),
(9,$old$'margin',CASE WHEN boss AND public.wms_v675_financial_read() THEN public.pos_promo_margin(d)->'margin' END,$old$,$new$'margin',CASE WHEN boss AND public.wms_v675_financial_read() THEN public.pos_receipt_promo_facts_v1(d)->'margin' END,
      'scope_snapshot',EXISTS(SELECT FROM public.pos_receipt_promo_scope_v1 s WHERE s.promo=d.id AND s.rev=d.rev AND s.wh=d.wh),
      'partial_hpp',public.pos_receipt_promo_partial_v1(d),$new$,1),
(10,$old$'needs_reapproval',d.state='approved' AND d.ends>t AND d.signature IS DISTINCT FROM (public.pos_promo_margin(d)->>'signature'),$old$,$new$'needs_reapproval',d.state='approved' AND d.ends>t AND d.signature IS DISTINCT FROM coalesce(
         (SELECT s.signature FROM public.pos_receipt_promo_scope_v1 s WHERE s.promo=d.id AND s.rev=d.rev AND s.wh=d.wh),
         public.pos_promo_margin(d)->>'signature'),$new$,1)
 ) AS z(n,old,new,expected) ORDER BY n LOOP
   hits:=(length(src)-length(replace(src,step.old,'')))/length(step.old);
   IF hits<>step.expected THEN RAISE EXCEPTION 'Titik promo scope % tidak cocok: %',step.n,hits; END IF;
   src:=replace(src,step.old,step.new);
 END LOOP;
 EXECUTE src;
END
$patch$;
COMMIT;
