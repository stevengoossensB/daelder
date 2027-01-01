-- After both series: the values that park.sql took away, against the checks as they are now.
ALTER TABLE administrations DISABLE TRIGGER USER;
UPDATE administrations a SET legal_form = p.legal_form, vat_period = p.vat_period
  FROM app.parked_administrations p WHERE p.administration_id = a.id;
ALTER TABLE administrations ENABLE TRIGGER USER;
--> statement-breakpoint
DROP TABLE app.parked_administrations;
--> statement-breakpoint
ALTER TABLE ledger_imports DISABLE TRIGGER USER;
UPDATE ledger_imports i SET format = p.format FROM app.parked_ledger_imports p WHERE p.ledger_import_id = i.id AND i.format <> p.format;
ALTER TABLE ledger_imports ENABLE TRIGGER USER;
--> statement-breakpoint
DROP TABLE app.parked_ledger_imports;
--> statement-breakpoint
ALTER TABLE bank_imports DISABLE TRIGGER USER;
UPDATE bank_imports i SET format = p.format FROM app.parked_bank_imports p WHERE p.bank_import_id = i.id;
ALTER TABLE bank_imports ENABLE TRIGGER USER;
--> statement-breakpoint
DROP TABLE app.parked_bank_imports;
--> statement-breakpoint
ALTER TABLE documents DISABLE TRIGGER USER;
UPDATE documents d SET kind = p.kind FROM app.parked_documents p WHERE p.document_id = d.id;
ALTER TABLE documents ENABLE TRIGGER USER;
--> statement-breakpoint
DROP TABLE app.parked_documents;
