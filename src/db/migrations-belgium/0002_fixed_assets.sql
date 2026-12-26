-- The register of fixed assets for a Belgian administration (docs/beslissingen-belgie.md BE30). Nothing changes for a
-- Dutch administration: its register stays empty and its chart stays the same.

-- ===== Accounts that the standard chart did not have yet =====
-- A new administration gets them from src/core/belgium/seed-data.ts. An account that is already there stays as it is.
INSERT INTO ledger_accounts (administration_id, code, name, type, closes_at_year_end)
SELECT a.id, n.code, n.name, n.type, n.type IN ('revenue', 'expense')
  FROM administrations a
 CROSS JOIN (VALUES
   ('211009', 'Afschrijvingen op software en licenties', 'asset'),
   ('491000', 'Verkregen opbrengsten', 'asset'),
   ('641000', 'Minderwaarden op de courante realisatie van vaste activa', 'expense'),
   ('741000', 'Meerwaarden op de courante realisatie van materiële vaste activa', 'revenue')
 ) AS n (code, name, type)
 WHERE a.bookkeeping_country = 'BE'
   AND EXISTS (SELECT 1 FROM ledger_accounts l WHERE l.administration_id = a.id)
ON CONFLICT DO NOTHING;
--> statement-breakpoint

CREATE TABLE "fixed_assets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"name" text NOT NULL,
	"purchase_document_id" uuid,
	"asset_account_id" uuid NOT NULL,
	"depreciation_account_id" uuid NOT NULL,
	"expense_account_id" uuid NOT NULL,
	"cost_cents" bigint NOT NULL,
	"residual_cents" bigint DEFAULT 0 NOT NULL,
	"in_use_on" date NOT NULL,
	"life_months" integer,
	"rate_bps" integer,
	"first_year" text DEFAULT 'pro_rata' NOT NULL,
	"opening_depreciated_cents" bigint DEFAULT 0 NOT NULL,
	"opening_year" integer,
	"created_by_user_id" text,
	"created_via" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixed_assets_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "fixed_assets_purchase_document_fk" FOREIGN KEY ("administration_id", "purchase_document_id") REFERENCES "purchase_documents" ("administration_id", "id"),
	CONSTRAINT "fixed_assets_asset_account_fk" FOREIGN KEY ("administration_id", "asset_account_id") REFERENCES "ledger_accounts" ("administration_id", "id"),
	CONSTRAINT "fixed_assets_depreciation_account_fk" FOREIGN KEY ("administration_id", "depreciation_account_id") REFERENCES "ledger_accounts" ("administration_id", "id"),
	CONSTRAINT "fixed_assets_expense_account_fk" FOREIGN KEY ("administration_id", "expense_account_id") REFERENCES "ledger_accounts" ("administration_id", "id"),
	CONSTRAINT "fixed_assets_amounts_check" CHECK ("cost_cents" > 0 AND "residual_cents" >= 0 AND "residual_cents" < "cost_cents" AND "opening_depreciated_cents" >= 0 AND "opening_depreciated_cents" <= "cost_cents" - "residual_cents"),
	CONSTRAINT "fixed_assets_life_or_rate_check" CHECK (("life_months" IS NULL) <> ("rate_bps" IS NULL)),
	CONSTRAINT "fixed_assets_opening_check" CHECK ("opening_year" IS NOT NULL OR "opening_depreciated_cents" = 0),
	CONSTRAINT "fixed_assets_first_year_check" CHECK ("first_year" IN ('pro_rata', 'full'))
);
--> statement-breakpoint
-- Which memoriaal books which part: the depreciation of a year, or the sale or scrapping. It goes when its draft goes.
CREATE TABLE "fixed_asset_bookings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"fixed_asset_id" uuid NOT NULL,
	"manual_entry_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"year" integer NOT NULL,
	"amount_cents" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixed_asset_bookings_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "fixed_asset_bookings_entry_key" UNIQUE ("administration_id", "fixed_asset_id", "manual_entry_id"),
	CONSTRAINT "fixed_asset_bookings_asset_fk" FOREIGN KEY ("administration_id", "fixed_asset_id") REFERENCES "fixed_assets" ("administration_id", "id"),
	CONSTRAINT "fixed_asset_bookings_manual_entry_fk" FOREIGN KEY ("administration_id", "manual_entry_id") REFERENCES "manual_entries" ("administration_id", "id") ON DELETE CASCADE,
	CONSTRAINT "fixed_asset_bookings_kind_check" CHECK ("kind" IN ('depreciation', 'sale', 'scrapping')),
	CONSTRAINT "fixed_asset_bookings_amount_check" CHECK ("amount_cents" >= 0)
);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "fixed_assets" TO frugalbird_app;
GRANT SELECT, INSERT ON "fixed_asset_bookings" TO frugalbird_app;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fixed_assets', 'fixed_asset_bookings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id())', t);
  END LOOP;
END $$;
