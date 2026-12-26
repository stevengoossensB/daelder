-- Costs and income spread over two years, for a Belgian administration (docs/beslissingen-belgie.md BE31).

-- The two memoriaal entries of one accrual belong together: made, made final, reversed and deleted as a pair.
CREATE TABLE "accruals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"source_entry_id" uuid NOT NULL,
	"ledger_account_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"year" integer NOT NULL,
	"amount_cents" bigint NOT NULL,
	"first_manual_entry_id" uuid NOT NULL,
	"second_manual_entry_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accruals_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "accruals_first_entry_key" UNIQUE ("administration_id", "first_manual_entry_id"),
	CONSTRAINT "accruals_second_entry_key" UNIQUE ("administration_id", "second_manual_entry_id"),
	CONSTRAINT "accruals_source_entry_fk" FOREIGN KEY ("administration_id", "source_entry_id") REFERENCES "journal_entries" ("administration_id", "id"),
	CONSTRAINT "accruals_ledger_account_fk" FOREIGN KEY ("administration_id", "ledger_account_id") REFERENCES "ledger_accounts" ("administration_id", "id"),
	CONSTRAINT "accruals_first_entry_fk" FOREIGN KEY ("administration_id", "first_manual_entry_id") REFERENCES "manual_entries" ("administration_id", "id"),
	CONSTRAINT "accruals_second_entry_fk" FOREIGN KEY ("administration_id", "second_manual_entry_id") REFERENCES "manual_entries" ("administration_id", "id"),
	CONSTRAINT "accruals_direction_check" CHECK ("direction" IN ('next', 'previous')),
	CONSTRAINT "accruals_amount_check" CHECK ("amount_cents" > 0)
);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "accruals" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "accruals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accruals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accruals" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
