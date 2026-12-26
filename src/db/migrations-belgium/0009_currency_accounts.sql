-- Bank accounts and loans in a foreign currency for a Belgian administration (docs/beslissingen-belgie.md BE39). The
-- journal stays in euro; these tables keep the foreign amounts beside it. Files of a bank are still in euro only.

-- A new administration gets this account from src/core/belgium/seed-data.ts.
INSERT INTO ledger_accounts (administration_id, code, name, type, closes_at_year_end)
SELECT a.id, '655000', 'Omrekeningsverschillen vreemde valuta', 'expense', true
  FROM administrations a
 WHERE a.bookkeeping_country = 'BE'
   AND EXISTS (SELECT 1 FROM ledger_accounts l WHERE l.administration_id = a.id)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE "currency_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"currency" text NOT NULL,
	"ledger_account_id" uuid NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "currency_accounts_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "currency_accounts_ledger_account_key" UNIQUE ("administration_id", "ledger_account_id"),
	CONSTRAINT "currency_accounts_ledger_account_fk" FOREIGN KEY ("administration_id", "ledger_account_id") REFERENCES "ledger_accounts" ("administration_id", "id"),
	CONSTRAINT "currency_accounts_kind_check" CHECK ("kind" IN ('bank', 'loan')),
	CONSTRAINT "currency_accounts_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$' AND "currency" <> 'EUR')
);
--> statement-breakpoint
-- One movement or valuation. It never changes; a draft that is deleted or an entry that is reversed no longer counts.
CREATE TABLE "currency_movements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"currency_account_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"date" date NOT NULL,
	"description" text NOT NULL,
	"foreign_cents" bigint NOT NULL,
	"euro_cents" bigint NOT NULL,
	"realised_cents" bigint DEFAULT 0 NOT NULL,
	-- Foreign units per euro times 10^6, and who published it; empty when the euro amount itself is known.
	"rate_e6" bigint,
	"rate_source" text,
	-- Not a foreign key: a draft can be deleted. Empty for an opening balance that is already in the books.
	"manual_entry_id" uuid,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "currency_movements_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "currency_movements_account_fk" FOREIGN KEY ("administration_id", "currency_account_id") REFERENCES "currency_accounts" ("administration_id", "id"),
	CONSTRAINT "currency_movements_kind_check" CHECK ("kind" IN ('opening', 'movement', 'valuation')),
	CONSTRAINT "currency_movements_entry_check" CHECK (("kind" = 'opening') = ("manual_entry_id" IS NULL)),
	CONSTRAINT "currency_movements_rate_check" CHECK (("rate_e6" IS NULL AND "rate_source" IS NULL) OR ("rate_e6" > 0 AND length("rate_source") >= 2)),
	CONSTRAINT "currency_movements_valuation_check" CHECK ("kind" <> 'valuation' OR "foreign_cents" = 0)
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "currency_accounts" TO frugalbird_app;
GRANT SELECT, INSERT ON "currency_movements" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "currency_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "currency_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "currency_accounts" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "currency_movements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "currency_movements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "currency_movements" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
