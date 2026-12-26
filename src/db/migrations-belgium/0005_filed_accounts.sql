-- Last year's annual accounts, as filed with the National Bank (docs/beslissingen-belgie.md BE33).

CREATE TABLE "filed_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"fiscal_year" integer NOT NULL,
	"document_id" uuid NOT NULL,
	"model_size" text NOT NULL,
	"capital" text NOT NULL,
	"company_name" text,
	"figures" jsonb NOT NULL,
	"opening_entry_id" uuid,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "filed_accounts_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "filed_accounts_fiscal_year_key" UNIQUE ("administration_id", "fiscal_year"),
	CONSTRAINT "filed_accounts_opening_entry_key" UNIQUE ("administration_id", "opening_entry_id"),
	CONSTRAINT "filed_accounts_document_fk" FOREIGN KEY ("administration_id", "document_id") REFERENCES "documents" ("administration_id", "id"),
	CONSTRAINT "filed_accounts_opening_entry_fk" FOREIGN KEY ("administration_id", "opening_entry_id") REFERENCES "manual_entries" ("administration_id", "id") ON DELETE SET NULL ("opening_entry_id"),
	CONSTRAINT "filed_accounts_model_size_check" CHECK ("model_size" IN ('micro', 'abridged', 'full')),
	CONSTRAINT "filed_accounts_capital_check" CHECK ("capital" IN ('capital', 'no_capital'))
);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "filed_accounts" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "filed_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "filed_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "filed_accounts" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
-- As in 0004_bank.sql of the main series, with one more case: the opening balance from filed accounts is a memoriaal
-- and may set the first balance of a bank account.
CREATE OR REPLACE FUNCTION app.check_bank_ledger_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_entry record;
BEGIN
  IF EXISTS (SELECT 1 FROM bank_accounts b WHERE b.administration_id = NEW.administration_id AND b.ledger_account_id = NEW.ledger_account_id) THEN
    SELECT e.source_type, e.bank_transaction_id, e.manual_entry_id INTO v_entry FROM journal_entries e WHERE e.administration_id = NEW.administration_id AND e.id = NEW.entry_id;
    IF v_entry.source_type = 'manual' AND EXISTS (SELECT 1 FROM filed_accounts f WHERE f.administration_id = NEW.administration_id AND f.opening_entry_id = v_entry.manual_entry_id) THEN
      RETURN NEW;
    END IF;
    IF v_entry.source_type NOT IN ('bank_transaction', 'opening_balance', 'ledger_import', 'year_close') THEN
      RAISE EXCEPTION 'The ledger account of a bank account is only booked through its bank transactions' USING ERRCODE = 'check_violation';
    END IF;
    IF v_entry.source_type = 'bank_transaction' AND NOT EXISTS (
         SELECT 1 FROM bank_transactions t JOIN bank_accounts b ON b.administration_id = t.administration_id AND b.id = t.bank_account_id
          WHERE t.administration_id = NEW.administration_id AND t.id = v_entry.bank_transaction_id AND b.ledger_account_id = NEW.ledger_account_id) THEN
      RAISE EXCEPTION 'A bank booking can only use the ledger account of its own bank account' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
