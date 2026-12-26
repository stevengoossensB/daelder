-- For a database that already ran 0015_belgium and 0016_belgian_bank_files, from when the Belgian migrations were
-- still numbered between those of Daelder itself (docs/beslissingen-belgie.md BE23). It takes the Belgian values out of
-- the way that Daelder's own 0015-0017 do not know, and removes what 0000_belgium.sql creates again. That migration
-- puts the values back, in the same transaction; the bookings are not touched.
CREATE TABLE app.belgium_upgrade AS
	SELECT a.id AS administration_id, a.legal_form, a.vat_period,
	       (SELECT l.id FROM ledger_accounts l WHERE l.administration_id = a.id AND l.system_role = 'private_deposits' AND l.type = 'liability') AS current_account_id
	  FROM administrations a WHERE a.bookkeeping_country = 'BE';
--> statement-breakpoint
DROP TRIGGER administrations_replace_standard_chart ON administrations;
DROP FUNCTION app.replace_standard_chart();
DROP TRIGGER vat_codes_country ON vat_codes;
DROP FUNCTION app.check_vat_code_country();
DROP TRIGGER vat_returns_overlap ON vat_returns;
DROP FUNCTION app.check_vat_return_overlap();
DROP FUNCTION app.credit_note_rubric(text, text, text);
--> statement-breakpoint
ALTER TABLE administrations DROP CONSTRAINT administrations_bookkeeping_country_check, DROP CONSTRAINT administrations_enterprise_number_check;
ALTER TABLE contacts DROP CONSTRAINT contacts_enterprise_number_check;
ALTER TABLE vat_returns DROP CONSTRAINT vat_returns_period_check;
--> statement-breakpoint
UPDATE administrations SET legal_form = 'sole_proprietorship', vat_period = 'quarter' WHERE bookkeeping_country = 'BE';
--> statement-breakpoint
-- The current account of a company with its director had the role private_deposits; it becomes shareholder_current_account.
ALTER TABLE ledger_accounts DISABLE TRIGGER USER;
UPDATE ledger_accounts SET system_role = NULL WHERE id IN (SELECT current_account_id FROM app.belgium_upgrade);
ALTER TABLE ledger_accounts ENABLE TRIGGER USER;
