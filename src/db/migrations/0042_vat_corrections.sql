-- Corrections on a VAT quarter that is already closed, and the supplementary VAT return
-- (docs/voorstel-suppletie.md, B250-B255). The VAT lock stays as it is: a correction has its VAT date in the first
-- quarter without a return, and a row in vat_corrections says which quarter it corrects and in which return it went.
-- - vat_returns gets a kind: the return of a quarter, or a supplement over it;
-- - a correction goes into exactly one of them, and is open until then;
-- - a return takes all open corrections on an earlier quarter or none, and only up to EUR 1,000 net (B251);
-- - a supplement takes all open corrections on its quarter, whatever the amount (B252);
-- - reopening makes the corrections open again (B255).

ALTER TABLE "vat_returns" ADD COLUMN "kind" text DEFAULT 'return' NOT NULL, ADD COLUMN "prior_payable_cents" bigint, ADD COLUMN "supplement_no" integer;
--> statement-breakpoint
ALTER TABLE "vat_returns" ADD CONSTRAINT "vat_returns_kind_check" CHECK ("vat_returns"."kind" in ('return', 'supplement'));
ALTER TABLE "vat_returns" ADD CONSTRAINT "vat_returns_supplement_check" CHECK (
	("vat_returns"."kind" = 'supplement') = ("vat_returns"."prior_payable_cents" is not null) and ("vat_returns"."kind" = 'supplement') = ("vat_returns"."supplement_no" is not null));
--> statement-breakpoint
DROP INDEX "vat_returns_period_key";
CREATE UNIQUE INDEX "vat_returns_period_key" ON "vat_returns" ("administration_id", "period_start") WHERE "reopened_at" IS NULL AND "kind" = 'return';
CREATE UNIQUE INDEX "vat_returns_supplement_key" ON "vat_returns" ("administration_id", "period_start", "supplement_no") WHERE "kind" = 'supplement';
--> statement-breakpoint
CREATE TABLE "vat_corrections" (
	"administration_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"rubric_3b_period_start" date,
	"declared_in_vat_return_id" uuid,
	"created_xact" bigint DEFAULT (pg_current_xact_id()::text)::bigint NOT NULL,
	CONSTRAINT "vat_corrections_pkey" PRIMARY KEY("administration_id","entry_id")
);
--> statement-breakpoint
ALTER TABLE "vat_corrections" ADD CONSTRAINT "vat_corrections_administration_id_administrations_id_fk" FOREIGN KEY ("administration_id") REFERENCES "public"."administrations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "vat_corrections" ADD CONSTRAINT "vat_corrections_entry_fk" FOREIGN KEY ("administration_id","entry_id") REFERENCES "public"."journal_entries"("administration_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "vat_corrections" ADD CONSTRAINT "vat_corrections_vat_return_fk" FOREIGN KEY ("administration_id","declared_in_vat_return_id") REFERENCES "public"."vat_returns"("administration_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE vat_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE vat_corrections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON vat_corrections FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
GRANT SELECT, INSERT, UPDATE ON vat_corrections TO frugalbird_app;
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON vat_corrections FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
CREATE TRIGGER vat_corrections_created_xact BEFORE INSERT ON vat_corrections
  FOR EACH ROW EXECUTE FUNCTION app.set_created_xact();
CREATE TRIGGER vat_corrections_delete BEFORE DELETE ON vat_corrections FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.reject_mutation();
--> statement-breakpoint

-- ===== A correction: made with its journal entry, declared once =====
-- The entry is inserted in the same transaction, which holds the period guard until commit (app.check_full_lock). So no
-- quarter is closed or reopened between the checks here and the commit. "In this transaction" is the transaction id plus
-- its moment, so it also holds after a restore.
CREATE FUNCTION app.check_vat_correction_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_xact bigint := (pg_current_xact_id()::text)::bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.declared_in_vat_return_id IS NOT NULL THEN
      RAISE EXCEPTION 'A VAT correction starts as open' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.administration_id = NEW.administration_id AND e.id = NEW.entry_id
                      AND e.created_xact = v_xact AND e.created_at = now()) THEN
      RAISE EXCEPTION 'A VAT correction can only be made in the transaction that creates its journal entry' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'declared_in_vat_return_id') IS DISTINCT FROM (to_jsonb(OLD) - 'declared_in_vat_return_id') THEN
    RAISE EXCEPTION 'A VAT correction cannot be changed, only where it is declared can be set once' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.declared_in_vat_return_id IS NOT DISTINCT FROM OLD.declared_in_vat_return_id THEN
    RETURN NEW;
  END IF;
  IF NEW.declared_in_vat_return_id IS NULL THEN
    -- Open again: only when its return is reopened, in that same transaction and after it (B255).
    PERFORM app.assert_table_owner(TG_RELID);
    IF NOT EXISTS (SELECT 1 FROM vat_returns r WHERE r.administration_id = OLD.administration_id AND r.id = OLD.declared_in_vat_return_id
                      AND r.xmin = pg_current_xact_id()::xid AND r.reopened_at = now()) THEN
      RAISE EXCEPTION 'A VAT correction only becomes open again by reopening where it is declared' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF OLD.declared_in_vat_return_id IS NOT NULL THEN
    RAISE EXCEPTION 'A VAT correction is declared once' USING ERRCODE = 'restrict_violation';
  ELSIF NOT EXISTS (SELECT 1 FROM vat_returns r WHERE r.administration_id = NEW.administration_id AND r.id = NEW.declared_in_vat_return_id
                       AND r.xmin = pg_current_xact_id()::xid AND r.created_xact = v_xact AND r.reopened_at IS NULL) THEN
    RAISE EXCEPTION 'A VAT correction can only be declared in the transaction that closes its VAT return' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER vat_corrections_change BEFORE INSERT OR UPDATE ON vat_corrections
  FOR EACH ROW EXECUTE FUNCTION app.check_vat_correction_change();
--> statement-breakpoint

-- ===== A correction fits its entry and the closed quarters (checked at commit, B250 and B253) =====
CREATE FUNCTION app.check_vat_correction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_rubrics int;
  v_without_rubric int;
  v_lines_3b int;
  v_vat_date date;
  v_reverses uuid;
  v_first date;
BEGIN
  SELECT count(*) FILTER (WHERE l.vat_rubric IS NOT NULL),
         count(*) FILTER (WHERE l.vat_rubric IS NULL AND a.system_role IN ('vat_payable', 'vat_receivable')),
         count(*) FILTER (WHERE l.vat_rubric = '3b')
    INTO v_rubrics, v_without_rubric, v_lines_3b
    FROM journal_lines l
    JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
   WHERE l.administration_id = NEW.administration_id AND l.entry_id = NEW.entry_id;
  IF v_rubrics = 0 OR v_without_rubric > 0 THEN
    RAISE EXCEPTION 'A VAT correction needs a line with a VAT rubric, and no line on a VAT account without one' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vat_returns r WHERE r.administration_id = NEW.administration_id AND r.period_start = NEW.period_start
                    AND r.kind = 'return' AND r.reopened_at IS NULL) THEN
    RAISE EXCEPTION 'A VAT correction needs a closed quarter to correct: none starts on %', NEW.period_start USING ERRCODE = 'check_violation';
  END IF;
  SELECT e.vat_date, e.reverses_entry_id INTO v_vat_date, v_reverses
    FROM journal_entries e WHERE e.administration_id = NEW.administration_id AND e.id = NEW.entry_id;
  SELECT max(r.period_end) + 1 INTO v_first
    FROM vat_returns r WHERE r.administration_id = NEW.administration_id AND r.kind = 'return' AND r.reopened_at IS NULL;
  IF v_vat_date < v_first OR v_vat_date >= v_first + interval '3 months' THEN
    RAISE EXCEPTION 'The VAT date % of a VAT correction must lie in the first quarter that is not closed, from %', v_vat_date, v_first USING ERRCODE = 'check_violation';
  END IF;
  IF (v_lines_3b > 0) <> (NEW.rubric_3b_period_start IS NOT NULL) THEN
    RAISE EXCEPTION 'A VAT correction names the quarter of rubric 3b exactly when its entry has lines in it' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.rubric_3b_period_start IS NOT NULL THEN
    IF v_reverses IS NULL AND NEW.rubric_3b_period_start <> NEW.period_start THEN
      RAISE EXCEPTION 'Rubric 3b of a VAT correction that reverses nothing belongs to the quarter it corrects' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM vat_returns r WHERE r.administration_id = NEW.administration_id AND r.period_start = NEW.rubric_3b_period_start
                      AND r.kind = 'return' AND r.reopened_at IS NULL) THEN
      RAISE EXCEPTION 'Rubric 3b of a VAT correction needs a closed quarter: none starts on %', NEW.rubric_3b_period_start USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER vat_corrections_booked AFTER INSERT ON vat_corrections
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_vat_correction();
--> statement-breakpoint

-- ===== Changes of a VAT return (0012, with the supplement added) =====
-- A supplement has no period lock, so inserting it takes the period guard itself. Under that guard the supplements over
-- a quarter are numbered in the order in which they were closed, the reopened ones included.
CREATE OR REPLACE FUNCTION app.check_vat_return_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c_reopened text[] := ARRAY['reopened_at', 'reopened_by_user_id', 'reopen_reason'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.reopened_at IS NOT NULL THEN
      RAISE EXCEPTION 'A VAT return cannot be created as reopened' USING ERRCODE = 'check_violation';
    END IF;
    NEW.supplement_no := NULL;
    IF NEW.kind = 'supplement' THEN
      PERFORM app.assert_own_administration(NEW.administration_id);
      PERFORM pg_advisory_xact_lock(app.period_guard_key(NEW.administration_id));
      SELECT coalesce(max(s.supplement_no), 0) + 1 INTO NEW.supplement_no
        FROM vat_returns s WHERE s.administration_id = NEW.administration_id AND s.kind = 'supplement' AND s.period_start = NEW.period_start;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DELETE on vat_returns is not allowed: rows are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.reopened_at IS NULL AND NEW.reopened_at IS NOT NULL THEN
    PERFORM app.assert_table_owner(TG_RELID);
    IF (to_jsonb(NEW) - c_reopened) IS DISTINCT FROM (to_jsonb(OLD) - c_reopened) THEN
      RAISE EXCEPTION 'A VAT return cannot be changed while it is reopened' USING ERRCODE = 'restrict_violation';
    END IF;
    PERFORM pg_advisory_xact_lock(app.period_guard_key(NEW.administration_id));
    IF OLD.filed_on IS NOT NULL THEN
      RAISE EXCEPTION 'A filed VAT return cannot be reopened' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.kind = 'supplement' THEN
      -- A later quarter may be closed. A closed fiscal year refuses the reversal of the closing entry (app.check_full_lock).
      IF EXISTS (SELECT 1 FROM vat_returns s WHERE s.administration_id = NEW.administration_id AND s.kind = 'supplement'
                    AND s.period_start = NEW.period_start AND s.supplement_no > NEW.supplement_no AND s.reopened_at IS NULL) THEN
        RAISE EXCEPTION 'A supplementary VAT return cannot be reopened while a later one over its quarter counts' USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      IF EXISTS (SELECT 1 FROM vat_returns s WHERE s.administration_id = NEW.administration_id AND s.kind = 'supplement'
                    AND s.period_start = NEW.period_start AND s.reopened_at IS NULL) THEN
        RAISE EXCEPTION 'A VAT return cannot be reopened while a supplementary one over its quarter counts' USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (SELECT 1 FROM period_locks p WHERE p.administration_id = NEW.administration_id AND p.released_at IS NULL
                  AND ((p.kind = 'vat' AND p.end_date > NEW.period_end) OR (p.kind = 'full' AND p.end_date >= NEW.period_start))) THEN
        RAISE EXCEPTION 'A VAT return cannot be reopened while a later quarter or its year is closed' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    NEW.reopened_at := now();
    RETURN NEW;
  END IF;
  IF OLD.reopened_at IS NOT NULL OR (to_jsonb(NEW) - 'filed_on') IS DISTINCT FROM (to_jsonb(OLD) - 'filed_on') THEN
    RAISE EXCEPTION 'A VAT return cannot be changed, only its filing date can be set once' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.filed_on IS NOT NULL AND NEW.filed_on IS DISTINCT FROM OLD.filed_on THEN
    RAISE EXCEPTION 'The filing date of a VAT return is already set' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- ===== A reopened closing (0012, with a VAT date of its own) =====
-- The closing entry of a supplement is dated on the day of closing, with its VAT date at the end of the quarter.
DROP FUNCTION app.check_closing_reversed(uuid, uuid, uuid, text, date);
CREATE FUNCTION app.check_closing_reversed(p_administration_id uuid, p_vat_return_id uuid, p_fiscal_year_closing_id uuid, p_source_type text, p_date date, p_vat_date date DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_entries int;
  v_bad int;
  v_original uuid;
  v_reversal uuid;
  v_differences int;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE e.source_type <> p_source_type OR e.date <> p_date OR e.vat_date <> coalesce(p_vat_date, p_date))
    INTO v_entries, v_bad
    FROM journal_entries e
   WHERE e.administration_id = p_administration_id AND (e.vat_return_id = p_vat_return_id OR e.fiscal_year_closing_id = p_fiscal_year_closing_id);
  IF v_entries = 0 THEN
    RETURN;
  END IF;
  SELECT o.id, r.id INTO v_original, v_reversal
    FROM journal_entries o
    JOIN journal_entries r ON r.administration_id = o.administration_id AND r.reverses_entry_id = o.id
     AND (r.vat_return_id = p_vat_return_id OR r.fiscal_year_closing_id = p_fiscal_year_closing_id)
   WHERE o.administration_id = p_administration_id AND o.reverses_entry_id IS NULL
     AND (o.vat_return_id = p_vat_return_id OR o.fiscal_year_closing_id = p_fiscal_year_closing_id);
  SELECT count(*) INTO v_differences
    FROM (SELECT * FROM journal_lines l WHERE l.administration_id = p_administration_id AND l.entry_id = v_original) o
    FULL JOIN (SELECT * FROM journal_lines l WHERE l.administration_id = p_administration_id AND l.entry_id = v_reversal) r ON r.line_no = o.line_no
   WHERE (o.ledger_account_id, -o.amount_cents, o.vat_code_id, o.vat_rubric, o.vat_component, o.contact_id, o.sales_invoice_id, o.purchase_document_id)
      IS DISTINCT FROM (r.ledger_account_id, r.amount_cents, r.vat_code_id, r.vat_rubric, r.vat_component, r.contact_id, r.sales_invoice_id, r.purchase_document_id);
  IF v_entries <> 2 OR v_bad > 0 OR v_reversal IS NULL OR v_differences > 0 THEN
    RAISE EXCEPTION 'A reopened closing needs the exact reversal of its closing entry, on the same date' USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint

-- ===== A supplement: its corrections, its amounts and its closing entry (checked at commit, B252) =====
CREATE FUNCTION app.check_vat_supplement(p_administration_id uuid, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_s vat_returns%ROWTYPE;
  v_prior numeric;
  v_linked int;
  v_bad int;
  v_entries int;
  v_settlement numeric;
  v_rounding numeric;
  v_other int;
  v_open int;
BEGIN
  SELECT * INTO v_s FROM vat_returns WHERE administration_id = p_administration_id AND id = p_id;
  SELECT r.payable_cents INTO v_prior
    FROM vat_returns r WHERE r.administration_id = p_administration_id AND r.kind = 'return' AND r.reopened_at IS NULL
     AND r.period_start = v_s.period_start AND r.period_end = v_s.period_end;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplementary VAT return % needs the return of its quarter', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM period_locks p WHERE p.administration_id = p_administration_id AND p.vat_return_id = p_id) THEN
    RAISE EXCEPTION 'Supplementary VAT return % has no period lock', p_id USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*), count(*) FILTER (WHERE c.period_start <> v_s.period_start) INTO v_linked, v_bad
    FROM vat_corrections c WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id;
  IF v_linked = 0 OR v_bad > 0 THEN
    RAISE EXCEPTION 'Supplementary VAT return % needs corrections, all on its own quarter', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM vat_corrections c WHERE c.administration_id = p_administration_id
                AND c.period_start = v_s.period_start AND c.declared_in_vat_return_id IS NULL) THEN
    RAISE EXCEPTION 'Supplementary VAT return % must take every open correction on its quarter', p_id USING ERRCODE = 'check_violation';
  END IF;

  SELECT v_prior + coalesce(sum(s.payable_cents), 0) INTO v_prior
    FROM vat_returns s WHERE s.administration_id = p_administration_id AND s.kind = 'supplement' AND s.reopened_at IS NULL
     AND s.period_start = v_s.period_start AND s.supplement_no < v_s.supplement_no;
  IF v_s.prior_payable_cents <> v_prior THEN
    RAISE EXCEPTION 'Supplementary VAT return %: % was declared before, not %', p_id, v_prior, v_s.prior_payable_cents USING ERRCODE = 'check_violation';
  END IF;
  IF (v_s.rubrics #> '{total,roundedCents}') IS DISTINCT FROM to_jsonb(v_s.prior_payable_cents + v_s.payable_cents) THEN
    RAISE EXCEPTION 'Supplementary VAT return %: the payable amount is not the total of its rubrics minus what was declared before', p_id USING ERRCODE = 'check_violation';
  END IF;

  -- No entry is possible too: corrections that move no VAT leave nothing to book. The amounts below are 0 then.
  SELECT count(*), count(*) FILTER (WHERE e.source_type <> 'vat_return' OR e.vat_date <> v_s.period_end OR e.reverses_entry_id IS NOT NULL
                                       OR EXISTS (SELECT 1 FROM period_locks p WHERE p.administration_id = e.administration_id AND p.released_at IS NULL
                                                     AND e.date BETWEEN p.start_date AND p.end_date))
    INTO v_entries, v_bad
    FROM journal_entries e WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id;
  IF v_entries > 1 OR v_bad > 0 THEN
    RAISE EXCEPTION 'The closing entry of supplementary VAT return % must be one entry in an open period, with its VAT date on the last day of the quarter', p_id USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(l.amount_cents) FILTER (WHERE a.system_role = 'vat_settlement'), 0),
         coalesce(sum(l.amount_cents) FILTER (WHERE a.system_role = 'vat_rounding'), 0),
         count(*) FILTER (WHERE coalesce(a.system_role, '') NOT IN ('vat_payable', 'vat_receivable', 'vat_settlement', 'vat_rounding'))
    INTO v_settlement, v_rounding, v_other
    FROM journal_entries e
    JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
    JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
   WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id;
  IF v_settlement <> -v_s.payable_cents THEN
    RAISE EXCEPTION 'The closing entry of supplementary VAT return % does not put its payable amount on the VAT settlement account', p_id USING ERRCODE = 'check_violation';
  END IF;
  -- The difference is rounding only, less than a euro per rubric with VAT, and there is no other account to put it on.
  IF abs(v_rounding) >= 800 OR v_other > 0 THEN
    RAISE EXCEPTION 'The closing entry of supplementary VAT return % may only leave a rounding difference below 800 cents', p_id USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO v_open FROM (
    SELECT a.id
      FROM (SELECT e.id FROM journal_entries e WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id
            UNION ALL
            SELECT c.entry_id FROM vat_corrections c WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id) e
      JOIN journal_lines l ON l.administration_id = p_administration_id AND l.entry_id = e.id
      JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
     WHERE a.system_role IN ('vat_payable', 'vat_receivable')
     GROUP BY a.id HAVING sum(l.amount_cents) <> 0) z;
  IF v_open > 0 THEN
    RAISE EXCEPTION 'After the closing of supplementary VAT return % the VAT accounts are not 0 for its corrections', p_id USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint

-- ===== A VAT return at commit (0012, with corrections and the supplement added) =====
CREATE OR REPLACE FUNCTION app.check_vat_return(p_administration_id uuid, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_r vat_returns%ROWTYPE;
  v_entries int;
  v_bad int;
  v_settlement numeric;
  v_open numeric;
BEGIN
  SELECT * INTO v_r FROM vat_returns WHERE administration_id = p_administration_id AND id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VAT return % not found', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF v_r.reopened_at IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM vat_corrections c WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id) THEN
      RAISE EXCEPTION 'Reopening VAT return % needs its corrections to be open again', p_id USING ERRCODE = 'check_violation';
    END IF;
    IF v_r.kind = 'supplement' THEN
      PERFORM app.check_closing_reversed(p_administration_id, p_id, NULL, 'vat_return',
        (SELECT e.date FROM journal_entries e WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id AND e.reverses_entry_id IS NULL),
        v_r.period_end);
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM period_locks p
                    WHERE p.administration_id = p_administration_id AND p.kind = 'vat' AND p.vat_return_id = p_id AND p.released_at = v_r.reopened_at) THEN
      RAISE EXCEPTION 'Reopening VAT return % needs the release of its lock', p_id USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app.check_closing_reversed(p_administration_id, p_id, NULL, 'vat_return', v_r.period_end);
    RETURN;
  END IF;
  IF v_r.kind = 'supplement' THEN
    PERFORM app.check_vat_supplement(p_administration_id, p_id);
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM period_locks p
                  WHERE p.administration_id = p_administration_id AND p.released_at IS NULL AND p.kind = 'vat' AND p.vat_return_id = p_id
                    AND p.start_date = v_r.period_start AND p.end_date = v_r.period_end) THEN
    RAISE EXCEPTION 'VAT return % needs the VAT lock of its period', p_id USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*), count(*) FILTER (WHERE e.source_type <> 'vat_return' OR e.date <> v_r.period_end OR e.vat_date <> v_r.period_end OR e.reverses_entry_id IS NOT NULL)
    INTO v_entries, v_bad
    FROM journal_entries e WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id;
  IF v_entries > 1 OR v_bad > 0 THEN
    RAISE EXCEPTION 'The closing entry of VAT return % must be one entry dated on the last day of its period', p_id USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(l.amount_cents), 0) INTO v_settlement
    FROM journal_entries e
    JOIN journal_lines l ON l.administration_id = e.administration_id AND l.entry_id = e.id
    JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
   WHERE e.administration_id = p_administration_id AND e.vat_return_id = p_id AND a.system_role = 'vat_settlement';
  IF v_settlement <> -v_r.payable_cents THEN
    RAISE EXCEPTION 'The closing entry of VAT return % does not put its payable amount on the VAT settlement account', p_id USING ERRCODE = 'check_violation';
  END IF;

  -- The corrections that go along (B251): on an earlier closed quarter, all that are open on it, up to EUR 1,000 net.
  IF EXISTS (SELECT 1 FROM vat_corrections c
              WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id
                AND NOT EXISTS (SELECT 1 FROM vat_returns r WHERE r.administration_id = p_administration_id AND r.kind = 'return' AND r.reopened_at IS NULL
                                   AND r.period_start = c.period_start AND r.period_end < v_r.period_start)) THEN
    RAISE EXCEPTION 'VAT return % can only take corrections on an earlier closed quarter', p_id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM vat_corrections c
               JOIN vat_corrections o ON o.administration_id = c.administration_id AND o.period_start = c.period_start
              WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id AND o.declared_in_vat_return_id IS NULL) THEN
    RAISE EXCEPTION 'VAT return % must take every open correction on a quarter, or none', p_id USING ERRCODE = 'check_violation';
  END IF;
  -- Net VAT (due minus input) is minus the balance on the VAT accounts.
  IF EXISTS (SELECT 1 FROM vat_corrections c
               JOIN journal_lines l ON l.administration_id = c.administration_id AND l.entry_id = c.entry_id
               JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
              WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id AND a.system_role IN ('vat_payable', 'vat_receivable')
              GROUP BY c.period_start HAVING abs(sum(l.amount_cents)) > 100000) THEN
    RAISE EXCEPTION 'VAT return % cannot take corrections of more than 100000 cents net on one quarter', p_id USING ERRCODE = 'check_violation';
  END IF;

  -- After closing, the VAT accounts are 0 for the postings of the period and the corrections that go along. VAT
  -- transfers, corrections that stay open or went elsewhere, and the entries of a supplement are left out.
  SELECT count(*) INTO v_open FROM (
    SELECT a.id
      FROM (SELECT e.id FROM journal_entries e
             WHERE e.administration_id = p_administration_id AND e.vat_date BETWEEN v_r.period_start AND v_r.period_end
               AND NOT EXISTS (SELECT 1 FROM vat_corrections c WHERE c.administration_id = p_administration_id AND c.entry_id = e.id)
               AND NOT EXISTS (SELECT 1 FROM vat_returns s WHERE s.administration_id = p_administration_id AND s.id = e.vat_return_id AND s.kind = 'supplement')
            UNION ALL
            SELECT c.entry_id FROM vat_corrections c WHERE c.administration_id = p_administration_id AND c.declared_in_vat_return_id = p_id) e
      JOIN journal_lines l ON l.administration_id = p_administration_id AND l.entry_id = e.id
      JOIN ledger_accounts a ON a.administration_id = l.administration_id AND a.id = l.ledger_account_id
     WHERE a.system_role IN ('vat_payable', 'vat_receivable')
       AND NOT app.is_vat_transfer(p_administration_id, e.id)
     GROUP BY a.id HAVING sum(l.amount_cents) <> 0) z;
  IF v_open > 0 THEN
    RAISE EXCEPTION 'After the closing of VAT return % the VAT accounts are not 0 for its period', p_id USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.check_vat_return_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'vat_returns' THEN
    PERFORM app.check_vat_return(NEW.administration_id, NEW.id);
  ELSIF TG_TABLE_NAME = 'vat_corrections' THEN
    PERFORM app.check_vat_return(NEW.administration_id, NEW.declared_in_vat_return_id);
  ELSE
    PERFORM app.check_vat_return(NEW.administration_id, NEW.vat_return_id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER vat_corrections_declared AFTER UPDATE ON vat_corrections
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.declared_in_vat_return_id IS NOT NULL) EXECUTE FUNCTION app.check_vat_return_trigger();
