-- The yearly check (docs/beslissingen-belgie.md BE32), for a Dutch and a Belgian administration.

-- Why a finding is right as it is, with who said so. It counts as long as the facts of the finding are the same.
CREATE TABLE "year_check_explanations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"year" integer NOT NULL,
	"finding_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"reason" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "year_check_explanations_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "year_check_explanations_finding_key" UNIQUE ("administration_id", "year", "finding_key"),
	CONSTRAINT "year_check_explanations_reason_check" CHECK (length("reason") BETWEEN 3 AND 1000)
);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "year_check_explanations" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "year_check_explanations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "year_check_explanations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "year_check_explanations" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
