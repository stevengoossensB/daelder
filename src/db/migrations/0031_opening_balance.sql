-- Start with a typed opening balance and open invoices (issue #36, B198-B206): a second source next to the auditfile. It
-- uses the same row in ledger_imports, so an administration still starts once, in one transaction, and what came in is
-- just as fixed. Nothing changes for an auditfile: its branch in every function is as it was.

-- ===== The start as a ledger import of its own format =====
ALTER TABLE ledger_imports DROP CONSTRAINT ledger_imports_format_check;
--> statement-breakpoint
ALTER TABLE ledger_imports ADD CONSTRAINT ledger_imports_format_check CHECK (format IN ('xaf_3_2', 'xaf_4_0', 'opening_balance'));
--> statement-breakpoint
ALTER TABLE ledger_imports ALTER COLUMN document_id DROP NOT NULL;
--> statement-breakpoint
-- The period of a start is the calendar year before it: that year is not kept in Daelder, and has no entries.
ALTER TABLE ledger_imports ADD CONSTRAINT ledger_imports_source_check CHECK (
	(format = 'opening_balance') = (document_id IS NULL)
	AND (format <> 'opening_balance' OR (entry_count = 0 AND period_start = make_date(fiscal_year, 1, 1) AND period_end = make_date(fiscal_year, 12, 31))));
--> statement-breakpoint

-- ===== Starting =====
CREATE OR REPLACE FUNCTION app.check_ledger_import_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.assert_own_administration(NEW.administration_id);
  -- Exclusive period guard (as closing does): no booking runs while the import checks the period.
  PERFORM pg_advisory_xact_lock(app.period_guard_key(NEW.administration_id));
  IF NEW.format <> 'opening_balance' AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.administration_id = NEW.administration_id AND d.id = NEW.document_id AND d.kind = 'ledger_file') THEN
    RAISE EXCEPTION 'A ledger import needs a document of kind ledger_file' USING ERRCODE = 'check_violation';
  END IF;
  -- The balance of a year that is not over is not final.
  IF NEW.format = 'opening_balance' AND NEW.period_end >= (now() AT TIME ZONE 'Europe/Amsterdam')::date THEN
    RAISE EXCEPTION 'Opening balance refused: % is not over', NEW.fiscal_year USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.created_xact IS DISTINCT FROM (pg_current_xact_id()::text)::bigint THEN
    RAISE EXCEPTION 'created_xact of a ledger import is set by the database' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM ledger_imports li WHERE li.administration_id = NEW.administration_id AND li.id <> NEW.id) THEN
    RAISE EXCEPTION 'Ledger import of % refused: the administration already has a ledger import', NEW.fiscal_year
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM journal_entries e WHERE e.administration_id = NEW.administration_id
               AND (e.date <= NEW.period_end OR e.vat_date <= NEW.period_end)) THEN
    RAISE EXCEPTION 'Ledger import of % refused: there are journal entries on or before %', NEW.fiscal_year, NEW.period_end
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- An auditfile holds its entries inside its period. A start has one entry, on the first day after it, and nothing may
-- ever be booked before that day: the opening balance would no longer be the balance of the day before.
CREATE OR REPLACE FUNCTION app.check_ledger_import_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.ledger_import_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM ledger_imports li
                    WHERE li.administration_id = NEW.administration_id AND li.id = NEW.ledger_import_id
                      AND li.created_xact = (pg_current_xact_id()::text)::bigint
                      AND li.xmin = pg_current_xact_id()::xid
                      AND CASE WHEN li.format = 'opening_balance'
                               THEN NEW.source_type = 'opening_balance' AND NEW.date = li.period_end + 1 AND NEW.vat_date = li.period_end + 1
                               ELSE NEW.date BETWEEN li.period_start AND li.period_end AND NEW.vat_date BETWEEN li.period_start AND li.period_end END) THEN
      RAISE EXCEPTION 'Entries of a ledger import are only created by that import, inside its period' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.reverses_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'Imported entries cannot be reversed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM ledger_imports li WHERE li.administration_id = NEW.administration_id AND li.format = 'opening_balance'
               AND NEW.date <= li.period_end) THEN
    RAISE EXCEPTION 'Date % lies before the opening balance', NEW.date USING ERRCODE = 'check_violation';
  END IF;
  -- A service delivered before the start and invoiced after it: its VAT belongs in a return of the previous software.
  IF EXISTS (SELECT 1 FROM ledger_imports li WHERE li.administration_id = NEW.administration_id AND li.format = 'opening_balance'
               AND NEW.vat_date <= li.period_end) THEN
    RAISE EXCEPTION 'VAT date % lies before the opening balance', NEW.vat_date USING ERRCODE = 'check_violation';
  END IF;
  -- Not as an ordinary entry that says it reverses the start either: a correction is a memoriaal of its own.
  IF NEW.reverses_entry_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM journal_entries e JOIN ledger_imports li ON li.administration_id = e.administration_id AND li.id = e.ledger_import_id
        WHERE e.administration_id = NEW.administration_id AND e.id = NEW.reverses_entry_id AND li.format = 'opening_balance') THEN
    RAISE EXCEPTION 'An opening balance cannot be reversed' USING ERRCODE = 'check_violation';
  END IF;
  -- Only a real year close is exempt: one that refers to its fiscal_year_closings row and is no reversal.
  IF NOT (NEW.source_type = 'year_close' AND NEW.fiscal_year_closing_id IS NOT NULL AND NEW.reverses_entry_id IS NULL) AND EXISTS (
       SELECT 1 FROM ledger_imports li
        WHERE li.administration_id = NEW.administration_id
          AND (NEW.date BETWEEN li.period_start AND li.period_end OR NEW.vat_date BETWEEN li.period_start AND li.period_end)) THEN
    RAISE EXCEPTION 'Period of % is closed: it holds imported ledger history', NEW.date USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- ===== Complete at commit =====
-- Next to check_ledger_import_complete, which also runs (no other entries, no item that is not open). Here: exactly one
-- opening entry; only the balance sheet; nothing on the accounts and rubrics of a VAT return, so the first return has
-- only its own quarter (B38); and every open item is a document of this start, open for more than 0 and at most its
-- total, from before the start. Every row has its own check, on what is added to a start: SET CONSTRAINTS lets a
-- transaction run the check of the start itself early, and what it adds after that is still checked.
CREATE FUNCTION app.check_opening_balance_entries() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_import uuid;
  v_count int;
BEGIN
  IF TG_TABLE_NAME = 'ledger_imports' THEN
    v_import := NEW.id;
  ELSE
    v_import := NEW.ledger_import_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ledger_imports li WHERE li.administration_id = NEW.administration_id AND li.id = v_import AND li.format = 'opening_balance') THEN
    RETURN NULL;
  END IF;
  SELECT count(*) INTO v_count FROM journal_entries e WHERE e.administration_id = NEW.administration_id AND e.ledger_import_id = v_import;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Opening balance % has % entries, expected 1', v_import, v_count USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- One open item: a document of this start, from before it, open for more than 0 and at most its total.
CREATE FUNCTION app.assert_opening_balance_item(p_administration_id uuid, p_import_id uuid, p_sales_invoice_id uuid, p_purchase_document_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_open bigint;
BEGIN
  SELECT coalesce(sum(CASE WHEN p_sales_invoice_id IS NULL THEN -l.amount_cents ELSE l.amount_cents END), 0) INTO v_open
    FROM journal_lines l JOIN journal_entries e ON e.administration_id = l.administration_id AND e.id = l.entry_id
   WHERE l.administration_id = p_administration_id AND e.ledger_import_id = p_import_id
     AND (l.sales_invoice_id = p_sales_invoice_id OR l.purchase_document_id = p_purchase_document_id);
  IF NOT EXISTS (
       SELECT 1 FROM ledger_imports li
         LEFT JOIN sales_invoices s ON s.administration_id = li.administration_id AND s.id = p_sales_invoice_id AND s.ledger_import_id = li.id
         LEFT JOIN purchase_documents d ON d.administration_id = li.administration_id AND d.id = p_purchase_document_id AND d.ledger_import_id = li.id
        WHERE li.administration_id = p_administration_id AND li.id = p_import_id
          AND v_open > 0 AND v_open <= coalesce(s.total_cents, d.total_cents) AND coalesce(s.invoice_date, d.invoice_date) <= li.period_end) THEN
    RAISE EXCEPTION 'Opening balance % has a document whose open amount or date is wrong', p_import_id USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.assert_opening_balance_item(uuid, uuid, uuid, uuid) TO frugalbird_app;
--> statement-breakpoint
CREATE FUNCTION app.check_opening_balance_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM ledger_imports li WHERE li.administration_id = NEW.administration_id AND li.id = NEW.ledger_import_id AND li.format = 'opening_balance') THEN
    PERFORM app.assert_opening_balance_item(NEW.administration_id, NEW.ledger_import_id,
      CASE WHEN TG_TABLE_NAME = 'sales_invoices' THEN NEW.id END, CASE WHEN TG_TABLE_NAME = 'purchase_documents' THEN NEW.id END);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.check_opening_balance_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_import uuid;
  v_account record;
BEGIN
  SELECT e.ledger_import_id INTO v_import FROM journal_entries e
    JOIN ledger_imports li ON li.administration_id = e.administration_id AND li.id = e.ledger_import_id
   WHERE e.administration_id = NEW.administration_id AND e.id = NEW.entry_id AND li.format = 'opening_balance';
  IF v_import IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT a.type, a.closes_at_year_end, a.system_role INTO v_account FROM ledger_accounts a WHERE a.administration_id = NEW.administration_id AND a.id = NEW.ledger_account_id;
  IF v_account.type NOT IN ('asset', 'liability', 'equity') OR v_account.closes_at_year_end THEN
    RAISE EXCEPTION 'Opening balance % has a line on an account that starts every year at 0', v_import USING ERRCODE = 'check_violation';
  END IF;
  IF v_account.system_role IN ('vat_payable', 'vat_receivable') OR NEW.vat_code_id IS NOT NULL OR NEW.vat_rubric IS NOT NULL OR NEW.vat_component IS NOT NULL THEN
    RAISE EXCEPTION 'Opening balance % has a line that belongs in a VAT return', v_import USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.sales_invoice_id IS NOT NULL AND (v_account.system_role IS DISTINCT FROM 'debtors' OR NOT EXISTS (
        SELECT 1 FROM sales_invoices s WHERE s.administration_id = NEW.administration_id AND s.id = NEW.sales_invoice_id AND s.ledger_import_id = v_import)))
     OR (NEW.purchase_document_id IS NOT NULL AND (v_account.system_role IS DISTINCT FROM 'creditors' OR NOT EXISTS (
        SELECT 1 FROM purchase_documents d WHERE d.administration_id = NEW.administration_id AND d.id = NEW.purchase_document_id AND d.ledger_import_id = v_import))) THEN
    RAISE EXCEPTION 'Opening balance % has a line for a document that is not its open item', v_import USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.sales_invoice_id IS NOT NULL OR NEW.purchase_document_id IS NOT NULL THEN
    PERFORM app.assert_opening_balance_item(NEW.administration_id, v_import, NEW.sales_invoice_id, NEW.purchase_document_id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_imports_opening_complete AFTER INSERT ON ledger_imports DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.format = 'opening_balance') EXECUTE FUNCTION app.check_opening_balance_entries();
CREATE CONSTRAINT TRIGGER journal_entries_opening_balance AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.ledger_import_id IS NOT NULL) EXECUTE FUNCTION app.check_opening_balance_entries();
CREATE CONSTRAINT TRIGGER journal_lines_opening_balance AFTER INSERT ON journal_lines DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.check_opening_balance_line();
CREATE CONSTRAINT TRIGGER sales_invoices_opening_balance AFTER INSERT ON sales_invoices DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.ledger_import_id IS NOT NULL) EXECUTE FUNCTION app.check_opening_balance_document();
CREATE CONSTRAINT TRIGGER purchase_documents_opening_balance AFTER INSERT ON purchase_documents DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.ledger_import_id IS NOT NULL) EXECUTE FUNCTION app.check_opening_balance_document();
