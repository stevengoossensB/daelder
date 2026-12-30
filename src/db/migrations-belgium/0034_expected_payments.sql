-- Amounts the user expects on the bank account, once or every so many months, for the cash forecast of a Dutch and a Belgian
-- administration (docs/beslissingen-belgie.md BE98, issue 83). Nothing here is a booking.
CREATE TABLE "expected_payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"description" text NOT NULL,
	-- Positive comes in, negative goes out.
	"amount_cents" bigint NOT NULL,
	"first_on" date NOT NULL,
	-- Null for once.
	"interval_months" integer,
	"end_on" date,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expected_payments_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "expected_payments_description_check" CHECK (length("description") BETWEEN 1 AND 200),
	CONSTRAINT "expected_payments_amount_check" CHECK ("amount_cents" <> 0),
	CONSTRAINT "expected_payments_interval_check" CHECK ("interval_months" IS NULL OR "interval_months" BETWEEN 1 AND 60),
	CONSTRAINT "expected_payments_end_check" CHECK ("end_on" IS NULL OR "interval_months" IS NOT NULL AND "end_on" >= "first_on")
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "expected_payments" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "expected_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "expected_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "expected_payments" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "expected_payments" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
