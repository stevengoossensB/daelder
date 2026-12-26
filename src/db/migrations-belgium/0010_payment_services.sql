-- Payouts of Stripe and receipts of Pleo for a Belgian administration (docs/beslissingen-belgie.md BE40, BE41).

ALTER TABLE "bank_imports" DROP CONSTRAINT "bank_imports_format_check";
ALTER TABLE "bank_imports" ADD CONSTRAINT "bank_imports_format_check" CHECK ("format" in ('camt053', 'ing_csv', 'psd2', 'coda', 'kbc_csv', 'belfius_csv', 'argenta_xlsx', 'belfius_card_pdf', 'pleo'));
--> statement-breakpoint
-- A new administration gets this account from src/core/belgium/seed-data.ts.
INSERT INTO ledger_accounts (administration_id, code, name, type, closes_at_year_end)
SELECT a.id, '580100', 'Stripe, nog uit te betalen', 'asset', false
  FROM administrations a
 WHERE a.bookkeeping_country = 'BE'
   AND EXISTS (SELECT 1 FROM ledger_accounts l WHERE l.administration_id = a.id)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- One entry per payout and month of the sales. Reading the same report again finds it here and adds nothing. A deleted draft
-- takes its row along.
CREATE TABLE "stripe_payout_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"payout_id" text NOT NULL,
	"payout_date" date NOT NULL,
	"payout_net_cents" bigint NOT NULL,
	"month" text NOT NULL,
	"sales_cents" bigint NOT NULL,
	"refunds_cents" bigint NOT NULL,
	"fees_cents" bigint NOT NULL,
	"manual_entry_id" uuid NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_payout_entries_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "stripe_payout_entries_payout_key" UNIQUE ("administration_id", "payout_id", "month"),
	CONSTRAINT "stripe_payout_entries_manual_entry_fk" FOREIGN KEY ("administration_id", "manual_entry_id") REFERENCES "manual_entries" ("administration_id", "id") ON DELETE CASCADE,
	CONSTRAINT "stripe_payout_entries_month_check" CHECK ("month" ~ '^\d{4}-\d{2}$')
);
--> statement-breakpoint
-- Which purchase document is the receipt of which payment.
CREATE TABLE "pleo_receipts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"bank_transaction_id" uuid NOT NULL,
	"purchase_document_id" uuid NOT NULL,
	"receipt_number" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pleo_receipts_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "pleo_receipts_transaction_key" UNIQUE ("administration_id", "bank_transaction_id"),
	CONSTRAINT "pleo_receipts_document_key" UNIQUE ("administration_id", "purchase_document_id"),
	CONSTRAINT "pleo_receipts_transaction_fk" FOREIGN KEY ("administration_id", "bank_transaction_id") REFERENCES "bank_transactions" ("administration_id", "id"),
	CONSTRAINT "pleo_receipts_document_fk" FOREIGN KEY ("administration_id", "purchase_document_id") REFERENCES "purchase_documents" ("administration_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "stripe_payout_entries" TO frugalbird_app;
GRANT SELECT, INSERT ON "pleo_receipts" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "stripe_payout_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stripe_payout_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stripe_payout_entries" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "pleo_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pleo_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pleo_receipts" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
