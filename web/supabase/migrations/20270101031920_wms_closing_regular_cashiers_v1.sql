-- Restore existing Event cashiers' regular POS access only after closing and their Event obligations are resolved.
CREATE OR REPLACE FUNCTION public.ce_pos3_prior_v1(w uuid, a uuid, review boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 SELECT coalesce((SELECT m.prior ||
 CASE WHEN m.phase='closing' AND a=ANY(m.cashiers) AND public.ce_r3_cashier_eligible(a,w)
 THEN jsonb_build_object('closing_regular',true) ELSE '{}'::jsonb END
 FROM public.ce_r3_mode m
 JOIN public.ce_gate g ON g.event=m.event AND g.enabled
 JOIN public.pos_event_p0 e ON e.id=m.event
 LEFT JOIN public.ce_pos3_v1 s ON s.event=m.event
 WHERE e.wh=w AND m.phase IN ('active','closing')
 AND ((a=s.cashier AND NOT a=ANY(m.cashiers) AND public.ce_pos3_eligible_v1(a,w))
 OR (m.phase='closing' AND a=ANY(m.cashiers) AND public.ce_r3_cashier_eligible(a,w)
     AND NOT EXISTS(SELECT 1 FROM public.ce_shift x WHERE x.event=m.event AND x.actor=a AND x.closed IS NULL)
     AND NOT EXISTS(SELECT 1 FROM public.ce_r3_attempt x WHERE x.event=m.event AND x.actor=a AND x.state IN ('prepared','paid_pending')))
 OR (review AND (s.cashier IS NOT NULL OR m.phase='closing') AND EXISTS(SELECT FROM public.profiles p WHERE p.id=a AND p.is_active AND p.role::text IN ('owner','admin','operational_manager'))))), '{}')
$function$;

CREATE OR REPLACE FUNCTION public.ce_pos3_guard_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE w uuid; c uuid; regular_accounts uuid[];
BEGIN
 IF NEW.phase='active' AND OLD.phase IS DISTINCT FROM NEW.phase THEN
  SELECT e.wh,s.cashier INTO w,c FROM public.ce_pos3_v1 s JOIN public.pos_event_p0 e ON e.id=s.event WHERE s.event=NEW.event;
  IF c IS NOT NULL AND (c=ANY(NEW.cashiers) OR NOT public.ce_pos3_eligible_v1(c,w)) THEN RAISE EXCEPTION 'Akun POS 3 tidak lagi memenuhi syarat. Periksa pembagian kasir.'; END IF;
 END IF;
 IF NEW.phase='closed' AND OLD.phase IS DISTINCT FROM NEW.phase THEN
  SELECT e.wh,s.cashier INTO w,c FROM public.pos_event_p0 e LEFT JOIN public.ce_pos3_v1 s ON s.event=e.id WHERE e.id=NEW.event;
  SELECT array_agg(DISTINCT x) INTO regular_accounts FROM unnest(coalesce(OLD.cashiers,'{}'::uuid[])||array[c]) x WHERE x IS NOT NULL;
  IF coalesce(cardinality(regular_accounts),0)>0 AND (EXISTS(SELECT FROM public.pos_payment_attempts_v1 WHERE warehouse_id=w AND cashier_id=ANY(regular_accounts) AND state IN ('prepared','paid_pending'))
   OR EXISTS(SELECT FROM public.pos_checkout_cancel_requests WHERE warehouse_id=w AND cashier_id=ANY(regular_accounts) AND state='pending')
   OR EXISTS(SELECT FROM public.pos_till_cases t JOIN public.pos_store_sales v ON v.request_id=t.sale_id WHERE v.warehouse_id=w AND t.requester=ANY(regular_accounts) AND t.status IN ('Menunggu','Disetujui'))) THEN
   RAISE EXCEPTION 'Selesaikan pembayaran dan koreksi kasir Reguler sebelum menutup Event';
  END IF;
 END IF;
 IF EXISTS(SELECT FROM public.ce_pos3_v1 x WHERE x.event=NEW.event AND x.cashier=ANY(NEW.cashiers)) THEN RAISE EXCEPTION 'Akun POS 3 tidak boleh menjadi kasir Event';END IF;
 RETURN NEW;
END $function$
;

-- Existing POS logic and stock validation stay unchanged; adjust only the terminal-mode indicator.
DO $migration$
DECLARE f text; old_label text := $old$'pos3',public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb,'pos3_review'$old$; new_label text := $new$'pos3',public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb AND (public.ce_pos3_prior_v1(wh,actor_id,false)->>'closing_regular') IS DISTINCT FROM 'true','closing_regular',coalesce((public.ce_pos3_prior_v1(wh,actor_id,false)->>'closing_regular')::boolean,false),'pos3_review'$new$;
BEGIN
 SELECT pg_get_functiondef('public.wms_pos_store_v1(text,jsonb)'::regprocedure) INTO f;
 IF (length(f)-length(replace(f,old_label,'')))/length(old_label)<>1 THEN RAISE EXCEPTION 'POS access signature changed; migrate only after review'; END IF;
 EXECUTE replace(f,old_label,new_label);
END $migration$;