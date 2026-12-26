-- Two additions for Belgium (docs/beslissingen-belgie.md BE27, BE28). Nothing changes for a Dutch administration.

-- ===== The flat rate of 35% for the VAT on cars =====
-- A new administration gets the code from src/core/belgium/seed-data.ts. Here it is added to those that exist; the car
-- accounts keep the code they suggest until the owner chooses another. Someone's own code with this name stays as it is.
INSERT INTO vat_codes (administration_id, code, name, direction, rate_bps, mechanism, base_rubric, vat_rubric, deduction_rubric, deductible_bps, period_basis, requires_customer_vat_id)
SELECT a.id, 'I21A35', 'Aankoop 21%, btw 35% aftrekbaar (auto, forfait)', 'purchase', 2100, 'charged', 'IN', NULL, '59', 3500, 'invoice_date', false
  FROM administrations a
 WHERE a.bookkeeping_country = 'BE'
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- ===== VAT corrections in grid 61 and 62 =====
-- A correction belongs to no invoice, so there is no VAT code it could follow from: only these two grids may stand on
-- their own, as an amount of VAT in a memoriaal of a Belgian administration.
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_rubric_requires_component_and_code";
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_rubric_requires_component_and_code" CHECK (
	("vat_rubric" is null and "vat_component" is null)
	or ("vat_rubric" is not null and "vat_component" is not null and ("vat_code_id" is not null or ("vat_component" = 'vat' and "vat_rubric" in ('61', '62')))));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.check_line_same_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE xact bigint;
BEGIN
  IF NEW.vat_rubric IS NOT NULL AND NEW.vat_code_id IS NULL THEN
    IF NOT (NEW.vat_component = 'vat' AND NEW.vat_rubric IN ('61', '62')
            AND EXISTS (SELECT 1 FROM administrations a WHERE a.id = NEW.administration_id AND a.bookkeeping_country = 'BE')
            AND EXISTS (SELECT 1 FROM journal_entries e WHERE e.administration_id = NEW.administration_id AND e.id = NEW.entry_id AND e.source_type = 'manual')) THEN
      RAISE EXCEPTION 'Rubric % (%) does not belong to the VAT code of the line', NEW.vat_rubric, NEW.vat_component
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.vat_rubric IS NOT NULL AND NOT EXISTS (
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

-- The document a memoriaal is based on, such as the decision of the tax administration.
ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("kind" in ('purchase', 'sales_pdf', 'bank_file', 'ledger_file', 'logo', 'export', 'vat_correction'));
ALTER TABLE "manual_entries" ADD COLUMN "document_id" uuid;
ALTER TABLE "manual_entries" ADD CONSTRAINT "manual_entries_document_fk" FOREIGN KEY ("administration_id", "document_id") REFERENCES "documents" ("administration_id", "id");
