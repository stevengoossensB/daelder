-- A bank transaction that is stored twice (PLAN.md fase 27, B231). It stays, because it is what the bank sent, but it
-- points to the transaction that counts, and counts nowhere itself.

ALTER TABLE "bank_transactions" ADD COLUMN "duplicate_of_id" uuid;
--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_duplicate_of_fk" FOREIGN KEY ("administration_id","duplicate_of_id") REFERENCES "bank_transactions"("administration_id","id");
--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_duplicate_check" CHECK ("duplicate_of_id" is null or ("duplicate_of_id" <> "id" and "journal_entry_id" is null));
--> statement-breakpoint
CREATE INDEX "bank_transactions_duplicate_of_idx" ON "bank_transactions" ("administration_id", "duplicate_of_id") WHERE "duplicate_of_id" IS NOT NULL;
--> statement-breakpoint

-- Imported data still never changes: only the current booking and this mark do.
CREATE OR REPLACE FUNCTION app.check_bank_transaction_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'journal_entry_id' - 'duplicate_of_id') <> (to_jsonb(OLD) - 'journal_entry_id' - 'duplicate_of_id') THEN
    RAISE EXCEPTION 'An imported bank transaction cannot be changed, only booked' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- Both are the same payment: same bank account, booking date and amount. The other one counts itself, so marks never
-- form a chain. The lock makes a mark on the other one, at the same moment, wait.
CREATE FUNCTION app.check_bank_transaction_duplicate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM bank_transactions o
    WHERE o.administration_id = NEW.administration_id AND o.id = NEW.duplicate_of_id AND o.duplicate_of_id IS NULL
      AND o.bank_account_id = NEW.bank_account_id AND o.booking_date = NEW.booking_date AND o.amount_cents = NEW.amount_cents
    FOR SHARE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM bank_transactions d WHERE d.administration_id = NEW.administration_id AND d.duplicate_of_id = NEW.id) THEN
    RAISE EXCEPTION 'Bank transaction % cannot be marked as a duplicate of %', NEW.id, NEW.duplicate_of_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER bank_transactions_duplicate BEFORE INSERT OR UPDATE ON bank_transactions
  FOR EACH ROW WHEN (NEW.duplicate_of_id IS NOT NULL) EXECUTE FUNCTION app.check_bank_transaction_duplicate();
