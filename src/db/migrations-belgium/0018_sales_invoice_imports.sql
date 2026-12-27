-- Sales invoices from an earlier program (docs/beslissingen-belgie.md BE55, BE56). An invoice comes in as
--   reference: the old books hold it and it is paid. No journal lines come with it.
--   open: the old books hold it and it is unpaid. A memoriaal moves its open amount to Debiteuren.
--   booked: no books hold it yet. It gets its own journal entry, like an invoice made here.
CREATE TABLE "sales_invoice_imports" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"invoice_count" integer NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_via" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_xact" bigint DEFAULT (pg_current_xact_id()::text)::bigint NOT NULL,
	CONSTRAINT "sales_invoice_imports_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "sales_invoice_imports_count_check" CHECK ("invoice_count" > 0),
	CONSTRAINT "sales_invoice_imports_created_via_check" CHECK ("created_via" IN ('ui', 'mcp', 'system')),
	CONSTRAINT "sales_invoice_imports_xact_check" CHECK ("created_xact" > 0)
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "sales_invoice_imports" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "sales_invoice_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sales_invoice_imports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sales_invoice_imports" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "sales_invoice_imports" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
--> statement-breakpoint

ALTER TABLE "sales_invoices" ADD COLUMN "sales_import_id" uuid;
ALTER TABLE "sales_invoices" ADD COLUMN "import_treatment" text;
-- The e-invoice or table the invoice was read from.
ALTER TABLE "sales_invoices" ADD COLUMN "source_document_id" uuid;
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_sales_import_fk" FOREIGN KEY ("administration_id", "sales_import_id") REFERENCES "sales_invoice_imports" ("administration_id", "id");
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_source_document_fk" FOREIGN KEY ("administration_id", "source_document_id") REFERENCES "documents" ("administration_id", "id");
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_treatment_check" CHECK (
	("sales_import_id" IS NULL) = ("import_treatment" IS NULL)
	AND ("import_treatment" IS NULL OR "import_treatment" IN ('reference', 'open', 'booked'))
	AND ("source_document_id" IS NULL OR "sales_import_id" IS NOT NULL));
CREATE INDEX "sales_invoices_sales_import_idx" ON "sales_invoices" ("administration_id", "sales_import_id") WHERE "sales_import_id" IS NOT NULL;
--> statement-breakpoint
-- As in 0007_ledger_import.sql of the main series, with a second kind of import. Only that second kind has credit notes.
ALTER TABLE "sales_invoices" DROP CONSTRAINT "sales_invoices_imported_check";
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_imported_check" CHECK (
	("ledger_import_id" IS NULL OR "sales_import_id" IS NULL)
	AND "is_imported" = ("ledger_import_id" IS NOT NULL OR coalesce("import_treatment" IN ('reference', 'open'), false))
	AND (NOT "is_imported" OR "status" = 'final')
	AND ("ledger_import_id" IS NULL OR "kind" = 'invoice'));
-- An old credit note does not always say which invoice it credits, and that invoice is not always there.
ALTER TABLE "sales_invoices" DROP CONSTRAINT "sales_invoices_credit_check";
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_credit_check" CHECK (
	CASE WHEN "kind" = 'credit_note' THEN "credited_invoice_id" IS NOT NULL OR "sales_import_id" IS NOT NULL ELSE "credited_invoice_id" IS NULL END);
--> statement-breakpoint

-- As in 0002_sales.sql of the main series. New: where an invoice came from is fixed, and an imported credit note can
-- be final without its invoice.
CREATE OR REPLACE FUNCTION app.check_sales_invoice_change() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_lines int;
  v_sum numeric;
  v_bad int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'final' THEN
      RAISE EXCEPTION 'Final sales invoice % cannot be deleted', OLD.number USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'final' AND NOT NEW.is_imported THEN
      RAISE EXCEPTION 'A sales invoice starts as draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'final' THEN
    RAISE EXCEPTION 'Final sales invoice % cannot be changed', OLD.number USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.administration_id IS DISTINCT FROM OLD.administration_id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.is_imported IS DISTINCT FROM OLD.is_imported
     OR NEW.sales_import_id IS DISTINCT FROM OLD.sales_import_id OR NEW.import_treatment IS DISTINCT FROM OLD.import_treatment THEN
    RAISE EXCEPTION 'Kind and identity of a sales invoice cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'final' THEN
    -- Finalizing: the stored totals match the lines and every line has the current rate of a sales code.
    SELECT count(*), coalesce(sum(l.line_total_cents), 0) INTO v_lines, v_sum
      FROM sales_invoice_lines l WHERE l.administration_id = NEW.administration_id AND l.invoice_id = NEW.id;
    IF v_lines = 0 THEN
      RAISE EXCEPTION 'Sales invoice without lines cannot be finalized' USING ERRCODE = 'check_violation';
    END IF;
    IF v_sum <> NEW.subtotal_cents THEN
      RAISE EXCEPTION 'Subtotal % of sales invoice does not match its lines (%)', NEW.subtotal_cents, v_sum USING ERRCODE = 'check_violation';
    END IF;
    SELECT count(*) INTO v_bad FROM sales_invoice_lines l
      JOIN vat_codes c ON c.administration_id = l.administration_id AND c.id = l.vat_code_id
     WHERE l.administration_id = NEW.administration_id AND l.invoice_id = NEW.id
       AND (c.direction <> 'sales' OR c.rate_bps <> l.vat_rate_bps);
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'Sales invoice lines need the current rate of a sales VAT code' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.kind = 'credit_note' AND NOT (NEW.credited_invoice_id IS NULL AND NEW.sales_import_id IS NOT NULL) AND NOT EXISTS (
         SELECT 1 FROM sales_invoices o WHERE o.administration_id = NEW.administration_id AND o.id = NEW.credited_invoice_id
            AND o.kind = 'invoice' AND o.status = 'final' AND o.contact_id = NEW.contact_id) THEN
      RAISE EXCEPTION 'A credit note credits a final invoice of the same contact' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint

-- Imported invoices only come together with their import, of either kind.
CREATE FUNCTION app.check_imported_sales_invoice() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.sales_import_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM sales_invoice_imports i WHERE i.administration_id = NEW.administration_id AND i.id = NEW.sales_import_id
                      AND i.created_xact = (pg_current_xact_id()::text)::bigint) THEN
      RAISE EXCEPTION 'Imported documents are only created by their sales invoice import' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.is_imported AND NOT app.ledger_import_in_this_transaction(NEW.administration_id, NEW.ledger_import_id) THEN
    RAISE EXCEPTION 'Imported documents are only created by their ledger import' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER sales_invoices_imported ON sales_invoices;
CREATE TRIGGER sales_invoices_imported BEFORE INSERT ON sales_invoices FOR EACH ROW EXECUTE FUNCTION app.check_imported_sales_invoice();
--> statement-breakpoint

CREATE FUNCTION app.check_sales_invoice_import() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  -- Without this a caller could name the transaction of a later import.
  IF NEW.created_xact <> (pg_current_xact_id()::text)::bigint THEN
    RAISE EXCEPTION 'created_xact of a sales invoice import is set by the database' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sales_invoice_imports_insert BEFORE INSERT ON sales_invoice_imports FOR EACH ROW EXECUTE FUNCTION app.check_sales_invoice_import();
--> statement-breakpoint

-- At commit: every invoice is there and final, an open one has an amount on Debiteuren and a paid one has no journal lines.
CREATE FUNCTION app.check_sales_invoice_import_complete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_count int;
  v_bad int;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE s.status <> 'final'
           OR (s.import_treatment = 'reference' AND EXISTS (SELECT 1 FROM journal_lines l WHERE l.administration_id = s.administration_id AND l.sales_invoice_id = s.id))
           OR (s.import_treatment = 'open' AND coalesce((SELECT sum(l.amount_cents) FROM journal_lines l
                 JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
                WHERE l.administration_id = s.administration_id AND l.sales_invoice_id = s.id AND a.system_role = 'debtors'), 0) = 0))
    INTO v_count, v_bad
    FROM sales_invoices s WHERE s.administration_id = NEW.administration_id AND s.sales_import_id = NEW.id;
  IF v_count <> NEW.invoice_count OR v_bad > 0 THEN
    RAISE EXCEPTION 'Sales invoice import % is incomplete: % of % invoices, % not as they should be', NEW.id, v_count, NEW.invoice_count, v_bad USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sales_invoice_imports_complete AFTER INSERT ON sales_invoice_imports
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_sales_invoice_import_complete();
