-- Before the migrations: legal forms and VAT periods that only one of the two series knows (docs/beslissingen-belgie.md
-- BE46). Daelder's own checks do not know a Belgian company or a monthly return, and the check of 0000_belgium.sql does
-- not know a vof. These administrations get a value that every check knows while the migrations run; restore.sql puts
-- theirs back in the same transaction. The triggers are off because nothing is chosen anew.
CREATE TABLE app.parked_administrations AS
	SELECT id AS administration_id, legal_form, vat_period FROM administrations
	 WHERE legal_form NOT IN ('sole_proprietorship', 'private_limited') OR vat_period NOT IN ('quarter', 'none');
--> statement-breakpoint
ALTER TABLE administrations DISABLE TRIGGER USER;
UPDATE administrations a SET legal_form = 'sole_proprietorship', vat_period = CASE WHEN a.vat_period = 'none' THEN 'none' ELSE 'quarter' END
  FROM app.parked_administrations p WHERE p.administration_id = a.id;
ALTER TABLE administrations ENABLE TRIGGER USER;
--> statement-breakpoint
-- The check on the format of a ledger import: Daelder's own 0031_opening_balance.sql does not know that of Expert/M
-- (BE57), which stands as an auditfile while the migrations run.
CREATE TABLE app.parked_ledger_imports AS SELECT id AS ledger_import_id, format FROM ledger_imports WHERE format NOT IN ('xaf_3_2', 'xaf_4_0');
--> statement-breakpoint
ALTER TABLE ledger_imports DISABLE TRIGGER USER;
UPDATE ledger_imports i SET format = 'xaf_4_0' FROM app.parked_ledger_imports p WHERE p.ledger_import_id = i.id AND p.format = 'expertm_1';
ALTER TABLE ledger_imports ENABLE TRIGGER USER;
--> statement-breakpoint
-- The check on the format of a bank file: Daelder's own 0036_bunq_csv.sql does not know the files of Belgian banks, and
-- the check of 0000_belgium.sql does not know that of bunq (BE115). They stand as CAMT.053 while the migrations run.
CREATE TABLE app.parked_bank_imports AS SELECT id AS bank_import_id, format FROM bank_imports WHERE format NOT IN ('camt053', 'ing_csv', 'psd2');
--> statement-breakpoint
ALTER TABLE bank_imports DISABLE TRIGGER USER;
UPDATE bank_imports i SET format = 'camt053' FROM app.parked_bank_imports p WHERE p.bank_import_id = i.id;
ALTER TABLE bank_imports ENABLE TRIGGER USER;
--> statement-breakpoint
-- The check on the kind of a stored file: Daelder's own 0040_entry_documents.sql does not know a file of Peppol or the letter
-- behind a VAT correction, and the checks of this series before 0036 do not know its attachments (BE116). They stand as an
-- export while the migrations run.
CREATE TABLE app.parked_documents AS
	SELECT id AS document_id, kind FROM documents WHERE kind NOT IN ('purchase', 'sales_pdf', 'bank_file', 'ledger_file', 'logo', 'export');
--> statement-breakpoint
ALTER TABLE documents DISABLE TRIGGER USER;
UPDATE documents d SET kind = 'export' FROM app.parked_documents p WHERE p.document_id = d.id;
ALTER TABLE documents ENABLE TRIGGER USER;
