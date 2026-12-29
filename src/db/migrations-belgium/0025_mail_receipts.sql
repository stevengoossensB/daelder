-- Collecting purchase invoices from a mailbox, for a Dutch and a Belgian administration (docs/beslissingen-belgie.md BE72, issue 50).
-- Off until an owner turns it on, also where a mailbox was chosen before.
ALTER TABLE "mail_settings" ADD COLUMN "collect" boolean DEFAULT false NOT NULL;
ALTER TABLE "mail_settings" ADD COLUMN "collected_at" timestamp with time zone;
ALTER TABLE "mail_settings" ADD COLUMN "collect_problem" text;
ALTER TABLE "mail_settings" ADD CONSTRAINT "mail_settings_collect_check" CHECK (NOT "collect" OR "read_account_id" IS NOT NULL);
--> statement-breakpoint
-- Every mail that was looked at. Of a mail without an invoice only the hashes are kept.
CREATE TABLE "mail_receipts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"mail_ref" text NOT NULL,
	"mail_key" text NOT NULL,
	"outcome" text NOT NULL,
	"sender" text,
	"subject" text,
	"sent_at" timestamp with time zone,
	"note" text,
	"moved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_receipts_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "mail_receipts_ref_key" UNIQUE ("administration_id", "mail_ref"),
	CONSTRAINT "mail_receipts_key_key" UNIQUE ("administration_id", "mail_key"),
	CONSTRAINT "mail_receipts_outcome_check" CHECK ("outcome" IN ('collected', 'unreadable', 'no_invoice')),
	CONSTRAINT "mail_receipts_no_invoice_check" CHECK ("outcome" <> 'no_invoice' OR num_nonnulls("sender", "subject", "sent_at", "note", "moved_at") = 0),
	CONSTRAINT "mail_receipts_moved_check" CHECK ("moved_at" IS NULL OR "outcome" = 'collected')
);
--> statement-breakpoint
CREATE TABLE "mail_receipt_documents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"mail_receipt_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"purchase_document_id" uuid,
	"known" boolean NOT NULL,
	CONSTRAINT "mail_receipt_documents_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "mail_receipt_documents_receipt_fk" FOREIGN KEY ("administration_id", "mail_receipt_id") REFERENCES "mail_receipts" ("administration_id", "id"),
	-- A draft can be deleted; that it came in stays known.
	CONSTRAINT "mail_receipt_documents_purchase_document_fk" FOREIGN KEY ("administration_id", "purchase_document_id") REFERENCES "purchase_documents" ("administration_id", "id") ON DELETE SET NULL ("purchase_document_id")
);
CREATE INDEX "mail_receipt_documents_receipt_idx" ON "mail_receipt_documents" ("administration_id", "mail_receipt_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "mail_receipts" TO frugalbird_app;
GRANT SELECT, INSERT ON "mail_receipt_documents" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "mail_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mail_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "mail_receipts" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "mail_receipt_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mail_receipt_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "mail_receipt_documents" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "mail_receipts" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "mail_receipt_documents" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
--> statement-breakpoint
-- Which administrations collect mail, and who set that up: the hourly round works for them, under the rights of that person.
CREATE FUNCTION app.mail_administrations() RETURNS TABLE (administration_id uuid, user_id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT s.administration_id, s.updated_by_user_id FROM public.mail_settings s
     WHERE s.collect AND NOT EXISTS (SELECT 1 FROM public.read_only_administrations r WHERE r.administration_id = s.administration_id)
     ORDER BY s.administration_id
  $$;
REVOKE ALL ON FUNCTION app.mail_administrations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_administrations() TO frugalbird_app;
