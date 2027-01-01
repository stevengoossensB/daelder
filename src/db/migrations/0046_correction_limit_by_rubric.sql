-- Two rules on corrections and supplements that hold for every entry, also one that no booking in the app makes:
-- - the limit of EUR 1,000 for corrections that go along in a return counts all VAT in a rubric, as the app does, and not
--   only what is on the VAT accounts (B251);
-- - the closing entry of a supplement has no line with a VAT rubric: the VAT lock lets that entry through, and no return
--   would count the line (B252).
-- The functions are those of 0042 with these rules added.

CREATE OR REPLACE FUNCTION app.check_vat_supplement(p_administration_id uuid, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_s vat_returns%ROWTYPE;
  v_prior numeric;
  v_linked int;
  v_bad int;
  v_entries int;
  v_settlement numeric;
  v_rounding numeric;
  v_other int;
  v_open int;
BEGIN
  SELECT * INTO v_s FROM vat_returns WHERE administration_id = p_administration_id AND id = p_id;
  SELECT r.payable_cents INTO v_prior
    FROM vat_returns r WHERE r.administration_id = p_administration_id AND r.kind = 'return' AND r.reopened_at IS NULL
     AND r.period_start = v_s.period_start AND r.period_end = v_s.period_end;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplementary VAT return % needs the return of its quarter', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM period_locks p WHERE p.administration_id = p_administration_id AND p.vat_return_id = p_id) THEN
    RAISE EXCEPTION 'Supplementary VAT return % has no period lock', p_id USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*), count(*) FILTER (WHERE c.period_start <> v_s.period_start) INTO v_linked, v_bad
    FROM vat_corrections c WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id;
  IF v_linked = 0 OR v_bad > 0 THEN
    RAISE EXCEPTION 'Supplementary VAT return % needs corrections, all on its own quarter', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM vat_corrections c WHERE c.administration_id = p_administration_id
                AND c.period_start = v_s.period_start AND c.declared_in_vat_return_id IS NULL) THEN
    RAISE EXCEPTION 'Supplementary VAT return % must take every open correction on its quarter', p_id USING ERRCODE = 'check_violation';
  END IF;

  SELECT v_prior + coalesce(sum(s.payable_cents), 0) INTO v_prior
    FROM vat_returns s WHERE s.administration_id = p_administration_id AND s.kind = 'supplement' AND s.reopened_at IS NULL
     AND s.period_start = v_s.period_start AND s.supplement_no < v_s.supplement_no;
  IF v_s.prior_payable_cents <> v_prior THEN
    RAISE EXCEPTION 'Supplementary VAT return %: % was declared before, not %', p_id, v_prior, v_s.prior_payable_cents USING ERRCODE = 'check_violation';
  END IF;
  IF (v_s.rubrics #> '{total,roundedCents}') IS DISTINCT FROM to_jsonb(v_s.prior_payable_cents + v_s.payable_cents) THEN
    RAISE EXCEPTION 'Supplementary VAT return %: the payable amount is not the total of its rubrics minus what was declared before', p_id USING ERRCODE = 'check_violation';
  END IF;

  -- No entry is possible too: corrections that move no VAT leave nothing to book. The amounts below are 0 then.
  SELECT count(*), count(*) FILTER (WHERE e.source_type <> 'vat_return' OR e.vat_date <> v_s.period_end OR e.reverses_entry_id IS NOT NULL
                                       OR EXISTS (SELECT 1 FROM period_locks p WHERE p.administration_id = e.administration_id AND p.released_at IS NULL
                                                     AND e.date BETWEEN p.start_date AND p.end_date))
    INTO v_entries, v_bad
    FROM journal_entries e WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id;
  IF v_entries > 1 OR v_bad > 0 THEN
    RAISE EXCEPTION 'The closing entry of supplementary VAT return % must be one entry in an open period, with its VAT date on the last day of the quarter', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM journal_entries e
               JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
              WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id AND l.vat_rubric IS NOT NULL) THEN
    RAISE EXCEPTION 'The closing entry of supplementary VAT return % may not have a line with a VAT rubric', p_id USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(l.amount_cents) FILTER (WHERE a.system_role = 'vat_settlement'), 0),
         coalesce(sum(l.amount_cents) FILTER (WHERE a.system_role = 'vat_rounding'), 0),
         count(*) FILTER (WHERE coalesce(a.system_role, '') NOT IN ('vat_payable', 'vat_receivable', 'vat_settlement', 'vat_rounding'))
    INTO v_settlement, v_rounding, v_other
    FROM journal_entries e
    JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
    JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
   WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id;
  IF v_settlement <> -v_s.payable_cents THEN
    RAISE EXCEPTION 'The closing entry of supplementary VAT return % does not put its payable amount on the VAT settlement account', p_id USING ERRCODE = 'check_violation';
  END IF;
  -- The difference is rounding only, less than a euro per rubric with VAT, and there is no other account to put it on.
  IF abs(v_rounding) >= 800 OR v_other > 0 THEN
    RAISE EXCEPTION 'The closing entry of supplementary VAT return % may only leave a rounding difference below 800 cents', p_id USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO v_open FROM (
    SELECT a.id
      FROM (SELECT e.id FROM journal_entries e WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id
            UNION ALL
            SELECT c.entry_id FROM vat_corrections c WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id) e
      JOIN journal_lines l ON l.administration_id = p_administration_id AND l.entry_id = e.id
      JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
     WHERE a.system_role IN ('vat_payable', 'vat_receivable')
     GROUP BY a.id HAVING sum(l.amount_cents) <> 0) z;
  IF v_open > 0 THEN
    RAISE EXCEPTION 'After the closing of supplementary VAT return % the VAT accounts are not 0 for its corrections', p_id USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.check_vat_return(p_administration_id uuid, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_r vat_returns%ROWTYPE;
  v_entries int;
  v_bad int;
  v_settlement numeric;
  v_open numeric;
BEGIN
  SELECT * INTO v_r FROM vat_returns WHERE administration_id = p_administration_id AND id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VAT return % not found', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF v_r.reopened_at IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM vat_corrections c WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id) THEN
      RAISE EXCEPTION 'Reopening VAT return % needs its corrections to be open again', p_id USING ERRCODE = 'check_violation';
    END IF;
    IF v_r.kind = 'supplement' THEN
      PERFORM app.check_closing_reversed(p_administration_id, p_id, NULL, 'vat_return',
        (SELECT e.date FROM journal_entries e WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id AND e.reverses_entry_id IS NULL),
        v_r.period_end);
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM period_locks p
                    WHERE p.administration_id = p_administration_id AND p.kind = 'vat' AND p.vat_return_id = p_id AND p.released_at = v_r.reopened_at) THEN
      RAISE EXCEPTION 'Reopening VAT return % needs the release of its lock', p_id USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.check_closing_reversed(p_administration_id, p_id, NULL, 'vat_return', v_r.period_end);
    RETURN;
  END IF;
  IF v_r.kind = 'supplement' THEN
    PERFORM app.check_vat_supplement(p_administration_id, p_id);
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM period_locks p
                  WHERE p.administration_id = p_administration_id AND p.released_at IS NULL AND p.kind = 'vat' AND p.vat_return_id = p_id
                    AND p.start_date = v_r.period_start AND p.end_date = v_r.period_end) THEN
    RAISE EXCEPTION 'VAT return % needs the VAT lock of its period', p_id USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*), count(*) FILTER (WHERE e.source_type <> 'vat_return' OR e.date <> v_r.period_end OR e.vat_date <> v_r.period_end OR e.reverses_entry_id IS NOT NULL)
    INTO v_entries, v_bad
    FROM journal_entries e WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id;
  IF v_entries > 1 OR v_bad > 0 THEN
    RAISE EXCEPTION 'The closing entry of VAT return % must be one entry dated on the last day of its period', p_id USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(l.amount_cents), 0) INTO v_settlement
    FROM journal_entries e
    JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
    JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
   WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id AND a.system_role = 'vat_settlement';
  IF v_settlement <> -v_r.payable_cents THEN
    RAISE EXCEPTION 'The closing entry of VAT return % does not put its payable amount on the VAT settlement account', p_id USING ERRCODE = 'check_violation';
  END IF;

  -- The corrections that go along (B251): on an earlier closed quarter, all that are open on it, up to EUR 1,000 net.
  IF EXISTS (SELECT 1 FROM vat_corrections c
              WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id
                AND NOT EXISTS (SELECT 1 FROM vat_returns r WHERE r.administration_id = p_administration_id AND r.kind = 'return' AND r.reopened_at IS NULL
                                   AND r.period_start = c.period_start AND r.period_end < v_r.period_start)) THEN
    RAISE EXCEPTION 'VAT return % can only take corrections on an earlier closed quarter', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM vat_corrections c
               JOIN vat_corrections o ON o.administration_id = c.administration_id AND o.period_start = c.period_start
              WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id AND o.declared_in_vat_return_id IS NULL) THEN
    RAISE EXCEPTION 'VAT return % must take every open correction on a quarter, or none', p_id USING ERRCODE = 'check_violation';
  END IF;
  -- Net VAT (due minus input) is minus the sum of the VAT lines in a rubric, on whatever account. What is on the VAT
  -- accounts stays within the limit too.
  IF EXISTS (SELECT 1 FROM vat_corrections c
               JOIN journal_lines l ON l.administration_id = c.administration_id AND l.entry_id = c.entry_id
               JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
              WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id
              GROUP BY c.period_start
             HAVING abs(coalesce(sum(l.amount_cents) FILTER (WHERE l.vat_component = 'vat'), 0)) > 100000
                 OR abs(coalesce(sum(l.amount_cents) FILTER (WHERE a.system_role IN ('vat_payable', 'vat_receivable')), 0)) > 100000) THEN
    RAISE EXCEPTION 'VAT return % cannot take corrections of more than 100000 cents net on one quarter', p_id USING ERRCODE = 'check_violation';
  END IF;

  -- After closing, the VAT accounts are 0 for the postings of the period and the corrections that go along. VAT
  -- transfers, corrections that stay open or went elsewhere, and the entries of a supplement are left out.
  SELECT count(*) INTO v_open FROM (
    SELECT a.id
      FROM (SELECT e.id FROM journal_entries e
             WHERE e.administration_id = p_administration_id AND e.vat_date BETWEEN v_r.period_start AND v_r.period_end
               AND NOT EXISTS (SELECT 1 FROM vat_corrections c WHERE c.administration_id = p_administration_id AND c.entry_id = e.id)
               AND NOT EXISTS (SELECT 1 FROM vat_returns s WHERE s.administration_id = p_administration_id AND s.id = e.vat_return_id AND s.kind = 'supplement')
            UNION ALL
            SELECT c.entry_id FROM vat_corrections c WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id) e
      JOIN journal_lines l ON l.administration_id = p_administration_id AND l.entry_id = e.id
      JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
     WHERE a.system_role IN ('vat_payable', 'vat_receivable')
       AND NOT app.is_vat_transfer(p_administration_id, e.id)
     GROUP BY a.id HAVING sum(l.amount_cents) <> 0) z;
  IF v_open > 0 THEN
    RAISE EXCEPTION 'After the closing of VAT return % the VAT accounts are not 0 for its period', p_id USING ERRCODE = 'check_violation';
  END IF;
END $$;
