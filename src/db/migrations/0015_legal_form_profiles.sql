-- A profile per legal form (PLAN.md fase 9, B106-B108). Whether a fiscal year closing brings an account to 0
-- becomes a property of the account, and the equity accounts are added when the legal form is chosen. No
-- booking, account or lock changes: every account keeps doing what it did.
ALTER TABLE "ledger_accounts" ADD COLUMN "closes_at_year_end" boolean;
--> statement-breakpoint
-- The rule until now (B32): revenue, expenses and every equity account except the one with the role equity.
UPDATE "ledger_accounts" SET "closes_at_year_end" = "type" IN ('revenue', 'expense') OR ("type" = 'equity' AND "system_role" IS DISTINCT FROM 'equity');
--> statement-breakpoint
ALTER TABLE "ledger_accounts" ALTER COLUMN "closes_at_year_end" SET NOT NULL;
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_closes_at_year_end_check" CHECK (
	CASE WHEN "type" IN ('revenue', 'expense') THEN "closes_at_year_end"
	     WHEN "type" = 'equity' THEN "system_role" IS DISTINCT FROM 'equity' OR NOT "closes_at_year_end"
	     ELSE NOT "closes_at_year_end" END);
-- The closing entry may book on the account with the role equity, so that role stays on an equity account (B62).
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_equity_role_check" CHECK ("type" = 'equity' OR "system_role" IS NULL OR "system_role" NOT IN ('equity', 'private_deposits', 'private_withdrawals'));
--> statement-breakpoint

-- ===== closes_at_year_end is fixed like the type: once there are lines, and for system accounts (0001) =====
-- One exception on system accounts, for the setup: the unused equity part of another legal form is archived and
-- gives up its role. Only before the setup is done and while nothing is booked in the administration.
CREATE OR REPLACE FUNCTION app.check_ledger_account_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.type IS DISTINCT FROM OLD.type OR NEW.system_role IS DISTINCT FROM OLD.system_role
      OR NEW.administration_id IS DISTINCT FROM OLD.administration_id)
     AND EXISTS (SELECT 1 FROM journal_lines l WHERE l.administration_id = OLD.administration_id AND l.ledger_account_id = OLD.id) THEN
    RAISE EXCEPTION 'Type and system role of account % cannot change once it has journal lines', OLD.code
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.closes_at_year_end IS DISTINCT FROM OLD.closes_at_year_end
     AND (OLD.system_role IS NOT NULL
          OR EXISTS (SELECT 1 FROM journal_lines l WHERE l.administration_id = OLD.administration_id AND l.ledger_account_id = OLD.id)) THEN
    RAISE EXCEPTION 'Whether account % closes at year end cannot change for a system account or once it has journal lines', OLD.code
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.system_role IS NOT NULL AND (NEW.system_role IS DISTINCT FROM OLD.system_role OR NEW.type IS DISTINCT FROM OLD.type)
     AND NOT (OLD.type = 'equity' AND NEW.type = OLD.type AND NEW.system_role IS NULL AND NEW.archived_at IS NOT NULL
              AND EXISTS (SELECT 1 FROM administrations a WHERE a.id = OLD.administration_id AND a.onboarded_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.administration_id = OLD.administration_id)) THEN
    RAISE EXCEPTION 'The type and system role of system account % cannot change', OLD.code USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- ===== The legal form is fixed after the setup, and once something is booked =====
CREATE FUNCTION app.check_administration_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.legal_form IS DISTINCT FROM OLD.legal_form
     AND (OLD.onboarded_at IS NOT NULL OR EXISTS (SELECT 1 FROM journal_entries e WHERE e.administration_id = OLD.id)) THEN
    RAISE EXCEPTION 'The legal form of administration % is fixed', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.onboarded_at IS NOT NULL AND NEW.onboarded_at IS NULL THEN
    RAISE EXCEPTION 'The setup of administration % is done and cannot be undone', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER administrations_update BEFORE UPDATE ON administrations
  FOR EACH ROW EXECUTE FUNCTION app.check_administration_update();
--> statement-breakpoint

-- ===== No booking before the equity accounts are there =====
-- A new administration gets them with its legal form. One from before this version has them, so there booking
-- keeps working, also when its owner did not finish the setup. Runs after journal_entries_full_lock, which
-- checks that the row is of the active administration.
CREATE FUNCTION app.check_equity_accounts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ledger_accounts a WHERE a.administration_id = NEW.administration_id AND a.system_role = 'equity') THEN
    RAISE EXCEPTION 'Administration % is not set up: it has no equity accounts yet', NEW.administration_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_set_up BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION app.check_equity_accounts();
--> statement-breakpoint

-- ===== The year closing follows the property of the account (0012, otherwise unchanged) =====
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
  -- line on an asset or liability account (X-N1, B62) or on equity that stays, like share capital (B106).
  -- Otherwise a raw closing entry could change balances in a closed or imported year, since it is the one
  -- entry that passes the full lock.
  SELECT count(*) INTO v_other
    FROM journal_entries e
    JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
    JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
   WHERE e.administration_id = p_administration_id AND e.fiscal_year_closing_id = p_id
     AND NOT a.closes_at_year_end AND a.system_role IS DISTINCT FROM 'equity';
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
