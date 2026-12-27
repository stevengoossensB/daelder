-- Phase 15 (PLAN.md, B145-B151): the stichting and vereniging.
-- Only wider checks and two new refusals that no existing row can fail: no account, booking or administration changes.

ALTER TABLE administrations DROP CONSTRAINT administrations_legal_form_check;
--> statement-breakpoint
ALTER TABLE administrations ADD CONSTRAINT administrations_legal_form_check CHECK (legal_form IN ('sole_proprietorship', 'partnership', 'private_limited', 'foundation_or_association'));
--> statement-breakpoint
ALTER TABLE ledger_accounts DROP CONSTRAINT ledger_accounts_system_role_check;
--> statement-breakpoint
ALTER TABLE ledger_accounts ADD CONSTRAINT ledger_accounts_system_role_check CHECK (system_role IS NULL OR system_role IN (
	'debtors','creditors','vat_receivable','vat_payable','vat_settlement','equity','private_deposits','private_withdrawals','transfers','suspense','payment_differences','fx_differences','vat_rounding',
	'other_reserves','shareholder_current_account','group_current_account','corporate_tax_payable','dividend_payable','dividend_tax_payable','corporate_income_tax','advances_payable'));
--> statement-breakpoint
ALTER TABLE ledger_accounts ADD CONSTRAINT ledger_accounts_advances_role_check CHECK (system_role IS DISTINCT FROM 'advances_payable' OR type = 'liability');
--> statement-breakpoint

-- ===== No private in a stichting or vereniging: a rule for it cannot be active =====
CREATE FUNCTION app.check_private_booking_rule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM administrations a WHERE a.id = NEW.administration_id AND a.legal_form = 'foundation_or_association') THEN
    RAISE EXCEPTION 'A foundation or association has no private booking' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER booking_rules_private BEFORE INSERT OR UPDATE ON booking_rules
  FOR EACH ROW WHEN (NEW.action = 'private' AND NEW.is_active) EXECUTE FUNCTION app.check_private_booking_rule();
--> statement-breakpoint

-- ===== A debt for an advance names the person =====
-- A memoriaal may move a balance that came in without a person (an import); the service allows only that.
CREATE FUNCTION app.check_advance_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM ledger_accounts a WHERE a.administration_id = NEW.administration_id AND a.id = NEW.ledger_account_id AND a.system_role = 'advances_payable')
     AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.administration_id = NEW.administration_id AND e.id = NEW.entry_id
                        AND e.source_type IN ('manual', 'opening_balance', 'ledger_import')) THEN
    RAISE EXCEPTION 'A line on the account for advances needs a person' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_lines_advance BEFORE INSERT ON journal_lines
  FOR EACH ROW WHEN (NEW.contact_id IS NULL) EXECUTE FUNCTION app.check_advance_line();
