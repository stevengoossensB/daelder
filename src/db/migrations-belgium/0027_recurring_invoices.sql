-- Recurring sales invoices, prepared as drafts, for a Dutch and a Belgian administration (docs/beslissingen-belgie.md BE74, issue 53).
CREATE TABLE "recurring_invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"contact_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"interval_months" integer NOT NULL,
	"day" integer NOT NULL,
	"next_date" date NOT NULL,
	"end_date" date,
	"reference" text,
	"notes" text,
	"language" text NOT NULL,
	"problem" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_invoices_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "recurring_invoices_contact_fk" FOREIGN KEY ("administration_id", "contact_id") REFERENCES "contacts" ("administration_id", "id"),
	CONSTRAINT "recurring_invoices_status_check" CHECK ("status" IN ('active', 'paused', 'stopped')),
	CONSTRAINT "recurring_invoices_interval_check" CHECK ("interval_months" BETWEEN 1 AND 60),
	CONSTRAINT "recurring_invoices_day_check" CHECK ("day" BETWEEN 1 AND 31),
	CONSTRAINT "recurring_invoices_language_check" CHECK ("language" ~ '^[a-z]{2}$')
);
--> statement-breakpoint
CREATE TABLE "recurring_invoice_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"recurring_invoice_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"product_id" uuid,
	"description" text NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"unit_price_cents" bigint NOT NULL,
	"vat_code_id" uuid NOT NULL,
	"revenue_account_id" uuid NOT NULL,
	CONSTRAINT "recurring_invoice_lines_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "recurring_invoice_lines_position_key" UNIQUE ("recurring_invoice_id", "position"),
	CONSTRAINT "recurring_invoice_lines_recurring_fk" FOREIGN KEY ("administration_id", "recurring_invoice_id") REFERENCES "recurring_invoices" ("administration_id", "id"),
	CONSTRAINT "recurring_invoice_lines_product_fk" FOREIGN KEY ("administration_id", "product_id") REFERENCES "products" ("administration_id", "id"),
	CONSTRAINT "recurring_invoice_lines_vat_code_fk" FOREIGN KEY ("administration_id", "vat_code_id") REFERENCES "vat_codes" ("administration_id", "id"),
	CONSTRAINT "recurring_invoice_lines_revenue_account_fk" FOREIGN KEY ("administration_id", "revenue_account_id") REFERENCES "ledger_accounts" ("administration_id", "id")
);
--> statement-breakpoint
-- One row per period, also when its draft was deleted: that is what keeps a period from being invoiced twice.
CREATE TABLE "recurring_invoice_periods" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"recurring_invoice_id" uuid NOT NULL,
	"period_date" date NOT NULL,
	"prepared_on" date NOT NULL,
	"sales_invoice_id" uuid,
	CONSTRAINT "recurring_invoice_periods_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "recurring_invoice_periods_period_key" UNIQUE ("administration_id", "recurring_invoice_id", "period_date"),
	CONSTRAINT "recurring_invoice_periods_recurring_fk" FOREIGN KEY ("administration_id", "recurring_invoice_id") REFERENCES "recurring_invoices" ("administration_id", "id"),
	CONSTRAINT "recurring_invoice_periods_invoice_fk" FOREIGN KEY ("administration_id", "sales_invoice_id") REFERENCES "sales_invoices" ("administration_id", "id") ON DELETE SET NULL ("sales_invoice_id")
);
CREATE INDEX "recurring_invoice_periods_invoice_idx" ON "recurring_invoice_periods" ("administration_id", "sales_invoice_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "recurring_invoices" TO frugalbird_app;
GRANT SELECT, INSERT, DELETE ON "recurring_invoice_lines" TO frugalbird_app;
GRANT SELECT, INSERT ON "recurring_invoice_periods" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "recurring_invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recurring_invoices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "recurring_invoices" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "recurring_invoice_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recurring_invoice_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "recurring_invoice_lines" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "recurring_invoice_periods" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recurring_invoice_periods" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "recurring_invoice_periods" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "recurring_invoices" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "recurring_invoice_lines" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "recurring_invoice_periods" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
--> statement-breakpoint
-- Which administrations have a period that started by this date, with the owner under whose rights the round prepares the drafts.
CREATE FUNCTION app.recurring_administrations(on_date date) RETURNS TABLE (administration_id uuid, user_id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT DISTINCT ON (m.administration_id) m.administration_id, m.user_id FROM public.memberships m
     WHERE m.role = 'owner'
       AND EXISTS (SELECT 1 FROM public.recurring_invoices s WHERE s.administration_id = m.administration_id AND s.status = 'active' AND s.next_date <= on_date AND (s.end_date IS NULL OR s.next_date <= s.end_date))
       AND NOT EXISTS (SELECT 1 FROM public.read_only_administrations r WHERE r.administration_id = m.administration_id)
     ORDER BY m.administration_id, m.created_at, m.user_id
  $$;
REVOKE ALL ON FUNCTION app.recurring_administrations(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.recurring_administrations(date) TO frugalbird_app;
