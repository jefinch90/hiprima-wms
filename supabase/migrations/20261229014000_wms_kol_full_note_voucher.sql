BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';

-- Explicit, revision-bound approval for a nominal whole-receipt voucher.
-- No change to the promo row, price master, stock, existing receipts, or other promos.
CREATE TABLE public.wms_full_note_voucher_scope_v1(
 promo uuid NOT NULL REFERENCES public.pos_pilot_promos(id),
 rev integer NOT NULL, wh uuid NOT NULL, signature text NOT NULL,
 approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(promo,rev)
);
ALTER TABLE public.wms_full_note_voucher_scope_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_full_note_voucher_scope_v1 FROM PUBLIC,anon,authenticated,service_role;

INSERT INTO public.wms_full_note_voucher_scope_v1(promo,rev,wh,signature)
SELECT d.id,d.rev,d.wh,d.signature
FROM public.pos_pilot_promos d
JOIN public.pos_receipt_promo_scope_v1 s ON s.promo=d.id AND s.rev=d.rev AND s.wh=d.wh AND s.signature=d.signature
JOIN public.pos_pilot_audit a ON a.promo=d.id AND a.rev=d.rev AND a.actor=d.reviewer
WHERE d.title='KOL Visit Clearance Sale' AND d.state='approved' AND d.rev=3
 AND d.kind='cart' AND d.formula='discount' AND d.unit='Rp' AND d.amount=1000000
 AND d.threshold=0 AND d.min_qty=1 AND d.minimum=0 AND d.maximum>=1000000
 AND d.gift_kind='same' AND d.components='{}' AND a.action IN ('approve','publish') AND a.actor_role IN ('owner','admin');
DO $$ BEGIN
 IF (SELECT count(*) FROM public.wms_full_note_voucher_scope_v1)<>1 THEN
   RAISE EXCEPTION 'KOL: exact approved voucher not found or ambiguous';
 END IF;
END $$;
CREATE FUNCTION public.wms_full_note_voucher_v1(d public.pos_pilot_promos)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT d.state='approved' AND d.kind='cart' AND d.formula='discount' AND d.unit='Rp'
 AND d.amount=1000000 AND d.maximum>=1000000 AND d.threshold=0 AND d.min_qty=1 AND d.minimum=0
 AND d.gift_kind='same' AND d.components='{}' AND EXISTS (
  SELECT FROM public.wms_full_note_voucher_scope_v1 v
  JOIN public.pos_pilot_audit a ON a.promo=v.promo AND a.rev=v.rev
  WHERE v.promo=d.id AND v.rev=d.rev AND v.wh=d.wh AND v.signature=d.signature
  AND a.actor=d.reviewer AND a.action IN ('approve','publish') AND a.actor_role IN ('owner','admin'))
$$;
REVOKE ALL ON FUNCTION public.wms_full_note_voucher_v1(public.pos_pilot_promos) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE src text:=pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure); step record;
BEGIN
 FOR step IN SELECT * FROM (VALUES
 ($old$AND (ss.promo IS NULL OR (ss.signature=d.signature AND public.wms_promo_price_resilient_v1(ss.catalog->c.variant::text,c.category_id,c.price,c.promo_cost,d.formula,d.unit,d.amount,d.kind='cart'))),false) buys,$old$,
  $new$AND (ss.promo IS NULL OR (ss.signature=d.signature AND ((public.wms_full_note_voucher_v1(d) AND c.promo_cost>0) OR public.wms_promo_price_resilient_v1(ss.catalog->c.variant::text,c.category_id,c.price,c.promo_cost,d.formula,d.unit,d.amount,d.kind='cart')))),false) buys,$new$),
 ($old$AND NOT public.wms_promo_price_resilient_v1(s.catalog->v.id::text,v.category_id,v.price,v.cost,r.formula,r.unit,r.amount,r.kind='cart'))$old$,
  $new$AND NOT coalesce(public.wms_full_note_voucher_v1(r) AND v.cost>0,false)
           AND NOT public.wms_promo_price_resilient_v1(s.catalog->v.id::text,v.category_id,v.price,v.cost,r.formula,r.unit,r.amount,r.kind='cart'))$new$)
 ,($old$WHERE c.saving>0 AND c.saving>=c.minimum$old$,
  $new$WHERE c.saving>0 AND c.saving>=c.minimum
      AND (NOT public.wms_full_note_voucher_v1(d) OR NOT EXISTS(SELECT FROM marked m WHERE m.id=c.id AND NOT m.buys))$new$)
 ,($old$'scope_snapshot',EXISTS(SELECT$old$,
  $new$'full_note_voucher',public.wms_full_note_voucher_v1(d),
      'scope_snapshot',EXISTS(SELECT$new$)
 ) AS z(old,new) LOOP
   IF length(src)-length(replace(src,step.old,''))<>length(step.old) THEN
     RAISE EXCEPTION 'KOL: actual RPC source does not match baseline';
   END IF;
   src:=replace(src,step.old,step.new);
 END LOOP;
 EXECUTE src;
END $patch$;
COMMIT;
