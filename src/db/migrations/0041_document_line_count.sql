-- For how many lines of the supplier's document a purchase line stands (PLAN.md fase 29, B243). The app has one line
-- per rate, and a supplier may round the VAT per line, so the margin for the stated VAT counts the lines of the
-- document. Existing lines stand for one, as before. The maximum is MAX_DOCUMENT_LINE_COUNT in src/core/postings.ts.

ALTER TABLE "purchase_document_lines" ADD COLUMN "document_line_count" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "purchase_document_lines" ADD CONSTRAINT "purchase_document_lines_document_line_count_check" CHECK ("purchase_document_lines"."document_line_count" between 1 and 500);
