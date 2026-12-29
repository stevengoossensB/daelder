-- The languages an owner turned on for invoices, next to Dutch, and a footer per language (PLAN.md fase 21, B215).
-- Which languages there are is in src/core/invoice-language.ts; a new one needs no migration.

ALTER TABLE "administrations" ADD COLUMN "invoice_languages" text[] DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE "administrations" ADD COLUMN "invoice_footers" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "administrations" ADD CONSTRAINT "administrations_invoice_languages_check" CHECK (array_to_string("administrations"."invoice_languages", ',', '?') ~ '^([a-z]{2}(,[a-z]{2})*)?$' and not ('nl' = any("administrations"."invoice_languages")));
--> statement-breakpoint
ALTER TABLE "administrations" ADD CONSTRAINT "administrations_invoice_footers_check" CHECK (jsonb_typeof("administrations"."invoice_footers") = 'object');
--> statement-breakpoint
UPDATE administrations SET invoice_footers = jsonb_build_object('en', invoice_footer_en) WHERE invoice_footer_en IS NOT NULL;
--> statement-breakpoint
-- English stays on for whoever uses it already.
UPDATE administrations a SET invoice_languages = '{en}'
 WHERE a.invoice_footer_en IS NOT NULL
    OR EXISTS (SELECT 1 FROM contacts c WHERE c.administration_id = a.id AND c.language = 'en')
    OR EXISTS (SELECT 1 FROM sales_invoices i WHERE i.administration_id = a.id AND i.language = 'en')
    OR EXISTS (SELECT 1 FROM invoice_email_texts t WHERE t.administration_id = a.id AND t.language = 'en');
--> statement-breakpoint
ALTER TABLE "administrations" DROP COLUMN "invoice_footer_en";
