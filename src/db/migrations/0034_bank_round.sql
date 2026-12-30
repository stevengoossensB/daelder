-- Bringing the bank up to date by hand (PLAN.md fase 23, B219 and B221). `confirmed_through`: the user says that nothing
-- happened after the last file, up to and including this day. `update_reminder`: when the app says that it is time again.

ALTER TABLE "bank_accounts" ADD COLUMN "confirmed_through" date;
--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "update_reminder" text DEFAULT 'monthly' NOT NULL;
--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_update_reminder_check" CHECK ("update_reminder" in ('monthly', 'quarterly', 'off'));
