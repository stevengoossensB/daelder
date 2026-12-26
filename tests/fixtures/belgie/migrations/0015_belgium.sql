-- Belgium as a second country next to the Netherlands (docs/beslissingen.md BE1-BE17). The country is a
-- property of the administration. Existing administrations are Dutch and nothing changes for them: the
-- new columns have a default, and every check keeps accepting exactly what it accepted for the Netherlands.

-- ===== Administrations and contacts =====
ALTER TABLE "administrations" ADD COLUMN "bookkeeping_country" text DEFAULT 'NL' NOT NULL, ADD COLUMN "enterprise_number" text;
ALTER TABLE "administrations" ADD CONSTRAINT "administrations_bookkeeping_country_check" CHECK ("bookkeeping_country" in ('NL', 'BE'));
ALTER TABLE "administrations" ADD CONSTRAINT "administrations_enterprise_number_check" CHECK ("enterprise_number" is null or "enterprise_number" ~ '^[01][0-9]{9}$');
-- Monthly returns and companies exist for Belgium only.
ALTER TABLE "administrations" DROP CONSTRAINT "administrations_vat_period_check";
ALTER TABLE "administrations" ADD CONSTRAINT "administrations_vat_period_check" CHECK ("vat_period" = 'quarter' or ("vat_period" = 'month' and "bookkeeping_country" = 'BE'));
ALTER TABLE "administrations" DROP CONSTRAINT "administrations_legal_form_check";
ALTER TABLE "administrations" ADD CONSTRAINT "administrations_legal_form_check" CHECK ("legal_form" = 'sole_proprietorship' or ("legal_form" = 'company' and "bookkeeping_country" = 'BE'));
ALTER TABLE "contacts" ADD COLUMN "enterprise_number" text;
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_enterprise_number_check" CHECK ("enterprise_number" is null or "enterprise_number" ~ '^[01][0-9]{9}$');
--> statement-breakpoint

-- ===== VAT codes: Dutch rubrics or Belgian grids, and partly deductible VAT =====
ALTER TABLE "vat_codes" ADD COLUMN "deductible_bps" integer DEFAULT 10000 NOT NULL;
ALTER TABLE "vat_codes" DROP CONSTRAINT "vat_codes_rubric_check";
ALTER TABLE "vat_codes" DROP CONSTRAINT "vat_codes_mapping_check";
-- The first half is the Netherlands (0001), the second half Belgium.
ALTER TABLE "vat_codes" ADD CONSTRAINT "vat_codes_mapping_check" CHECK (coalesce(("deductible_bps" = 10000 and (("direction" = 'sales' and "deduction_rubric" is null and "mechanism" <> 'reverse_charge'
          and ("base_rubric" is null or "base_rubric" in ('1a','1b','1c','1d','1e','3a','3b','3c'))
          and (("mechanism" = 'charged' and "rate_bps" > 0 and "vat_rubric" in ('1a','1b','1c','1d') and "base_rubric" = "vat_rubric")
               or ("mechanism" = 'none' and "vat_rubric" is null)))
        or ("direction" = 'purchase' and (
             ("mechanism" = 'charged' and "rate_bps" > 0 and "base_rubric" is null and "vat_rubric" is null and "deduction_rubric" = '5b')
          or ("mechanism" = 'reverse_charge' and "base_rubric" in ('2a','4a','4b') and "vat_rubric" = "base_rubric" and "deduction_rubric" = '5b')
          or ("mechanism" = 'none' and "base_rubric" is null and "vat_rubric" is null and "deduction_rubric" is null)))))
        or ("direction" = 'sales' and "deduction_rubric" is null and "deductible_bps" = 10000 and (
             ("mechanism" = 'charged' and "vat_rubric" = '54' and ("rate_bps", "base_rubric") in ((600, '01'), (1200, '02'), (2100, '03')))
          or ("mechanism" = 'none' and "vat_rubric" is null and ("base_rubric" is null or "base_rubric" in ('00','44','45','46','47')))))
        or ("direction" = 'purchase' and "deductible_bps" between 0 and 10000 and (
             ("mechanism" = 'charged' and "rate_bps" > 0 and "base_rubric" = 'IN' and "vat_rubric" is null and "deduction_rubric" = '59')
          or ("mechanism" = 'reverse_charge' and ("base_rubric", "vat_rubric") in (('86', '55'), ('87', '56'), ('87', '57'), ('88', '55')) and "deduction_rubric" = '59')
          or ("mechanism" = 'none' and "deductible_bps" = 10000 and ("base_rubric" is null or "base_rubric" = 'IN') and "vat_rubric" is null and "deduction_rubric" is null))), false));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.check_vat_code_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.rate_bps, NEW.mechanism, NEW.direction, NEW.base_rubric, NEW.vat_rubric, NEW.deduction_rubric, NEW.deductible_bps, NEW.period_basis, NEW.administration_id)
       IS DISTINCT FROM
     (OLD.rate_bps, OLD.mechanism, OLD.direction, OLD.base_rubric, OLD.vat_rubric, OLD.deduction_rubric, OLD.deductible_bps, OLD.period_basis, OLD.administration_id)
     AND EXISTS (SELECT 1 FROM journal_lines l WHERE l.administration_id = OLD.administration_id AND l.vat_code_id = OLD.id) THEN
    RAISE EXCEPTION 'VAT code % is in use: a new rate or mapping is a new code', OLD.code USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- A VAT code has the rubrics of the country of its administration.
CREATE FUNCTION app.check_vat_code_country() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_country text;
  v_rubric text := coalesce(NEW.base_rubric, NEW.vat_rubric, NEW.deduction_rubric);
BEGIN
  IF v_rubric IS NULL THEN RETURN NEW; END IF;
  SELECT bookkeeping_country INTO v_country FROM administrations WHERE id = NEW.administration_id;
  IF (v_country = 'NL') IS DISTINCT FROM (v_rubric IN ('1a','1b','1c','1d','1e','2a','3a','3b','3c','4a','4b','5b')) THEN
    RAISE EXCEPTION 'VAT code % has a rubric of another country', NEW.code USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER vat_codes_country BEFORE INSERT OR UPDATE ON vat_codes
  FOR EACH ROW EXECUTE FUNCTION app.check_vat_code_country();
--> statement-breakpoint

-- ===== Journal lines: the tags of src/core/vat.ts =====
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_rubric_values_check";
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_component_rubric_check";
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_component_rubric_check" CHECK (coalesce("vat_component" is null
        or ("vat_component" = 'base' and "vat_rubric" in ('1a','1b','1c','1d','1e','2a','3a','3b','3c','4a','4b'))
        or ("vat_component" = 'vat' and "vat_rubric" in ('1a','1b','1c','1d','2a','4a','4b','5b'))
        or ("vat_component" = 'base' and "vat_rubric" in ('00','01','02','03','44','45','46','47','48','49','IN','86','87','88','INC','86C','87C','88C'))
        or ("vat_component" = 'vat' and "vat_rubric" in ('54','55','56','57','59','61','62','63','64')), false));
--> statement-breakpoint
-- The tag of the same amount on a credit note: creditNoteRubric in src/core/vat.ts is the same rule.
CREATE FUNCTION app.credit_note_rubric(p_direction text, p_mechanism text, p_rubric text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_rubric IS NULL THEN NULL
    -- The Dutch return nets a credit note in the rubric of the invoice.
    WHEN p_rubric IN ('1a','1b','1c','1d','1e','2a','3a','3b','3c','4a','4b','5b') THEN p_rubric
    WHEN p_direction = 'sales' THEN CASE WHEN p_rubric = '54' THEN '64' WHEN p_rubric IN ('44', '46') THEN '48' ELSE '49' END
    WHEN p_rubric = 'IN' THEN 'INC'
    WHEN p_rubric IN ('86', '87', '88') THEN p_rubric || 'C'
    WHEN p_rubric = '59' AND p_mechanism <> 'reverse_charge' THEN '63'
    ELSE '62'
  END
$$;
GRANT EXECUTE ON FUNCTION app.credit_note_rubric(text, text, text) TO frugalbird_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.check_line_same_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE xact bigint;
BEGIN
  IF NEW.vat_rubric IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM vat_codes c
        WHERE c.administration_id = NEW.administration_id AND c.id = NEW.vat_code_id
          AND ((NEW.vat_component = 'base'
                AND (NEW.vat_rubric IN (c.base_rubric, app.credit_note_rubric(c.direction, c.mechanism, c.base_rubric))
                  -- The non-deductible VAT of a reverse-charge purchase.
                  OR (c.direction = 'purchase' AND c.base_rubric IN ('86', '87', '88') AND NEW.vat_rubric IN ('IN', 'INC'))))
            OR (NEW.vat_component = 'vat'
                AND NEW.vat_rubric IN (c.vat_rubric, c.deduction_rubric,
                                       app.credit_note_rubric(c.direction, c.mechanism, c.vat_rubric),
                                       app.credit_note_rubric(c.direction, c.mechanism, c.deduction_rubric))))) THEN
    RAISE EXCEPTION 'Rubric % (%) does not belong to the VAT code of the line', NEW.vat_rubric, NEW.vat_component
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT e.created_xact INTO xact FROM journal_entries e
   WHERE e.administration_id = NEW.administration_id AND e.id = NEW.entry_id;
  IF xact IS DISTINCT FROM (pg_current_xact_id()::text)::bigint THEN
    RAISE EXCEPTION 'Lines can only be added in the transaction that created entry %', NEW.entry_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- ===== Country and legal form: they decide the chart and the VAT codes, so they are fixed once booked =====
-- The first setup can still choose. The standard accounts and VAT codes then make way for those of the
-- choice, which src/db/seed.ts adds in the same transaction.
CREATE FUNCTION app.replace_standard_chart() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM journal_entries e WHERE e.administration_id = NEW.id) THEN
    RAISE EXCEPTION 'The country and legal form cannot change once there are journal entries' USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM ledger_accounts WHERE administration_id = NEW.id;
  DELETE FROM vat_codes WHERE administration_id = NEW.id;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER administrations_replace_standard_chart AFTER UPDATE ON administrations
  FOR EACH ROW WHEN (NEW.bookkeeping_country IS DISTINCT FROM OLD.bookkeeping_country OR NEW.legal_form IS DISTINCT FROM OLD.legal_form)
  EXECUTE FUNCTION app.replace_standard_chart();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.check_ledger_account_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Only app.replace_standard_chart (a trigger, so depth 2) may delete a system account.
  IF OLD.system_role IS NOT NULL AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'Account % has a system role and cannot be deleted', OLD.code USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint

-- ===== VAT returns: a whole month or quarter, and no two that overlap =====
ALTER TABLE "vat_returns" ADD CONSTRAINT "vat_returns_period_check" CHECK (
	extract(day from "period_start") = 1
	and ("period_end" = ("period_start" + interval '1 month' - interval '1 day')::date
	  or ("period_end" = ("period_start" + interval '3 months' - interval '1 day')::date and extract(month from "period_start") in (1, 4, 7, 10))));
--> statement-breakpoint
CREATE FUNCTION app.check_vat_return_overlap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- The lock serialises closings, so two overlapping periods cannot be inserted side by side.
  PERFORM pg_advisory_xact_lock(app.period_guard_key(NEW.administration_id));
  IF EXISTS (SELECT 1 FROM vat_returns r WHERE r.administration_id = NEW.administration_id AND r.reopened_at IS NULL
              AND r.period_start <= NEW.period_end AND r.period_end >= NEW.period_start) THEN
    RAISE EXCEPTION 'There already is a VAT return that overlaps % to %', NEW.period_start, NEW.period_end USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER vat_returns_overlap BEFORE INSERT ON vat_returns
  FOR EACH ROW EXECUTE FUNCTION app.check_vat_return_overlap();
--> statement-breakpoint

-- ===== Year closing per legal form (0012, plus: a company keeps its capital and reserves) =====
CREATE OR REPLACE FUNCTION app.check_fiscal_year_closing(p_administration_id uuid, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_c fiscal_year_closings%ROWTYPE;
  v_end date;
  v_entries int;
  v_bad int;
  v_open int;
  v_other int;
  v_legal_form text;
BEGIN
  SELECT legal_form INTO v_legal_form FROM administrations WHERE id = p_administration_id;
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
  -- The closing entry only moves the result and the private accounts to equity: no line on an asset or
  -- liability account (X-N1, B62). Otherwise a raw closing entry could change balances in a closed or
  -- imported year, since it is the one entry that passes the full lock.
  SELECT count(*) INTO v_other
    FROM journal_entries e
    JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
    JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
   WHERE e.administration_id = p_administration_id AND e.fiscal_year_closing_id = p_id
     AND (a.type NOT IN ('revenue', 'expense', 'equity')
          OR (v_legal_form = 'company' AND a.type = 'equity' AND a.system_role IS DISTINCT FROM 'equity'));
  IF v_other > 0 THEN
    RAISE EXCEPTION 'The year closing entry of % may only have lines on revenue, expense and equity accounts', v_c.year USING ERRCODE = 'check_violation';
  END IF;
  -- The result accounts are 0 on 31-12, and the private accounts of a sole proprietorship too. A company
  -- keeps its capital and reserves (BE7).
  SELECT count(*) INTO v_open FROM (
    SELECT a.id
      FROM journal_entries e
      JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
      JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
     WHERE e.administration_id = p_administration_id AND e.date <= v_end
       AND (a.type IN ('revenue', 'expense') OR (v_legal_form = 'sole_proprietorship' AND a.type = 'equity' AND a.system_role IS DISTINCT FROM 'equity'))
     GROUP BY a.id HAVING sum(l.amount_cents) <> 0) z;
  IF v_open > 0 THEN
    RAISE EXCEPTION 'After the year closing of % the result and private accounts are not 0 on 31-12', v_c.year USING ERRCODE = 'check_violation';
  END IF;
END $$;
