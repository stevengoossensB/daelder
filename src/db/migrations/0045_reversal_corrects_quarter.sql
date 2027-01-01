-- The reversal of an entry whose VAT is in a closed return is itself a correction (docs/voorstel-suppletie.md, B254).
-- Which quarter it corrects follows from the entry it reverses:
-- - an ordinary entry with a VAT rubric: the quarter of its VAT date, when the return of that quarter is closed here;
-- - a correction that is open, or was declared in a supplement: the quarter which that correction corrects;
-- - a correction declared in the return of a later quarter: that later quarter.
-- Rubric 3b goes back to the quarter where it was. Every other reversal is no correction, such as one of an entry
-- without a rubric, or of an entry in a period that was closed elsewhere. The entries that close or reopen a VAT return or
-- a fiscal year have checks of their own (0012, 0042).

CREATE FUNCTION app.check_reversal_correction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_vat_date date;
  v_has_3b boolean;
  v_correction vat_corrections%ROWTYPE;
  v_expected date;
  v_expected_3b date;
  v_row vat_corrections%ROWTYPE;
BEGIN
  SELECT * INTO v_correction FROM vat_corrections c WHERE c.administration_id = NEW.administration_id AND c.entry_id = NEW.reverses_entry_id;
  IF FOUND THEN
    SELECT r.period_start INTO v_expected
      FROM vat_returns r WHERE r.administration_id = NEW.administration_id AND r.id = v_correction.declared_in_vat_return_id AND r.kind = 'return';
    v_expected := coalesce(v_expected, v_correction.period_start);
    v_expected_3b := v_correction.rubric_3b_period_start;
  ELSE
    SELECT e.vat_date INTO v_vat_date FROM journal_entries e WHERE e.administration_id = NEW.administration_id AND e.id = NEW.reverses_entry_id;
    SELECT bool_or(l.vat_rubric = '3b') INTO v_has_3b
      FROM journal_lines l WHERE l.administration_id = NEW.administration_id AND l.entry_id = NEW.reverses_entry_id AND l.vat_rubric IS NOT NULL;
    -- Null without a line that has a rubric.
    IF v_has_3b IS NOT NULL THEN
      SELECT r.period_start INTO v_expected
        FROM vat_returns r WHERE r.administration_id = NEW.administration_id AND r.kind = 'return' AND r.reopened_at IS NULL
         AND v_vat_date BETWEEN r.period_start AND r.period_end;
      v_expected_3b := CASE WHEN v_has_3b THEN v_expected END;
    END IF;
  END IF;
  SELECT * INTO v_row FROM vat_corrections c WHERE c.administration_id = NEW.administration_id AND c.entry_id = NEW.id;
  IF v_row.period_start IS DISTINCT FROM v_expected OR v_row.rubric_3b_period_start IS DISTINCT FROM v_expected_3b THEN
    RAISE EXCEPTION 'The reversal of entry % must be a VAT correction on % with rubric 3b of %, not on % with %',
      NEW.reverses_entry_id, coalesce(v_expected::text, 'no quarter'), coalesce(v_expected_3b::text, 'no quarter'),
      coalesce(v_row.period_start::text, 'no quarter'), coalesce(v_row.rubric_3b_period_start::text, 'no quarter') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- At commit, when the correction and the lines of the entry are there. The entry holds the period guard until then
-- (app.check_full_lock), so no quarter is closed or reopened in between.
CREATE CONSTRAINT TRIGGER journal_entries_reversal_correction AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.reverses_entry_id IS NOT NULL AND NEW.vat_return_id IS NULL AND NEW.fiscal_year_closing_id IS NULL)
  EXECUTE FUNCTION app.check_reversal_correction();
