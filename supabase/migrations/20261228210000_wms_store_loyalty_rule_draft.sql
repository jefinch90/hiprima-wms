BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE public.wms_store_loyalty_rule_drafts (
 warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
 revision integer NOT NULL CHECK (revision>0),
 earn_step integer NOT NULL CHECK (earn_step BETWEEN 1 AND 1000000000),
 redeem_value integer NOT NULL CHECK (redeem_value BETWEEN 1 AND earn_step),
 minimum_redeem integer NOT NULL CHECK (minimum_redeem BETWEEN 1 AND 100000),
 saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 saved_by uuid NOT NULL REFERENCES public.profiles(id),
 PRIMARY KEY (warehouse_id,revision)
);
ALTER TABLE public.wms_store_loyalty_rule_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_store_loyalty_rule_drafts FROM PUBLIC, anon, authenticated, service_role;
-- Draf versioned only. Deliberately does not read or update live POS flags, balances or sales.
CREATE FUNCTION public.wms_store_loyalty_draft_v1(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE uid uuid:=auth.uid(); wh uuid; op text; current_draft public.wms_store_loyalty_rule_drafts%ROWTYPE;
  expected integer; step_amount integer; point_amount integer; minimum_points integer;
BEGIN
 IF uid IS NULL OR NOT EXISTS (SELECT FROM public.profiles WHERE id=uid AND is_active AND role::text IN ('owner','admin')) THEN
  RAISE EXCEPTION 'Pengaturan Loyalty hanya untuk Owner atau Admin STORE';
 END IF;
 SELECT c.warehouse_id INTO STRICT wh FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
 WHERE c.warehouse_key='STORE' AND w.is_active;
 IF public.wms_can_operate(wh) IS NOT TRUE OR public.wms_v675_financial_read() IS NOT TRUE
    OR NOT EXISTS(SELECT FROM public.pos_store_control WHERE singleton AND crm) THEN
  RAISE EXCEPTION 'Akses pengaturan Loyalty STORE ditolak';
 END IF;
 op:=p->>'op';
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR coalesce(op,'') NOT IN ('read','save') THEN RAISE EXCEPTION 'Permintaan tidak valid'; END IF;
 IF op='read' THEN
  IF p-'op'<>'{}'::jsonb THEN RAISE EXCEPTION 'Permintaan tidak valid'; END IF;
 ELSE
  IF p-ARRAY['op','revision','earn_step','redeem_value','minimum_redeem']<>'{}'::jsonb
    OR EXISTS (SELECT FROM unnest(ARRAY['revision','earn_step','redeem_value','minimum_redeem']) k
        WHERE jsonb_typeof(p->k) IS DISTINCT FROM 'number' OR coalesce(p->>k,'') !~ '^[0-9]{1,9}$'
          AND coalesce(p->>k,'')<>'1000000000')
  THEN RAISE EXCEPTION 'Aturan Loyalty wajib berupa angka bulat yang valid'; END IF;
  expected:=(p->>'revision')::integer; step_amount:=(p->>'earn_step')::integer;
  point_amount:=(p->>'redeem_value')::integer; minimum_points:=(p->>'minimum_redeem')::integer;
  IF step_amount NOT BETWEEN 1 AND 1000000000 OR point_amount NOT BETWEEN 1 AND step_amount OR minimum_points NOT BETWEEN 1 AND 100000 THEN
   RAISE EXCEPTION 'Periksa batas perolehan, nilai poin, dan minimal penukaran';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('store-loyalty-draft:'||wh::text,0));
 END IF;
 SELECT * INTO current_draft FROM public.wms_store_loyalty_rule_drafts WHERE warehouse_id=wh ORDER BY revision DESC LIMIT 1;
 IF op='save' THEN
  IF coalesce(current_draft.revision,0)<>expected THEN RAISE EXCEPTION 'Draf sudah diubah. Muat ulang sebelum menyimpan'; END IF;
  IF current_draft.revision IS NULL OR (step_amount,point_amount,minimum_points)
     IS DISTINCT FROM (current_draft.earn_step,current_draft.redeem_value,current_draft.minimum_redeem) THEN
   INSERT INTO public.wms_store_loyalty_rule_drafts(warehouse_id,revision,earn_step,redeem_value,minimum_redeem,saved_by)
   VALUES(wh,expected+1,step_amount,point_amount,minimum_points,uid) RETURNING * INTO current_draft;
  END IF;
 END IF;
 RETURN jsonb_build_object('revision',coalesce(current_draft.revision,0),
  'earn_step',coalesce(current_draft.earn_step,100000),'redeem_value',coalesce(current_draft.redeem_value,1000),
  'minimum_redeem',coalesce(current_draft.minimum_redeem,10),'saved_at',current_draft.saved_at,'activation_ready',false);
END
$fn$;
REVOKE ALL ON FUNCTION public.wms_store_loyalty_draft_v1(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.wms_store_loyalty_draft_v1(jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
