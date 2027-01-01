-- Documents with a manual entry or a bank transaction (PLAN.md fase 27, B238): the contract, letter or calculation
-- behind a booking that has no receipt or invoice of its own. A link between a stored file and one of the two.

ALTER TABLE "documents" DROP CONSTRAINT "documents_kind_check";
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('purchase', 'sales_pdf', 'bank_file', 'ledger_file', 'logo', 'export', 'attachment'));
--> statement-breakpoint
CREATE TABLE "entry_documents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"manual_entry_id" uuid,
	"bank_transaction_id" uuid,
	"attached_by_user_id" text,
	"attached_via" text NOT NULL,
	"attached_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entry_documents_administration_id_id_key" UNIQUE("administration_id","id"),
	CONSTRAINT "entry_documents_manual_entry_key" UNIQUE("administration_id","manual_entry_id","document_id"),
	CONSTRAINT "entry_documents_bank_transaction_key" UNIQUE("administration_id","bank_transaction_id","document_id"),
	CONSTRAINT "entry_documents_target_check" CHECK (num_nonnulls("entry_documents"."manual_entry_id", "entry_documents"."bank_transaction_id") = 1),
	CONSTRAINT "entry_documents_attached_via_check" CHECK ("entry_documents"."attached_via" in ('ui', 'mcp', 'system'))
);
--> statement-breakpoint
ALTER TABLE "entry_documents" ADD CONSTRAINT "entry_documents_administration_id_administrations_id_fk" FOREIGN KEY ("administration_id") REFERENCES "public"."administrations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "entry_documents" ADD CONSTRAINT "entry_documents_document_fk" FOREIGN KEY ("administration_id","document_id") REFERENCES "public"."documents"("administration_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Deleting a draft takes its links with it. A posted entry cannot be deleted (0006).
ALTER TABLE "entry_documents" ADD CONSTRAINT "entry_documents_manual_entry_fk" FOREIGN KEY ("administration_id","manual_entry_id") REFERENCES "public"."manual_entries"("administration_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "entry_documents" ADD CONSTRAINT "entry_documents_bank_transaction_fk" FOREIGN KEY ("administration_id","bank_transaction_id") REFERENCES "public"."bank_transactions"("administration_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "entry_documents_document_idx" ON "entry_documents" USING btree ("administration_id","document_id");
--> statement-breakpoint
ALTER TABLE entry_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE entry_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entry_documents FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
GRANT SELECT, INSERT, DELETE ON entry_documents TO frugalbird_app;
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON entry_documents FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
CREATE TRIGGER entry_documents_immutable BEFORE UPDATE ON entry_documents FOR EACH ROW EXECUTE FUNCTION app.reject_mutation();
--> statement-breakpoint

-- Attaching is always possible, also in a closed period: it adds evidence and changes no booking. Taking a document
-- away is possible until something was booked with it, and a reversal does not bring that back. The lock makes a
-- booking at the same moment wait, or this wait for the booking.
CREATE FUNCTION app.check_entry_document_delete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  IF OLD.manual_entry_id IS NOT NULL THEN
    SELECT status INTO v_status FROM manual_entries WHERE administration_id = OLD.administration_id AND id = OLD.manual_entry_id FOR SHARE;
    -- No row: the draft itself is being deleted.
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'Document of posted manual entry % stays', OLD.manual_entry_id USING ERRCODE = 'restrict_violation';
    END IF;
  ELSE
    PERFORM 1 FROM bank_transactions WHERE administration_id = OLD.administration_id AND id = OLD.bank_transaction_id FOR SHARE;
    IF EXISTS (SELECT 1 FROM journal_entries WHERE administration_id = OLD.administration_id AND bank_transaction_id = OLD.bank_transaction_id) THEN
      RAISE EXCEPTION 'Document of booked bank transaction % stays', OLD.bank_transaction_id USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER entry_documents_delete BEFORE DELETE ON entry_documents
  FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_entry_document_delete();
