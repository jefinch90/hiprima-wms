-- Add image overrides by product and normalized color. Existing covers and variants are unchanged.
BEGIN;
SET LOCAL lock_timeout='1200ms';
SET LOCAL statement_timeout='20s';
ALTER TABLE public.products ADD COLUMN color_image_paths jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.products ADD CONSTRAINT products_color_image_paths_shape
 CHECK (jsonb_typeof(color_image_paths)='object' AND octet_length(color_image_paths::text)<=32768);
COMMIT;
