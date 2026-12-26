-- The formats of Belgian bank files next to the existing ones (docs/beslissingen-belgie.md BE19).
ALTER TABLE "bank_imports" DROP CONSTRAINT "bank_imports_format_check";
ALTER TABLE "bank_imports" ADD CONSTRAINT "bank_imports_format_check" CHECK ("format" in ('camt053', 'ing_csv', 'psd2', 'coda', 'kbc_csv', 'belfius_csv', 'argenta_xlsx', 'belfius_card_pdf'));
