-- SEPA payment files for purchase invoices, for a Dutch and a Belgian administration (docs/beslissingen-belgie.md BE92, issue 78).
-- Only what the user takes to the bank: nothing here is a booking, an invoice is paid once its bank transaction is booked.
CREATE TABLE "payment_files" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"bank_account_id" uuid NOT NULL,
	"message_id" text NOT NULL,
	"execution_date" date NOT NULL,
	"total_cents" bigint NOT NULL,
	-- The file as it was made, so that a second download is the same file and the bank recognises it.
	"xml" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by_user_id" text,
	CONSTRAINT "payment_files_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "payment_files_message_key" UNIQUE ("administration_id", "message_id"),
	CONSTRAINT "payment_files_bank_account_fk" FOREIGN KEY ("administration_id", "bank_account_id") REFERENCES "bank_accounts" ("administration_id", "id"),
	CONSTRAINT "payment_files_message_check" CHECK ("message_id" ~ '^[A-Za-z0-9-]{1,30}$'),
	CONSTRAINT "payment_files_total_check" CHECK ("total_cents" > 0),
	CONSTRAINT "payment_files_withdrawn_check" CHECK (("withdrawn_at" IS NULL) = ("withdrawn_by_user_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "payment_file_payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"payment_file_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"contact_id" uuid,
	"name" text NOT NULL,
	"iban" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"reference_kind" text NOT NULL,
	"reference" text NOT NULL,
	CONSTRAINT "payment_file_payments_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "payment_file_payments_position_key" UNIQUE ("administration_id", "payment_file_id", "position"),
	CONSTRAINT "payment_file_payments_file_fk" FOREIGN KEY ("administration_id", "payment_file_id") REFERENCES "payment_files" ("administration_id", "id"),
	CONSTRAINT "payment_file_payments_contact_fk" FOREIGN KEY ("administration_id", "contact_id") REFERENCES "contacts" ("administration_id", "id"),
	CONSTRAINT "payment_file_payments_iban_check" CHECK ("iban" ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$'),
	CONSTRAINT "payment_file_payments_amount_check" CHECK ("amount_cents" > 0),
	CONSTRAINT "payment_file_payments_kind_check" CHECK ("reference_kind" IN ('ogm', 'rf', 'text')),
	CONSTRAINT "payment_file_payments_text_check" CHECK (length("name") BETWEEN 1 AND 70 AND length("reference") BETWEEN 1 AND 140)
);
--> statement-breakpoint
-- What a payment settles: one invoice, or invoices with credit notes (negative).
CREATE TABLE "payment_file_documents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"payment_id" uuid NOT NULL,
	"purchase_document_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	-- What was open in the books when the file was made; with it the app sees later whether the payment came in.
	"open_cents" bigint NOT NULL,
	CONSTRAINT "payment_file_documents_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "payment_file_documents_document_key" UNIQUE ("administration_id", "payment_id", "purchase_document_id"),
	CONSTRAINT "payment_file_documents_payment_fk" FOREIGN KEY ("administration_id", "payment_id") REFERENCES "payment_file_payments" ("administration_id", "id"),
	CONSTRAINT "payment_file_documents_document_fk" FOREIGN KEY ("administration_id", "purchase_document_id") REFERENCES "purchase_documents" ("administration_id", "id"),
	CONSTRAINT "payment_file_documents_amount_check" CHECK ("amount_cents" <> 0 AND sign("amount_cents") = sign("open_cents") AND abs("amount_cents") <= abs("open_cents"))
);
CREATE INDEX "payment_file_documents_purchase_idx" ON "payment_file_documents" ("administration_id", "purchase_document_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "payment_files" TO frugalbird_app;
GRANT SELECT, INSERT ON "payment_file_payments", "payment_file_documents" TO frugalbird_app;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payment_files', 'payment_file_payments', 'payment_file_documents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id())', t);
    EXECUTE format('CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only()', t);
  END LOOP;
END $$;
--> statement-breakpoint
-- A file stays as it was made; it can only be withdrawn, once.
CREATE FUNCTION app.guard_payment_file() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL
     OR (to_jsonb(NEW) - 'withdrawn_at' - 'withdrawn_by_user_id') IS DISTINCT FROM (to_jsonb(OLD) - 'withdrawn_at' - 'withdrawn_by_user_id') THEN
    RAISE EXCEPTION 'A payment file does not change, it can only be withdrawn' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_payment_file BEFORE UPDATE ON "payment_files" FOR EACH ROW EXECUTE FUNCTION app.guard_payment_file();
--> statement-breakpoint
-- The payments are the total of the file, and the documents the amount of their payment.
CREATE FUNCTION app.check_payment_file() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE f uuid; a uuid := NEW.administration_id;
BEGIN
  IF TG_TABLE_NAME = 'payment_files' THEN f := NEW.id;
  ELSIF TG_TABLE_NAME = 'payment_file_payments' THEN f := NEW.payment_file_id;
  ELSE SELECT p.payment_file_id INTO f FROM payment_file_payments p WHERE p.administration_id = a AND p.id = NEW.payment_id;
  END IF;
  IF (SELECT x.total_cents FROM payment_files x WHERE x.administration_id = a AND x.id = f)
       IS DISTINCT FROM (SELECT sum(p.amount_cents) FROM payment_file_payments p WHERE p.administration_id = a AND p.payment_file_id = f)
     OR EXISTS (SELECT 1 FROM payment_file_payments p WHERE p.administration_id = a AND p.payment_file_id = f
                 AND p.amount_cents IS DISTINCT FROM (SELECT sum(d.amount_cents) FROM payment_file_documents d WHERE d.administration_id = a AND d.payment_id = p.id)) THEN
    RAISE EXCEPTION 'The payments do not add up to the payment file' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER check_payment_file AFTER INSERT ON "payment_files" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_payment_file();
CREATE CONSTRAINT TRIGGER check_payment_file AFTER INSERT ON "payment_file_payments" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_payment_file();
CREATE CONSTRAINT TRIGGER check_payment_file AFTER INSERT ON "payment_file_documents" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_payment_file();
