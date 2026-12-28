-- Invoices of imported years that were already paid (docs/beslissingen-belgie.md BE62). They only stand in the lists of
-- sales and purchases: the entries of the import hold the bookkeeping, so these documents never have journal lines.
-- They can be added after the import too, from the file that was kept with it.
ALTER TABLE "purchase_documents" ADD COLUMN "import_treatment" text;
ALTER TABLE "purchase_documents" ADD CONSTRAINT "purchase_documents_treatment_check" CHECK (
	"import_treatment" IS NULL OR ("ledger_import_id" IS NOT NULL AND "import_treatment" IN ('reference', 'unsettled')));
--> statement-breakpoint
-- As in 0018_sales_invoice_imports.sql, where only an import of sales invoices had a treatment and credit notes.
ALTER TABLE "sales_invoices" DROP CONSTRAINT "sales_invoices_treatment_check";
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_treatment_check" CHECK (
	(("sales_import_id" IS NULL) = ("import_treatment" IS NULL) OR ("ledger_import_id" IS NOT NULL AND "import_treatment" = 'reference'))
	AND ("import_treatment" IS NULL OR "import_treatment" IN ('reference', 'open', 'booked'))
	AND ("source_document_id" IS NULL OR "sales_import_id" IS NOT NULL));
ALTER TABLE "sales_invoices" DROP CONSTRAINT "sales_invoices_imported_check";
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_imported_check" CHECK (
	("ledger_import_id" IS NULL OR "sales_import_id" IS NULL)
	AND "is_imported" = ("ledger_import_id" IS NOT NULL OR coalesce("import_treatment" IN ('reference', 'open'), false))
	AND (NOT "is_imported" OR "status" = 'final')
	AND ("ledger_import_id" IS NULL OR "kind" = 'invoice' OR coalesce("import_treatment" = 'reference', false)));
ALTER TABLE "sales_invoices" DROP CONSTRAINT "sales_invoices_credit_check";
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_credit_check" CHECK (
	CASE WHEN "kind" = 'credit_note' THEN "credited_invoice_id" IS NOT NULL OR "sales_import_id" IS NOT NULL OR "ledger_import_id" IS NOT NULL ELSE "credited_invoice_id" IS NULL END);
--> statement-breakpoint

-- Whether this is the import from Expert/M of this administration; its paid documents may come later.
CREATE FUNCTION app.is_expertm_import(p_administration_id uuid, p_ledger_import_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM ledger_imports li WHERE li.administration_id = p_administration_id AND li.id = p_ledger_import_id AND li.format = 'expertm_1')
$$;
GRANT EXECUTE ON FUNCTION app.is_expertm_import(uuid, uuid) TO frugalbird_app;
--> statement-breakpoint
-- As in 0018_sales_invoice_imports.sql, with the paid invoices.
CREATE OR REPLACE FUNCTION app.check_imported_sales_invoice() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.sales_import_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM sales_invoice_imports i WHERE i.administration_id = NEW.administration_id AND i.id = NEW.sales_import_id
                      AND i.created_xact = (pg_current_xact_id()::text)::bigint) THEN
      RAISE EXCEPTION 'Imported documents are only created by their sales invoice import' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.is_imported AND NOT app.ledger_import_in_this_transaction(NEW.administration_id, NEW.ledger_import_id)
        AND NOT (NEW.import_treatment IS NOT NULL AND app.is_expertm_import(NEW.administration_id, NEW.ledger_import_id)) THEN
    RAISE EXCEPTION 'Imported documents are only created by their ledger import' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.check_imported_purchase_document() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.is_imported AND NOT app.ledger_import_in_this_transaction(NEW.administration_id, NEW.ledger_import_id)
     AND NOT (NEW.import_treatment IS NOT NULL AND app.is_expertm_import(NEW.administration_id, NEW.ledger_import_id)) THEN
    RAISE EXCEPTION 'Imported documents are only created by their ledger import' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER purchase_documents_imported ON purchase_documents;
CREATE TRIGGER purchase_documents_imported BEFORE INSERT ON purchase_documents FOR EACH ROW EXECUTE FUNCTION app.check_imported_purchase_document();
--> statement-breakpoint

-- As in 0007_ledger_import.sql of the main series: only a document without a treatment has to be open in the entries.
CREATE OR REPLACE FUNCTION app.check_ledger_import_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_entries int;
  v_opening int;
  v_bad int;
BEGIN
  SELECT count(*) FILTER (WHERE e.source_type = 'ledger_import'), count(*) FILTER (WHERE e.source_type = 'opening_balance')
    INTO v_entries, v_opening
    FROM journal_entries e WHERE e.administration_id = NEW.administration_id AND e.ledger_import_id = NEW.id;
  IF v_entries <> NEW.entry_count OR v_opening > 1 THEN
    RAISE EXCEPTION 'Ledger import % has % entries and % opening entries, expected % and at most 1', NEW.id, v_entries, v_opening, NEW.entry_count
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO v_bad FROM sales_invoices s
   WHERE s.administration_id = NEW.administration_id AND s.ledger_import_id = NEW.id AND s.import_treatment IS NULL
     AND coalesce((SELECT sum(l.amount_cents) FROM journal_lines l
                     JOIN journal_entries e ON e.administration_id = l.administration_id AND e.id = l.entry_id
                     JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
                    WHERE l.administration_id = s.administration_id AND l.sales_invoice_id = s.id
                      AND e.ledger_import_id = NEW.id AND a.system_role = 'debtors'), 0) = 0;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'An imported sales invoice of ledger import % is not open in its entries', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO v_bad FROM purchase_documents d
   WHERE d.administration_id = NEW.administration_id AND d.ledger_import_id = NEW.id AND d.import_treatment IS NULL
     AND coalesce((SELECT sum(l.amount_cents) FROM journal_lines l
                     JOIN journal_entries e ON e.administration_id = l.administration_id AND e.id = l.entry_id
                     JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
                    WHERE l.administration_id = d.administration_id AND l.purchase_document_id = d.id
                      AND e.ledger_import_id = NEW.id AND a.system_role = 'creditors'), 0) = 0;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'An imported purchase document of ledger import % is not open in its entries', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
