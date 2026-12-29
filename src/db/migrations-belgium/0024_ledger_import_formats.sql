-- The formats of both series: the start with an opening balance of 0031_opening_balance.sql, and Expert/M of
-- 0019_expertm_import.sql, whose check runs later and did not know the opening balance (docs/beslissingen-belgie.md BE71).
ALTER TABLE "ledger_imports" DROP CONSTRAINT "ledger_imports_format_check";
ALTER TABLE "ledger_imports" ADD CONSTRAINT "ledger_imports_format_check" CHECK ("format" IN ('xaf_3_2', 'xaf_4_0', 'opening_balance', 'expertm_1'));
