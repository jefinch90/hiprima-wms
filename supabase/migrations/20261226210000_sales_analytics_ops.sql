BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';

DO $g$
BEGIN
 IF (SELECT count(*) FROM pg_class c WHERE c.oid IN ('public.iseller_import_batches'::regclass,'public.iseller_sales_daily'::regclass,'public.iseller_sku_aliases'::regclass) AND c.relrowsecurity AND NOT c.relforcerowsecurity)<>3
 OR NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.iseller_import_batches'::regclass AND conname='hp_sales_no_overlap_v4' AND contype='x' AND convalidated)
 OR NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.iseller_sku_aliases'::regclass AND tgname='trg_iseller_sku_alias_update' AND tgenabled='O' AND tgfoid='public.handle_iseller_sku_alias_update()'::regprocedure)
 OR NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.iseller_sku_aliases'::regclass AND tgname='trg_iseller_sku_alias_history' AND tgenabled='O' AND tgfoid='public.log_iseller_sku_alias_change()'::regprocedure)
 OR encode(sha256(convert_to(replace(pg_get_functiondef('public.finalize_iseller_import(uuid)'::regprocedure),chr(13),''),'UTF8')),'hex') IS DISTINCT FROM '5d867b8ce249861d22d9ec7db6aa82a7eb38f8dd99c725a5b34dc244ef14d079'
 OR EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename IN ('iseller_import_batches','iseller_sales_daily','iseller_sku_aliases')
  AND cmd<>'SELECT' AND policyname NOT IN ('iseller_batches_owner_admin','iseller_sales_owner_admin','alias_admin_insert','alias_admin_update'))
 THEN RAISE EXCEPTION 'Kontrak data/RLS iSeller berubah'; END IF;
END
$g$;

CREATE FUNCTION public.wms_iseller_ops_role() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $scope$
 SELECT EXISTS(SELECT FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active AND p.role::text IN ('operational_manager','sales_coordinator'))
$scope$;
REVOKE ALL ON FUNCTION public.wms_iseller_ops_role() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wms_iseller_ops_role() TO authenticated;

CREATE POLICY wms_iseller_ops_batch_insert ON public.iseller_import_batches FOR INSERT TO authenticated
 WITH CHECK(public.wms_iseller_ops_role() AND created_by=auth.uid() AND status='uploading' AND completed_at IS NULL
  AND period_start<=period_end AND expected_rows>0 AND file_sha256 ~ '^[0-9a-f]{64}$');
CREATE POLICY wms_iseller_ops_batch_cleanup ON public.iseller_import_batches FOR DELETE TO authenticated
 USING(public.wms_iseller_ops_role() AND created_by=auth.uid() AND status='uploading' AND completed_at IS NULL);
CREATE POLICY wms_iseller_ops_rows_insert ON public.iseller_sales_daily FOR INSERT TO authenticated
 WITH CHECK(public.wms_iseller_ops_role() AND EXISTS(SELECT FROM public.iseller_import_batches b
 WHERE b.id=import_id AND b.created_by=auth.uid() AND b.status='uploading' AND sale_date BETWEEN b.period_start AND b.period_end
 AND source_row_no>0));
CREATE POLICY wms_iseller_ops_mapping_update ON public.iseller_sku_aliases FOR UPDATE TO authenticated
 USING(public.wms_iseller_ops_role()) WITH CHECK(public.wms_iseller_ops_role());
CREATE POLICY wms_iseller_ops_mapping_history ON public.iseller_sku_alias_history FOR SELECT TO authenticated
 USING(public.wms_iseller_ops_role());

CREATE FUNCTION public.wms_iseller_ops_guard_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $guard$
DECLARE b public.iseller_import_batches%ROWTYPE; actor_role text;
BEGIN
 SELECT p.role::text INTO actor_role FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active FOR SHARE;
 IF actor_role IS DISTINCT FROM 'operational_manager' AND actor_role IS DISTINCT FROM 'sales_coordinator' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='iseller_import_batches' THEN
   NEW.created_at:=clock_timestamp();
 ELSIF TG_TABLE_NAME='iseller_sales_daily' THEN
   -- Same parent row lock used by finalize: no late inserts into a committed batch.
   SELECT * INTO b FROM public.iseller_import_batches WHERE id=NEW.import_id FOR NO KEY UPDATE;
   IF NOT FOUND OR b.created_by IS DISTINCT FROM auth.uid() OR b.status IS DISTINCT FROM 'uploading'
     OR NEW.sale_date IS NULL OR NEW.sale_date NOT BETWEEN b.period_start AND b.period_end
     OR NEW.source_row_no IS NULL OR NEW.source_row_no<=0
   THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Baris hanya boleh masuk ke upload aktif milik sendiri'; END IF;
   NEW.created_at:=clock_timestamp();
 ELSIF TG_TABLE_NAME='iseller_sku_aliases' THEN
   IF to_jsonb(NEW)-ARRAY['category','variant_id','notes','review_status'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['category','variant_id','notes','review_status']
     THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Field audit dan identitas SKU tidak dapat diubah'; END IF;
   IF NEW.category IS DISTINCT FROM 'fashion' AND NEW.variant_id IS NOT NULL
     THEN RAISE EXCEPTION 'Varian hanya untuk kategori fashion'; END IF;
   IF NEW.category='fashion' AND NEW.variant_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.product_variants v
    JOIN public.products p ON p.id=v.product_id WHERE v.id=NEW.variant_id AND v.is_active AND p.is_active)
     THEN RAISE EXCEPTION 'Pilih varian aktif'; END IF;
 END IF;
 RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION public.wms_iseller_ops_guard_write() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER aaa_wms_iseller_ops_batch_created BEFORE INSERT ON public.iseller_import_batches FOR EACH ROW EXECUTE FUNCTION public.wms_iseller_ops_guard_write();
CREATE TRIGGER aaa_wms_iseller_ops_rows_guard BEFORE INSERT ON public.iseller_sales_daily FOR EACH ROW EXECUTE FUNCTION public.wms_iseller_ops_guard_write();
CREATE TRIGGER aaa_wms_iseller_ops_mapping_guard BEFORE UPDATE ON public.iseller_sku_aliases FOR EACH ROW EXECUTE FUNCTION public.wms_iseller_ops_guard_write();

-- Promote only this narrow receipt-finalization RPC. The callers' broad write policies remain untouched.
CREATE OR REPLACE FUNCTION public.finalize_iseller_import(p_import_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $finalize$
DECLARE a uuid:=auth.uid(); who text; expected integer; actual integer; own uuid; state text;
BEGIN
 SELECT p.role::text INTO who FROM public.profiles p WHERE p.id=a AND p.is_active FOR SHARE;
 IF who IS NULL OR who NOT IN ('owner','admin','operational_manager','sales_coordinator') THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses finalisasi impor ditolak'; END IF;
 SELECT b.expected_rows,b.created_by,b.status INTO expected,own,state
 FROM public.iseller_import_batches b WHERE b.id=p_import_id FOR UPDATE;
 IF NOT FOUND OR expected IS NULL OR (who NOT IN ('owner','admin') AND own IS DISTINCT FROM a) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Akses batch impor ditolak';
 END IF;
 IF state IS DISTINCT FROM 'uploading' THEN RAISE EXCEPTION 'Import tidak ditemukan atau status tidak valid'; END IF;
 SELECT count(*)::int INTO actual FROM public.iseller_sales_daily WHERE import_id=p_import_id;
 IF actual<>expected THEN RAISE EXCEPTION 'Jumlah baris tidak sesuai. Expected: %, Actual: %',expected,actual; END IF;
 UPDATE public.iseller_import_batches SET status='completed',completed_at=now() WHERE id=p_import_id;
 RETURN actual;
END
$finalize$;
REVOKE ALL ON FUNCTION public.finalize_iseller_import(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.finalize_iseller_import(uuid) TO authenticated;

DO $r$
DECLARE f regprocedure; src text; anchor text; dst text; pin text;
BEGIN
 FOR f,pin IN SELECT to_regprocedure(n),h FROM (VALUES
 ('public.get_iseller_sales_dashboard_v8(integer,integer,text,date,date)','932057008605f0b384468374e8b2a5a0b193e82bee3b5884d444137d08da1d82'),
 ('public.get_iseller_sales_segments_v514(date,date)','67599280100fab95200de9349a906b473c0aff9551efd2bbc8d379c16fb0ca37'),
 ('public.backfill_iseller_period_v4(text,text,jsonb)','9fc015010525c0aa7fdb4526bc6ad31651d0babf798743ed2c75930c9c79ecf3')
 ) x(n,h)
 LOOP
   src:=pg_get_functiondef(f);
   IF src IS NULL OR encode(sha256(convert_to(replace(src,chr(13),''),'UTF8')),'hex') IS DISTINCT FROM pin
    OR (SELECT prosecdef OR NOT has_function_privilege('authenticated',oid,'EXECUTE') OR has_function_privilege('anon',oid,'EXECUTE') FROM pg_proc WHERE oid=f)
   THEN RAISE EXCEPTION 'Kontrak RPC analitik berubah: %',f; END IF;
   anchor:='p.role::text IN (''owner'',''admin'')';
   dst:=replace(src,anchor,'p.role::text IN (''owner'',''admin'',''operational_manager'',''sales_coordinator'')');
   IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'Guard role analitik berubah: %',f; END IF;
   EXECUTE replace(dst,'Akses hanya untuk Owner/Admin aktif','Akses Analitik Penjualan ditolak');
 END LOOP;
END
$r$;
COMMIT;
