BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- This audit is server-only, no browser grants.
CREATE TABLE IF NOT EXISTS public.wms_staff_provision_audit_v1 (
  user_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  assigned_role public.app_user_role NOT NULL,
  warehouse_ids uuid[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wms_staff_provision_audit_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_staff_provision_audit_v1 FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.wms_provision_staff_v1(
  p_actor uuid, p_user uuid, p_full_name text, p_role text,
  p_warehouses uuid[], p_nonce text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_role public.app_user_role;
BEGIN
  IF p_actor IS NULL OR p_user IS NULL OR p_actor=p_user OR p_role IS NULL
     OR p_role NOT IN ('warehouse_staff','warehouse_manager','viewer')
     OR length(trim(coalesce(p_full_name,''))) NOT BETWEEN 2 AND 100
     OR p_warehouses IS NULL OR p_nonce IS NULL OR length(p_nonce)<32 THEN
    RAISE EXCEPTION 'Invalid staff request' USING ERRCODE='22023';
  END IF;
  v_role := p_role::public.app_user_role;
  PERFORM 1 FROM public.profiles WHERE id=p_actor AND is_active
    AND role::text IN ('owner','admin') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Staff provisioning denied' USING ERRCODE='42501'; END IF;
  -- Only the fresh Auth user created by the trusted Edge Function can be provisioned.
  PERFORM 1 FROM auth.users WHERE id=p_user AND raw_app_meta_data->>'wms_provision_nonce'=p_nonce
    AND created_at >= now()-interval '15 minutes';
  IF NOT FOUND THEN RAISE EXCEPTION 'Fresh account marker missing' USING ERRCODE='42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.wms_staff_provision_audit_v1 WHERE user_id=p_user) THEN
    RAISE EXCEPTION 'Account already provisioned';
  END IF;
  IF p_role='viewer' THEN
    IF cardinality(p_warehouses)<>0 THEN RAISE EXCEPTION 'Viewer cannot have operational assignment'; END IF;
  ELSE
    IF cardinality(p_warehouses) NOT BETWEEN 1 AND 2 OR EXISTS (
      SELECT 1 FROM unnest(p_warehouses) AS q(id)
      WHERE q.id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.wms_warehouse_config c JOIN public.warehouses w ON w.id=c.warehouse_id
        WHERE c.warehouse_id=q.id AND c.warehouse_key IN ('UTAMA','STORE') AND w.is_active
      )
    ) OR (SELECT count(DISTINCT x) FROM unnest(p_warehouses) x)<>cardinality(p_warehouses) THEN
      RAISE EXCEPTION 'Invalid warehouse assignment';
    END IF;
  END IF;
  -- Lock both sides of the identity/profile relationship before changing the target.
  PERFORM 1 FROM auth.users WHERE id=p_user FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id=p_user) THEN
    PERFORM 1 FROM public.profiles WHERE id=p_user FOR UPDATE;
  END IF;
  -- Never repurpose an existing privileged profile. Auth trigger may already have created a basic profile.
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id=p_user AND role::text IN ('owner','admin')) THEN
    RAISE EXCEPTION 'Privileged profile protected' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.profiles(id,full_name,role,is_active)
  VALUES(p_user,trim(p_full_name),v_role,false)
  ON CONFLICT(id) DO UPDATE SET full_name=EXCLUDED.full_name,role=EXCLUDED.role,is_active=false
  WHERE public.profiles.role::text NOT IN ('owner','admin');
  IF NOT FOUND THEN RAISE EXCEPTION 'Privileged profile protected' USING ERRCODE='42501'; END IF;
  DELETE FROM public.wms_staff_warehouses WHERE profile_id=p_user;
  INSERT INTO public.wms_staff_warehouses(profile_id,warehouse_id,assigned_by)
  SELECT p_user,x,p_actor FROM unnest(p_warehouses) x;
  INSERT INTO public.wms_staff_provision_audit_v1(user_id,actor_id,assigned_role,warehouse_ids)
  VALUES(p_user,p_actor,v_role,p_warehouses);
  UPDATE public.profiles SET is_active=true WHERE id=p_user;
  RETURN jsonb_build_object('created',true,'user_id',p_user);
END;
$fn$;
REVOKE ALL ON FUNCTION public.wms_provision_staff_v1(uuid,uuid,text,text,uuid[],text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_provision_staff_v1(uuid,uuid,text,text,uuid[],text) TO service_role;
DO $verify$
BEGIN
  IF has_function_privilege('anon','public.wms_provision_staff_v1(uuid,uuid,text,text,uuid[],text)','EXECUTE')
     OR has_function_privilege('authenticated','public.wms_provision_staff_v1(uuid,uuid,text,text,uuid[],text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.wms_provision_staff_v1(uuid,uuid,text,text,uuid[],text)','EXECUTE') THEN
    RAISE EXCEPTION 'Provisioning privilege check failed';
  END IF;
END;
$verify$;
NOTIFY pgrst,'reload schema';
COMMIT;
SELECT 'PASS - STAFF PROVISIONING INSTALLED' AS result;
