-- A supplement states what was declared before, so the form before it over the same quarter must have been filed
-- (docs/voorstel-suppletie.md, B252): the last supplement that counts, or else the return. Fires after
-- vat_returns_change, which takes the period guard: no other supplement comes in between. A filing date is never taken
-- away, so what holds here holds for good. Without a return the check at commit refuses the supplement (0042).
CREATE FUNCTION app.check_previous_form_filed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_filed_on date;
BEGIN
  SELECT r.filed_on INTO v_filed_on
    FROM vat_returns r
   WHERE r.administration_id = NEW.administration_id AND r.period_start = NEW.period_start AND r.reopened_at IS NULL
   ORDER BY r.supplement_no DESC NULLS LAST LIMIT 1;
  IF FOUND AND v_filed_on IS NULL THEN
    RAISE EXCEPTION 'A supplementary VAT return needs the filing date of the return or supplement before it' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER vat_returns_previous_filed BEFORE INSERT ON vat_returns
  FOR EACH ROW WHEN (NEW.kind = 'supplement') EXECUTE FUNCTION app.check_previous_form_filed();
