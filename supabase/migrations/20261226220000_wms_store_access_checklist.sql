BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';

CREATE SEQUENCE public.wms_store_access_revision AS integer;
REVOKE ALL ON SEQUENCE public.wms_store_access_revision FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE public.wms_store_account_access (
 profile_id uuid PRIMARY KEY REFERENCES public.profiles(id),
 warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
 assigned_role text NOT NULL CHECK (assigned_role IN ('operational_manager','sales_coordinator')),
 pos_view boolean NOT NULL DEFAULT false,
 pos_checkout boolean NOT NULL DEFAULT false,
 crm_read boolean NOT NULL DEFAULT false,
 stock_view boolean NOT NULL DEFAULT false,
 stock_post boolean NOT NULL DEFAULT false,
 revision integer NOT NULL CHECK(revision>0),
 changed_by uuid NOT NULL REFERENCES public.profiles(id),
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK (NOT pos_checkout OR pos_view),
 CHECK (NOT stock_post OR stock_view)
);
CREATE TABLE public.wms_store_account_access_log (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 profile_id uuid NOT NULL,
 warehouse_id uuid NOT NULL,
 actor uuid,
 action text NOT NULL CHECK(action IN ('save','invalidate')),
 old_flags jsonb,
 new_flags jsonb,
 at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX wms_store_account_access_log_recent ON public.wms_store_account_access_log(profile_id,at DESC);
ALTER TABLE public.wms_store_account_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_store_account_access_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_store_account_access,public.wms_store_account_access_log FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wms_store_access_wh() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $wh$
 SELECT (SELECT c.warehouse_id FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active
 WHERE c.warehouse_key='STORE')
$wh$;
CREATE FUNCTION public.wms_store_access_allowed(p_wh uuid,p_cap text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $cap$
 SELECT p_wh IS NOT NULL AND p_wh=public.wms_store_access_wh() AND EXISTS(
 SELECT FROM public.wms_store_account_access a JOIN public.profiles p ON p.id=a.profile_id AND p.is_active AND p.role::text=a.assigned_role
 WHERE a.profile_id=auth.uid() AND a.warehouse_id=p_wh AND CASE p_cap
 WHEN 'pos_view' THEN a.pos_view WHEN 'pos_checkout' THEN a.pos_checkout WHEN 'crm_read' THEN a.crm_read
 WHEN 'stock_view' THEN a.stock_view WHEN 'stock_post' THEN a.stock_post ELSE false END)
$cap$;

CREATE FUNCTION public.wms_store_access_lock(p_wh uuid,p_cap text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $locked$
BEGIN
 PERFORM 1 FROM public.profiles p JOIN public.wms_store_account_access a ON a.profile_id=p.id
 JOIN public.wms_warehouse_config c ON c.warehouse_id=a.warehouse_id AND c.warehouse_key='STORE'
 JOIN public.warehouses w ON w.id=c.warehouse_id AND w.is_active
 WHERE p.id=auth.uid() AND p.is_active AND p.role::text=a.assigned_role AND a.warehouse_id=p_wh
 AND CASE p_cap WHEN 'pos_view' THEN a.pos_view WHEN 'pos_checkout' THEN a.pos_checkout WHEN 'crm_read' THEN a.crm_read
 WHEN 'stock_view' THEN a.stock_view WHEN 'stock_post' THEN a.stock_post ELSE false END FOR SHARE OF p,a,c,w;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses fitur STORE tidak aktif'; END IF;
END
$locked$;

CREATE FUNCTION public.wms_store_access_self() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $self$
 SELECT coalesce((SELECT jsonb_build_object('pos_view',a.pos_view,'pos_checkout',a.pos_checkout,'crm_read',a.crm_read,
 'stock_view',a.stock_view,'stock_post',a.stock_post,'warehouse',a.warehouse_id)
 FROM public.wms_store_account_access a JOIN public.profiles p ON p.id=a.profile_id AND p.is_active AND p.role::text=a.assigned_role
 WHERE a.profile_id=auth.uid() AND a.warehouse_id=public.wms_store_access_wh()),'{}'::jsonb)
$self$;

CREATE FUNCTION public.wms_store_access_manage(p_target uuid,p_flags jsonb DEFAULT NULL,p_revision integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $manage$
DECLARE me uuid:=auth.uid(); w uuid; target text; enabled boolean;
 prev public.wms_store_account_access%ROWTYPE;
 next public.wms_store_account_access%ROWTYPE;
 cols text[]:=ARRAY['pos_view','pos_checkout','crm_read','stock_view','stock_post'];
BEGIN
 IF me IS NULL OR p_target IS NULL OR me=p_target THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses pengelola ditolak'; END IF;
 PERFORM 1 FROM public.profiles WHERE id=me AND is_active AND role::text IN ('owner','admin') FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hanya Owner/Admin aktif yang boleh mengatur akses'; END IF;
 SELECT role::text,is_active INTO STRICT target,enabled FROM public.profiles WHERE id=p_target FOR NO KEY UPDATE;
 IF target NOT IN ('operational_manager','sales_coordinator') OR enabled IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Checklist tambahan hanya untuk akun OM/SC aktif';
 END IF;
 SELECT c.warehouse_id INTO STRICT w FROM public.wms_warehouse_config c
 JOIN public.warehouses o ON o.id=c.warehouse_id AND o.is_active WHERE c.warehouse_key='STORE' FOR SHARE OF c,o;
 SELECT * INTO prev FROM public.wms_store_account_access WHERE profile_id=p_target FOR UPDATE;
 IF prev.profile_id IS NOT NULL AND (prev.warehouse_id IS DISTINCT FROM w OR prev.assigned_role IS DISTINCT FROM target) THEN RAISE EXCEPTION 'Cakupan akses berbeda'; END IF;
 IF p_flags IS NULL THEN RETURN CASE WHEN prev.profile_id IS NULL THEN
  jsonb_build_object('revision',0,'pos_view',false,'pos_checkout',false,'crm_read',false,'stock_view',false,'stock_post',false)
  ELSE to_jsonb(prev)-ARRAY['changed_by','profile_id','warehouse_id','assigned_role'] END; END IF;
 IF p_revision IS DISTINCT FROM coalesce(prev.revision,0) THEN RAISE EXCEPTION 'Checklist berubah. Muat ulang sebelum menyimpan'; END IF;
 IF jsonb_typeof(p_flags)<>'object' OR p_flags-cols<>'{}'::jsonb OR EXISTS(
    SELECT FROM unnest(cols) k WHERE jsonb_typeof(p_flags->k) IS DISTINCT FROM 'boolean') THEN RAISE EXCEPTION 'Checklist tidak lengkap'; END IF;
 IF (p_flags->>'pos_checkout')::boolean AND NOT (p_flags->>'pos_view')::boolean OR
    (p_flags->>'stock_post')::boolean AND NOT (p_flags->>'stock_view')::boolean THEN
   RAISE EXCEPTION 'Izin tindakan membutuhkan akses menu terkait';
 END IF;
 IF prev.profile_id IS NOT NULL AND (to_jsonb(prev)-ARRAY['revision','profile_id','warehouse_id','assigned_role','changed_by','changed_at'])=p_flags THEN
   RETURN to_jsonb(prev)-ARRAY['changed_by','profile_id','warehouse_id','assigned_role'];
 END IF;
 INSERT INTO public.wms_store_account_access(profile_id,warehouse_id,assigned_role,pos_view,pos_checkout,crm_read,stock_view,stock_post,revision,changed_by)
 VALUES(p_target,w,target,(p_flags->>'pos_view')::boolean,(p_flags->>'pos_checkout')::boolean,(p_flags->>'crm_read')::boolean,
 (p_flags->>'stock_view')::boolean,(p_flags->>'stock_post')::boolean,nextval('public.wms_store_access_revision')::integer,me)
 ON CONFLICT(profile_id) DO UPDATE SET pos_view=excluded.pos_view,pos_checkout=excluded.pos_checkout,crm_read=excluded.crm_read,
 stock_view=excluded.stock_view,stock_post=excluded.stock_post,revision=excluded.revision,changed_by=me,changed_at=clock_timestamp()
 RETURNING * INTO next;
 INSERT INTO public.wms_store_account_access_log(profile_id,warehouse_id,actor,action,old_flags,new_flags)
 VALUES(p_target,w,me,'save',CASE WHEN prev.profile_id IS NULL THEN NULL ELSE to_jsonb(prev) END,to_jsonb(next));
 RETURN to_jsonb(next)-ARRAY['changed_by','profile_id','warehouse_id','assigned_role'];
END
$manage$;

CREATE FUNCTION public.wms_store_access_invalidate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $invalid$
BEGIN
 IF NEW.role IS DISTINCT FROM OLD.role OR NEW.is_active IS DISTINCT FROM OLD.is_active THEN
  WITH removed AS (DELETE FROM public.wms_store_account_access WHERE profile_id=NEW.id RETURNING *)
  INSERT INTO public.wms_store_account_access_log(profile_id,warehouse_id,actor,action,old_flags)
  SELECT profile_id,warehouse_id,auth.uid(),'invalidate',to_jsonb(removed) FROM removed;
 END IF;
 RETURN NEW;
END
$invalid$;
CREATE TRIGGER wms_store_access_invalidate AFTER UPDATE OF role,is_active ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.wms_store_access_invalidate();
REVOKE ALL ON FUNCTION public.wms_store_access_wh(),public.wms_store_access_allowed(uuid,text),public.wms_store_access_lock(uuid,text),
 public.wms_store_access_self(),public.wms_store_access_manage(uuid,jsonb,integer),public.wms_store_access_invalidate()
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_store_access_self(),public.wms_store_access_manage(uuid,jsonb,integer) TO authenticated;
COMMIT;
