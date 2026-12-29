-- What VIES said about the VAT number of a contact, for a Dutch and a Belgian administration (docs/beslissingen-belgie.md BE75, issue 54).
-- Kept as proof: a check is never changed or deleted. A VIES that does not answer leaves no row.
CREATE TABLE "vat_id_checks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"contact_id" uuid NOT NULL,
	"vat_id" text NOT NULL,
	"valid" boolean NOT NULL,
	"name" text,
	"address" text,
	"created_by_user_id" text NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vat_id_checks_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "vat_id_checks_contact_fk" FOREIGN KEY ("administration_id", "contact_id") REFERENCES "contacts" ("administration_id", "id")
);
CREATE INDEX "vat_id_checks_contact_idx" ON "vat_id_checks" ("administration_id", "contact_id", "checked_at");
--> statement-breakpoint
GRANT SELECT, INSERT ON "vat_id_checks" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "vat_id_checks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vat_id_checks" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "vat_id_checks" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "vat_id_checks" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
