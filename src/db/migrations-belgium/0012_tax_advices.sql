-- Tax advice about a year, written by the user or an assistant (docs/beslissingen-belgie.md BE44). A new version is a new
-- row; the app role can never change or delete one.
CREATE TABLE "tax_advices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"fiscal_year" integer NOT NULL,
	"summary" text NOT NULL,
	"assumptions" text DEFAULT '' NOT NULL,
	"recommendations" jsonb NOT NULL,
	"figures" jsonb NOT NULL,
	"provisional" boolean NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_advices_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "tax_advices_recommendations_check" CHECK (jsonb_typeof("recommendations") = 'array')
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "tax_advices" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "tax_advices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tax_advices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tax_advices" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
