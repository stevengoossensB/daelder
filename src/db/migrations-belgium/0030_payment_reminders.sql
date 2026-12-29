-- Reminders for invoices that are not paid in time, for a Dutch and a Belgian administration (docs/beslissingen-belgie.md BE78, issue 52).
-- A reminder is a mail about an invoice like any other: 1 for the first, 2 for the second. The trigger of 0032_invoice_emails keeps it as it was.
ALTER TABLE "invoice_emails" ADD COLUMN "reminder_no" integer;
ALTER TABLE "invoice_emails" ADD CONSTRAINT "invoice_emails_reminder_check" CHECK ("reminder_no" IS NULL OR ("reminder_no" >= 1 AND "kind" = 'invoice'));
--> statement-breakpoint
-- After how many days the app shows that a reminder can go out. Without a row the standard applies.
CREATE TABLE "reminder_settings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"first_days" integer NOT NULL,
	"next_days" integer NOT NULL,
	"updated_by_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_settings_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "reminder_settings_administration_key" UNIQUE ("administration_id"),
	CONSTRAINT "reminder_settings_days_check" CHECK ("first_days" BETWEEN 1 AND 365 AND "next_days" BETWEEN 1 AND 365)
);
--> statement-breakpoint
-- The own texts, for the first and for a later reminder. The standard text is not stored.
CREATE TABLE "reminder_texts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"kind" text NOT NULL,
	"language" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_texts_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "reminder_texts_kind_key" UNIQUE ("administration_id", "kind", "language"),
	CONSTRAINT "reminder_texts_kind_check" CHECK ("kind" IN ('first', 'next')),
	CONSTRAINT "reminder_texts_language_check" CHECK ("language" ~ '^[a-z]{2}$'),
	CONSTRAINT "reminder_texts_subject_check" CHECK (length(btrim("subject")) BETWEEN 1 AND 200 AND "subject" !~ '[[:cntrl:]]'),
	CONSTRAINT "reminder_texts_body_check" CHECK (length(btrim("body")) BETWEEN 1 AND 5000)
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "reminder_settings" TO frugalbird_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "reminder_texts" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "reminder_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reminder_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "reminder_settings" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "reminder_texts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reminder_texts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "reminder_texts" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "reminder_settings" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "reminder_texts" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
