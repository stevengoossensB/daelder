-- Phase 14 (PLAN.md, B141): the checks on a year closing also run for every line of its entry. Until now they ran
-- for the closing, the entry and the division only. With SET CONSTRAINTS ALL IMMEDIATE those are done before a line
-- that follows in the same transaction, so a raw closing entry could still move other accounts. Only new lines are
-- checked; nothing that is booked changes.
CREATE FUNCTION app.check_year_closing_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_closing uuid;
  v_year int;
  v_account ledger_accounts%ROWTYPE;
  v_balance numeric;
BEGIN
  SELECT c.id, c.year INTO v_closing, v_year
    FROM journal_entries e
    JOIN fiscal_year_closings c ON c.administration_id = e.administration_id AND c.id = e.fiscal_year_closing_id
   WHERE e.administration_id = NEW.administration_id AND e.id = NEW.entry_id AND c.reopened_at IS NULL;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_account FROM ledger_accounts a WHERE a.administration_id = NEW.administration_id AND a.id = NEW.ledger_account_id;
  IF NOT v_account.closes_at_year_end AND v_account.system_role IS DISTINCT FROM 'equity' AND v_account.partner_role IS DISTINCT FROM 'capital' THEN
    RAISE EXCEPTION 'The year closing entry of % may only have lines on revenue, expense and equity accounts', v_year USING ERRCODE = 'check_violation';
  END IF;
  IF v_account.closes_at_year_end THEN
    SELECT coalesce(sum(l.amount_cents), 0) INTO v_balance
      FROM journal_lines l
      JOIN journal_entries e ON e.administration_id = l.administration_id AND e.id = l.entry_id
     WHERE l.administration_id = NEW.administration_id AND l.ledger_account_id = v_account.id AND e.date <= make_date(v_year, 12, 31);
    IF v_balance <> 0 THEN
      RAISE EXCEPTION 'After the year closing of % the result and private accounts are not 0 on 31-12', v_year USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  PERFORM app.check_profit_distribution(NEW.administration_id, v_closing);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_year_closing AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_year_closing_line();
