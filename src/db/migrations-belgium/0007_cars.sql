-- The cars of a Belgian company, for the part of their costs that is deductible (docs/beslissingen-belgie.md BE35).

CREATE TABLE "cars" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"name" text NOT NULL,
	"van" boolean DEFAULT false NOT NULL,
	"fuel" text NOT NULL,
	"co2" integer,
	"ordered_on" date NOT NULL,
	"in_use_from" date NOT NULL,
	"in_use_until" date,
	"fixed_asset_id" uuid,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cars_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "cars_fixed_asset_key" UNIQUE ("administration_id", "fixed_asset_id"),
	CONSTRAINT "cars_fixed_asset_fk" FOREIGN KEY ("administration_id", "fixed_asset_id") REFERENCES "fixed_assets" ("administration_id", "id"),
	CONSTRAINT "cars_fuel_check" CHECK ("fuel" IN ('electric', 'diesel', 'petrol', 'cng', 'hybrid', 'plugin_hybrid')),
	CONSTRAINT "cars_co2_check" CHECK ("co2" BETWEEN 0 AND 1000),
	CONSTRAINT "cars_dates_check" CHECK ("in_use_until" IS NULL OR "in_use_until" >= "in_use_from")
);
--> statement-breakpoint
-- The car a booked cost belongs to, when the user chose one. The journal line itself never changes.
CREATE TABLE "car_costs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"journal_line_id" uuid NOT NULL,
	"car_id" uuid NOT NULL,
	"fuel" boolean DEFAULT false NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "car_costs_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "car_costs_line_key" UNIQUE ("administration_id", "journal_line_id"),
	CONSTRAINT "car_costs_line_fk" FOREIGN KEY ("administration_id", "journal_line_id") REFERENCES "journal_lines" ("administration_id", "id"),
	CONSTRAINT "car_costs_car_fk" FOREIGN KEY ("administration_id", "car_id") REFERENCES "cars" ("administration_id", "id")
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "cars" TO frugalbird_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "car_costs" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "cars" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cars" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cars" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "car_costs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "car_costs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "car_costs" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
