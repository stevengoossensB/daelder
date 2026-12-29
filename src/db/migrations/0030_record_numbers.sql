-- Numbers for customers and products (PLAN.md fase 21, B197). Off for everybody until an owner turns them on.
-- The first number is text, because its leading zeros set the length; null means no automatic numbers.

ALTER TABLE "contacts" ADD COLUMN "customer_number" text;
--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_customer_number_check" CHECK ("contacts"."customer_number" is null or length("contacts"."customer_number") between 1 and 30);
--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_customer_number_key" ON "contacts" USING btree ("administration_id", lower("customer_number"));
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "product_number" text;
--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_product_number_check" CHECK ("products"."product_number" is null or length("products"."product_number") between 1 and 30);
--> statement-breakpoint
CREATE UNIQUE INDEX "products_product_number_key" ON "products" USING btree ("administration_id", lower("product_number"));
--> statement-breakpoint
ALTER TABLE "administrations" ADD COLUMN "customer_number_prefix" text DEFAULT 'K' NOT NULL;
--> statement-breakpoint
ALTER TABLE "administrations" ADD COLUMN "customer_number_start" text;
--> statement-breakpoint
ALTER TABLE "administrations" ADD COLUMN "product_number_prefix" text DEFAULT 'P' NOT NULL;
--> statement-breakpoint
ALTER TABLE "administrations" ADD COLUMN "product_number_start" text;
--> statement-breakpoint
ALTER TABLE "administrations" ADD COLUMN "customer_number_on_invoice" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "administrations" ADD CONSTRAINT "administrations_number_start_check" CHECK (("administrations"."customer_number_start" is null or "administrations"."customer_number_start" ~ '^[0-9]{1,9}$') and ("administrations"."product_number_start" is null or "administrations"."product_number_start" ~ '^[0-9]{1,9}$'));
--> statement-breakpoint
ALTER TABLE "number_sequences" DROP CONSTRAINT "number_sequences_kind_check";
--> statement-breakpoint
ALTER TABLE "number_sequences" ADD CONSTRAINT "number_sequences_kind_check" CHECK ("number_sequences"."kind" in ('sales_invoice', 'journal_entry', 'customer', 'product'));
