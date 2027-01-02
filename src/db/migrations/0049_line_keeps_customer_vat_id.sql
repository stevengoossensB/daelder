-- A line of a manual entry with a VAT code that needs the VAT id of the customer names that customer (B245 for the same
-- codes at the bank). The line keeps the VAT id as it was when the entry was posted, as a sales invoice does in
-- buyer_snapshot, so that a later change of the contact does not change an ICP return that was filed. The reversal of the
-- entry has the same. Empty on every other line, and on the lines from before this migration.

ALTER TABLE "journal_lines" ADD COLUMN "customer_vat_id" text;
--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_customer_vat_id_check" CHECK (
	"journal_lines"."customer_vat_id" is null or ("journal_lines"."contact_id" is not null and "journal_lines"."vat_code_id" is not null));
