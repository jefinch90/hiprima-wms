-- V6.7.5 staged candidate: NOT APPROVED FOR LIVE APPLY.
BEGIN;
ALTER TYPE public.app_user_role ADD VALUE IF NOT EXISTS 'operational_manager';
ALTER TYPE public.app_user_role ADD VALUE IF NOT EXISTS 'sales_coordinator';
COMMIT;
