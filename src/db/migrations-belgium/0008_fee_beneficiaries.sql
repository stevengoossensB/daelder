-- Who gets a slip 281.50 (docs/beslissingen-belgie.md BE37). Personal data: apart from the contact, and it can be deleted.

CREATE TABLE "fee_beneficiaries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"contact_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"first_name" text DEFAULT '' NOT NULL,
	"street" text DEFAULT '' NOT NULL,
	"number" text DEFAULT '' NOT NULL,
	"box" text DEFAULT '' NOT NULL,
	"postal_code" text DEFAULT '' NOT NULL,
	"city" text DEFAULT '' NOT NULL,
	"country" text DEFAULT 'BE' NOT NULL,
	"national_number" text,
	"enterprise_number" text,
	"updated_by_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fee_beneficiaries_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "fee_beneficiaries_contact_key" UNIQUE ("administration_id", "contact_id"),
	CONSTRAINT "fee_beneficiaries_contact_fk" FOREIGN KEY ("administration_id", "contact_id") REFERENCES "contacts" ("administration_id", "id"),
	CONSTRAINT "fee_beneficiaries_kind_check" CHECK ("kind" IN ('individual', 'company')),
	CONSTRAINT "fee_beneficiaries_country_check" CHECK ("country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "fee_beneficiaries_national_number_check" CHECK ("national_number" IS NULL OR ("kind" = 'individual' AND "national_number" ~ '^[0-9]{11}$')),
	CONSTRAINT "fee_beneficiaries_enterprise_number_check" CHECK ("enterprise_number" IS NULL OR "enterprise_number" ~ '^[01][0-9]{9}$')
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "fee_beneficiaries" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "fee_beneficiaries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fee_beneficiaries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fee_beneficiaries" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
