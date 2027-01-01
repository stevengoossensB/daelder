-- An exempt sale says so on the invoice (PLAN.md fase 27, B235; Wet OB 1968 art. 35a lid 1 onder l). New administrations
-- get this text with their VAT codes. A text of the user stays, and final invoices print what they stored.

UPDATE "vat_codes" SET "invoice_note" = 'Vrijgesteld van btw'
 WHERE "code" = 'VVRIJ' AND coalesce(btrim("invoice_note"), '') = '';
