-- Belgium beside the corrections, documents and history of Daelder's own 0037 to 0046 (docs/beslissingen-belgie.md BE116).

-- The kinds of a stored file of both countries again, after Daelder's own 0040_entry_documents.sql.
ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('purchase', 'sales_pdf', 'bank_file', 'ledger_file', 'logo', 'export', 'vat_correction', 'peppol', 'attachment'));
--> statement-breakpoint

-- A supplement stands over the quarter of a return that is closed (0042_vat_corrections.sql), so only two returns may not
-- overlap. Daelder's own index keeps the supplements apart.
CREATE OR REPLACE FUNCTION app.check_vat_return_overlap() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.kind <> 'return' THEN
    RETURN NEW;
  END IF;
  -- The lock serialises closings, so two overlapping periods cannot be inserted side by side.
  PERFORM pg_advisory_xact_lock(app.period_guard_key(NEW.administration_id));
  IF EXISTS (SELECT 1 FROM vat_returns r WHERE r.administration_id = NEW.administration_id AND r.reopened_at IS NULL AND r.kind = 'return'
              AND r.period_start <= NEW.period_end AND r.period_end >= NEW.period_start) THEN
    RAISE EXCEPTION 'There already is a VAT return that overlaps % to %', NEW.period_start, NEW.period_end USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- 0015_read_only_belgian_tables.sql of this series gave every table without one the read-only trigger, and in a new database
-- that was record_changes too. There it would refuse taking away access in a read-only administration (0039).
DROP TRIGGER IF EXISTS a_read_only ON record_changes;
--> statement-breakpoint

-- The reversal of an entry in a closed return is a correction with a supplement in the Netherlands only. In Belgium it is an
-- ordinary booking in an open period (BE16), so there is no row in vat_corrections to expect. For a Dutch administration
-- nothing changes: the rest is the function of 0045_reversal_corrects_quarter.sql.
CREATE OR REPLACE FUNCTION app.check_reversal_correction() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_vat_date date;
  v_has_3b boolean;
  v_correction vat_corrections%ROWTYPE;
  v_expected date;
  v_expected_3b date;
  v_row vat_corrections%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM administrations a WHERE a.id = NEW.administration_id AND a.bookkeeping_country = 'BE') THEN
    RETURN NULL;
  END IF;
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

-- The earlier values of what somebody sets in the tables of this series, as 0039_record_changes.sql keeps them for the others
-- (src/db/record-history.ts).
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON cars FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'created_at');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON reminder_settings FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'updated_at', 'updated_by_user_id');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON reminder_texts FOR EACH ROW EXECUTE FUNCTION app.record_change('kind,language', 'updated_at');
