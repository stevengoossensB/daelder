-- The closed VAT quarter that a manual entry corrects (docs/voorstel-suppletie.md, B250). Chosen on the draft; posting it
-- makes the row in vat_corrections. Empty: the entry counts in the quarter of its own date, as before.

ALTER TABLE "manual_entries" ADD COLUMN "corrects_period_start" date;
--> statement-breakpoint
ALTER TABLE "manual_entries" ADD CONSTRAINT "manual_entries_corrects_period_start_check" CHECK (
	extract(day from "manual_entries"."corrects_period_start") = 1 and extract(month from "manual_entries"."corrects_period_start") in (1, 4, 7, 10));
--> statement-breakpoint

-- A posted manual entry corrects the quarter it names, and no other (0006, with that quarter added).
CREATE OR REPLACE FUNCTION app.check_manual_entry_booked(p_administration_id uuid, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_me manual_entries%ROWTYPE;
  v_entries int;
  v_entry journal_entries%ROWTYPE;
  v_mismatch int;
BEGIN
  SELECT * INTO v_me FROM manual_entries WHERE administration_id = p_administration_id AND id = p_id;
  IF NOT FOUND THEN
    -- A draft deleted later in the same transaction; a journal entry cannot refer to it (foreign key).
    RETURN;
  END IF;
  SELECT count(*) INTO v_entries FROM journal_entries e
   WHERE e.administration_id = p_administration_id AND e.manual_entry_id = p_id AND e.reverses_entry_id IS NULL;
  IF v_me.status = 'draft' THEN
    IF v_entries <> 0 THEN
      RAISE EXCEPTION 'A draft manual entry % has no journal entry', p_id USING ERRCODE = 'check_violation';
    END IF;
    RETURN;
  END IF;
  IF v_entries <> 1 THEN
    RAISE EXCEPTION 'Posted manual entry % needs exactly one journal entry (has %)', p_id, v_entries USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_entry FROM journal_entries e
   WHERE e.administration_id = p_administration_id AND e.manual_entry_id = p_id AND e.reverses_entry_id IS NULL;
  IF v_entry.source_type <> 'manual' OR v_entry.date <> v_me.date THEN
    RAISE EXCEPTION 'Journal entry of manual entry % does not match it', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF v_me.corrects_period_start IS DISTINCT FROM (SELECT c.period_start FROM vat_corrections c
                                                  WHERE c.administration_id = p_administration_id AND c.entry_id = v_entry.id) THEN
    RAISE EXCEPTION 'Journal entry of manual entry % does not match the VAT quarter it corrects', p_id USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO v_mismatch FROM (
    SELECT l.line_no AS jl_no, m.line_no AS m_no
      FROM (SELECT * FROM journal_lines WHERE administration_id = p_administration_id AND entry_id = v_entry.id) l
      FULL JOIN (SELECT t.ord::int AS line_no,
                        (t.x->>'ledgerAccountId')::uuid AS ledger_account_id,
                        (t.x->>'amountCents')::bigint AS amount_cents,
                        (t.x->>'vatCodeId')::uuid AS vat_code_id,
                        (t.x->>'salesInvoiceId')::uuid AS sales_invoice_id,
                        (t.x->>'purchaseDocumentId')::uuid AS purchase_document_id
                   FROM jsonb_array_elements(v_me.lines) WITH ORDINALITY AS t(x, ord)) m
        ON m.line_no = l.line_no
     WHERE (l.ledger_account_id, l.amount_cents, l.vat_code_id, l.sales_invoice_id, l.purchase_document_id)
           IS DISTINCT FROM (m.ledger_account_id, m.amount_cents, m.vat_code_id, m.sales_invoice_id, m.purchase_document_id)) z;
  IF v_mismatch > 0 THEN
    RAISE EXCEPTION 'Journal entry of manual entry % does not match its lines', p_id USING ERRCODE = 'check_violation';
  END IF;
END $$;
