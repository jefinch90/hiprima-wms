BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';

-- The approved SKU/category is immutable; validated current HPP may change
-- without invalidating that approval. Price decreases keep the previous guard.
CREATE OR REPLACE FUNCTION public.wms_promo_price_resilient_v1(
 approved jsonb, cat uuid, price numeric, cost numeric, formula text, unit text, amount numeric,
 whole_note_gift boolean DEFAULT false
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
 IF cost IS NULL OR cost<=0 OR price IS NULL OR price<=0 OR jsonb_typeof(approved) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 IF jsonb_array_length(approved)<>3 OR approved->0 IS DISTINCT FROM coalesce(to_jsonb(cat),'null'::jsonb)
 OR jsonb_typeof(approved->1) IS DISTINCT FROM 'number' OR jsonb_typeof(approved->2) IS DISTINCT FROM 'number'
 THEN RETURN false; END IF;
 RETURN (approved->>2)::numeric>0 AND price>=(approved->>1)::numeric;
END;
$$;

CREATE OR REPLACE FUNCTION public.wms_promo_price_candidate_scope_v1(d public.pos_pilot_promos)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT jsonb_object_agg(v.id::text,jsonb_build_array(v.category_id,v.price,v.cost))
 FROM public.pos_promo_catalog v
 WHERE v.wh=d.wh AND v.cost IS NOT NULL AND NOT public.pos_receipt_promo_partial_v1(d)
 AND (d.kind='cart' OR (d.kind='sku' AND v.id=ANY(d.targets)) OR (d.kind='category' AND v.category_id=ANY(d.targets))
 OR (d.gift_kind='sku' AND v.id=ANY(d.gifts)) OR (d.gift_kind='category' AND v.category_id=ANY(d.gifts)))
$$;

CREATE OR REPLACE FUNCTION public.wms_promo_price_capture_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ct jsonb;
BEGIN
 IF NEW.state<>'approved' OR NEW.signature IS NULL OR public.pos_receipt_promo_partial_v1(NEW) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.state='approved' AND OLD.rev=NEW.rev THEN RETURN NEW; END IF;
 ct:=public.wms_promo_price_candidate_scope_v1(NEW);
 IF ct IS NOT NULL THEN
   IF NEW.signature IS DISTINCT FROM (public.pos_promo_margin(NEW)->>'signature') THEN RAISE SQLSTATE 'P7503'; END IF;
   INSERT INTO public.pos_receipt_promo_scope_v1(promo,rev,wh,signature,catalog)
   VALUES(NEW.id,NEW.rev,NEW.wh,NEW.signature,ct);
 END IF;
 RETURN NEW;
END;
$$;

INSERT INTO public.pos_receipt_promo_scope_v1(promo,rev,wh,signature,catalog)
SELECT d.id,d.rev,d.wh,d.signature,ct.catalog
FROM public.pos_pilot_promos d CROSS JOIN LATERAL (SELECT public.wms_promo_price_candidate_scope_v1(d) AS catalog) ct
WHERE d.state='approved' AND d.ends>statement_timestamp() AND ct.catalog IS NOT NULL
AND d.signature=(public.pos_promo_margin(d)->>'signature')
ON CONFLICT(promo,rev) DO NOTHING;

CREATE FUNCTION public.wms_promo_hpp_warning_v1(d public.pos_pilot_promos)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 WITH covered AS (
   SELECT v.*,s.catalog->v.id::text approved,
     sum(v.price*(d.components->>v.id::text)::numeric) OVER() pack_gross
   FROM public.pos_receipt_promo_scope_v1 s
   JOIN public.pos_promo_catalog v ON v.wh=s.wh AND s.catalog ? v.id::text
   WHERE s.promo=d.id AND s.rev=d.rev AND s.wh=d.wh AND s.signature=d.signature
     AND public.wms_promo_price_resilient_v1(s.catalog->v.id::text,v.category_id,v.price,v.cost,d.formula,d.unit,d.amount,d.kind='cart')
 )
 SELECT NOT (d.kind='cart' AND d.formula IN ('discount','clearance') AND d.unit='%' AND d.amount=100)
 AND EXISTS (
  SELECT FROM covered v
  WHERE v.cost>(v.approved->>2)::numeric
  AND greatest(0,CASE d.formula
    WHEN 'special' THEN least(v.price,d.amount)
    WHEN 'bundle' THEN least(v.price,CASE WHEN d.components='{}' THEN floor(d.amount/d.pack)
     ELSE div(v.price*d.amount,nullif(v.pack_gross,0)) END)
    WHEN 'gift' THEN CASE
      WHEN d.gift_kind='same' THEN floor(v.price*d.pack/(d.pack+d.bonus))
      WHEN (d.gift_kind='category' AND v.category_id=ANY(d.gifts)) OR (d.gift_kind='sku' AND v.id=ANY(d.gifts)) THEN v.price
      ELSE v.price END
    ELSE v.price-ceil(CASE WHEN d.unit='%' THEN v.price*d.amount/100 ELSE d.amount END)
  END)<v.cost
 )
$$;
REVOKE ALL ON FUNCTION public.wms_promo_hpp_warning_v1(public.pos_pilot_promos) FROM PUBLIC,anon,authenticated,service_role;

DO $wire$
DECLARE src text:=pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure); a record;
BEGIN
 FOR a IN SELECT * FROM (VALUES
 ($old$coalesce(CASE WHEN ss.promo IS NOT NULL THEN c.promo_cost IS NOT NULL AND ss.signature=d.signature
       AND public.wms_promo_price_resilient_v1(ss.catalog->c.variant::text,c.category_id,c.price,c.promo_cost,d.formula,d.unit,d.amount,d.kind='cart')
       ELSE d.kind='cart' OR (d.kind='sku' AND c.variant=ANY(d.targets)) OR (d.kind='category' AND c.category_id=ANY(d.targets)) END,false) buys,
     coalesce((d.gift_kind='sku' AND c.variant=ANY(d.gifts)) OR (d.gift_kind='category' AND c.category_id=ANY(d.gifts)),false) free$old$,
  $new$coalesce((d.kind='cart' OR (d.kind='sku' AND c.variant=ANY(d.targets)) OR (d.kind='category' AND c.category_id=ANY(d.targets)))
       AND (ss.promo IS NULL OR (ss.signature=d.signature AND public.wms_promo_price_resilient_v1(ss.catalog->c.variant::text,c.category_id,c.price,c.promo_cost,d.formula,d.unit,d.amount,d.kind='cart'))),false) buys,
     coalesce(((d.gift_kind='sku' AND c.variant=ANY(d.gifts)) OR (d.gift_kind='category' AND c.category_id=ANY(d.gifts)))
       AND (ss.promo IS NULL OR (ss.signature=d.signature AND public.wms_promo_price_resilient_v1(ss.catalog->c.variant::text,c.category_id,c.price,c.promo_cost,d.formula,d.unit,d.amount,d.kind='cart'))),false) free$new$),
 ($old$AND NOT EXISTS(SELECT FROM public.pos_pilot_audit a WHERE a.promo=r.id$old$,
  $new$AND NOT EXISTS(SELECT FROM public.pos_receipt_promo_scope_v1 s WHERE s.promo=r.id AND s.rev=r.rev
             AND s.wh=r.wh AND s.signature=r.signature)
            AND NOT EXISTS(SELECT FROM public.pos_pilot_audit a WHERE a.promo=r.id$new$),
 ($old$'scope_snapshot',EXISTS(SELECT$old$,
  $new$'hpp_warning',CASE WHEN boss AND public.wms_v675_financial_read() AND d.state='approved' AND d.ends>t
        THEN public.wms_promo_hpp_warning_v1(d) END,
      'scope_snapshot',EXISTS(SELECT$new$)
 ) AS steps(old,new) LOOP
   IF length(src)-length(replace(src,a.old,''))<>length(a.old) THEN RAISE EXCEPTION 'Baseline promo berbeda; patch dihentikan'; END IF;
   src:=replace(src,a.old,a.new);
 END LOOP;
 EXECUTE src;
END;
$wire$;
COMMIT;
