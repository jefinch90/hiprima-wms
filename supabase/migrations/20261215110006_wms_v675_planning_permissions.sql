-- STAGED ONLY. Full release remains HOLD.
BEGIN;
CREATE OR REPLACE FUNCTION public.wms_v43c_set_vendor_selection(p_line_id uuid, p_vendor_id uuid, p_parameter_id uuid, p_quote_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_batch_id uuid;
  v_variant_id uuid;
  v_product_id uuid;
  v_selected_price numeric;
BEGIN
  PERFORM public.wms_v43c_assert_role(ARRAY['owner','admin','warehouse_manager','operational_manager']);
  IF NOT coalesce((SELECT enabled FROM public.wms_v43c_operational_config WHERE singleton),false) THEN RAISE EXCEPTION 'Operational workflow disabled.'; END IF;
  SELECT l.batch_id,l.variant_id,pv.product_id INTO v_batch_id,v_variant_id,v_product_id
  FROM public.wms_production_review_lines l
  JOIN public.product_variants pv ON pv.id=l.variant_id
  WHERE l.id=p_line_id AND l.decision='PROPOSE' AND l.proposed_qty>0
  FOR UPDATE OF l;
  IF v_batch_id IS NULL THEN RAISE EXCEPTION 'Proposed Review line not found.'; END IF;
  PERFORM 1 FROM public.wms_production_review_batches
  WHERE id=v_batch_id AND status='DRAFT'
    AND (public.current_user_role()::text <> 'operational_manager' OR created_by=auth.uid()) FOR UPDATE;
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM public.wms_production_operational_approvals WHERE batch_id=v_batch_id
  ) THEN RAISE EXCEPTION 'Submitted or reviewed batches cannot change vendor selection.'; END IF;
  PERFORM 1 FROM public.product_variants pv WHERE pv.id=v_variant_id FOR SHARE;
  SELECT ep.unit_price INTO v_selected_price FROM public.wms_v43d_effective_price(v_batch_id,v_variant_id,p_vendor_id,p_parameter_id) ep
    WHERE ep.quote_id IS NOT DISTINCT FROM p_quote_id;
  IF v_selected_price IS NULL THEN RAISE EXCEPTION 'Mapping atau harga aktif tidak valid. Refresh Draft.'; END IF;
  INSERT INTO public.wms_production_vendor_selections(
    line_id,batch_id,vendor_id,parameter_id,quote_id,selected_by,master_default_price
  ) VALUES(p_line_id,v_batch_id,p_vendor_id,p_parameter_id,p_quote_id,auth.uid(),CASE WHEN p_quote_id IS NULL THEN v_selected_price END)
  ON CONFLICT(line_id) DO UPDATE SET batch_id=excluded.batch_id,
    vendor_id=excluded.vendor_id,parameter_id=excluded.parameter_id,
    quote_id=excluded.quote_id,master_default_price=excluded.master_default_price,moq_confirmation_id=NULL,
    selected_by=excluded.selected_by,selected_at=now();
END;
$function$;

CREATE OR REPLACE FUNCTION public.wms_v43c_submit_operational_batch(p_batch_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_role text;v_fingerprint text;v_approval uuid;v_enabled boolean;
BEGIN
  v_role:=public.wms_v43c_assert_role(ARRAY['owner','admin','warehouse_manager','operational_manager']);
  SELECT enabled INTO v_enabled FROM public.wms_v43c_operational_config
  WHERE singleton FOR SHARE;
  IF NOT coalesce(v_enabled,false) THEN
    RAISE EXCEPTION 'Operational Approval and Generate PO are disabled.';
  END IF;
  PERFORM 1 FROM public.wms_production_review_batches
  WHERE id=p_batch_id AND status='DRAFT'
    AND (public.current_user_role()::text <> 'operational_manager' OR created_by=auth.uid()) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Review batch must remain DRAFT.'; END IF;
  IF EXISTS (SELECT 1 FROM public.wms_production_operational_approvals WHERE batch_id=p_batch_id) THEN
    RAISE EXCEPTION 'This Draft already has an operational decision; use a new Review Draft for rework.';
  END IF;
  PERFORM pv.id FROM public.product_variants pv
    JOIN public.wms_production_review_lines l ON l.variant_id=pv.id
    WHERE l.batch_id=p_batch_id AND l.decision='PROPOSE' ORDER BY pv.id FOR SHARE OF pv;
  PERFORM public.wms_v43c_validate_batch(p_batch_id);
  v_fingerprint:=public.wms_v43c_review_fingerprint(p_batch_id);
  INSERT INTO public.wms_production_operational_approvals(
    batch_id,status,submitted_by,submitted_role,draft_fingerprint
  ) VALUES(p_batch_id,'SUBMITTED',auth.uid(),v_role,v_fingerprint)
  RETURNING id INTO v_approval;

  INSERT INTO public.wms_production_operational_approval_lines(
    approval_id,source_review_line_id,variant_id,product_id,vendor_id,parameter_id,
    quote_id,moq_confirmation_id,sku_snapshot,product_code_snapshot,
    product_name_snapshot,color_snapshot,proposed_qty,master_hpp_snapshot,
    master_hpp_history_snapshot,master_hpp_history_at_snapshot,
    vendor_unit_price_snapshot,currency_snapshot,quote_verified_at_snapshot,
    lead_time_days_snapshot,lifecycle_status_snapshot,moq_type_snapshot,
    moq_scope_key_snapshot,moq_quantity_snapshot
  )
  SELECT v_approval,l.id,pv.id,prod.id,s.vendor_id,s.parameter_id,s.quote_id,
    s.moq_confirmation_id,pv.sku,prod.product_code,prod.name,pv.color,l.proposed_qty,
    pv.hpp,h.hpp,h.created_at,q.unit_price,q.currency,q.verified_at,
    c.lead_time_days,c.lifecycle_status,c.moq_type,
    public.wms_v43c_scope_key(c.moq_type,pv.product_id,pv.color,pv.id),c.moq_quantity
  FROM public.wms_production_review_lines l
  JOIN public.product_variants pv ON pv.id=l.variant_id
  JOIN public.products prod ON prod.id=pv.product_id
  JOIN public.wms_production_vendor_selections s ON s.line_id=l.id
  JOIN LATERAL public.wms_v43d_effective_price(l.batch_id,pv.id,s.vendor_id,s.parameter_id) q ON q.quote_id IS NOT DISTINCT FROM s.quote_id
  JOIN public.wms_vendor_product_candidates c ON c.parameter_id=s.parameter_id
    AND c.candidate_master_id=prod.id::text
  JOIN LATERAL (
    SELECT ph.hpp,ph.created_at FROM public.product_variant_price_history ph
    WHERE ph.variant_id=pv.id ORDER BY ph.created_at DESC LIMIT 1
  ) h ON true
  WHERE l.batch_id=p_batch_id AND l.decision='PROPOSE';

  PERFORM public.wms_v43c_validate_approval(v_approval);

  INSERT INTO public.wms_production_operational_approval_events(
    approval_id,action,actor_id,actor_role,draft_fingerprint
  ) VALUES(v_approval,'SUBMITTED',auth.uid(),v_role,v_fingerprint);
  RETURN v_approval;
END;
$function$;

CREATE OR REPLACE FUNCTION public.wms_v43c_workflow_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_enabled boolean;
  v_hpp_guard boolean;
  v_stock_guard_count integer;
  v_review_guard_count integer;
  v_ready boolean;
BEGIN
  PERFORM public.wms_v43c_assert_role(ARRAY['owner','admin','warehouse_manager','operational_manager']);
  SELECT c.enabled INTO v_enabled
  FROM public.wms_v43c_operational_config c WHERE c.singleton;
  SELECT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid='public.product_variants'::regclass
      AND t.tgname='trg_wms_v43c_active_hpp_account'
      AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
  ) INTO v_hpp_guard;
  SELECT count(*) INTO v_stock_guard_count
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public'
    AND p.proname IN ('transfer_stock','receive_inbound_stock','outbound_stock',
      'adjust_stock_to_physical','receive_return_stock','return_stock_to_supplier')
    AND position('assert_wms_role' IN lower(p.prosrc))>0;
  SELECT count(*) INTO v_review_guard_count
  FROM pg_trigger t
  WHERE NOT t.tgisinternal AND t.tgenabled IN ('O','A')
    AND (
      t.tgrelid='public.wms_production_review_batches'::regclass
      AND t.tgfoid='public.wms_v436_guard_review_batch()'::regprocedure
      AND t.tgtype=27
      OR t.tgrelid='public.wms_sim_approval_requests'::regclass
      AND t.tgfoid='public.wms_v436_lock_sim_request_batch()'::regprocedure
      AND t.tgtype=7
    );
  v_ready := v_hpp_guard AND v_stock_guard_count=6 AND v_review_guard_count=2
    AND to_regprocedure('public.wms_po_create_auto(uuid,date,date,text)') IS NOT NULL
    AND to_regprocedure('public.wms_po_add_line(uuid,uuid,integer,numeric,date)') IS NOT NULL
    AND to_regprocedure('public.wms_v43c_finalize_generated_po(uuid)') IS NOT NULL;
  RETURN jsonb_build_object(
    'enabled',coalesce(v_enabled,false),
    'ready',v_ready,
    'hpp_active_account_guard',v_hpp_guard,
    'secured_stock_rpc_count',v_stock_guard_count
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.wms_v43e_auto_select_vendors(p_batch_id uuid, p_apply boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_result jsonb; v_enabled boolean;
BEGIN
  PERFORM public.wms_v43c_assert_role(ARRAY['owner','admin','warehouse_manager','operational_manager']);
  IF p_apply IS TRUE THEN
    SELECT cfg.enabled INTO v_enabled FROM public.wms_v43c_operational_config cfg WHERE cfg.singleton FOR SHARE;
    IF v_enabled IS DISTINCT FROM true THEN RAISE EXCEPTION 'Operational workflow disabled.'; END IF;
    PERFORM 1 FROM public.wms_production_review_batches b WHERE b.id=p_batch_id AND b.status='DRAFT' AND (public.current_user_role()::text <> 'operational_manager' OR b.created_by=auth.uid()) FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.wms_production_review_batches b WHERE b.id=p_batch_id AND b.status='DRAFT' AND (public.current_user_role()::text <> 'operational_manager' OR b.created_by=auth.uid());
  END IF;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.wms_production_operational_approvals a WHERE a.batch_id=p_batch_id) THEN
    RAISE EXCEPTION 'Only unsubmitted DRAFT batches can use automatic vendor selection.';
  END IF;
  -- Count valid mappings before checking the price, lead time or MOQ. Never silently
  -- switch to another supplier because a valid supplier has a pending price change.
  WITH mapped AS (
    SELECT l.id AS line_id,l.variant_id,vm.id AS vendor_id,c.parameter_id,
      c.lead_time_days,c.moq_type,c.moq_quantity,
      count(*) OVER (PARTITION BY l.id) AS mapping_count
    FROM public.wms_production_review_lines l
    JOIN public.product_variants pv ON pv.id=l.variant_id
    JOIN public.wms_vendor_product_candidates c ON c.candidate_master_id=pv.product_id::text
    JOIN public.wms_vendor_master vm ON upper(btrim(vm.vendor_name))=upper(btrim(c.vendor_name))
    WHERE l.batch_id=p_batch_id AND l.decision='PROPOSE' AND l.proposed_qty>0
      AND NOT EXISTS (SELECT 1 FROM public.wms_production_vendor_selections s WHERE s.line_id=l.id)
      AND public.wms_v43d_valid_mapping(l.variant_id,vm.id,c.parameter_id)
  ), eligible AS (
    SELECT m.line_id,m.vendor_id,m.parameter_id,ep.quote_id,ep.unit_price
    FROM mapped m
    JOIN LATERAL public.wms_v43d_effective_price(p_batch_id,m.variant_id,m.vendor_id,m.parameter_id) ep ON true
    WHERE m.mapping_count=1 AND m.lead_time_days BETWEEN 1 AND 365
      AND (m.moq_type='BY_REQUEST' OR (m.moq_type IN ('PER_PRODUCT','PER_COLOR') AND m.moq_quantity>0))
      AND ep.unit_price>0 AND ep.currency='IDR'
  )
  SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.line_id),'[]'::jsonb) INTO v_result FROM eligible e;
  IF p_apply IS TRUE THEN
    -- Existing selection, including stale/manual choices, is never overwritten.
    -- The existing submit/approve/PO validation RPCs recheck all data and snapshots.
    INSERT INTO public.wms_production_vendor_selections(line_id,batch_id,vendor_id,parameter_id,quote_id,selected_by,master_default_price)
    SELECT e.line_id,p_batch_id,e.vendor_id,e.parameter_id,e.quote_id,auth.uid(),
      CASE WHEN e.quote_id IS NULL THEN e.unit_price END
    FROM jsonb_to_recordset(v_result) AS e(line_id uuid,vendor_id uuid,parameter_id uuid,quote_id uuid,unit_price numeric)
    ON CONFLICT(line_id) DO NOTHING;
  END IF;
  IF NOT public.wms_v675_financial_read() THEN SELECT coalesce(jsonb_agg(j-'unit_price'),'[]'::jsonb) INTO v_result FROM jsonb_array_elements(v_result) j; END IF;
  RETURN v_result;
END; $function$
;
CREATE FUNCTION public.wms_v675_planning_supply_read(p_search text DEFAULT '', p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS TABLE(variant_id uuid, sku text, product_name text, stock_normal_units numeric, incoming_po_final_units numeric, stock_position_units numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF coalesce(public.current_user_role()::text,'') NOT IN ('owner','admin','operational_manager','sales_coordinator') THEN
  RAISE EXCEPTION 'Planning supply read denied' USING ERRCODE='42501';
 END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 OR length(coalesce(p_search,''))>150 THEN
  RAISE EXCEPTION 'Invalid planning pagination' USING ERRCODE='22023';
 END IF;
 RETURN QUERY SELECT s.variant_id,s.sku,p.name,s.stock_normal_units,s.incoming_po_final_units,s.stock_position_units
 FROM public.wms_planning_supply_v4 s JOIN public.product_variants v ON v.id=s.variant_id JOIN public.products p ON p.id=v.product_id
 WHERE v.is_active AND p.is_active AND (coalesce(p_search,'')='' OR strpos(lower(s.sku),lower(p_search))>0 OR strpos(lower(p.name),lower(p_search))>0)
 ORDER BY s.sku,s.variant_id LIMIT p_limit OFFSET p_offset;
END; $$;
REVOKE ALL ON FUNCTION public.wms_v675_planning_supply_read(text,integer,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.wms_v675_planning_supply_read(text,integer,integer) TO authenticated;
COMMIT;
