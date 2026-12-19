BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
DO $crm_access$
DECLARE 
 f regprocedure:='public.wms_store_crm_v1(jsonb)'::regprocedure;
 s text:=replace(pg_get_functiondef(f),chr(13),'');
 identity_check text:=$a$ IF uid IS NULL OR NOT EXISTS(SELECT FROM public.profiles r WHERE r.id=uid AND r.is_active AND r.role::text IN ('owner','admin')) THEN$a$;
 scope_check text:=$a$ IF public.wms_can_operate(wh) IS NOT TRUE OR public.wms_v675_financial_read() IS NOT TRUE OR$a$;
 phone_check text:=$a$'phone',c.phone,
    'birthday',c.birthday_mmdd,'registered',c.created_at,'whatsapp',c.whatsapp$a$;
BEGIN
 IF NOT (SELECT prosecdef FROM pg_proc WHERE oid=f)
 OR has_function_privilege('anon',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE')
 OR length(s)-length(replace(s,identity_check,''))<>length(identity_check)
 OR length(s)-length(replace(s,scope_check,''))<>length(scope_check)
 OR length(s)-length(replace(s,phone_check,''))<>length(phone_check)
 OR length(s)-length(replace(s,'birthday boolean; answer jsonb;',''))<>length('birthday boolean; answer jsonb;')
 THEN RAISE EXCEPTION 'Kontrak CRM berubah, review ulang'; END IF;
 s:=replace(s,'birthday boolean; answer jsonb;','birthday boolean; answer jsonb; delegated boolean;');
 s:=replace(s,identity_check,$a$
 delegated:=NOT EXISTS(SELECT FROM public.profiles r WHERE r.id=uid AND r.is_active AND r.role::text IN ('owner','admin'));
 IF uid IS NULL OR (delegated AND NOT EXISTS(SELECT FROM public.profiles r WHERE r.id=uid AND r.is_active AND r.role::text IN ('sales_coordinator','operational_manager'))) THEN$a$);
 s:=replace(s,scope_check,$a$
 IF (CASE WHEN delegated THEN NOT public.wms_store_access_allowed(wh,'crm_read')
      ELSE public.wms_can_operate(wh) IS NOT TRUE OR public.wms_v675_financial_read() IS NOT TRUE END) OR$a$);
 s:=replace(s,phone_check,$a$'phone',CASE WHEN delegated THEN '•••• '||right(c.phone,4) ELSE c.phone END,
    'birthday',CASE WHEN NOT delegated THEN c.birthday_mmdd END,'registered',c.created_at,'whatsapp',NOT delegated AND c.whatsapp$a$);
 EXECUTE s;
END
$crm_access$;
COMMIT;
