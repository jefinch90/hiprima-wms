-- V6.7.5 price proposals: no direct financial write for Warehouse Manager.
BEGIN;
CREATE TABLE public.wms_v675_price_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 variant_id uuid NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
 requested_by uuid NOT NULL,
 requested_at timestamptz NOT NULL DEFAULT now(),
 reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
 old_hpp numeric(14,2), old_cost numeric(14,2) NOT NULL, old_price numeric(14,2) NOT NULL,
 old_updated_at timestamptz NOT NULL,
 proposed_hpp numeric(14,2) CHECK (proposed_hpp>=0),
 proposed_price numeric(14,2) CHECK (proposed_price>=0),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED')),
 decided_by uuid, decided_at timestamptz, decision_note text,
 CHECK(proposed_hpp IS NOT NULL OR proposed_price IS NOT NULL),
 CHECK((status='PENDING' AND decided_by IS NULL AND decided_at IS NULL) OR (status<>'PENDING' AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND decided_by<>requested_by))
);
CREATE UNIQUE INDEX wms_v675_price_one_pending ON public.wms_v675_price_requests(variant_id) WHERE status='PENDING';
ALTER TABLE public.wms_v675_price_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_v675_price_requests FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.wms_v675_submit_prices(p_lines jsonb,p_reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE x jsonb; v public.product_variants%ROWTYPE; h numeric; pr numeric; n integer:=0;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['warehouse_manager']::public.app_user_role[]);
 IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 500 OR p_lines IS NULL OR jsonb_typeof(p_lines)<>'array' THEN RAISE EXCEPTION 'Pengajuan tidak valid'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Jumlah SKU harus 1–100'; END IF;
 FOR x IN SELECT value FROM jsonb_array_elements(p_lines) ORDER BY value->>'variant_id' LOOP
  h:=(x->>'hpp')::numeric; pr:=(x->>'price')::numeric;
  IF (h IS NULL AND pr IS NULL) OR (h IS NOT NULL AND (NOT (h BETWEEN 0 AND 999999999999.99) OR h<>round(h,2))) OR (pr IS NOT NULL AND (NOT (pr BETWEEN 0 AND 999999999999.99) OR pr<>round(pr,2))) THEN RAISE EXCEPTION 'HPP/harga tidak valid'; END IF;
  SELECT * INTO v FROM public.product_variants WHERE id=(x->>'variant_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SKU tidak ditemukan'; END IF;
  IF EXISTS(SELECT 1 FROM public.wms_v675_price_requests WHERE variant_id=v.id AND status='PENDING') THEN RAISE EXCEPTION 'SKU sudah memiliki pengajuan pending'; END IF;
  IF (h IS NULL OR h IS NOT DISTINCT FROM v.hpp) AND (pr IS NULL OR pr IS NOT DISTINCT FROM v.selling_price) THEN RAISE EXCEPTION 'Tidak ada perubahan nilai'; END IF;
  INSERT INTO public.wms_v675_price_requests(variant_id,requested_by,reason,old_hpp,old_cost,old_price,old_updated_at,proposed_hpp,proposed_price) VALUES(v.id,auth.uid(),btrim(p_reason),v.hpp,v.cost_price,v.selling_price,v.updated_at,h,pr);
  n:=n+1;
 END LOOP;
 RETURN n;
END $$;
CREATE FUNCTION public.wms_v675_create_variant_proposal(p_product_id uuid,p_sku text,p_color text,p_size text,p_lifecycle text,p_active boolean,p_hpp numeric,p_price numeric,p_reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v uuid;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['warehouse_manager']::public.app_user_role[]);
 v:=public.wms_mp674_save_variant(p_product_id,NULL,p_sku,p_color,p_size,0,0,p_lifecycle,p_active);
 PERFORM public.wms_v675_submit_prices(jsonb_build_array(jsonb_build_object('variant_id',v,'hpp',p_hpp,'price',p_price)),p_reason);
 RETURN v;
END $$;
CREATE FUNCTION public.wms_v675_list_price_requests() RETURNS TABLE(id uuid,variant_id uuid,sku text,requested_by uuid,requested_at timestamptz,reason text,old_hpp numeric,old_price numeric,proposed_hpp numeric,proposed_price numeric,status text,decided_by uuid,decided_at timestamptz,decision_note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE admin boolean;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
 admin:=public.current_user_role() IN ('owner','admin');
 RETURN QUERY SELECT r.id,r.variant_id,v.sku,r.requested_by,r.requested_at,r.reason,CASE WHEN admin THEN r.old_hpp ELSE NULL::numeric END,CASE WHEN admin THEN r.old_price ELSE NULL::numeric END,r.proposed_hpp,r.proposed_price,r.status,r.decided_by,r.decided_at,r.decision_note
 FROM public.wms_v675_price_requests r JOIN public.product_variants v ON v.id=r.variant_id
 WHERE admin OR r.requested_by=auth.uid() ORDER BY (r.status='PENDING') DESC,r.requested_at DESC LIMIT 300;
END $$;
CREATE FUNCTION public.wms_v675_decide_prices(p_ids uuid[],p_approve boolean,p_note text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE rid uuid; r public.wms_v675_price_requests%ROWTYPE; v public.product_variants%ROWTYPE; n integer:=0;
BEGIN
 PERFORM public.assert_wms_role(ARRAY['owner','admin']::public.app_user_role[]);
 IF p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 100 OR p_approve IS NULL OR length(coalesce(p_note,''))>500 OR (NOT p_approve AND length(btrim(coalesce(p_note,'')))<3) THEN RAISE EXCEPTION 'Keputusan tidak valid'; END IF;
 -- Lock variants first in deterministic order, same order as submission.
 FOR rid IN SELECT a.id FROM unnest(p_ids) a(id) LEFT JOIN public.wms_v675_price_requests q ON q.id=a.id ORDER BY q.variant_id,a.id LOOP
  SELECT * INTO r FROM public.wms_v675_price_requests WHERE id=rid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pengajuan tidak ditemukan'; END IF;
  SELECT * INTO v FROM public.product_variants WHERE id=r.variant_id FOR UPDATE;
  SELECT * INTO r FROM public.wms_v675_price_requests WHERE id=rid FOR UPDATE;
  IF r.status<>'PENDING' OR r.requested_by=auth.uid() THEN RAISE EXCEPTION 'Pengajuan sudah diproses atau self-approval dilarang'; END IF;
  IF p_approve THEN
   IF v.updated_at IS DISTINCT FROM r.old_updated_at OR v.hpp IS DISTINCT FROM r.old_hpp OR v.cost_price IS DISTINCT FROM r.old_cost OR v.selling_price IS DISTINCT FROM r.old_price THEN RAISE EXCEPTION 'Data SKU berubah setelah pengajuan. Reject dan ajukan ulang.'; END IF;
   -- Existing production history trigger records the official update once; request retains original reason/actors.
   PERFORM set_config('app.price_history_context','v675_approval',true);
   UPDATE public.product_variants SET hpp=coalesce(r.proposed_hpp,v.hpp),cost_price=coalesce(r.proposed_hpp,v.cost_price),selling_price=coalesce(r.proposed_price,v.selling_price) WHERE id=v.id;
  END IF;
  UPDATE public.wms_v675_price_requests SET status=CASE WHEN p_approve THEN 'APPROVED' ELSE 'REJECTED' END,decided_by=auth.uid(),decided_at=now(),decision_note=nullif(btrim(p_note),'') WHERE id=rid;
  n:=n+1;
 END LOOP;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.wms_v675_submit_prices(jsonb,text),public.wms_v675_create_variant_proposal(uuid,text,text,text,text,boolean,numeric,numeric,text),public.wms_v675_list_price_requests(),public.wms_v675_decide_prices(uuid[],boolean,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wms_v675_submit_prices(jsonb,text),public.wms_v675_create_variant_proposal(uuid,text,text,text,text,boolean,numeric,numeric,text),public.wms_v675_list_price_requests(),public.wms_v675_decide_prices(uuid[],boolean,text) TO authenticated;
COMMIT;
