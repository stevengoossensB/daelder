-- A closed fiscal year also closes everything before it (B75). A year is only closed when the year before it is
-- closed or lies before the start of the bookkeeping, so an open day before a closed year lies before that start.
-- An entry there would change the balance sheet of the closed year and end up in the result of a later closing.
CREATE OR REPLACE FUNCTION app.check_full_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.assert_own_administration(NEW.administration_id);
  PERFORM pg_advisory_xact_lock_shared(app.period_guard_key(NEW.administration_id));
  IF EXISTS (SELECT 1 FROM period_locks p
             WHERE p.administration_id = NEW.administration_id AND p.kind = 'full' AND p.released_at IS NULL
               AND NEW.date BETWEEN p.start_date AND p.end_date) THEN
    RAISE EXCEPTION 'Period of % is closed', NEW.date USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM period_locks p
             WHERE p.administration_id = NEW.administration_id AND p.kind = 'full' AND p.released_at IS NULL
               AND NEW.date < p.start_date) THEN
    RAISE EXCEPTION 'Date % lies before a closed fiscal year', NEW.date USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
