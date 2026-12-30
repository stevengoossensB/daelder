-- The formats of both countries again, after Daelder's own 0036_bunq_csv.sql (BE115).

ALTER TABLE "bank_imports" DROP CONSTRAINT "bank_imports_format_check";
--> statement-breakpoint
ALTER TABLE "bank_imports" ADD CONSTRAINT "bank_imports_format_check" CHECK ("format" in ('camt053', 'ing_csv', 'bunq_csv', 'psd2', 'coda', 'kbc_csv', 'belfius_csv', 'argenta_xlsx', 'belfius_card_pdf', 'pleo'));
