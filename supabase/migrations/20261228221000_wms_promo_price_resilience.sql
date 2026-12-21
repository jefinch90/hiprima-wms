BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';

-- Price resilience applies only within the previously approved catalog. Same tuple keeps
-- old behavior; changed tuples cannot silently expand the discount or lower unit margin.
CREATE FUNCTION public.wms_promo_price_resilient_v1(
 approved jsonb, cat uuid, price numeric, cost numeric, formula text, unit text, amount numeric, whole_note_gift boolean DEFAULT false
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE old_price numeric; old_cost numeric; old_net numeric; new_net numeric;
BEGIN
 IF cost IS NULL OR cost<=0 OR price IS NULL OR price<=0 OR jsonb_typeof(approved) IS DISTINCT FROM 'array'
 OR jsonb_array_length(approved)<>3 OR approved->0 IS DISTINCT FROM coalesce(to_jsonb(cat),'null'::jsonb)
 OR jsonb_typeof(approved->1) IS DISTINCT FROM 'number' OR jsonb_typeof(approved->2) IS DISTINCT FROM 'number'
 THEN RETURN false; END IF;
 old_price:=(approved->>1)::numeric;old_cost:=(approved->>2)::numeric;
 IF old_price=price AND old_cost=cost THEN RETURN true; END IF;
 -- Whole-note GIFT already authorizes a 100% discount. The price increase
 -- does not increase this approved giveaway's unit cost.
 IF whole_note_gift IS TRUE AND unit='%' AND amount=100 AND formula IN ('discount','clearance') THEN
   RETURN price>old_price AND old_cost>0 AND cost<=old_cost;
 END IF;
 IF price<=old_price OR old_cost<=0 OR amount IS NULL OR amount<=0
 OR formula IS NULL OR formula NOT IN ('discount','clearance','special')
 OR unit IS NULL OR unit NOT IN ('Rp','%') OR (unit='%' AND amount>=100) THEN RETURN false; END IF;
 IF formula='special' THEN
   old_net:=least(old_price,amount);new_net:=least(price,amount);
 ELSIF unit='%' THEN
   old_net:=greatest(0,old_price-ceil(old_price*amount/100));
   new_net:=greatest(0,price-ceil(price*amount/100));
 ELSE
   old_net:=greatest(0,old_price-amount);new_net:=greatest(0,price-amount);
 END IF;
 RETURN new_net>=cost AND new_net-cost>=old_net-old_cost;
END;
$$;
REVOKE ALL ON FUNCTION public.wms_promo_price_resilient_v1(jsonb,uuid,numeric,numeric,text,text,numeric,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- Eligible existing and future ordinary SKU/category promotions get an approved catalog
-- only when it verifiably matches the signature approved by the Owner/Admin.
CREATE FUNCTION public.wms_promo_price_candidate_scope_v1(d public.pos_pilot_promos)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT jsonb_object_agg(v.id::text,jsonb_build_array(v.category_id,v.price,v.cost))
 FROM public.pos_promo_catalog v
 WHERE v.wh=d.wh AND v.cost IS NOT NULL AND d.kind IN ('sku','category')
 AND d.formula IN ('discount','clearance','special') AND d.gift_kind='same' AND d.components='{}'::jsonb
 AND NOT (d.unit='%' AND d.amount>=100)
 AND ((d.kind='sku' AND v.id=ANY(d.targets)) OR (d.kind='category' AND v.category_id=ANY(d.targets)))
$$;
REVOKE ALL ON FUNCTION public.wms_promo_price_candidate_scope_v1(public.pos_pilot_promos) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.wms_promo_price_capture_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ct jsonb;
BEGIN
 IF NEW.state<>'approved' OR NEW.kind NOT IN ('sku','category') OR NEW.signature IS NULL THEN RETURN NEW; END IF;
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
REVOKE ALL ON FUNCTION public.wms_promo_price_capture_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER wms_promo_price_capture_v1 AFTER INSERT OR UPDATE ON public.pos_pilot_promos
 FOR EACH ROW EXECUTE FUNCTION public.wms_promo_price_capture_v1();

INSERT INTO public.pos_receipt_promo_scope_v1(promo,rev,wh,signature,catalog)
SELECT d.id,d.rev,d.wh,d.signature,ct.catalog
FROM public.pos_pilot_promos d CROSS JOIN LATERAL (SELECT public.wms_promo_price_candidate_scope_v1(d) AS catalog) ct
WHERE d.kind IN ('sku','category') AND d.state='approved' AND d.ends>statement_timestamp()
 AND ct.catalog IS NOT NULL AND d.signature=(public.pos_promo_margin(d)->>'signature')
ON CONFLICT(promo,rev) DO NOTHING;

DO $wire$
DECLARE f regprocedure:='public.wms_pos_promo_pilot(text,jsonb)'::regprocedure;
 src text:=pg_get_functiondef(f); a record;
BEGIN
 FOR a IN SELECT * FROM (VALUES
 ($old$AND ss.catalog->c.variant::text = jsonb_build_array(c.category_id,c.price,c.promo_cost)$old$,
  $new$AND public.wms_promo_price_resilient_v1(ss.catalog->c.variant::text,c.category_id,c.price,c.promo_cost,d.formula,d.unit,d.amount,d.kind='cart')$new$),
 ($old$AND (ss.promo IS NOT NULL OR d.threshold<=(SELECT gross FROM totals))$old$,
  $new$AND ((ss.promo IS NOT NULL AND d.kind='cart') OR d.threshold<=(SELECT gross FROM totals))$new$),
 ($old$AND d.threshold<=(SELECT coalesce(sum(m.subtotal),0) FROM marked m WHERE m.id=c.id AND m.buys)$old$,
  $new$AND (d.kind<>'cart' OR d.threshold<=(SELECT coalesce(sum(m.subtotal),0) FROM marked m WHERE m.id=c.id AND m.buys))$new$),
 ($old$AND (v.cost IS NULL OR s.catalog->v.id::text IS DISTINCT FROM jsonb_build_array(v.category_id,v.price,v.cost)))$old$,
  $new$AND NOT public.wms_promo_price_resilient_v1(s.catalog->v.id::text,v.category_id,v.price,v.cost,r.formula,r.unit,r.amount,r.kind='cart'))$new$)
 ) AS patch(old,new) LOOP
   IF length(src)-length(replace(src,a.old,''))<>length(a.old) THEN
     RAISE EXCEPTION 'Versi fungsi promo berbeda; patch dihentikan';
   END IF;
   src:=replace(src,a.old,a.new);
 END LOOP;
 EXECUTE src;
END;
$wire$;
COMMIT;
