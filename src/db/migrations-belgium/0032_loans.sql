-- The register of loans of a Belgian administration (docs/beslissingen-belgie.md BE94, issue 81). It holds what the journal does
-- not know: the schedule. The bookings stay bank bookings and memoriaal entries.
CREATE TABLE "loans" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"name" text NOT NULL,
	"lender" text NOT NULL,
	-- The day from which the register follows the loan: the day it started, or later with what was left then.
	"start_on" date NOT NULL,
	"principal_cents" bigint NOT NULL,
	-- Of the principal: what was already on the account for debts due within the year.
	"opening_short_cents" bigint DEFAULT 0 NOT NULL,
	"long_account_id" uuid NOT NULL,
	"short_account_id" uuid NOT NULL,
	"interest_account_id" uuid NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_via" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loans_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "loans_long_account_fk" FOREIGN KEY ("administration_id", "long_account_id") REFERENCES "ledger_accounts" ("administration_id", "id"),
	CONSTRAINT "loans_short_account_fk" FOREIGN KEY ("administration_id", "short_account_id") REFERENCES "ledger_accounts" ("administration_id", "id"),
	CONSTRAINT "loans_interest_account_fk" FOREIGN KEY ("administration_id", "interest_account_id") REFERENCES "ledger_accounts" ("administration_id", "id"),
	CONSTRAINT "loans_amounts_check" CHECK ("principal_cents" > 0 AND "opening_short_cents" BETWEEN 0 AND "principal_cents"),
	CONSTRAINT "loans_accounts_check" CHECK ("long_account_id" <> "short_account_id")
);
--> statement-breakpoint
-- A schedule holds from its date until the next one starts; an earlier one is never changed.
CREATE TABLE "loan_schedules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"loan_id" uuid NOT NULL,
	"from_on" date NOT NULL,
	"principal_cents" bigint NOT NULL,
	"method" text NOT NULL,
	-- In thousandths of a percent per year; null for a schedule of the lender.
	"rate_milli" integer,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_schedules_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "loan_schedules_from_key" UNIQUE ("administration_id", "loan_id", "from_on"),
	CONSTRAINT "loan_schedules_loan_fk" FOREIGN KEY ("administration_id", "loan_id") REFERENCES "loans" ("administration_id", "id") ON DELETE CASCADE,
	CONSTRAINT "loan_schedules_method_check" CHECK ("method" IN ('equal_instalments', 'equal_capital', 'at_end', 'own') AND ("method" = 'own') = ("rate_milli" IS NULL)),
	CONSTRAINT "loan_schedules_rate_check" CHECK ("rate_milli" BETWEEN 0 AND 100000),
	CONSTRAINT "loan_schedules_principal_check" CHECK ("principal_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "loan_instalments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"schedule_id" uuid NOT NULL,
	"due_on" date NOT NULL,
	"principal_cents" bigint NOT NULL,
	"interest_cents" bigint NOT NULL,
	CONSTRAINT "loan_instalments_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "loan_instalments_due_key" UNIQUE ("administration_id", "schedule_id", "due_on"),
	CONSTRAINT "loan_instalments_schedule_fk" FOREIGN KEY ("administration_id", "schedule_id") REFERENCES "loan_schedules" ("administration_id", "id") ON DELETE CASCADE,
	CONSTRAINT "loan_instalments_amounts_check" CHECK ("principal_cents" >= 0 AND "interest_cents" >= 0)
);
--> statement-breakpoint
-- Which bank booking repays which instalment; without an instalment it is an extra repayment. A reversed booking no longer counts.
CREATE TABLE "loan_payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"loan_id" uuid NOT NULL,
	"instalment_id" uuid,
	"journal_entry_id" uuid NOT NULL,
	"principal_cents" bigint NOT NULL,
	-- Of the capital: what came off the account for debts due within the year.
	"short_cents" bigint NOT NULL,
	"interest_cents" bigint NOT NULL,
	CONSTRAINT "loan_payments_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "loan_payments_entry_key" UNIQUE ("administration_id", "journal_entry_id"),
	CONSTRAINT "loan_payments_loan_fk" FOREIGN KEY ("administration_id", "loan_id") REFERENCES "loans" ("administration_id", "id"),
	CONSTRAINT "loan_payments_instalment_fk" FOREIGN KEY ("administration_id", "instalment_id") REFERENCES "loan_instalments" ("administration_id", "id"),
	CONSTRAINT "loan_payments_entry_fk" FOREIGN KEY ("administration_id", "journal_entry_id") REFERENCES "journal_entries" ("administration_id", "id"),
	CONSTRAINT "loan_payments_amounts_check" CHECK ("principal_cents" >= 0 AND "interest_cents" >= 0 AND "principal_cents" + "interest_cents" > 0 AND "short_cents" BETWEEN 0 AND "principal_cents")
);
--> statement-breakpoint
-- What the memoriaal entries at the end of a year do for a loan. It goes when its draft goes.
CREATE TABLE "loan_bookings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"loan_id" uuid NOT NULL,
	"manual_entry_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"year" integer NOT NULL,
	"amount_cents" bigint NOT NULL,
	CONSTRAINT "loan_bookings_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "loan_bookings_entry_key" UNIQUE ("administration_id", "loan_id", "manual_entry_id", "kind"),
	CONSTRAINT "loan_bookings_loan_fk" FOREIGN KEY ("administration_id", "loan_id") REFERENCES "loans" ("administration_id", "id"),
	CONSTRAINT "loan_bookings_manual_entry_fk" FOREIGN KEY ("administration_id", "manual_entry_id") REFERENCES "manual_entries" ("administration_id", "id") ON DELETE CASCADE,
	CONSTRAINT "loan_bookings_kind_check" CHECK ("kind" IN ('reclass', 'interest', 'interest_reversal')),
	CONSTRAINT "loan_bookings_amount_check" CHECK ("amount_cents" <> 0)
);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "loans" TO frugalbird_app;
GRANT SELECT, INSERT ON "loan_schedules", "loan_instalments", "loan_payments", "loan_bookings" TO frugalbird_app;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['loans', 'loan_schedules', 'loan_instalments', 'loan_payments', 'loan_bookings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id())', t);
    EXECUTE format('CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only()', t);
  END LOOP;
END $$;
--> statement-breakpoint
-- The instalments of a schedule repay its whole principal.
CREATE FUNCTION app.check_loan_schedule() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE s uuid; a uuid := NEW.administration_id;
BEGIN
  IF TG_TABLE_NAME = 'loan_schedules' THEN s := NEW.id; ELSE s := NEW.schedule_id; END IF;
  IF (SELECT x.principal_cents FROM loan_schedules x WHERE x.administration_id = a AND x.id = s)
       IS DISTINCT FROM (SELECT sum(i.principal_cents) FROM loan_instalments i WHERE i.administration_id = a AND i.schedule_id = s) THEN
    RAISE EXCEPTION 'The instalments do not add up to the loan' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER check_loan_schedule AFTER INSERT ON "loan_schedules" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_loan_schedule();
CREATE CONSTRAINT TRIGGER check_loan_schedule AFTER INSERT ON "loan_instalments" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_loan_schedule();
