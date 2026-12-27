-- Daelder's own 0023 puts the read-only trigger on every table that exists at that moment. In a new database that is
-- before the Belgian tables are made, in an existing one after it. This gives it to every Belgian table that has none
-- (docs/beslissingen-belgie.md BE50). A later Belgian table gets this trigger in its own migration.
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND c.relname NOT IN ('read_only_administrations', 'deleted_administrations', 'audit_log', 'idempotency_keys')
       AND NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = c.oid AND g.tgname = 'a_read_only')
  LOOP
    EXECUTE format('CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only()', t);
  END LOOP;
END $$;
--> statement-breakpoint
-- The management link (0025) makes and deletes administrations with a search_path without public, and there these
-- triggers did not find their tables.
ALTER FUNCTION app.check_vat_code_country() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION app.replace_standard_chart() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION app.check_vat_return_overlap() SET search_path = pg_catalog, public, pg_temp;
