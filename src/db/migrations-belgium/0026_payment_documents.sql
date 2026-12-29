-- A receipt with a payment that was booked straight on costs, for a Dutch and a Belgian administration (docs/beslissingen-belgie.md BE73, issue 51).
-- Only proof: it has no amounts and is never booked, so it can also be added in a closed period.
CREATE TABLE "payment_documents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"bank_transaction_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_documents_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "payment_documents_file_key" UNIQUE ("administration_id", "bank_transaction_id", "document_id"),
	CONSTRAINT "payment_documents_transaction_fk" FOREIGN KEY ("administration_id", "bank_transaction_id") REFERENCES "bank_transactions" ("administration_id", "id"),
	CONSTRAINT "payment_documents_document_fk" FOREIGN KEY ("administration_id", "document_id") REFERENCES "documents" ("administration_id", "id")
);
CREATE INDEX "payment_documents_document_idx" ON "payment_documents" ("administration_id", "document_id");
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "payment_documents" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "payment_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "payment_documents" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "payment_documents" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
