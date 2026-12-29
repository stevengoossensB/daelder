-- Sending and receiving e-invoices through a Peppol provider (docs/beslissingen-belgie.md BE67, issue 48).

-- What was sent, and what came in but could not become a purchase draft, is kept as it was.
ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("kind" in ('purchase', 'sales_pdf', 'bank_file', 'ledger_file', 'logo', 'export', 'vat_correction', 'peppol'));
--> statement-breakpoint
-- The provider of an administration. The key is encrypted by the app; the database never sees it.
CREATE TABLE "peppol_settings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"provider" text NOT NULL,
	"environment" text NOT NULL,
	"api_key_encrypted" text NOT NULL,
	"api_key_last4" text NOT NULL,
	"participant_id" text NOT NULL,
	"receive" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone,
	"problem" text,
	"updated_by_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "peppol_settings_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "peppol_settings_administration_id_key" UNIQUE ("administration_id"),
	CONSTRAINT "peppol_settings_provider_check" CHECK ("provider" IN ('peppyrus')),
	CONSTRAINT "peppol_settings_environment_check" CHECK ("environment" IN ('test', 'production')),
	CONSTRAINT "peppol_settings_sealed_check" CHECK ("api_key_encrypted" LIKE 'v1.%' AND length("api_key_last4") = 4)
);
--> statement-breakpoint
-- An invoice that went to the provider. The test environment counts apart: nothing reaches a customer there.
CREATE TABLE "peppol_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"sales_invoice_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"environment" text NOT NULL,
	"sender" text NOT NULL,
	"recipient" text NOT NULL,
	"document_id" uuid NOT NULL,
	"status" text DEFAULT 'sending' NOT NULL,
	"provider_message_id" text,
	"problem" text,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "peppol_deliveries_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "peppol_deliveries_sales_invoice_fk" FOREIGN KEY ("administration_id", "sales_invoice_id") REFERENCES "sales_invoices" ("administration_id", "id"),
	CONSTRAINT "peppol_deliveries_document_fk" FOREIGN KEY ("administration_id", "document_id") REFERENCES "documents" ("administration_id", "id"),
	CONSTRAINT "peppol_deliveries_environment_check" CHECK ("environment" IN ('test', 'production')),
	CONSTRAINT "peppol_deliveries_status_check" CHECK ("status" IN ('sending', 'accepted', 'sent', 'failed', 'unknown')),
	CONSTRAINT "peppol_deliveries_message_check" CHECK ("status" NOT IN ('accepted', 'sent') OR "provider_message_id" IS NOT NULL)
);
--> statement-breakpoint
-- Whatever the app does: an invoice only goes out again after the one before it certainly failed.
CREATE UNIQUE INDEX "peppol_deliveries_once_key" ON "peppol_deliveries" ("administration_id", "sales_invoice_id", "environment") WHERE "status" <> 'failed';
--> statement-breakpoint
-- A message that came in. It is stored before the provider hears that we have it, and never twice.
CREATE TABLE "peppol_receipts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"provider" text NOT NULL,
	"environment" text NOT NULL,
	"provider_message_id" text NOT NULL,
	"sender" text NOT NULL,
	"document_type" text NOT NULL,
	"document_id" uuid NOT NULL,
	"purchase_document_id" uuid,
	"problem" text,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "peppol_receipts_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "peppol_receipts_message_key" UNIQUE ("administration_id", "provider", "environment", "provider_message_id"),
	CONSTRAINT "peppol_receipts_document_fk" FOREIGN KEY ("administration_id", "document_id") REFERENCES "documents" ("administration_id", "id"),
	-- A draft can be deleted; that the message came in stays known.
	CONSTRAINT "peppol_receipts_purchase_document_fk" FOREIGN KEY ("administration_id", "purchase_document_id") REFERENCES "purchase_documents" ("administration_id", "id") ON DELETE SET NULL ("purchase_document_id"),
	CONSTRAINT "peppol_receipts_environment_check" CHECK ("environment" IN ('test', 'production'))
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "peppol_settings" TO frugalbird_app;
GRANT SELECT, INSERT, UPDATE ON "peppol_deliveries", "peppol_receipts" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "peppol_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "peppol_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "peppol_settings" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "peppol_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "peppol_deliveries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "peppol_deliveries" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "peppol_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "peppol_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "peppol_receipts" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "peppol_settings" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "peppol_deliveries" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "peppol_receipts" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
--> statement-breakpoint
-- What was sent stays as it was, and a delivery that is over never opens again.
CREATE FUNCTION app.check_peppol_delivery() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'sending' OR NEW.provider_message_id IS NOT NULL THEN
      RAISE EXCEPTION 'A Peppol delivery starts as sending' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.sales_invoices i WHERE i.administration_id = NEW.administration_id AND i.id = NEW.sales_invoice_id AND i.status = 'final') THEN
      RAISE EXCEPTION 'A Peppol delivery needs a final invoice' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('sent', 'failed') OR NEW.status = 'sending' OR (OLD.status = 'accepted' AND NEW.status = 'unknown')
     OR (OLD.provider_message_id IS NOT NULL AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id)
     OR to_jsonb(NEW) - 'status' - 'provider_message_id' - 'problem' - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'status' - 'provider_message_id' - 'problem' - 'updated_at' THEN
    RAISE EXCEPTION 'A Peppol delivery cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER peppol_deliveries_change BEFORE INSERT OR UPDATE ON "peppol_deliveries" FOR EACH ROW EXECUTE FUNCTION app.check_peppol_delivery();
--> statement-breakpoint
-- Which administrations have a provider, and who set it up: the hourly round works for them, under the rights of that person.
CREATE FUNCTION app.peppol_administrations() RETURNS TABLE (administration_id uuid, user_id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT s.administration_id, s.updated_by_user_id FROM public.peppol_settings s
     WHERE NOT EXISTS (SELECT 1 FROM public.read_only_administrations r WHERE r.administration_id = s.administration_id)
     ORDER BY s.administration_id
  $$;
REVOKE ALL ON FUNCTION app.peppol_administrations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.peppol_administrations() TO frugalbird_app;
