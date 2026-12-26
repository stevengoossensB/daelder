-- Phase 14 (PLAN.md, B89, B90, B138-B143): the vof and maatschap. New tables, new empty columns and wider
-- checks: no account, booking or administration changes, and every existing row still passes.

ALTER TABLE administrations DROP CONSTRAINT administrations_legal_form_check;
--> statement-breakpoint
ALTER TABLE administrations ADD CONSTRAINT administrations_legal_form_check CHECK (legal_form IN ('sole_proprietorship', 'partnership', 'private_limited'));
--> statement-breakpoint
CREATE TABLE "partners" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"profit_share_ppm" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partners_administration_id_id_key" UNIQUE("administration_id","id"),
	CONSTRAINT "partners_administration_id_position_key" UNIQUE("administration_id","position"),
	CONSTRAINT "partners_name_check" CHECK (length(btrim("partners"."name")) between 1 and 100 and "partners"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "partners_position_check" CHECK ("partners"."position" between 1 and 9),
	CONSTRAINT "partners_profit_share_check" CHECK ("partners"."profit_share_ppm" between 0 and 1000000)
);
--> statement-breakpoint
CREATE TABLE "profit_distributions" (
	"administration_id" uuid NOT NULL,
	"fiscal_year_closing_id" uuid NOT NULL,
	"partner_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	"profit_share_ppm" integer NOT NULL,
	CONSTRAINT "profit_distributions_pkey" PRIMARY KEY("administration_id","fiscal_year_closing_id","partner_id"),
	CONSTRAINT "profit_distributions_profit_share_check" CHECK ("profit_distributions"."profit_share_ppm" between 0 and 1000000)
);
--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_administration_id_administrations_id_fk" FOREIGN KEY ("administration_id") REFERENCES "public"."administrations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "profit_distributions" ADD CONSTRAINT "profit_distributions_administration_id_administrations_id_fk" FOREIGN KEY ("administration_id") REFERENCES "public"."administrations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "profit_distributions" ADD CONSTRAINT "profit_distributions_closing_fk" FOREIGN KEY ("administration_id","fiscal_year_closing_id") REFERENCES "public"."fiscal_year_closings"("administration_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "profit_distributions" ADD CONSTRAINT "profit_distributions_partner_fk" FOREIGN KEY ("administration_id","partner_id") REFERENCES "public"."partners"("administration_id","id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "partners_name_key" ON "partners" USING btree ("administration_id",lower(btrim("name")));
--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD COLUMN "partner_id" uuid;
ALTER TABLE "ledger_accounts" ADD COLUMN "partner_role" text;
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_partner_fk" FOREIGN KEY ("administration_id","partner_id") REFERENCES "public"."partners"("administration_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_partner_role_key" UNIQUE("administration_id","partner_id","partner_role");
-- Equity of one partner; only capital keeps its balance when a year is closed.
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_partner_check" CHECK (
	CASE WHEN "partner_id" IS NULL THEN "partner_role" IS NULL
	     ELSE "partner_role" IS NOT NULL AND "partner_role" IN ('capital', 'deposits', 'withdrawals', 'income_tax')
	          AND "type" = 'equity' AND "system_role" IS NULL AND "archived_at" IS NULL AND "closes_at_year_end" = ("partner_role" <> 'capital') END);
--> statement-breakpoint
ALTER TABLE "booking_rules" ADD COLUMN "partner_id" uuid;
ALTER TABLE "booking_rules" ADD CONSTRAINT "booking_rules_partner_fk" FOREIGN KEY ("administration_id","partner_id") REFERENCES "public"."partners"("administration_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "booking_rules" ADD CONSTRAINT "booking_rules_partner_check" CHECK ("partner_id" IS NULL OR "action" = 'private');
--> statement-breakpoint

ALTER TABLE partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE partners FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON partners FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
GRANT SELECT, INSERT, UPDATE ON partners TO frugalbird_app;
ALTER TABLE profit_distributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE profit_distributions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON profit_distributions FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
GRANT SELECT, INSERT ON profit_distributions TO frugalbird_app;
--> statement-breakpoint

-- ===== Partners: two to nine, together exactly 100%, each with four accounts, only in a vof or maatschap =====
CREATE FUNCTION app.check_partner_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A partner cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.id, NEW.administration_id, NEW.position) IS DISTINCT FROM (OLD.id, OLD.administration_id, OLD.position) THEN
    RAISE EXCEPTION 'The identity and position of a partner are fixed' USING ERRCODE = 'check_violation';
  END IF;
  -- One change at a time, and none during a closing: the checks at commit look at all partners together.
  PERFORM pg_advisory_xact_lock(app.period_guard_key(NEW.administration_id));
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER partners_change BEFORE INSERT OR UPDATE OR DELETE ON partners
  FOR EACH ROW EXECUTE FUNCTION app.check_partner_change();
--> statement-breakpoint
CREATE FUNCTION app.check_partners(p_administration_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_legal_form text;
  v_count int;
  v_shares bigint;
  v_incomplete int;
BEGIN
  SELECT legal_form INTO v_legal_form FROM administrations WHERE id = p_administration_id;
  SELECT count(*), coalesce(sum(profit_share_ppm), 0) INTO v_count, v_shares FROM partners WHERE administration_id = p_administration_id;
  IF v_legal_form IS DISTINCT FROM 'partnership' THEN
    IF v_count > 0 THEN
      RAISE EXCEPTION 'Only a partnership has partners' USING ERRCODE = 'check_violation';
    END IF;
    RETURN;
  END IF;
  IF v_count NOT BETWEEN 2 AND 9 THEN
    RAISE EXCEPTION 'A partnership has two to nine partners, not %', v_count USING ERRCODE = 'check_violation';
  END IF;
  IF v_shares <> 1000000 THEN
    RAISE EXCEPTION 'The profit shares of the partners add up to % ppm, not 1000000', v_shares USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO v_incomplete
    FROM partners p
   WHERE p.administration_id = p_administration_id
     AND (SELECT count(*) FROM ledger_accounts a WHERE a.administration_id = p.administration_id AND a.partner_id = p.id) <> 4;
  IF v_incomplete > 0 THEN
    RAISE EXCEPTION 'A partner misses a ledger account' USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.check_partners_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'administrations' THEN
    PERFORM app.check_partners(NEW.id);
  ELSE
    PERFORM app.check_partners(NEW.administration_id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER partners_complete AFTER INSERT OR UPDATE ON partners
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_partners_trigger();
CREATE CONSTRAINT TRIGGER administrations_partners AFTER INSERT OR UPDATE OF legal_form ON administrations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_partners_trigger();
--> statement-breakpoint

-- ===== The accounts of a partner stay theirs =====
CREATE FUNCTION app.check_partner_account_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.partner_id IS NOT NULL THEN
      RAISE EXCEPTION 'Account % belongs to a partner and cannot be deleted', OLD.code USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.partner_id, NEW.partner_role) IS DISTINCT FROM (OLD.partner_id, OLD.partner_role) THEN
    RAISE EXCEPTION 'The partner of account % is fixed', OLD.code USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER ledger_accounts_partner BEFORE UPDATE OR DELETE ON ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION app.check_partner_account_change();
--> statement-breakpoint

-- ===== The division belongs to its closing: made with it, never changed =====
CREATE FUNCTION app.check_profit_distribution_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION '% on profit_distributions is not allowed: rows are immutable', TG_OP USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM fiscal_year_closings c WHERE c.administration_id = NEW.administration_id AND c.id = NEW.fiscal_year_closing_id
                    AND c.created_xact = (pg_current_xact_id()::text)::bigint) THEN
    RAISE EXCEPTION 'A division of the result can only be made in the transaction of its fiscal year closing' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER profit_distributions_change BEFORE INSERT OR UPDATE OR DELETE ON profit_distributions
  FOR EACH ROW EXECUTE FUNCTION app.check_profit_distribution_change();
--> statement-breakpoint

-- ===== At commit: the division is exactly the result, and each partner gets exactly their part =====
CREATE FUNCTION app.check_profit_distribution(p_administration_id uuid, p_closing_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_year int;
  v_result numeric;
  v_divided numeric;
  v_partners int;
  v_rows int;
  v_shares bigint;
  v_bad int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM administrations a WHERE a.id = p_administration_id AND a.legal_form = 'partnership') THEN
    RETURN;
  END IF;
  -- A reopened closing keeps its division; its entry is reversed (check_closing_reversed).
  SELECT c.year INTO v_year FROM fiscal_year_closings c WHERE c.administration_id = p_administration_id AND c.id = p_closing_id AND c.reopened_at IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*) INTO v_partners FROM partners WHERE administration_id = p_administration_id;
  SELECT count(*), coalesce(sum(amount_cents), 0), coalesce(sum(profit_share_ppm), 0) INTO v_rows, v_divided, v_shares
    FROM profit_distributions WHERE administration_id = p_administration_id AND fiscal_year_closing_id = p_closing_id;
  IF v_rows <> v_partners THEN
    RAISE EXCEPTION 'The year closing of % needs a part of the result for every partner', v_year USING ERRCODE = 'check_violation';
  END IF;
  IF v_shares <> 1000000 THEN
    RAISE EXCEPTION 'The percentages in the division of the result of % add up to % ppm, not 1000000', v_year, v_shares USING ERRCODE = 'check_violation';
  END IF;
  -- The closing entry debits revenue and credits expenses: its sum on them is the result.
  SELECT coalesce(sum(l.amount_cents), 0) INTO v_result
    FROM journal_entries e
    JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
    JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
   WHERE e.administration_id = p_administration_id AND e.fiscal_year_closing_id = p_closing_id AND a.type IN ('revenue', 'expense');
  IF v_divided <> v_result THEN
    RAISE EXCEPTION 'The division of the result of % is % cents, but the result is %', v_year, v_divided, v_result USING ERRCODE = 'check_violation';
  END IF;
  -- Private to capital cancels out within a partner, so what the entry adds to a partner is their part. Every
  -- other equity account stays out of it.
  SELECT count(*) INTO v_bad FROM (
    SELECT a.partner_id, sum(l.amount_cents) AS moved
      FROM journal_entries e
      JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
      JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
     WHERE e.administration_id = p_administration_id AND e.fiscal_year_closing_id = p_closing_id AND a.type = 'equity'
     GROUP BY a.partner_id) m
    FULL JOIN (SELECT d.partner_id, d.amount_cents FROM profit_distributions d
                WHERE d.administration_id = p_administration_id AND d.fiscal_year_closing_id = p_closing_id) d ON d.partner_id = m.partner_id
   WHERE d.partner_id IS NULL OR coalesce(m.moved, 0) <> -d.amount_cents;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'The closing entry of % does not follow the division of the result', v_year USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.check_profit_distribution_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'fiscal_year_closings' THEN
    PERFORM app.check_profit_distribution(NEW.administration_id, NEW.id);
  ELSE
    PERFORM app.check_profit_distribution(NEW.administration_id, NEW.fiscal_year_closing_id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER fiscal_year_closings_divided AFTER INSERT ON fiscal_year_closings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_profit_distribution_trigger();
CREATE CONSTRAINT TRIGGER journal_entries_divided AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.fiscal_year_closing_id IS NOT NULL) EXECUTE FUNCTION app.check_profit_distribution_trigger();
CREATE CONSTRAINT TRIGGER profit_distributions_divided AFTER INSERT ON profit_distributions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_profit_distribution_trigger();
--> statement-breakpoint

-- ===== The year closing may book on the capital of the partners (0015, otherwise unchanged) =====
CREATE OR REPLACE FUNCTION app.check_fiscal_year_closing(p_administration_id uuid, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_c fiscal_year_closings%ROWTYPE;
  v_end date;
  v_entries int;
  v_bad int;
  v_open int;
  v_other int;
BEGIN
  SELECT * INTO v_c FROM fiscal_year_closings WHERE administration_id = p_administration_id AND id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Fiscal year closing % not found', p_id USING ERRCODE = 'check_violation';
  END IF;
  v_end := make_date(v_c.year, 12, 31);
  IF v_c.reopened_at IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM period_locks p
                    WHERE p.administration_id = p_administration_id AND p.kind = 'full' AND p.released_at = v_c.reopened_at
                      AND p.start_date = make_date(v_c.year, 1, 1) AND p.end_date = v_end) THEN
      RAISE EXCEPTION 'Reopening the year closing of % needs the release of its lock', v_c.year USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.check_closing_reversed(p_administration_id, NULL, p_id, 'year_close', v_end);
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM period_locks p
                  WHERE p.administration_id = p_administration_id AND p.released_at IS NULL AND p.kind = 'full'
                    AND make_date(v_c.year, 1, 1) BETWEEN p.start_date AND p.end_date
                    AND v_end BETWEEN p.start_date AND p.end_date) THEN
    RAISE EXCEPTION 'The year closing of % needs a full lock of the year', v_c.year USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*), count(*) FILTER (WHERE e.source_type <> 'year_close' OR e.date <> v_end OR e.reverses_entry_id IS NOT NULL)
    INTO v_entries, v_bad
    FROM journal_entries e WHERE e.administration_id = p_administration_id AND e.fiscal_year_closing_id = p_id;
  IF v_entries > 1 OR v_bad > 0 THEN
    RAISE EXCEPTION 'The year closing entry of % must be one entry dated 31-12', v_c.year USING ERRCODE = 'check_violation';
  END IF;
  -- The closing entry only moves the accounts that close at year end to the account with the role equity: no
  -- line on an asset or liability account (X-N1, B62) or on equity that stays, like share capital (B106), except the
  -- capital of a partner, which gets their part of the result (B141).
  -- Otherwise a raw closing entry could change balances in a closed or imported year, since it is the one
  -- entry that passes the full lock.
  SELECT count(*) INTO v_other
    FROM journal_entries e
    JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
    JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
   WHERE e.administration_id = p_administration_id AND e.fiscal_year_closing_id = p_id
     AND NOT a.closes_at_year_end AND a.system_role IS DISTINCT FROM 'equity' AND a.partner_role IS DISTINCT FROM 'capital';
  IF v_other > 0 THEN
    RAISE EXCEPTION 'The year closing entry of % may only have lines on revenue, expense and equity accounts', v_c.year USING ERRCODE = 'check_violation';
  END IF;
  -- Every account that closes at year end is 0 on 31-12 (B32, B106).
  SELECT count(*) INTO v_open FROM (
    SELECT a.id
      FROM journal_entries e
      JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
      JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
     WHERE e.administration_id = p_administration_id AND e.date <= v_end
       AND a.closes_at_year_end
     GROUP BY a.id HAVING sum(l.amount_cents) <> 0) z;
  IF v_open > 0 THEN
    RAISE EXCEPTION 'After the year closing of % the result and private accounts are not 0 on 31-12', v_c.year USING ERRCODE = 'check_violation';
  END IF;
END $$;
