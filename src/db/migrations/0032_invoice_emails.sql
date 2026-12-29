-- Mailing final invoices and credit notes (PLAN.md fase 22, issue 45). Only new tables.
-- 0031 is kept free for issue 36.

CREATE TABLE "invoice_emails" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL,
	"sales_invoice_id" uuid NOT NULL,
	"sequence_no" integer NOT NULL,
	"kind" text NOT NULL,
	"recipient" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"document_id" uuid NOT NULL,
	"status" text DEFAULT 'sending' NOT NULL,
	"failure" text,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "invoice_emails_administration_id_id_key" UNIQUE("administration_id","id"),
	CONSTRAINT "invoice_emails_sequence_key" UNIQUE("administration_id","sales_invoice_id","sequence_no"),
	CONSTRAINT "invoice_emails_sequence_check" CHECK ("invoice_emails"."sequence_no" >= 1),
	CONSTRAINT "invoice_emails_kind_check" CHECK ("invoice_emails"."kind" in ('invoice', 'credit_note')),
	CONSTRAINT "invoice_emails_recipient_check" CHECK (length("invoice_emails"."recipient") between 3 and 320 and "invoice_emails"."recipient" !~ '[[:space:][:cntrl:],;<>"]'),
	CONSTRAINT "invoice_emails_subject_check" CHECK (length(btrim("invoice_emails"."subject")) between 1 and 200 and "invoice_emails"."subject" !~ '[[:cntrl:]]'),
	CONSTRAINT "invoice_emails_body_check" CHECK (length(btrim("invoice_emails"."body")) between 1 and 5000),
	CONSTRAINT "invoice_emails_status_check" CHECK ("invoice_emails"."status" in ('sending', 'sent', 'failed', 'unknown')),
	CONSTRAINT "invoice_emails_failure_check" CHECK ("invoice_emails"."failure" in ('connection', 'tls', 'login', 'sender', 'recipient', 'refused', 'interrupted')),
	CONSTRAINT "invoice_emails_result_check" CHECK (("invoice_emails"."status" = 'sending') = ("invoice_emails"."finished_at" is null) and ("invoice_emails"."status" in ('failed', 'unknown')) = ("invoice_emails"."failure" is not null))
);
--> statement-breakpoint
CREATE TABLE "invoice_email_texts" (
	"administration_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"language" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_email_texts_administration_id_kind_language_pk" PRIMARY KEY("administration_id","kind","language"),
	CONSTRAINT "invoice_email_texts_kind_check" CHECK ("invoice_email_texts"."kind" in ('invoice', 'credit_note')),
	CONSTRAINT "invoice_email_texts_language_check" CHECK ("invoice_email_texts"."language" ~ '^[a-z]{2}$'),
	CONSTRAINT "invoice_email_texts_subject_check" CHECK (length(btrim("invoice_email_texts"."subject")) between 1 and 200 and "invoice_email_texts"."subject" !~ '[[:cntrl:]]'),
	CONSTRAINT "invoice_email_texts_body_check" CHECK (length(btrim("invoice_email_texts"."body")) between 1 and 5000)
);
--> statement-breakpoint
ALTER TABLE "invoice_emails" ADD CONSTRAINT "invoice_emails_administration_id_administrations_id_fk" FOREIGN KEY ("administration_id") REFERENCES "public"."administrations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "invoice_emails" ADD CONSTRAINT "invoice_emails_sales_invoice_fk" FOREIGN KEY ("administration_id","sales_invoice_id") REFERENCES "public"."sales_invoices"("administration_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "invoice_emails" ADD CONSTRAINT "invoice_emails_document_fk" FOREIGN KEY ("administration_id","document_id") REFERENCES "public"."documents"("administration_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "invoice_email_texts" ADD CONSTRAINT "invoice_email_texts_administration_id_administrations_id_fk" FOREIGN KEY ("administration_id") REFERENCES "public"."administrations"("id") ON DELETE no action ON UPDATE no action;
-- One at a time per invoice, whatever the app does.
CREATE UNIQUE INDEX "invoice_emails_one_sending_key" ON "invoice_emails" USING btree ("administration_id","sales_invoice_id") WHERE "invoice_emails"."status" = 'sending';
CREATE INDEX "invoice_emails_created_at_idx" ON "invoice_emails" USING btree ("administration_id","created_at");
--> statement-breakpoint

ALTER TABLE invoice_emails ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_emails FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON invoice_emails FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
GRANT SELECT, INSERT, UPDATE ON invoice_emails TO frugalbird_app;
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON invoice_emails FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
--> statement-breakpoint
ALTER TABLE invoice_email_texts ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_email_texts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON invoice_email_texts FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_email_texts TO frugalbird_app;
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON invoice_email_texts FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
--> statement-breakpoint

-- ===== What was mailed stays as it was =====
-- A mail starts as "sending" and gets its result once. It is about a final document of its kind, with the stored
-- PDF of that document.
CREATE FUNCTION app.check_invoice_email_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'sending' OR NEW.status = 'sending'
       OR to_jsonb(NEW) - 'status' - 'failure' - 'finished_at' IS DISTINCT FROM to_jsonb(OLD) - 'status' - 'failure' - 'finished_at' THEN
      RAISE EXCEPTION 'A mail about an invoice cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> 'sending' THEN
    RAISE EXCEPTION 'A mail about an invoice starts as sending' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sales_invoices i
                  WHERE i.administration_id = NEW.administration_id AND i.id = NEW.sales_invoice_id AND i.status = 'final' AND i.kind = NEW.kind) THEN
    RAISE EXCEPTION 'A mail needs a final invoice of its kind' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.documents d
                  WHERE d.administration_id = NEW.administration_id AND d.id = NEW.document_id AND d.kind = 'sales_pdf' AND d.sales_invoice_id = NEW.sales_invoice_id) THEN
    RAISE EXCEPTION 'The attachment of a mail is the PDF of its invoice' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER invoice_emails_change BEFORE INSERT OR UPDATE ON invoice_emails FOR EACH ROW EXECUTE FUNCTION app.check_invoice_email_change();
CREATE TRIGGER invoice_emails_delete BEFORE DELETE ON invoice_emails FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.reject_mutation();
