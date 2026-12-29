-- Short references issued only when a draft is reviewed; no stock mutation.
CREATE TABLE public.wms_adjustment_reference_v1 (
  request_id uuid PRIMARY KEY,
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
  actor uuid NOT NULL REFERENCES auth.users(id),
  warehouse_code text NOT NULL CHECK (warehouse_code IN ('WH01','STORE')),
  wib_day date NOT NULL,
  sequence_no integer NOT NULL CHECK (sequence_no BETWEEN 1 AND 999999999),
  reference text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (warehouse_code,wib_day,sequence_no)
);
ALTER TABLE public.wms_adjustment_reference_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.wms_adjustment_reference_v1 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_reserve_adjustment_ref_v1(p_request_id uuid,p_warehouse_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE a uuid:=auth.uid(); d date:=(now() AT TIME ZONE 'Asia/Jakarta')::date;
  wc text; prefix text; n integer; ref text; old public.wms_adjustment_reference_v1%ROWTYPE;
BEGIN
  IF a IS NULL OR p_request_id IS NULL THEN RAISE EXCEPTION 'Request tidak valid'; END IF;
  PERFORM public.assert_wms_role(ARRAY['owner','admin','warehouse_manager']::public.app_user_role[]);
  PERFORM public.wms_assert_warehouse_active(p_warehouse_id);
  SELECT CASE c.warehouse_key WHEN 'UTAMA' THEN 'WH01' WHEN 'STORE' THEN 'STORE' END INTO wc
  FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
  WHERE c.warehouse_id=p_warehouse_id AND w.is_active;
  IF wc IS NULL THEN RAISE EXCEPTION 'Kode gudang belum dikonfigurasi'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wms_adjustment_v64:'||p_request_id::text,0));
  SELECT * INTO old FROM public.wms_adjustment_reference_v1 WHERE request_id=p_request_id;
  IF FOUND THEN
    IF old.actor IS DISTINCT FROM a OR old.warehouse_id IS DISTINCT FROM p_warehouse_id THEN
      RAISE EXCEPTION 'Request ID sudah digunakan';
    END IF;
    RETURN jsonb_build_object('request_id',p_request_id,'reference',old.reference);
  END IF;
  IF EXISTS(SELECT 1 FROM public.wms_adjustment_batches_v64 b WHERE b.request_id=p_request_id) THEN
    RAISE EXCEPTION 'Request sudah terposting';
  END IF;
  prefix:='ADJ-'||wc||'-'||to_char(d,'YYMMDD')||'-';
  PERFORM pg_advisory_xact_lock(hashtextextended('wms_adjustment_reference_v1:'||prefix,0));
  -- Include any matching references already posted by legacy clients.
  SELECT coalesce(max(x),0)+1 INTO n FROM (
    SELECT sequence_no AS x FROM public.wms_adjustment_reference_v1 WHERE warehouse_code=wc AND wib_day=d
    UNION ALL
    SELECT substring(reference_no FROM length(prefix)+1)::integer FROM public.stock_movements
    WHERE reference_no LIKE prefix||'%' AND substring(reference_no FROM length(prefix)+1) ~ '^[0-9]{1,9}$'
    UNION ALL
    SELECT substring(b.result->>'reference' FROM length(prefix)+1)::integer FROM public.wms_adjustment_batches_v64 b
    WHERE b.result->>'reference' LIKE prefix||'%' AND substring(b.result->>'reference' FROM length(prefix)+1) ~ '^[0-9]{1,9}$'
  ) s;
  IF n>999999999 THEN RAISE EXCEPTION 'Nomor referensi penuh'; END IF;
  ref:=prefix||lpad(n::text,greatest(3,length(n::text)),'0');
  INSERT INTO public.wms_adjustment_reference_v1(request_id,warehouse_id,actor,warehouse_code,wib_day,sequence_no,reference)
  VALUES(p_request_id,p_warehouse_id,a,wc,d,n,ref);
  RETURN jsonb_build_object('request_id',p_request_id,'reference',ref);
END;$fn$;
REVOKE ALL ON FUNCTION public.wms_reserve_adjustment_ref_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_reserve_adjustment_ref_v1(uuid,uuid) TO authenticated;
