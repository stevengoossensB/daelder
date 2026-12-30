-- A budget per account per year, spread over the months, for a Dutch and a Belgian administration (docs/beslissingen-belgie.md
-- BE97, issue 83). A plan only: nothing here is a booking, and only the budget page reads it.
CREATE TABLE "budget_months" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"year" integer NOT NULL,
	"ledger_account_id" uuid NOT NULL,
	"month" integer NOT NULL,
	-- Positive for revenue and for costs, as in profit and loss.
	"amount_cents" bigint NOT NULL,
	CONSTRAINT "budget_months_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "budget_months_month_key" UNIQUE ("administration_id", "year", "ledger_account_id", "month"),
	-- An account that was never used can still be deleted; its plan goes with it.
	CONSTRAINT "budget_months_account_fk" FOREIGN KEY ("administration_id", "ledger_account_id") REFERENCES "ledger_accounts" ("administration_id", "id") ON DELETE CASCADE,
	CONSTRAINT "budget_months_year_check" CHECK ("year" BETWEEN 2000 AND 2999),
	CONSTRAINT "budget_months_month_check" CHECK ("month" BETWEEN 1 AND 12)
);
CREATE INDEX "budget_months_account_idx" ON "budget_months" ("administration_id", "ledger_account_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "budget_months" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "budget_months" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "budget_months" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "budget_months" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "budget_months" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
