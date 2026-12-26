-- Phase 10 (PLAN.md, B82, B109-B115): an administration that files no VAT returns.
-- Existing administrations keep vat_period 'quarter'; no booking, invoice or lock changes.

ALTER TABLE administrations DROP CONSTRAINT administrations_vat_period_check;
--> statement-breakpoint
ALTER TABLE administrations ADD CONSTRAINT administrations_vat_period_check CHECK (vat_period IN ('quarter', 'none'));
--> statement-breakpoint

-- ===== The choice is fixed after the first booking (0015, with vat_period added) =====
-- The period guard makes a booking in another transaction wait, so neither can miss the other. A closed VAT
-- quarter without bookings fixes the choice too.
CREATE OR REPLACE FUNCTION app.check_administration_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.legal_form IS DISTINCT FROM OLD.legal_form
     AND (OLD.onboarded_at IS NOT NULL OR EXISTS (SELECT 1 FROM journal_entries e WHERE e.administration_id = OLD.id)) THEN
    RAISE EXCEPTION 'The legal form of administration % is fixed', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.onboarded_at IS NOT NULL AND NEW.onboarded_at IS NULL THEN
    RAISE EXCEPTION 'The setup of administration % is done and cannot be undone', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.vat_period IS DISTINCT FROM OLD.vat_period THEN
    PERFORM pg_advisory_xact_lock(app.period_guard_key(OLD.id));
    IF EXISTS (SELECT 1 FROM journal_entries e WHERE e.administration_id = OLD.id)
       OR EXISTS (SELECT 1 FROM vat_returns r WHERE r.administration_id = OLD.id) THEN
      RAISE EXCEPTION 'The choice for VAT returns of administration % is fixed', OLD.id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- ===== Without VAT returns there is no VAT in the books =====
-- No rubric, and nothing on the VAT accounts either: VAT without a rubric would stay on the balance sheet
-- instead of going to the costs.
CREATE FUNCTION app.check_no_vat_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM administrations a WHERE a.id = NEW.administration_id AND a.vat_period = 'none') THEN
    IF NEW.vat_rubric IS NOT NULL OR NEW.vat_component IS NOT NULL THEN
      RAISE EXCEPTION 'Administration % files no VAT returns: a journal line cannot have a VAT rubric', NEW.administration_id USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM ledger_accounts l WHERE l.administration_id = NEW.administration_id AND l.id = NEW.ledger_account_id
                 AND l.system_role IN ('vat_payable', 'vat_receivable', 'vat_settlement')) THEN
      RAISE EXCEPTION 'Administration % files no VAT returns: a journal line cannot be on a VAT account', NEW.administration_id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_lines_vat_period BEFORE INSERT ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION app.check_no_vat_line();
--> statement-breakpoint
CREATE FUNCTION app.check_no_vat_return() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM administrations a WHERE a.id = NEW.administration_id AND a.vat_period = 'none') THEN
    RAISE EXCEPTION 'Administration % files no VAT returns: a VAT quarter cannot be closed', NEW.administration_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER vat_returns_vat_period BEFORE INSERT ON vat_returns
  FOR EACH ROW EXECUTE FUNCTION app.check_no_vat_return();
