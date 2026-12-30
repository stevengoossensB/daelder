-- The CSV of bunq as a format of an imported bank file (B229). It is parsed in src/core/bunq-csv.ts.

ALTER TABLE "bank_imports" DROP CONSTRAINT "bank_imports_format_check";
--> statement-breakpoint
ALTER TABLE "bank_imports" ADD CONSTRAINT "bank_imports_format_check" CHECK ("format" in ('camt053', 'ing_csv', 'bunq_csv', 'psd2'));
