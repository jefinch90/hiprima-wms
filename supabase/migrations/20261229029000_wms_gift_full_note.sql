BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';

-- Only the approved unlimited, whole-receipt GIFT may cover subsequently eligible SKUs.
-- The current revision's audited Owner/Admin approval and immutable scope signature remain mandatory.
CREATE FUNCTION public.wms_gift_all_sku_v1(d public.pos_pilot_promos)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce(d.title='GIFT' AND d.state='approved' AND d.kind='cart'
 AND d.formula='discount' AND d.unit='%' AND d.amount=100
 AND d.min_qty=1 AND d.threshold=0 AND d.minimum=0 AND d.maximum=9007199254740991
 AND d.gift_kind='same' AND d.components='{}'::jsonb
 AND EXISTS(SELECT FROM public.pos_receipt_promo_scope_v1 s
 WHERE s.promo=d.id AND s.rev=d.rev AND s.wh=d.wh AND s.signature=d.signature)
 AND EXISTS(SELECT FROM public.pos_pilot_audit a
 WHERE a.promo=d.id AND a.rev=d.rev AND a.actor=d.reviewer
 AND a.action IN ('approve','publish') AND a.actor_role IN ('owner','admin')),false)
$$;
REVOKE ALL ON FUNCTION public.wms_gift_all_sku_v1(public.pos_pilot_promos) FROM PUBLIC,anon,authenticated,service_role;
DO $$ BEGIN
 IF (SELECT count(*) FROM public.pos_pilot_promos d WHERE public.wms_gift_all_sku_v1(d) AND d.rev=6 AND d.starts<=now() AND now()<d.ends)<>1 THEN
   RAISE EXCEPTION 'GIFT approved revision 6 not verified or ambiguous';
 END IF;
END $$;

DO $patch$
DECLARE src text:=pg_get_functiondef('public.wms_pos_promo_pilot(text,jsonb)'::regprocedure); z record;
BEGIN
 FOR z IN SELECT * FROM (VALUES
 ($old$public.wms_full_note_voucher_v1(d) AND c.promo_cost>0$old$,
  $new$(public.wms_full_note_voucher_v1(d) OR public.wms_gift_all_sku_v1(d)) AND c.promo_cost>0$new$),
 ($old$NOT coalesce(public.wms_full_note_voucher_v1(r) AND v.cost>0,false)$old$,
  $new$NOT coalesce((public.wms_full_note_voucher_v1(r) OR public.wms_gift_all_sku_v1(r)) AND v.cost>0,false)$new$),
 ($old$SELECT c.*,CASE WHEN d.kind='cart' THEN 'receipt' ELSE 'sku' END scope$old$,
  $new$SELECT c.*,CASE WHEN d.kind='cart' THEN 'receipt' ELSE 'sku' END scope,public.wms_gift_all_sku_v1(d) manual_only$new$),
 ($old$SELECT * FROM options o WHERE NOT (p ? 'choice') OR p->'choice'='"best"'::jsonb
     OR p->'choice'=jsonb_build_object('id',o.id,'rev',o.rev)$old$,
  $new$SELECT * FROM options o WHERE ((NOT (p ? 'choice') OR p->'choice'='"best"'::jsonb) AND NOT o.manual_only)
     OR p->'choice'=jsonb_build_object('id',o.id,'rev',o.rev)$new$),
 ($old$'title',title,'saving',saving,'scope',scope)
       ORDER BY saving DESC,id)$old$,
  $new$'title',title,'saving',saving,'scope',scope,'manual_only',manual_only)
       ORDER BY manual_only,saving DESC,id)$new$),
 ($old$'full_note_voucher',public.wms_full_note_voucher_v1(d),$old$,
  $new$'full_note_voucher',public.wms_full_note_voucher_v1(d),
      'full_note_gift',public.wms_gift_all_sku_v1(d),$new$)
 ) AS v(old,new) LOOP
   IF length(src)-length(replace(src,z.old,''))<>length(z.old) THEN
     RAISE EXCEPTION 'GIFT RPC baseline differs';
   END IF;
   src:=replace(src,z.old,z.new);
 END LOOP;
 EXECUTE src;
END $patch$;
COMMIT;
