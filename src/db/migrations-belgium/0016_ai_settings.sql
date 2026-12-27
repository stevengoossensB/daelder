-- Which AI reads the purchase documents of an administration, for a Dutch and a Belgian one (docs/beslissingen-belgie.md
-- BE52). No row: the settings of the server count. The key is encrypted by the app; the database never sees it.
CREATE TABLE "ai_settings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"provider" text NOT NULL,
	"model" text,
	"api_key_encrypted" text,
	"api_key_last4" text,
	"updated_by_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_settings_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "ai_settings_administration_id_key" UNIQUE ("administration_id"),
	CONSTRAINT "ai_settings_provider_check" CHECK ("provider" IN ('anthropic', 'openai', 'local')),
	-- An AI has its own key, and reading on this computer keeps none.
	CONSTRAINT "ai_settings_key_check" CHECK (("provider" = 'local') = ("api_key_encrypted" IS NULL) AND ("api_key_encrypted" IS NULL) = ("api_key_last4" IS NULL)),
	CONSTRAINT "ai_settings_sealed_check" CHECK ("api_key_encrypted" LIKE 'v1.%' AND length("api_key_last4") = 4)
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "ai_settings" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "ai_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ai_settings" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "ai_settings" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
