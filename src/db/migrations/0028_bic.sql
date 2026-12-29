-- The BIC and the name of the bank, for customers who pay from another country (PLAN.md fase 21, B194).

ALTER TABLE "administrations" ADD COLUMN "bic" text;
--> statement-breakpoint
ALTER TABLE "administrations" ADD COLUMN "bank_name" text;
