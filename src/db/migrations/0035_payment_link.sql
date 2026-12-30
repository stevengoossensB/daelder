-- A link with which the customer pays online (PLAN.md fase 24, B223). In the settings: the fixed link, with fields that
-- are filled in per invoice. On an invoice: while it is a draft the link that was pasted there, and once it is final the
-- link as it is printed. What a link may look like is in src/core/payment-link.ts.

ALTER TABLE "administrations" ADD COLUMN "payment_link" text;
--> statement-breakpoint
ALTER TABLE "administrations" ADD CONSTRAINT "administrations_payment_link_check" CHECK ("payment_link" ~* '^https://' and length("payment_link") <= 1000);
--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD COLUMN "payment_link" text;
--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_payment_link_check" CHECK ("payment_link" is null or ("kind" = 'invoice' and "payment_link" ~* '^https://' and length("payment_link") <= 1000));
