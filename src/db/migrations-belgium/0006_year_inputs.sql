-- What the user fills in per financial year for a filing, because the books do not tell it (docs/beslissingen-belgie.md
-- BE34): one row per year and kind, such as the directors and valuation rules for the annual accounts. No amounts that
-- are booked: those always come from journal entries.

CREATE TABLE "year_inputs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"fiscal_year" integer NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	"updated_by_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "year_inputs_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "year_inputs_year_kind_key" UNIQUE ("administration_id", "fiscal_year", "kind"),
	CONSTRAINT "year_inputs_kind_check" CHECK ("kind" ~ '^[a-z_]{3,40}$'),
	CONSTRAINT "year_inputs_data_check" CHECK (jsonb_typeof("data") = 'object')
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "year_inputs" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "year_inputs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "year_inputs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "year_inputs" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
