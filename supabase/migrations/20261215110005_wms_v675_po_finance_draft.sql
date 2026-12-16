-- V675 C3 staged: PO/snapshot direct finance and draft role guard. DO NOT APPLY independently.

BEGIN;

SET LOCAL search_path = pg_catalog, public;

CREATE POLICY v675_c3_op_read ON public.wms_po_orders FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_po_receipts FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_vendor_master FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_vendor_product_parameters FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_vendor_import_batches FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_vendor_moq_confirmations FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_production_operational_approvals FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_production_operational_approval_events FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_production_po_conversions FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_production_po_conversion_orders FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_vendor_variant_quote_events FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_po_lines FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_po_excel_initial FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_production_operational_approval_lines FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_production_po_conversion_lines FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_production_vendor_selections FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE POLICY v675_c3_op_read ON public.wms_vendor_variant_quotes FOR SELECT TO authenticated USING (public.current_user_role()::text='operational_manager');

CREATE VIEW public.wms_v675_po_lines_read WITH (security_barrier=true) AS SELECT t."id",
 t."po_id",
 t."variant_id",
 t."source_sku",
 t."source_product_name",
 t."ordered_qty",
 t."cancelled_qty",
 CASE WHEN public.wms_v675_financial_read() THEN t."unit_hpp" ELSE NULL END AS "unit_hpp",
 t."progress",
 t."ready_date",
 t."shipped_date",
 t."eta_date",
 t."notes",
 t."seasonal_approved_by",
 t."seasonal_approved_at",
 t."source_import_key",
 t."created_at",
 t."vendor_quote_id",
 CASE WHEN public.wms_v675_financial_read() THEN t."master_hpp_snapshot" ELSE NULL END AS "master_hpp_snapshot",
 CASE WHEN public.wms_v675_financial_read() THEN t."vendor_unit_price_snapshot" ELSE NULL END AS "vendor_unit_price_snapshot",
 CASE WHEN public.wms_v675_financial_read() THEN t."vendor_currency_snapshot" ELSE NULL END AS "vendor_currency_snapshot" FROM public.wms_po_lines t WHERE public.current_user_role()::text IN ('owner','admin','warehouse_manager','operational_manager');

REVOKE ALL ON public.wms_v675_po_lines_read FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.wms_v675_po_lines_read TO authenticated;

REVOKE SELECT ON public.wms_po_lines FROM PUBLIC, anon, authenticated;

REVOKE SELECT ("unit_hpp", "master_hpp_snapshot", "vendor_unit_price_snapshot", "vendor_currency_snapshot") ON public.wms_po_lines FROM PUBLIC, anon, authenticated;

GRANT SELECT ("id", "po_id", "variant_id", "source_sku", "source_product_name", "ordered_qty", "cancelled_qty", "progress", "ready_date", "shipped_date", "eta_date", "notes", "seasonal_approved_by", "seasonal_approved_at", "source_import_key", "created_at", "vendor_quote_id") ON public.wms_po_lines TO authenticated;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_po_lines','unit_hpp','SELECT') OR has_column_privilege('anon','public.wms_po_lines','unit_hpp','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_po_lines.unit_hpp'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_po_lines','master_hpp_snapshot','SELECT') OR has_column_privilege('anon','public.wms_po_lines','master_hpp_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_po_lines.master_hpp_snapshot'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_po_lines','vendor_unit_price_snapshot','SELECT') OR has_column_privilege('anon','public.wms_po_lines','vendor_unit_price_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_po_lines.vendor_unit_price_snapshot'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_po_lines','vendor_currency_snapshot','SELECT') OR has_column_privilege('anon','public.wms_po_lines','vendor_currency_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_po_lines.vendor_currency_snapshot'; END IF; END $g$;

CREATE VIEW public.wms_v675_po_excel_initial_read WITH (security_barrier=true) AS SELECT t."source_key",
 t."source_row",
 t."source_date",
 t."vendor_raw",
 t."product_name",
 t."sku_raw",
 t."ordered_qty",
 CASE WHEN public.wms_v675_financial_read() THEN t."unit_hpp" ELSE NULL END AS "unit_hpp",
 t."source_note",
 t."progress",
 t."imported_po_id" FROM public.wms_po_excel_initial t WHERE public.current_user_role()::text IN ('owner','admin','warehouse_manager','operational_manager');

REVOKE ALL ON public.wms_v675_po_excel_initial_read FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.wms_v675_po_excel_initial_read TO authenticated;

REVOKE SELECT ON public.wms_po_excel_initial FROM PUBLIC, anon, authenticated;

REVOKE SELECT ("unit_hpp") ON public.wms_po_excel_initial FROM PUBLIC, anon, authenticated;

GRANT SELECT ("source_key", "source_row", "source_date", "vendor_raw", "product_name", "sku_raw", "ordered_qty", "source_note", "progress", "imported_po_id") ON public.wms_po_excel_initial TO authenticated;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_po_excel_initial','unit_hpp','SELECT') OR has_column_privilege('anon','public.wms_po_excel_initial','unit_hpp','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_po_excel_initial.unit_hpp'; END IF; END $g$;

CREATE VIEW public.wms_v675_production_operational_approval_lines_read WITH (security_barrier=true) AS SELECT t."id",
 t."approval_id",
 t."source_review_line_id",
 t."variant_id",
 t."product_id",
 t."vendor_id",
 t."parameter_id",
 t."quote_id",
 t."moq_confirmation_id",
 t."sku_snapshot",
 t."product_code_snapshot",
 t."product_name_snapshot",
 t."color_snapshot",
 t."proposed_qty",
 CASE WHEN public.wms_v675_financial_read() THEN t."master_hpp_snapshot" ELSE NULL END AS "master_hpp_snapshot",
 CASE WHEN public.wms_v675_financial_read() THEN t."master_hpp_history_snapshot" ELSE NULL END AS "master_hpp_history_snapshot",
 t."master_hpp_history_at_snapshot",
 CASE WHEN public.wms_v675_financial_read() THEN t."vendor_unit_price_snapshot" ELSE NULL END AS "vendor_unit_price_snapshot",
 CASE WHEN public.wms_v675_financial_read() THEN t."currency_snapshot" ELSE NULL END AS "currency_snapshot",
 t."quote_verified_at_snapshot",
 t."lead_time_days_snapshot",
 t."lifecycle_status_snapshot",
 t."moq_type_snapshot",
 t."moq_scope_key_snapshot",
 t."moq_quantity_snapshot",
 t."created_at" FROM public.wms_production_operational_approval_lines t WHERE public.current_user_role()::text IN ('owner','admin','warehouse_manager','operational_manager');

REVOKE ALL ON public.wms_v675_production_operational_approval_lines_read FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.wms_v675_production_operational_approval_lines_read TO authenticated;

REVOKE SELECT ON public.wms_production_operational_approval_lines FROM PUBLIC, anon, authenticated;

REVOKE SELECT ("master_hpp_snapshot", "master_hpp_history_snapshot", "vendor_unit_price_snapshot", "currency_snapshot") ON public.wms_production_operational_approval_lines FROM PUBLIC, anon, authenticated;

GRANT SELECT ("id", "approval_id", "source_review_line_id", "variant_id", "product_id", "vendor_id", "parameter_id", "quote_id", "moq_confirmation_id", "sku_snapshot", "product_code_snapshot", "product_name_snapshot", "color_snapshot", "proposed_qty", "master_hpp_history_at_snapshot", "quote_verified_at_snapshot", "lead_time_days_snapshot", "lifecycle_status_snapshot", "moq_type_snapshot", "moq_scope_key_snapshot", "moq_quantity_snapshot", "created_at") ON public.wms_production_operational_approval_lines TO authenticated;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_production_operational_approval_lines','master_hpp_snapshot','SELECT') OR has_column_privilege('anon','public.wms_production_operational_approval_lines','master_hpp_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_production_operational_approval_lines.master_hpp_snapshot'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_production_operational_approval_lines','master_hpp_history_snapshot','SELECT') OR has_column_privilege('anon','public.wms_production_operational_approval_lines','master_hpp_history_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_production_operational_approval_lines.master_hpp_history_snapshot'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_production_operational_approval_lines','vendor_unit_price_snapshot','SELECT') OR has_column_privilege('anon','public.wms_production_operational_approval_lines','vendor_unit_price_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_production_operational_approval_lines.vendor_unit_price_snapshot'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_production_operational_approval_lines','currency_snapshot','SELECT') OR has_column_privilege('anon','public.wms_production_operational_approval_lines','currency_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_production_operational_approval_lines.currency_snapshot'; END IF; END $g$;

CREATE VIEW public.wms_v675_production_po_conversion_lines_read WITH (security_barrier=true) AS SELECT t."id",
 t."conversion_id",
 t."conversion_order_id",
 t."source_review_line_id",
 t."po_line_id",
 t."quote_id",
 CASE WHEN public.wms_v675_financial_read() THEN t."master_hpp_snapshot" ELSE NULL END AS "master_hpp_snapshot",
 CASE WHEN public.wms_v675_financial_read() THEN t."vendor_unit_price_snapshot" ELSE NULL END AS "vendor_unit_price_snapshot",
 CASE WHEN public.wms_v675_financial_read() THEN t."currency_snapshot" ELSE NULL END AS "currency_snapshot",
 t."moq_type_snapshot",
 t."moq_scope_key_snapshot",
 t."moq_quantity_snapshot",
 t."moq_confirmation_id",
 t."ordered_qty_snapshot",
 t."created_at" FROM public.wms_production_po_conversion_lines t WHERE public.current_user_role()::text IN ('owner','admin','warehouse_manager','operational_manager');

REVOKE ALL ON public.wms_v675_production_po_conversion_lines_read FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.wms_v675_production_po_conversion_lines_read TO authenticated;

REVOKE SELECT ON public.wms_production_po_conversion_lines FROM PUBLIC, anon, authenticated;

REVOKE SELECT ("master_hpp_snapshot", "vendor_unit_price_snapshot", "currency_snapshot") ON public.wms_production_po_conversion_lines FROM PUBLIC, anon, authenticated;

GRANT SELECT ("id", "conversion_id", "conversion_order_id", "source_review_line_id", "po_line_id", "quote_id", "moq_type_snapshot", "moq_scope_key_snapshot", "moq_quantity_snapshot", "moq_confirmation_id", "ordered_qty_snapshot", "created_at") ON public.wms_production_po_conversion_lines TO authenticated;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_production_po_conversion_lines','master_hpp_snapshot','SELECT') OR has_column_privilege('anon','public.wms_production_po_conversion_lines','master_hpp_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_production_po_conversion_lines.master_hpp_snapshot'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_production_po_conversion_lines','vendor_unit_price_snapshot','SELECT') OR has_column_privilege('anon','public.wms_production_po_conversion_lines','vendor_unit_price_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_production_po_conversion_lines.vendor_unit_price_snapshot'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_production_po_conversion_lines','currency_snapshot','SELECT') OR has_column_privilege('anon','public.wms_production_po_conversion_lines','currency_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_production_po_conversion_lines.currency_snapshot'; END IF; END $g$;

CREATE VIEW public.wms_v675_production_vendor_selections_read WITH (security_barrier=true) AS SELECT t."line_id",
 t."batch_id",
 t."vendor_id",
 t."parameter_id",
 t."quote_id",
 t."moq_confirmation_id",
 t."selected_by",
 t."selected_at",
 CASE WHEN public.wms_v675_financial_read() THEN t."master_default_price" ELSE NULL END AS "master_default_price" FROM public.wms_production_vendor_selections t WHERE public.current_user_role()::text IN ('owner','admin','warehouse_manager','operational_manager');

REVOKE ALL ON public.wms_v675_production_vendor_selections_read FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.wms_v675_production_vendor_selections_read TO authenticated;

REVOKE SELECT ON public.wms_production_vendor_selections FROM PUBLIC, anon, authenticated;

REVOKE SELECT ("master_default_price") ON public.wms_production_vendor_selections FROM PUBLIC, anon, authenticated;

GRANT SELECT ("line_id", "batch_id", "vendor_id", "parameter_id", "quote_id", "moq_confirmation_id", "selected_by", "selected_at") ON public.wms_production_vendor_selections TO authenticated;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_production_vendor_selections','master_default_price','SELECT') OR has_column_privilege('anon','public.wms_production_vendor_selections','master_default_price','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_production_vendor_selections.master_default_price'; END IF; END $g$;

CREATE VIEW public.wms_v675_vendor_variant_quotes_read WITH (security_barrier=true) AS SELECT t."id",
 t."vendor_id",
 t."variant_id",
 CASE WHEN public.wms_v675_financial_read() THEN t."unit_price" ELSE NULL END AS "unit_price",
 CASE WHEN public.wms_v675_financial_read() THEN t."currency" ELSE NULL END AS "currency",
 t."source_type",
 t."evidence_ref",
 t."valid_from",
 t."valid_until",
 t."status",
 t."created_by",
 t."created_at",
 t."verified_by",
 t."verified_at",
 t."bulk_batch_id",
 t."scope_batch_id",
 t."change_reason",
 CASE WHEN public.wms_v675_financial_read() THEN t."previous_unit_price" ELSE NULL END AS "previous_unit_price" FROM public.wms_vendor_variant_quotes t WHERE public.current_user_role()::text IN ('owner','admin','warehouse_manager','operational_manager');

REVOKE ALL ON public.wms_v675_vendor_variant_quotes_read FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.wms_v675_vendor_variant_quotes_read TO authenticated;

REVOKE SELECT ON public.wms_vendor_variant_quotes FROM PUBLIC, anon, authenticated;

REVOKE SELECT ("unit_price", "previous_unit_price", "currency") ON public.wms_vendor_variant_quotes FROM PUBLIC, anon, authenticated;

GRANT SELECT ("id", "vendor_id", "variant_id", "source_type", "evidence_ref", "valid_from", "valid_until", "status", "created_by", "created_at", "verified_by", "verified_at", "bulk_batch_id", "scope_batch_id", "change_reason") ON public.wms_vendor_variant_quotes TO authenticated;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_vendor_variant_quotes','unit_price','SELECT') OR has_column_privilege('anon','public.wms_vendor_variant_quotes','unit_price','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_vendor_variant_quotes.unit_price'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_vendor_variant_quotes','previous_unit_price','SELECT') OR has_column_privilege('anon','public.wms_vendor_variant_quotes','previous_unit_price','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_vendor_variant_quotes.previous_unit_price'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_vendor_variant_quotes','currency','SELECT') OR has_column_privilege('anon','public.wms_vendor_variant_quotes','currency','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_vendor_variant_quotes.currency'; END IF; END $g$;

CREATE VIEW public.wms_v675_vendor_quote_bulk_batch_lines_read WITH (security_barrier=true) AS SELECT t."id",
 t."batch_id",
 t."variant_id",
 t."vendor_id",
 t."parameter_id",
 t."sku_snapshot",
 t."vendor_name_snapshot",
 CASE WHEN public.wms_v675_financial_read() THEN t."hpp_master_snapshot" ELSE NULL END AS "hpp_master_snapshot",
 CASE WHEN public.wms_v675_financial_read() THEN t."proposed_vendor_price" ELSE NULL END AS "proposed_vendor_price",
 t."readiness",
 t."outcome",
 t."reason",
 t."quote_id",
 t."created_at" FROM public.wms_vendor_quote_bulk_batch_lines t WHERE public.current_user_role()::text IN ('owner','admin');

REVOKE ALL ON public.wms_v675_vendor_quote_bulk_batch_lines_read FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.wms_v675_vendor_quote_bulk_batch_lines_read TO authenticated;

REVOKE SELECT ON public.wms_vendor_quote_bulk_batch_lines FROM PUBLIC, anon, authenticated;

REVOKE SELECT ("hpp_master_snapshot", "proposed_vendor_price") ON public.wms_vendor_quote_bulk_batch_lines FROM PUBLIC, anon, authenticated;

GRANT SELECT ("id", "batch_id", "variant_id", "vendor_id", "parameter_id", "sku_snapshot", "vendor_name_snapshot", "readiness", "outcome", "reason", "quote_id", "created_at") ON public.wms_vendor_quote_bulk_batch_lines TO authenticated;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_vendor_quote_bulk_batch_lines','hpp_master_snapshot','SELECT') OR has_column_privilege('anon','public.wms_vendor_quote_bulk_batch_lines','hpp_master_snapshot','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_vendor_quote_bulk_batch_lines.hpp_master_snapshot'; END IF; END $g$;

DO $g$ BEGIN IF has_column_privilege('authenticated','public.wms_vendor_quote_bulk_batch_lines','proposed_vendor_price','SELECT') OR has_column_privilege('anon','public.wms_vendor_quote_bulk_batch_lines','proposed_vendor_price','SELECT') THEN RAISE EXCEPTION 'C3 inherited privilege wms_vendor_quote_bulk_batch_lines.proposed_vendor_price'; END IF; END $g$;

CREATE OR REPLACE VIEW public.wms_po_line_overview WITH (security_invoker=false,security_barrier=true) AS SELECT l.id,
    l.po_id,
    o.po_number,
    o.order_date,
    o.status AS po_status,
    v.vendor_name,
    l.variant_id,
    l.source_sku,
    l.source_product_name,
    l.ordered_qty,
    l.cancelled_qty,
    CASE WHEN public.wms_v675_financial_read() THEN l.unit_hpp ELSE NULL END::numeric(14,2) AS unit_hpp,
    l.progress,
    l.eta_date,
    l.ready_date,
    l.shipped_date,
    l.seasonal_approved_at,
    COALESCE(r.received_qty, 0::bigint)::integer AS received_qty,
    GREATEST(0::bigint, l.ordered_qty - l.cancelled_qty - COALESCE(r.received_qty, 0::bigint))::integer AS remaining_qty,
        CASE
            WHEN o.status = 'FINAL'::text THEN GREATEST(0::bigint, l.ordered_qty - l.cancelled_qty - COALESCE(r.received_qty, 0::bigint))::integer
            ELSE 0
        END AS confirmed_incoming_qty,
        CASE
            WHEN l.variant_id IS NULL THEN 'SKU_BELUM_MAPPING'::text
            WHEN o.status = 'DRAFT'::text THEN 'DRAFT_BELUM_FINAL'::text
            WHEN o.status = 'FINAL'::text AND (l.ordered_qty - l.cancelled_qty - COALESCE(r.received_qty, 0::bigint)) = 0 THEN 'SUDAH_DITERIMA'::text
            WHEN o.status = 'FINAL'::text AND COALESCE(r.received_qty, 0::bigint) > 0 THEN 'PARTIAL_RECEIVED'::text
            WHEN o.status = 'FINAL'::text THEN l.progress
            ELSE o.status
        END AS tracking_status,
    ( SELECT
                CASE
                    WHEN count(*) = 1 THEN max(wp.lifecycle_status)
                    ELSE NULL::text
                END AS "case"
           FROM product_variants pv
             JOIN products prod ON prod.id = pv.product_id
             JOIN wms_vendor_product_parameters wp ON upper(btrim(wp.product_code)) = upper(btrim(prod.product_code))
          WHERE pv.id = l.variant_id AND wp.vendor_id = o.vendor_id AND upper(btrim(wp.review_status)) = 'VERIFIED'::text) AS verified_vendor_lifecycle
   FROM wms_po_lines l
     JOIN wms_po_orders o ON o.id = l.po_id
     JOIN wms_vendor_master v ON v.id = o.vendor_id
     LEFT JOIN ( SELECT wms_po_receipts.po_line_id,
            sum(wms_po_receipts.qty_received) AS received_qty
           FROM wms_po_receipts
          GROUP BY wms_po_receipts.po_line_id) r ON r.po_line_id = l.id WHERE public.current_user_role()::text IN ('owner','admin','warehouse_manager','operational_manager');

REVOKE SELECT ON public.wms_po_line_overview FROM PUBLIC, anon;

CREATE OR REPLACE FUNCTION public.wms_po_require_role(p_final boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS (
   SELECT 1 FROM public.profiles WHERE id=auth.uid() AND is_active
   AND (CASE WHEN p_final THEN role IN ('owner','admin')
             ELSE role IN ('owner','admin','warehouse_manager','operational_manager') END)
 ) THEN RAISE EXCEPTION 'Tidak berwenang mengelola PO Produksi.'; END IF;
END $function$
;

CREATE OR REPLACE FUNCTION public.wms_po_add_line(p_po_id uuid, p_variant_id uuid, p_qty integer, p_unit_hpp numeric DEFAULT NULL::numeric, p_eta_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_status text;v_sku text;v_product text;v_id uuid;
BEGIN
 PERFORM public.wms_po_require_role(false);
 IF public.current_user_role()::text='operational_manager' AND p_unit_hpp IS NOT NULL THEN RAISE EXCEPTION 'HPP PO override requires Owner/Admin' USING ERRCODE='42501'; END IF;
 SELECT status INTO v_status FROM public.wms_po_orders WHERE id=p_po_id FOR UPDATE;
 IF v_status IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'Hanya PO Draft dapat ditambah item.'; END IF;
 IF p_qty IS NULL OR p_qty<=0 THEN RAISE EXCEPTION 'Qty harus lebih dari nol.'; END IF;
 SELECT pv.sku,p.name INTO v_sku,v_product FROM public.product_variants pv
 JOIN public.products p ON p.id=pv.product_id WHERE pv.id=p_variant_id AND pv.is_active;
 IF v_sku IS NULL THEN RAISE EXCEPTION 'Master SKU tidak ditemukan/aktif.'; END IF;
 INSERT INTO public.wms_po_lines(po_id,variant_id,source_sku,source_product_name,ordered_qty,unit_hpp,eta_date)
 VALUES(p_po_id,p_variant_id,v_sku,v_product,p_qty,p_unit_hpp,p_eta_date) RETURNING id INTO v_id;
 RETURN v_id;
END $function$
;

CREATE OR REPLACE FUNCTION public.wms_v43c_guard_po_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_po_id uuid;
BEGIN
  IF TG_OP='UPDATE' AND NEW.po_id IS DISTINCT FROM OLD.po_id THEN
    IF EXISTS (
      SELECT 1 FROM public.wms_production_po_conversion_orders
      WHERE po_id IN (OLD.po_id,NEW.po_id)
    ) THEN
      RAISE EXCEPTION 'Generated PO lines cannot be moved between orders.';
    END IF;
    RETURN NEW;
  END IF;
  v_po_id:=CASE WHEN TG_OP='INSERT' THEN NEW.po_id ELSE OLD.po_id END;
  IF NOT EXISTS (
    SELECT 1 FROM public.wms_production_po_conversion_orders WHERE po_id=v_po_id
  ) THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='INSERT' OR TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Lines on generated PO cannot be inserted or deleted.';
  END IF;
  PERFORM public.wms_v43c_assert_role(ARRAY['owner','admin','warehouse_manager','operational_manager']);
  IF NEW.po_id IS DISTINCT FROM OLD.po_id
     OR (to_jsonb(NEW)-ARRAY[
          'cancelled_qty','progress','ready_date','shipped_date','eta_date','notes',
          'seasonal_approved_by','seasonal_approved_at'
        ])
        IS DISTINCT FROM
        (to_jsonb(OLD)-ARRAY[
          'cancelled_qty','progress','ready_date','shipped_date','eta_date','notes',
          'seasonal_approved_by','seasonal_approved_at'
        ]) THEN
    RAISE EXCEPTION 'Generated PO line quantities and financial snapshots are frozen.';
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.wms_po_import_bulk(p_groups jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_g jsonb;
  v_vendor_raw text;
  v_source_date date;
  v_vendor_id uuid;
  v_po_number text;
  v_key text;
  v_seen text[] := ARRAY[]::text[];
  v_total integer;
  v_pending integer;
  v_out jsonb;
  v_created integer := 0;
  v_lines integer := 0;
  v_unmapped integer := 0;
BEGIN
  PERFORM public.wms_po_require_role(false);
 IF public.current_user_role()::text='operational_manager' THEN RAISE EXCEPTION 'Historical PO import not permitted for new role' USING ERRCODE='42501'; END IF;
  IF p_groups IS NULL OR jsonb_typeof(p_groups) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Daftar grup harus berupa array.';
  END IF;
  IF jsonb_array_length(p_groups) NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'Pilih minimal 1 dan maksimal 30 grup.';
  END IF;

  FOR v_g IN SELECT value FROM jsonb_array_elements(p_groups) AS t(value)
  LOOP
    IF jsonb_typeof(v_g) IS DISTINCT FROM 'object'
       OR v_g->>'confirmed' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Setiap grup wajib dikonfirmasi sebagai tepat satu PO historis.';
    END IF;

    v_vendor_raw := NULLIF(btrim(v_g->>'vendor_raw'), '');
    v_po_number := NULLIF(btrim(v_g->>'po_number'), '');
    IF v_vendor_raw IS NULL OR v_po_number IS NULL
       OR length(v_po_number) NOT BETWEEN 3 AND 80 THEN
      RAISE EXCEPTION 'Vendor sumber atau nomor PO historis tidak valid.';
    END IF;
    IF COALESCE(v_g->>'source_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      RAISE EXCEPTION 'Tanggal sumber grup tidak valid.';
    END IF;
    v_source_date := (v_g->>'source_date')::date;
    v_vendor_id := NULLIF(v_g->>'vendor_id','')::uuid;
    IF v_vendor_id IS NULL THEN
      RAISE EXCEPTION 'Vendor terverifikasi wajib dipilih untuk %.', v_vendor_raw;
    END IF;

    v_key := v_vendor_raw || '|' || to_char(v_source_date, 'YYYY-MM-DD');
    IF v_key = ANY(v_seen) THEN
      RAISE EXCEPTION 'Grup ganda: %.', v_key;
    END IF;
    v_seen := array_append(v_seen, v_key);

    -- Prevent splitting a partly imported group into a second unintended PO.
    SELECT COUNT(*), COUNT(*) FILTER (WHERE imported_po_id IS NULL)
      INTO v_total,v_pending
    FROM public.wms_po_excel_initial
    WHERE source_key='HIPRIMA-PO-20261030'
      AND vendor_raw=v_vendor_raw AND source_date=v_source_date;
    IF v_total=0 OR v_pending<>v_total THEN
      RAISE EXCEPTION 'Grup % sudah pernah dipindahkan/sebagian dipindahkan atau tidak ditemukan.', v_key;
    END IF;

    v_out := public.wms_po_import_group(
      v_vendor_raw,v_source_date,v_vendor_id,v_po_number
    );
    v_created := v_created + 1;
    v_lines := v_lines + (v_out->>'lines')::integer;
    v_unmapped := v_unmapped + (v_out->>'unmapped')::integer;
  END LOOP;

  RETURN jsonb_build_object('created_po',v_created,
    'created_lines',v_lines,'unmapped_lines',v_unmapped,
    'status','DRAFT_ONLY');
END $function$
;

CREATE OR REPLACE FUNCTION public.wms_po_import_group(p_vendor_raw text, p_source_date date, p_vendor_id uuid, p_po_number text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_po uuid;v_count integer;v_unmapped integer;
BEGIN
 PERFORM public.wms_po_require_role(false);
 IF public.current_user_role()::text='operational_manager' THEN RAISE EXCEPTION 'Historical PO import not permitted for new role' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.wms_po_excel_initial e
  WHERE e.source_key='HIPRIMA-PO-20261030' AND e.vendor_raw=p_vendor_raw
    AND e.source_date=p_source_date AND e.imported_po_id IS NULL)
  THEN RAISE EXCEPTION 'Tidak ada data Draft yang belum dipindahkan.'; END IF;
 -- group vendor must match a manually reviewed mapping, not an automatic guess
 IF NOT EXISTS(SELECT 1 FROM public.wms_vendor_master WHERE id=p_vendor_id AND is_active)
  THEN RAISE EXCEPTION 'Vendor tidak ditemukan.'; END IF;
 v_po:=public.wms_po_create(p_po_number,p_vendor_id,p_source_date,NULL,'DRAFT IMPORT Excel; nomor PO dan vendor wajib diverifikasi sebelum final.');
 WITH moved AS (
  INSERT INTO public.wms_po_lines(po_id,variant_id,source_sku,source_product_name,
    ordered_qty,unit_hpp,progress,notes,source_import_key)
  SELECT v_po,
   (SELECT CASE WHEN count(*)=1 THEN (array_agg(pv.id))[1] ELSE NULL END
    FROM public.product_variants pv WHERE upper(btrim(pv.sku))=upper(btrim(e.sku_raw)) AND pv.is_active),
   e.sku_raw,e.product_name,e.ordered_qty,e.unit_hpp,e.progress,e.source_note,
   e.source_key||'/'||e.source_row::text
  FROM public.wms_po_excel_initial e
  WHERE e.source_key='HIPRIMA-PO-20261030' AND e.vendor_raw=p_vendor_raw
    AND e.source_date=p_source_date AND e.imported_po_id IS NULL
  RETURNING variant_id
 ) SELECT count(*),count(*) FILTER (WHERE variant_id IS NULL) INTO v_count,v_unmapped FROM moved;
 UPDATE public.wms_po_excel_initial SET imported_po_id=v_po
 WHERE source_key='HIPRIMA-PO-20261030' AND vendor_raw=p_vendor_raw
 AND source_date=p_source_date AND imported_po_id IS NULL;
 RETURN jsonb_build_object('po_id',v_po,'lines',v_count,'unmapped',v_unmapped);
END $function$
;

CREATE POLICY v675_c3_draft_insert ON public.wms_production_review_batches AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.current_user_role()::text IS NOT NULL AND public.current_user_role()::text<>'sales_coordinator');

CREATE POLICY v675_c3_draft_update ON public.wms_production_review_batches AS RESTRICTIVE FOR UPDATE TO authenticated USING (public.current_user_role()::text IS NOT NULL AND public.current_user_role()::text<>'sales_coordinator') WITH CHECK (public.current_user_role()::text IS NOT NULL AND public.current_user_role()::text<>'sales_coordinator');

CREATE POLICY v675_c3_draft_delete ON public.wms_production_review_batches AS RESTRICTIVE FOR DELETE TO authenticated USING (public.current_user_role()::text IS NOT NULL AND public.current_user_role()::text<>'sales_coordinator');

CREATE POLICY v675_c3_draft_insert ON public.wms_production_review_lines AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.current_user_role()::text IS NOT NULL AND public.current_user_role()::text<>'sales_coordinator');

CREATE POLICY v675_c3_draft_update ON public.wms_production_review_lines AS RESTRICTIVE FOR UPDATE TO authenticated USING (public.current_user_role()::text IS NOT NULL AND public.current_user_role()::text<>'sales_coordinator') WITH CHECK (public.current_user_role()::text IS NOT NULL AND public.current_user_role()::text<>'sales_coordinator');

CREATE POLICY v675_c3_draft_delete ON public.wms_production_review_lines AS RESTRICTIVE FOR DELETE TO authenticated USING (public.current_user_role()::text IS NOT NULL AND public.current_user_role()::text<>'sales_coordinator');

CREATE OR REPLACE FUNCTION public.wms_save_review_sku_v42f(p_batch_id uuid, p_variant_id uuid, p_decision text, p_qty integer, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_user uuid := auth.uid();
    v_line public.wms_production_review_lines%ROWTYPE;
BEGIN
    IF public.current_user_role()::text='sales_coordinator' THEN RAISE EXCEPTION 'Sales Coordinator read-only' USING ERRCODE='42501'; END IF;
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'Login WMS diperlukan';
    END IF;

    IF p_batch_id IS NULL OR p_variant_id IS NULL THEN
        RAISE EXCEPTION 'Draft dan SKU wajib dipilih';
    END IF;

    IF p_decision IS NULL
       OR p_decision NOT IN (
           'PROPOSE', 'HOLD', 'EXCLUDE'
       )
    THEN
        RAISE EXCEPTION 'Keputusan SKU tidak valid';
    END IF;

    IF p_qty IS NULL OR p_qty < 0 OR p_qty > 100000 THEN
        RAISE EXCEPTION 'Qty tidak valid';
    END IF;

    IF p_decision = 'PROPOSE' AND p_qty = 0 THEN
        RAISE EXCEPTION 'Qty produksi harus lebih dari nol';
    END IF;

    IF p_decision <> 'PROPOSE' AND p_qty <> 0 THEN
        RAISE EXCEPTION
        'Qty HOLD atau EXCLUDE harus nol';
    END IF;

    IF LENGTH(COALESCE(p_notes, '')) > 2000 THEN
        RAISE EXCEPTION 'Catatan maksimal 2000 karakter';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = v_user
          AND is_active IS TRUE
    ) THEN
        RAISE EXCEPTION 'Akun WMS tidak aktif';
    END IF;

    -- Kunci Draft terlebih dahulu.
    PERFORM 1
    FROM public.wms_production_review_batches
    WHERE id = p_batch_id
      AND created_by = v_user
      AND status = 'DRAFT'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
        'Draft tidak tersedia atau akses ditolak';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.wms_sim_approval_requests
        WHERE batch_id = p_batch_id
    ) THEN
        RAISE EXCEPTION
        'Draft sudah diajukan simulasi. Buat Draft baru.';
    END IF;

    -- Hanya SKU yang sudah berada di Draft.
    SELECT *
    INTO v_line
    FROM public.wms_production_review_lines
    WHERE batch_id = p_batch_id
      AND variant_id = p_variant_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
        'SKU belum tersimpan dalam Draft. Simpan Draft terlebih dahulu.';
    END IF;

    IF p_decision = 'PROPOSE'
       AND v_line.source_policy IS DISTINCT FROM
           'ACTIVE_SIMULATION_ONLY'
    THEN
        RAISE EXCEPTION
        'SKU tidak memenuhi kebijakan simulasi';
    END IF;

    UPDATE public.wms_production_review_lines
    SET decision = p_decision,
        proposed_qty = p_qty,
        review_notes = NULLIF(TRIM(p_notes), ''),
        review_flag = 'DRAFT_REQUIRES_REVALIDATION',
        updated_at = now()
    WHERE id = v_line.id;

    RETURN jsonb_build_object(
        'success', true,
        'mode', 'SIMULATION_ONLY',
        'batch_id', p_batch_id,
        'variant_id', p_variant_id,
        'decision', p_decision,
        'qty', p_qty,
        'po_created', false
    );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.wms_save_review_sku_v42f_v2(p_batch_id uuid, p_variant_id uuid, p_decision text, p_qty integer, p_notes text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_user uuid := auth.uid();
    v_batch_id uuid := p_batch_id;
    v_preview jsonb;
    v_line public.wms_production_review_lines%ROWTYPE;
    v_offset integer;
    v_type text;
    v_color text;
    v_group_key text;
    v_created boolean := false;
    v_new_line boolean := false;
BEGIN
    IF public.current_user_role()::text='sales_coordinator' THEN RAISE EXCEPTION 'Sales Coordinator read-only' USING ERRCODE='42501'; END IF;
    IF v_user IS NULL OR NOT EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = v_user
          AND p.is_active IS TRUE
    ) THEN
        RAISE EXCEPTION 'Akun WMS tidak aktif atau belum login';
    END IF;

    IF p_variant_id IS NULL
       OR p_decision IS NULL
       OR p_decision NOT IN ('PROPOSE','HOLD','EXCLUDE')
       OR p_qty IS NULL
       OR p_qty < 0
       OR p_qty > 100000
       OR (p_decision = 'PROPOSE' AND p_qty = 0)
       OR (p_decision <> 'PROPOSE' AND p_qty <> 0)
    THEN
        RAISE EXCEPTION 'Keputusan atau Qty tidak valid';
    END IF;

    IF length(coalesce(p_notes, '')) > 2000 THEN
        RAISE EXCEPTION 'Catatan maksimal 2000 karakter';
    END IF;

    -- FIX: Preview adalah SETOF jsonb.
    -- Ambil nilai JSON langsung, bukan kolom record.

    FOR v_offset IN 0..19 LOOP
        SELECT x.value
        INTO v_preview
        FROM public.get_fashion_production_preview_v4(
            30, 7, 100, v_offset * 100
        ) AS x(value)
        WHERE x.value->>'variant_id' = p_variant_id::text
        LIMIT 1;

        EXIT WHEN v_preview IS NOT NULL;
    END LOOP;

    IF v_preview IS NULL THEN
        RAISE EXCEPTION 'SKU tidak ditemukan dalam preview V4';
    END IF;

    IF v_preview->>'v4_status' IS DISTINCT FROM
       'SIMULATION_ONLY'
       OR v_preview->>'production_policy' IS DISTINCT FROM
       'ACTIVE_SIMULATION_ONLY'
    THEN
        RAISE EXCEPTION 'SKU tidak memenuhi kebijakan simulasi V4';
    END IF;

    IF NULLIF(v_preview->>'sku_master','') IS NULL
       OR NULLIF(v_preview->>'product_code','') IS NULL
    THEN
        RAISE EXCEPTION 'Identitas SKU tidak lengkap';
    END IF;

    -- Kunci Draft atau buat Draft simulasi baru.

    IF v_batch_id IS NULL THEN
        INSERT INTO public.wms_production_review_batches (
            created_by,
            status,
            source_version,
            lead_time_days,
            review_days,
            sales_snapshot_fresh
        )
        VALUES (
            v_user, 'DRAFT', 'V4.1', 30, 7, false
        )
        RETURNING id INTO v_batch_id;

        v_created := true;
    ELSE
        PERFORM 1
        FROM public.wms_production_review_batches b
        WHERE b.id = v_batch_id
          AND b.created_by = v_user
          AND b.status = 'DRAFT'
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Draft tidak ditemukan atau akses ditolak';
        END IF;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.wms_sim_approval_requests
        WHERE batch_id = v_batch_id
    ) THEN
        RAISE EXCEPTION
            'Draft sudah diajukan simulasi. Buat Draft baru.';
    END IF;

    SELECT *
    INTO v_line
    FROM public.wms_production_review_lines
    WHERE batch_id = v_batch_id
      AND variant_id = p_variant_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_line.sku_snapshot IS DISTINCT FROM
           v_preview->>'sku_master'
           OR v_line.product_code IS DISTINCT FROM
           v_preview->>'product_code'
        THEN
            RAISE EXCEPTION
                'Identitas SKU berubah. Perlu review ulang';
        END IF;

        UPDATE public.wms_production_review_lines
        SET decision = p_decision,
            proposed_qty = p_qty,
            review_notes = NULLIF(trim(p_notes), ''),
            review_flag = 'DRAFT_REQUIRES_REVALIDATION',
            updated_at = now()
        WHERE id = v_line.id;

    ELSE
        v_new_line := true;
        v_type := NULLIF(
            v_preview->>'vendor_moq_type', ''
        );

        v_color := CASE
            WHEN v_type = 'PER_COLOR'
            THEN upper(trim(coalesce(
                v_preview->>'color', ''
            )))
            ELSE 'SEMUA_WARNA'
        END;

        v_group_key := jsonb_build_array(
            v_preview->>'product_code',
            v_preview->>'vendor_name',
            coalesce(v_type, ''),
            v_color
        )::text;

        INSERT INTO public.wms_production_review_lines (
            batch_id,
            variant_id,
            sku_snapshot,
            product_code,
            color_snapshot,
            vendor_name_snapshot,
            moq_type,
            moq_group_key,
            moq_quantity,
            stock_normal_snapshot,
            incoming_final_snapshot,
            target_stock_snapshot,
            net_need_snapshot,
            proposed_qty,
            decision,
            source_policy,
            review_flag,
            review_notes
        )
        VALUES (
            v_batch_id,
            p_variant_id,
            v_preview->>'sku_master',
            v_preview->>'product_code',
            v_preview->>'color',
            v_preview->>'vendor_name',
            v_type,
            NULLIF(v_group_key, ''),
            (v_preview->>'vendor_moq_quantity')::numeric,
            (v_preview->>'v4_stock_normal_units')::numeric,
            (v_preview->>'v4_incoming_po_final_units')::numeric,
            (v_preview->>'target_stock_position_units')::numeric,
            (v_preview->>'v4_net_need_before_moq')::numeric,
            p_qty,
            p_decision,
            v_preview->>'production_policy',
            'DRAFT_REQUIRES_REVALIDATION',
            NULLIF(trim(p_notes), '')
        );
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'mode', 'SIMULATION_ONLY',
        'batch_id', v_batch_id,
        'variant_id', p_variant_id,
        'decision', p_decision,
        'qty', p_qty,
        'draft_created', v_created,
        'line_created', v_new_line,
        'po_created', false
    );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.wms_submit_sim_approval_v42d(p_batch_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_user uuid := auth.uid();
    v_request_id uuid;
    v_snapshot jsonb;
BEGIN
    IF public.current_user_role()::text='sales_coordinator' THEN RAISE EXCEPTION 'Sales Coordinator read-only' USING ERRCODE='42501'; END IF;
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'Login WMS diperlukan';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.wms_production_review_batches b
        JOIN public.profiles p ON p.id = v_user
        WHERE b.id = p_batch_id
          AND b.created_by = v_user
          AND b.status = 'DRAFT'
          AND p.is_active IS TRUE
    ) THEN
        RAISE EXCEPTION 'Draft simulasi tidak ditemukan atau akses ditolak';
    END IF;

    PERFORM 1
    FROM public.wms_production_review_batches
    WHERE id = p_batch_id
    FOR UPDATE;

    IF EXISTS (
        SELECT 1
        FROM public.wms_sim_approval_requests
        WHERE batch_id = p_batch_id
    ) THEN
        RAISE EXCEPTION 'Draft sudah pernah diajukan. Gunakan Draft baru untuk siklus simulasi berikutnya';
    END IF;

    SELECT jsonb_agg(
        jsonb_build_object(
            'variant_id', l.variant_id,
            'sku', l.sku_snapshot,
            'decision', l.decision,
            'qty', l.proposed_qty,
            'product_code', l.product_code,
            'vendor', l.vendor_name_snapshot,
            'moq_type', l.moq_type,
            'moq_quantity', l.moq_quantity
        )
        ORDER BY l.variant_id
    )
    INTO v_snapshot
    FROM public.wms_production_review_lines l
    WHERE l.batch_id = p_batch_id;

    IF v_snapshot IS NULL OR NOT EXISTS (
        SELECT 1
        FROM public.wms_production_review_lines l
        WHERE l.batch_id = p_batch_id
          AND l.decision = 'PROPOSE'
          AND l.proposed_qty > 0
          AND l.source_policy = 'ACTIVE_SIMULATION_ONLY'
    ) THEN
        RAISE EXCEPTION 'Belum ada usulan produksi simulasi yang valid';
    END IF;

    INSERT INTO public.wms_sim_approval_requests (
        batch_id, requested_by, lines_snapshot
    ) VALUES (
        p_batch_id, v_user, v_snapshot
    )
    RETURNING id INTO v_request_id;

    INSERT INTO public.wms_sim_approval_events (
        request_id, actor_id, action
    ) VALUES (
        v_request_id, v_user, 'SUBMITTED'
    );

    RETURN v_request_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.wms_v43c_preview_operational_batch(p_batch_id uuid)
 RETURNS TABLE(batch_id uuid, line_id uuid, variant_id uuid, sku text, product_code text, decision text, proposed_qty integer, hpp_master numeric, cost_price numeric, hpp_history numeric, hpp_history_at timestamp with time zone, vendor_id uuid, vendor_name text, parameter_id uuid, lead_time_days integer, lifecycle_status text, moq_type text, moq_quantity integer, review_status text, quote_id uuid, vendor_unit_price numeric, currency character, quote_valid_until timestamp with time zone, selected boolean, moq_confirmation_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
BEGIN
  PERFORM public.wms_v43c_assert_role(ARRAY['owner','admin','warehouse_manager','operational_manager']);
  RETURN QUERY
  SELECT l.batch_id,l.id,pv.id,pv.sku,prod.product_code,l.decision,l.proposed_qty,
    CASE WHEN public.wms_v675_financial_read() THEN pv.hpp ELSE NULL END,CASE WHEN public.wms_v675_financial_read() THEN pv.cost_price ELSE NULL END,CASE WHEN public.wms_v675_financial_read() THEN h.hpp ELSE NULL END,h.created_at,vm.id,vm.vendor_name,c.parameter_id,
    c.lead_time_days,c.lifecycle_status,c.moq_type,c.moq_quantity,c.review_status,
    q.quote_id,CASE WHEN public.wms_v675_financial_read() THEN q.unit_price ELSE NULL END,q.currency,q.valid_until,
    (s.line_id IS NOT NULL AND s.vendor_id=vm.id AND s.parameter_id=c.parameter_id
      AND q.unit_price IS NOT NULL AND s.quote_id IS NOT DISTINCT FROM q.quote_id
      AND (q.quote_id IS NOT NULL OR s.master_default_price IS NOT DISTINCT FROM q.unit_price)),
    s.moq_confirmation_id
  FROM public.wms_production_review_lines l
  JOIN public.product_variants pv ON pv.id=l.variant_id
  JOIN public.products prod ON prod.id=pv.product_id
  LEFT JOIN LATERAL (
    SELECT ph.hpp,ph.created_at FROM public.product_variant_price_history ph
    WHERE ph.variant_id=pv.id ORDER BY ph.created_at DESC LIMIT 1
  ) h ON true
  LEFT JOIN public.wms_vendor_product_candidates c
    ON c.candidate_master_id=prod.id::text
  LEFT JOIN public.wms_vendor_master vm
    ON upper(btrim(vm.vendor_name))=upper(btrim(c.vendor_name))
  LEFT JOIN LATERAL public.wms_v43d_effective_price(l.batch_id,pv.id,vm.id,c.parameter_id) q ON true
  LEFT JOIN public.wms_production_vendor_selections s ON s.line_id=l.id
  WHERE l.batch_id=p_batch_id
  ORDER BY l.id,c.parameter_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.wms_v43e_auto_select_vendors(p_batch_id uuid, p_apply boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_result jsonb; v_enabled boolean;
BEGIN
  PERFORM public.wms_v43c_assert_role(ARRAY['owner','admin','warehouse_manager']);
  IF p_apply IS TRUE THEN
    SELECT cfg.enabled INTO v_enabled FROM public.wms_v43c_operational_config cfg WHERE cfg.singleton FOR SHARE;
    IF v_enabled IS DISTINCT FROM true THEN RAISE EXCEPTION 'Operational workflow disabled.'; END IF;
    PERFORM 1 FROM public.wms_production_review_batches b WHERE b.id=p_batch_id AND b.status='DRAFT' FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.wms_production_review_batches b WHERE b.id=p_batch_id AND b.status='DRAFT';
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

COMMIT;
