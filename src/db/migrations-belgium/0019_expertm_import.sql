-- Past financial years from Expert/M (docs/beslissingen-belgie.md BE57): one more kind of ledger import. All rules of
-- 0007_ledger_import.sql hold for it too: one transaction, read-only afterwards, every open document in the entries.
ALTER TABLE "ledger_imports" DROP CONSTRAINT "ledger_imports_format_check";
ALTER TABLE "ledger_imports" ADD CONSTRAINT "ledger_imports_format_check" CHECK ("format" IN ('xaf_3_2', 'xaf_4_0', 'expertm_1'));
