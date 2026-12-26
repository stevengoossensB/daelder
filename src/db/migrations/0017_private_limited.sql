-- Phase 11 (PLAN.md, B84-B87, B116-B120): the bv, also as a holding.
-- Only wider checks: no account, booking or administration changes, and every existing row still passes.

ALTER TABLE administrations DROP CONSTRAINT administrations_legal_form_check;
--> statement-breakpoint
ALTER TABLE administrations ADD CONSTRAINT administrations_legal_form_check CHECK (legal_form IN ('sole_proprietorship', 'private_limited'));
--> statement-breakpoint
ALTER TABLE ledger_accounts DROP CONSTRAINT ledger_accounts_system_role_check;
--> statement-breakpoint
ALTER TABLE ledger_accounts ADD CONSTRAINT ledger_accounts_system_role_check CHECK (system_role IS NULL OR system_role IN (
	'debtors','creditors','vat_receivable','vat_payable','vat_settlement','equity','private_deposits','private_withdrawals','transfers','suspense','payment_differences','fx_differences','vat_rounding',
	'other_reserves','shareholder_current_account','group_current_account','corporate_tax_payable','dividend_payable','dividend_tax_payable','corporate_income_tax'));
--> statement-breakpoint
-- The reports and the appropriation of the result rely on the type of these accounts.
ALTER TABLE ledger_accounts ADD CONSTRAINT ledger_accounts_private_limited_role_check CHECK (
	CASE WHEN system_role = 'other_reserves' THEN type = 'equity' AND NOT closes_at_year_end
	     WHEN system_role IN ('shareholder_current_account','group_current_account','corporate_tax_payable','dividend_payable','dividend_tax_payable') THEN type = 'liability'
	     WHEN system_role = 'corporate_income_tax' THEN type = 'expense'
	     ELSE true END);
