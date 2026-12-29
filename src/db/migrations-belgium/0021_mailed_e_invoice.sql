-- Whether the e-invoice (UBL) went along with the PDF in a mail to the customer (docs/beslissingen-belgie.md BE66).
-- The trigger of 0032_invoice_emails keeps it as it was, like the rest of the row.
ALTER TABLE "invoice_emails" ADD COLUMN "with_e_invoice" boolean DEFAULT false NOT NULL;
