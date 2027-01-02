-- A return takes along only corrections that count from a day up to the last day of its quarter (B261). Without this rule a
-- quarter that is reopened and closed again would take along a correction that was booked in a later quarter, and its
-- closing entry would settle VAT of after its own date. All or nothing (B251) is checked here over the corrections the
-- return can take. That those wait too while a later one is open on the same quarter, is a rule of the services: a
-- correction booked afterwards must not make a return that was right wrong.
-- The function check_vat_return is that of 0047 with this rule added.

-- From which day a return can take a correction: its VAT date. For the reversal of a correction not before the VAT date
-- of that correction, so that the two, which cancel each other out, stay together (B254): booked while an earlier
-- quarter is reopened, the reversal has a VAT date in that quarter.
CREATE FUNCTION app.vat_correction_counts_from(p_administration_id uuid, p_entry_id uuid) RETURNS date
  LANGUAGE sql STABLE AS $$
  SELECT greatest(e.vat_date, (SELECT o.vat_date FROM journal_entries o
                                 JOIN vat_corrections c ON c.administration_id = o.administration_id AND c.entry_id = o.id
                                WHERE o.administration_id = e.administration_id AND o.id = e.reverses_entry_id))
    FROM journal_entries e WHERE e.administration_id = p_administration_id AND e.id = p_entry_id
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.vat_correction_counts_from(uuid, uuid) TO frugalbird_app;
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

  -- The corrections that go along (B251): on an earlier closed quarter, all that are open on it with a VAT date up to
  -- the end of this one, up to EUR 1,000 net.
  IF EXISTS (SELECT 1 FROM vat_corrections c
              WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id
                AND NOT EXISTS (SELECT 1 FROM vat_returns r WHERE r.administration_id = p_administration_id AND r.kind = 'return' AND r.reopened_at IS NULL
                                   AND r.period_start = c.period_start AND r.period_end < v_r.period_start)) THEN
    RAISE EXCEPTION 'VAT return % can only take corrections on an earlier closed quarter', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM vat_corrections c
              WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id
                AND app.vat_correction_counts_from(c.administration_id, c.entry_id) > v_r.period_end) THEN
    RAISE EXCEPTION 'VAT return % cannot take a correction with a VAT date after its period', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM vat_corrections c
               JOIN vat_corrections o ON o.administration_id = c.administration_id AND o.period_start = c.period_start
              WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id AND o.declared_in_vat_return_id IS NULL
                AND app.vat_correction_counts_from(o.administration_id, o.entry_id) <= v_r.period_end) THEN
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
  -- transfers, corrections that stay open or went elsewhere, and the entries of a supplement are left out. So is
  -- imported history: the previous package filed its VAT, and the import leaves its balance on the VAT accounts.
  SELECT count(*) INTO v_open FROM (
    SELECT a.id
      FROM (SELECT e.id FROM journal_entries e
             WHERE e.administration_id = p_administration_id AND e.vat_date BETWEEN v_r.period_start AND v_r.period_end
               AND e.ledger_import_id IS NULL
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
