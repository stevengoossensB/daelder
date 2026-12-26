-- Reading a random sample of booked purchase documents again (docs/beslissingen-belgie.md BE43). Only findings; a booking
-- never changes.
CREATE TABLE "document_reviews" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"fiscal_year" integer NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"seed" bigint NOT NULL,
	"universe_size" integer NOT NULL,
	"sample_size" integer NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_reviews_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "document_reviews_sample_check" CHECK ("sample_size" BETWEEN 1 AND "universe_size")
);
--> statement-breakpoint
CREATE TABLE "document_review_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"document_review_id" uuid NOT NULL,
	"purchase_document_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"input_tokens" integer,
	"output_tokens" integer,
	CONSTRAINT "document_review_items_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "document_review_items_document_key" UNIQUE ("administration_id", "document_review_id", "purchase_document_id"),
	CONSTRAINT "document_review_items_review_fk" FOREIGN KEY ("administration_id", "document_review_id") REFERENCES "document_reviews" ("administration_id", "id"),
	CONSTRAINT "document_review_items_purchase_fk" FOREIGN KEY ("administration_id", "purchase_document_id") REFERENCES "purchase_documents" ("administration_id", "id"),
	CONSTRAINT "document_review_items_status_check" CHECK ("status" IN ('pending', 'ok', 'doubt', 'unreadable'))
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "document_reviews" TO frugalbird_app;
GRANT SELECT, INSERT, UPDATE ON "document_review_items" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "document_reviews" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_reviews" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "document_reviews" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "document_review_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_review_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "document_review_items" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
