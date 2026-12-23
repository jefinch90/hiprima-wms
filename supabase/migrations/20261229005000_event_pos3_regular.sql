BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='90s';
-- Keep original exclusive gate/control unchanged. POS 3 receives an actor-specific
-- projection of the saved REGULER flags, never writes or enables global sales.
CREATE TABLE public.ce_pos3_v1(event uuid PRIMARY KEY REFERENCES public.pos_event_p0(id),
 cashier uuid NOT NULL REFERENCES public.profiles(id),changed_by uuid NOT NULL REFERENCES public.profiles(id),changed_at timestamptz NOT NULL DEFAULT clock_timestamp());
ALTER TABLE public.ce_pos3_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ce_pos3_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ce_pos3_eligible_v1(a uuid,w uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT FROM public.profiles p JOIN public.wms_store_account_access x ON x.profile_id=p.id
 WHERE p.id=a AND p.is_active AND p.role::text='sales_coordinator' AND x.assigned_role='sales_coordinator'
 AND x.warehouse_id=w AND x.pos_view AND x.pos_checkout AND x.stock_post)
$$;
CREATE FUNCTION public.ce_pos3_prior_v1(w uuid, a uuid, review boolean DEFAULT false) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce((SELECT m.prior FROM public.ce_pos3_v1 s JOIN public.ce_r3_mode m ON m.event=s.event
 JOIN public.ce_gate g ON g.event=m.event AND g.enabled JOIN public.pos_event_p0 e ON e.id=m.event
 WHERE e.wh=w AND m.phase IN ('active','closing')
 AND ((a=s.cashier AND NOT a=ANY(m.cashiers) AND public.ce_pos3_eligible_v1(a,w))
 OR (review AND EXISTS(SELECT FROM public.profiles p WHERE p.id=a AND p.is_active AND p.role::text IN ('owner','admin','operational_manager'))))), '{}')
$$;
CREATE FUNCTION public.ce_pos3_guard_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE w uuid; c uuid;
BEGIN
 IF NEW.phase='active' AND OLD.phase IS DISTINCT FROM NEW.phase THEN
  SELECT e.wh,s.cashier INTO w,c FROM public.ce_pos3_v1 s JOIN public.pos_event_p0 e ON e.id=s.event WHERE s.event=NEW.event;
  IF c IS NOT NULL AND (c=ANY(NEW.cashiers) OR NOT public.ce_pos3_eligible_v1(c,w)) THEN RAISE EXCEPTION 'Akun POS 3 tidak lagi memenuhi syarat. Periksa pembagian kasir.'; END IF;
 END IF;
 IF NEW.phase='closed' AND OLD.phase IS DISTINCT FROM NEW.phase THEN
  SELECT e.wh,s.cashier INTO w,c FROM public.ce_pos3_v1 s JOIN public.pos_event_p0 e ON e.id=s.event WHERE s.event=NEW.event;
  IF c IS NOT NULL AND (EXISTS(SELECT FROM public.pos_payment_attempts_v1 WHERE warehouse_id=w AND cashier_id=c AND state IN ('prepared','paid_pending'))
   OR EXISTS(SELECT FROM public.pos_checkout_cancel_requests WHERE warehouse_id=w AND cashier_id=c AND state='pending')
   OR EXISTS(SELECT FROM public.pos_till_cases t JOIN public.pos_store_sales v ON v.request_id=t.sale_id WHERE v.warehouse_id=w AND t.requester=c AND t.status IN ('Menunggu','Disetujui'))) THEN
   RAISE EXCEPTION 'Selesaikan pembayaran dan koreksi POS 3 sebelum menutup Event';
  END IF;
 END IF;
 IF EXISTS(SELECT FROM public.ce_pos3_v1 x WHERE x.event=NEW.event AND x.cashier=ANY(NEW.cashiers)) THEN RAISE EXCEPTION 'Akun POS 3 tidak boleh menjadi kasir Event';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ce_pos3_mode_guard BEFORE UPDATE OF phase,cashiers ON public.ce_r3_mode FOR EACH ROW EXECUTE FUNCTION public.ce_pos3_guard_v1();
CREATE FUNCTION public.wms_clearance_pos3_v1(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); w uuid; eid uuid:=(p->>'id')::uuid; target uuid; old_id uuid; m public.ce_r3_mode; e public.pos_event_p0;
BEGIN
 PERFORM public.wms_require_live();
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c JOIN public.warehouses x ON x.id=c.warehouse_id WHERE c.warehouse_key='STORE' AND x.is_active;
 IF a IS NULL OR NOT EXISTS(SELECT FROM public.profiles x WHERE x.id=a AND x.is_active AND x.role::text IN ('owner','admin'))
 OR public.wms_can_operate(w) IS NOT TRUE OR (p->>'store')::uuid IS DISTINCT FROM w
 OR op IS NULL OR op NOT IN ('get','set') OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Owner/Admin STORE saja'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ce-r3-mode:'||w,0));
 SELECT * INTO STRICT e FROM public.pos_event_p0 WHERE id=eid AND wh=w;
 SELECT * INTO STRICT m FROM public.ce_r3_mode WHERE event=eid FOR SHARE;
 SELECT cashier INTO old_id FROM public.ce_pos3_v1 WHERE event=eid;
 IF op='set' THEN
  IF p-ARRAY['id','store','cashier']<>'{}' OR NOT p?'cashier' OR m.phase NOT IN ('prepared','active') OR e.state<>'approved' THEN RAISE EXCEPTION 'Pengaturan POS 3 hanya saat persiapan atau Event aktif';END IF;
  target:=(p->>'cashier')::uuid;
  PERFORM 1 FROM public.pos_store_control WHERE singleton FOR UPDATE;
  IF target IS NOT NULL AND (target=ANY(m.cashiers) OR NOT public.ce_pos3_eligible_v1(target,w)) THEN RAISE EXCEPTION 'Pilih Sales Coordinator dengan akses kasir, checkout dan posting stok yang aktif';END IF;
  IF target IS DISTINCT FROM old_id THEN
   IF m.phase='active' AND (EXISTS(SELECT FROM public.pos_till_shifts WHERE wh_id=w AND cashier IN (old_id,target) AND closed IS NULL)
    OR EXISTS(SELECT FROM public.pos_payment_attempts_v1 WHERE warehouse_id=w AND cashier_id IN (old_id,target) AND state IN ('prepared','paid_pending'))
    OR EXISTS(SELECT FROM public.pos_checkout_cancel_requests WHERE warehouse_id=w AND cashier_id IN(old_id,target) AND state='pending')
    OR EXISTS(SELECT FROM public.pos_till_cases c JOIN public.pos_store_sales s ON s.request_id=c.sale_id WHERE s.warehouse_id=w AND c.requester IN(old_id,target) AND c.status IN ('Menunggu','Disetujui')))
    THEN RAISE EXCEPTION 'Tuntaskan shift, pembayaran dan koreksi POS 3 sebelum mengganti akun'; END IF;
   IF target IS NULL THEN DELETE FROM public.ce_pos3_v1 WHERE event=eid;
   ELSE INSERT INTO public.ce_pos3_v1(event,cashier,changed_by) VALUES(eid,target,a)
    ON CONFLICT(event) DO UPDATE SET cashier=excluded.cashier,changed_by=excluded.changed_by,changed_at=clock_timestamp(); END IF;
   INSERT INTO public.ce_r3_audit(event,actor,action,detail) VALUES(eid,a,'pos3_assignment',jsonb_build_object('old',old_id,'new',target));
   old_id:=target;
  END IF;
 END IF;
 RETURN jsonb_build_object('cashier',old_id,'active',m.phase IN ('active','closing') AND old_id IS NOT NULL AND public.ce_pos3_eligible_v1(old_id,w),
 'eligible',coalesce(old_id IS NOT NULL AND public.ce_pos3_eligible_v1(old_id,w),false),
 'candidates',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.full_name) ORDER BY x.full_name),'[]') FROM public.profiles x
 WHERE public.ce_pos3_eligible_v1(x.id,w) AND NOT x.id=ANY(m.cashiers)));
END $$;
REVOKE ALL ON FUNCTION public.ce_pos3_eligible_v1(uuid,uuid),public.ce_pos3_prior_v1(uuid,uuid,boolean),public.ce_pos3_guard_v1(),public.wms_clearance_pos3_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_clearance_pos3_v1(text,jsonb) TO authenticated;
-- Scoped guarded source replacements preserve all current POS pricing/loyalty/receipt logic.
DO $patch$
DECLARE s text; n text; r record; f regprocedure;
BEGIN
 f:='public.wms_pos_store_v1(text,jsonb)'::regprocedure;s:=pg_get_functiondef(f);
 FOR r IN SELECT * FROM (VALUES
 ($a$ SELECT * INTO STRICT cfg FROM public.pos_store_control WHERE singleton FOR SHARE;$a$,$b$ SELECT * INTO STRICT cfg FROM public.pos_store_control WHERE singleton FOR SHARE;
 IF NOT cfg.sales THEN
  IF public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb THEN
   cfg.sales:=coalesce((public.ce_pos3_prior_v1(wh,actor_id,false)->>'sales')::boolean,false);
   cfg.promo_live:=coalesce((public.ce_pos3_prior_v1(wh,actor_id,false)->>'promo_live')::boolean,false);
   cfg.staff_payments:=coalesce((public.ce_pos3_prior_v1(wh,actor_id,false)->>'staff_payments')::boolean,false);
  ELSIF supervisor_ok AND op IN ('approve','decline') AND public.ce_pos3_prior_v1(wh,actor_id,true)<>'{}'::jsonb THEN
   cfg.sales:=coalesce((public.ce_pos3_prior_v1(wh,actor_id,true)->>'sales')::boolean,false);
  END IF;
 END IF;$b$),
 ($a$THEN RAISE EXCEPTION 'Operasi kasir tidak diizinkan'; END IF;$a$,$b$THEN
    IF NOT (public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb AND op IN ('request','execute','racks','queue')) THEN RAISE EXCEPTION 'Operasi kasir tidak diizinkan';END IF;
   END IF;$b$),
 ($a$IF op IN ('open','close','checkout','prepare_payment','find','create','join') THEN PERFORM public.wms_store_access_lock(wh,'pos_checkout'); END IF;$a$,$b$IF op IN ('open','close','checkout','prepare_payment','find','create','join') OR (op IN ('request','execute','racks','queue') AND public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb) THEN PERFORM public.wms_store_access_lock(wh,'pos_checkout'); END IF;$b$),
 ($a$SELECT * INTO STRICT moved FROM public.post_outbound_transaction(src.variant_id,src.location_id,units,'STORE-X-'||job.id::text,'sale','Offline Store',0,'Tukar POS');$a$,$b$IF who='sales_coordinator' AND public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb THEN
              SELECT * INTO STRICT moved FROM public.wms_sc_outbound_core(src.variant_id,src.location_id,units,'STORE-X-'||job.id::text,'sale','Offline Store',0,'Tukar POS');
             ELSE
              SELECT * INTO STRICT moved FROM public.post_outbound_transaction(src.variant_id,src.location_id,units,'STORE-X-'||job.id::text,'sale','Offline Store',0,'Tukar POS');
             END IF;$b$),
 ($a$WHERE a.warehouse_id=wh AND a.is_active AND l.is_active AND upper(a.area_type::text) IN ('NORMAL','DEFECT','REJECT')$a$,$b$WHERE a.warehouse_id=wh AND a.is_active AND l.is_active AND upper(a.area_type::text) IN ('NORMAL','DEFECT','REJECT')
 AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE l.id IN(cr.rack,cr.stage,cr.reserve))$b$),
 ($a$'sc_correction',sc_correction,$a$,$b$'sc_correction',sc_correction,'pos3',public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb,'pos3_review',supervisor_ok AND public.ce_pos3_prior_v1(wh,actor_id,true)<>'{}'::jsonb,$b$),
 ($a$'reversals',cfg.sales AND cfg.store_reversals$a$,$b$'reversals',(cfg.sales OR (supervisor_ok AND public.ce_pos3_prior_v1(wh,actor_id,true)<>'{}'::jsonb)) AND cfg.store_reversals$b$),
 ($a$AND NOT EXISTS (SELECT FROM public.ce_gate cg JOIN public.pos_event_p0 pe ON pe.id=cg.event WHERE pe.wh=a.warehouse_id AND cg.enabled AND pe.state='approved' AND clock_timestamp()>=pe.starts AND clock_timestamp()<pe.ends)$a$,$b$AND (public.ce_pos3_prior_v1(wh,actor_id,false)<>'{}'::jsonb OR NOT EXISTS (SELECT FROM public.ce_gate cg JOIN public.pos_event_p0 pe ON pe.id=cg.event WHERE pe.wh=a.warehouse_id AND cg.enabled AND pe.state='approved' AND clock_timestamp()>=pe.starts AND clock_timestamp()<pe.ends))$b$),
 ($a$WHERE i.variant_id=(line->>'variant')::uuid AND i.location_id=(line->>'location')::uuid$a$,$b$WHERE i.variant_id=(line->>'variant')::uuid AND i.location_id=(line->>'location')::uuid
   AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE i.location_id IN(cr.rack,cr.stage,cr.reserve))$b$),
 ($a$WHERE l.id=dest AND l.is_active AND a.is_active AND a.warehouse_id=wh AND upper(a.area_type::text)=quality$a$,$b$WHERE l.id=dest AND l.is_active AND a.is_active AND a.warehouse_id=wh AND upper(a.area_type::text)=quality
    AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE dest IN(cr.rack,cr.stage,cr.reserve))$b$),
 ($a$WHERE i.variant_id=(repl->>'variant')::uuid AND i.location_id=(repl->>'location')::uuid AND a.warehouse_id=wh$a$,$b$WHERE i.variant_id=(repl->>'variant')::uuid AND i.location_id=(repl->>'location')::uuid AND a.warehouse_id=wh
    AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE i.location_id IN(cr.rack,cr.stage,cr.reserve))$b$)
 ) AS x(old,new) LOOP
  IF (length(s)-length(replace(s,r.old,'')))<>length(r.old)*(CASE WHEN r.old LIKE '%Operasi kasir tidak diizinkan%' OR r.old LIKE 'IF op IN (''open'',''close'',''checkout'',''prepare_payment'',''find'',''create'',''join'')%' THEN 2 ELSE 1 END) THEN RAISE EXCEPTION 'Baseline POS3 STORE tidak cocok: %',left(r.old,75);END IF;
  s:=replace(s,r.old,r.new);
 END LOOP;
 EXECUTE s;
 -- Promo quote retains actual historical promotion rules. No global flags changed.
 f:='public.wms_pos_promo_pilot(text,jsonb)'::regprocedure;s:=pg_get_functiondef(f);
 n:=$a$ t:=clock_timestamp();$a$;
 IF (length(s)-length(replace(s,n,'')))<>length(n) THEN RAISE EXCEPTION 'Baseline promo clock'; END IF;
 s:=replace(s,n,$b$ IF op='quote' AND public.ce_pos3_prior_v1(whid,uid,false)<>'{}'::jsonb THEN
   live_mode:=coalesce((public.ce_pos3_prior_v1(whid,uid,false)->>'sales')::boolean,false);
   promos_mode:=coalesce((public.ce_pos3_prior_v1(whid,uid,false)->>'promo_live')::boolean,false);
   IF NOT live_mode OR NOT promos_mode THEN RAISE EXCEPTION 'Promo Reguler tidak aktif';END IF;
 END IF;
 t:=clock_timestamp();$b$);
 n:=$a$WHERE a.warehouse_id=whid AND upper(a.area_type::text)='NORMAL' AND upper(a.code)='NORMAL'$a$;
 IF (length(s)-length(replace(s,n,'')))<>length(n) THEN RAISE EXCEPTION 'Baseline promo cart';END IF;
 s:=replace(s,n,n||' AND NOT EXISTS(SELECT FROM public.ce_rack cr WHERE l.id IN(cr.rack,cr.stage,cr.reserve))');
 EXECUTE s;
 f:='public.wms_pos_focus_rows_v1(uuid,uuid)'::regprocedure;s:=pg_get_functiondef(f);
 n:=$a$AND NOT EXISTS (SELECT FROM public.ce_gate cg JOIN public.pos_event_p0 pe ON pe.id=cg.event WHERE pe.wh=a.warehouse_id AND cg.enabled AND pe.state='approved' AND clock_timestamp()>=pe.starts AND clock_timestamp()<pe.ends)$a$;
 IF (length(s)-length(replace(s,n,'')))<>length(n) THEN RAISE EXCEPTION 'Baseline Produk Fokus';END IF;
 s:=replace(s,n,'AND (public.ce_pos3_prior_v1(w,auth.uid(),false)<>''{}''::jsonb OR '||substring(n from 5)||')');EXECUTE s;
 f:='public.wms_pos_checkout_cancel_v1(text,jsonb)'::regprocedure;s:=pg_get_functiondef(f);
 n:=$a$OR cfg->'sales' IS DISTINCT FROM 'true'::jsonb$a$;
 IF (length(s)-length(replace(s,n,'')))<>length(n) THEN RAISE EXCEPTION 'Baseline pembatalan';END IF;
 EXECUTE replace(s,n,$b$OR (cfg->'sales' IS DISTINCT FROM 'true'::jsonb AND NOT (op IN ('queue','approve','decline') AND is_supervisor AND cfg->'pos3_review'='true'::jsonb))$b$);
END $patch$;
-- Payment submit must not create a paid journal across modes even on stale tabs.
-- Read-only recovery/history remain available for reconciliation outside event.
DO $guard$
DECLARE s text:=pg_get_functiondef('public.wms_pos_payment_attempt_v1(text,jsonb)'::regprocedure); n text:=' IF w IS NULL THEN RAISE EXCEPTION ''Gudang wajib''; END IF;';
BEGIN
 IF (length(s)-length(replace(s,n,'')))<>length(n) THEN RAISE EXCEPTION 'Baseline jurnal POS3';END IF;
 EXECUTE replace(s,n,n||$x$
 IF op IN ('prepare','submit') THEN
  PERFORM 1 FROM public.pos_store_control WHERE singleton FOR SHARE;
  IF EXISTS(SELECT FROM public.ce_gate WHERE enabled) AND public.ce_pos3_prior_v1(w,a,false)='{}'::jsonb
  THEN RAISE EXCEPTION 'Gunakan mode kasir yang sudah ditetapkan';END IF;
 END IF;$x$);
END $guard$;
-- Preserve all action-center sources and roles; route own POS3 correction to cashier lane.
DO $action$
DECLARE s text:=pg_get_functiondef('public.wms_action_center_v1()'::regprocedure); n text:=$a$CASE WHEN sc_ok THEN '/pos/?persetujuan=1' ELSE '/pos/?tindakan=koreksi' END$a$;
BEGIN
 IF (length(s)-length(replace(s,n,'')))<>length(n) THEN RAISE EXCEPTION 'Baseline Pusat Tindakan tidak cocok';END IF;
 EXECUTE replace(s,n,$b$CASE WHEN c.requester=a AND public.ce_pos3_prior_v1(store_id,a,false)<>'{}'::jsonb THEN '/pos/?tindakan=koreksi' WHEN sc_ok THEN '/pos/?persetujuan=1' ELSE '/pos/?tindakan=koreksi' END$b$);
END $action$;
COMMIT;
