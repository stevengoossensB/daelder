-- Print a SEPA QR code on sales invoices (PLAN.md fase 21, B193). Off for everybody until an owner turns it on.

ALTER TABLE "administrations" ADD COLUMN "payment_qr" boolean DEFAULT false NOT NULL;
