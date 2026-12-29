-- The language of a sales invoice, taken from the contact (PLAN.md fase 21, B196). Everything that exists is Dutch.
-- Which languages there are is in src/core/invoice-language.ts; a new one needs no migration.

ALTER TABLE "contacts" ADD COLUMN "language" text DEFAULT 'nl' NOT NULL;
--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_language_check" CHECK ("contacts"."language" ~ '^[a-z]{2}$');
--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD COLUMN "language" text DEFAULT 'nl' NOT NULL;
--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_language_check" CHECK ("sales_invoices"."language" ~ '^[a-z]{2}$');
--> statement-breakpoint
ALTER TABLE "administrations" ADD COLUMN "invoice_footer_en" text;
