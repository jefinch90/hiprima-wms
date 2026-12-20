BEGIN;
CREATE TABLE public.wms_return_out_daily_numbers (
  warehouse_code text NOT NULL,
  posting_day date NOT NULL,
  last_no bigint NOT NULL CHECK (last_no > 0),
  PRIMARY KEY (warehouse_code, posting_day)
);
CREATE TABLE public.wms_return_out_documents (
  request_id uuid PRIMARY KEY REFERENCES public.wms_return_batches_v65(request_id),
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
  actor uuid NOT NULL REFERENCES auth.users(id),
  wms_reference text NOT NULL UNIQUE,
  vendor_document text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wms_return_out_documents_vendor_idx
  ON public.wms_return_out_documents (warehouse_id, lower(vendor_document))
  WHERE vendor_document IS NOT NULL;
ALTER TABLE public.wms_return_out_daily_numbers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_return_out_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_return_out_daily_numbers,public.wms_return_out_documents FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_return_out_vendor_doc_check(p_warehouse_id uuid,p_vendor_doc text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $fn$
DECLARE doc text:=nullif(btrim(p_vendor_doc),'');
BEGIN
  IF NOT coalesce((public.wms_return_capability_v65(p_warehouse_id)->>'can_return')::boolean,false) THEN RAISE EXCEPTION 'Akses retur ditolak'; END IF;
  IF doc IS NULL THEN RETURN false; END IF;
  IF length(doc)>80 OR doc ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Nomor dokumen vendor tidak valid'; END IF;
  RETURN EXISTS (SELECT 1 FROM public.wms_return_out_documents d
    WHERE d.warehouse_id=p_warehouse_id AND lower(d.vendor_document)=lower(doc))
    OR EXISTS (SELECT 1 FROM public.wms_return_batches_v65 b WHERE b.warehouse_id=p_warehouse_id
       AND b.payload->>'direction'='OUT' AND lower(b.payload->>'reference')=lower(doc));
END;
$fn$;

CREATE FUNCTION public.wms_post_return_out_auto(p_request_id uuid,p_warehouse_id uuid,p_lines jsonb,
 p_reason text,p_notes text,p_vendor_doc text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $fn$
DECLARE doc text:=nullif(btrim(p_vendor_doc),''); note text:=nullif(btrim(p_notes),'');
 previous public.wms_return_out_documents%ROWTYPE; posted jsonb; ref text; wh text;
 day_wib date := timezone('Asia/Jakarta', statement_timestamp())::date;
 n bigint;
BEGIN
  IF NOT coalesce((public.wms_return_capability_v65(p_warehouse_id)->>'can_return')::boolean,false) THEN RAISE EXCEPTION 'Akses retur ditolak'; END IF;
  IF p_request_id IS NULL OR (doc IS NOT NULL AND (length(doc)>80 OR doc ~ '[[:cntrl:]]'))
     OR length(coalesce(note,''))>400 OR (p_reason='Lainnya' AND note IS NULL)
     THEN RAISE EXCEPTION 'Nomor dokumen vendor atau catatan tidak valid'; END IF;
  IF doc IS NOT NULL THEN note:=concat_ws(E'\n','Dokumen vendor: '||doc,note); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wms_return_auto:'||p_request_id::text,0));
  SELECT * INTO previous FROM public.wms_return_out_documents WHERE request_id=p_request_id;
  IF FOUND THEN
    IF previous.actor IS DISTINCT FROM auth.uid() OR previous.warehouse_id IS DISTINCT FROM p_warehouse_id
      OR previous.vendor_document IS DISTINCT FROM doc THEN RAISE EXCEPTION 'Request ID sudah dipakai dengan data berbeda'; END IF;
    RETURN public.wms_post_return_v65(p_request_id,p_warehouse_id,'OUT',p_lines,previous.wms_reference,p_reason,note);
  END IF;
  SELECT c.warehouse_key INTO wh FROM public.wms_warehouse_config c WHERE c.warehouse_id=p_warehouse_id;
  IF wh IS NULL OR wh !~ '^[A-Z0-9_-]{1,24}$' THEN RAISE EXCEPTION 'Kode gudang retur tidak tersedia'; END IF;
  LOOP
    INSERT INTO public.wms_return_out_daily_numbers(warehouse_code,posting_day,last_no) VALUES(wh,day_wib,1)
    ON CONFLICT (warehouse_code,posting_day) DO UPDATE SET last_no=public.wms_return_out_daily_numbers.last_no+1
    RETURNING last_no INTO n;
    ref:='RTV-'||wh||'-'||to_char(day_wib,'YYYYMMDD')||'-'||lpad(n::text,greatest(4,length(n::text)),'0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.wms_return_batches_v65 b WHERE b.payload->>'reference'=ref);
  END LOOP;
  posted:=public.wms_post_return_v65(p_request_id,p_warehouse_id,'OUT',p_lines,ref,p_reason,note);
  IF posted->>'request_id' IS DISTINCT FROM p_request_id::text OR posted->>'direction' IS DISTINCT FROM 'OUT'
     OR posted->>'reference' IS DISTINCT FROM ref THEN RAISE EXCEPTION 'Bukti retur tidak valid'; END IF;
  INSERT INTO public.wms_return_out_documents(request_id,warehouse_id,actor,wms_reference,vendor_document)
    VALUES(p_request_id,p_warehouse_id,auth.uid(),ref,doc);
  RETURN posted;
END;
$fn$;
REVOKE ALL ON FUNCTION public.wms_return_out_vendor_doc_check(uuid,text),public.wms_post_return_out_auto(uuid,uuid,jsonb,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_return_out_vendor_doc_check(uuid,text),public.wms_post_return_out_auto(uuid,uuid,jsonb,text,text,text) TO authenticated;
COMMIT;
