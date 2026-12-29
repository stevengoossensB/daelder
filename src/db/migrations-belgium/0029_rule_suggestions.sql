-- The booking rules that the app suggested and the user did not want, for a Dutch and a Belgian administration (docs/beslissingen-belgie.md BE76, issue 55).
-- The value is stored as the rules compare it, so that a suggestion cannot come back in another spelling.
CREATE TABLE "dismissed_rule_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"match_field" text NOT NULL,
	"match_value" text NOT NULL,
	"direction" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dismissed_rule_suggestions_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "dismissed_rule_suggestions_value_key" UNIQUE ("administration_id", "match_field", "match_value", "direction"),
	CONSTRAINT "dismissed_rule_suggestions_field_check" CHECK ("match_field" IN ('counterparty_iban', 'counterparty_name')),
	CONSTRAINT "dismissed_rule_suggestions_direction_check" CHECK ("direction" IN ('in', 'out'))
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "dismissed_rule_suggestions" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "dismissed_rule_suggestions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dismissed_rule_suggestions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "dismissed_rule_suggestions" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "dismissed_rule_suggestions" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
