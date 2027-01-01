-- The earlier values of master data (PLAN.md fase 27, B237). The database keeps them itself, so that nothing that
-- changes a row can skip it: a service, a side effect of one, a script or a later migration. A new row is not
-- recorded: what it held follows from the row as it is and the changes after it.
-- Which tables, and which columns are left out, is in src/db/record-history.ts; the catalog test compares.

CREATE TABLE "record_changes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_xact" bigint DEFAULT (pg_current_xact_id()::text)::bigint NOT NULL,
	"changed_by_user_id" text,
	"table_name" text NOT NULL,
	"record_id" text NOT NULL,
	"operation" text NOT NULL,
	"old_values" jsonb NOT NULL,
	"new_values" jsonb,
	CONSTRAINT "record_changes_administration_id_id_key" UNIQUE("administration_id","id"),
	CONSTRAINT "record_changes_operation_check" CHECK ("record_changes"."operation" in ('update', 'delete')),
	CONSTRAINT "record_changes_values_check" CHECK (("record_changes"."operation" = 'delete') = ("record_changes"."new_values" is null))
);
--> statement-breakpoint
ALTER TABLE "record_changes" ADD CONSTRAINT "record_changes_administration_id_administrations_id_fk" FOREIGN KEY ("administration_id") REFERENCES "public"."administrations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "record_changes_transaction_idx" ON "record_changes" USING btree ("administration_id","created_xact");
--> statement-breakpoint
CREATE INDEX "record_changes_record_idx" ON "record_changes" USING btree ("administration_id","table_name","record_id");
--> statement-breakpoint
ALTER TABLE record_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE record_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON record_changes FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
-- No a_read_only trigger, as on the audit log: taking away access stays possible in a read-only administration, and
-- that is recorded too. The app role cannot write here at all.
GRANT SELECT ON record_changes TO frugalbird_app;
CREATE TRIGGER record_changes_immutable BEFORE UPDATE ON record_changes FOR EACH ROW EXECUTE FUNCTION app.reject_mutation();
CREATE TRIGGER record_changes_delete BEFORE DELETE ON record_changes FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.reject_mutation();
--> statement-breakpoint

-- The transaction of an audit row, to find what changed in it. Transaction ids start again when a backup is restored
-- in a new database, so the moment has to be the same too: both have the start of the transaction. Rows from before
-- this migration have none, which is why the default comes after the column.
ALTER TABLE "audit_log" ADD COLUMN "created_xact" bigint;
ALTER TABLE "audit_log" ALTER COLUMN "created_xact" SET DEFAULT (pg_current_xact_id()::text)::bigint;
--> statement-breakpoint
CREATE INDEX "audit_log_transaction_idx" ON "audit_log" USING btree ("administration_id","created_xact");
--> statement-breakpoint

-- ===== Recording =====
-- Arguments: the columns that name the row (comma-separated), then the columns that are left out. An update that only
-- touches those records nothing. A deleted row is kept whole. As the owner, because the app role may only read.
CREATE FUNCTION app.record_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_row jsonb := to_jsonb(OLD);
  v_administration_id uuid := coalesce(v_row ->> 'administration_id', v_row ->> 'id');
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF app.is_being_deleted(v_administration_id) THEN
      RETURN NULL;
    END IF;
    v_old := v_row;
  ELSE
    SELECT jsonb_object_agg(o.key, o.value), jsonb_object_agg(o.key, n.value) INTO v_old, v_new
      FROM jsonb_each(v_row) o JOIN jsonb_each(to_jsonb(NEW)) n ON n.key = o.key
     WHERE n.value <> o.value AND o.key <> ALL (TG_ARGV[1:]);
    IF v_old IS NULL THEN
      RETURN NULL;
    END IF;
  END IF;
  INSERT INTO public.record_changes (administration_id, changed_by_user_id, table_name, record_id, operation, old_values, new_values)
  SELECT v_administration_id, app.current_user_id(), TG_TABLE_NAME, string_agg(v_row ->> k.name, '/' ORDER BY k.position), lower(TG_OP), v_old, v_new
    FROM unnest(string_to_array(TG_ARGV[0], ',')) WITH ORDINALITY k(name, position);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON administrations FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'created_at', 'onboarded_at');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON memberships FOR EACH ROW EXECUTE FUNCTION app.record_change('user_id', 'created_at');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON ledger_accounts FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'created_at');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON vat_codes FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'created_at');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON partners FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'created_at');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON contacts FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'created_at');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON contact_ibans FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'created_at');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON products FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'created_at');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON bank_accounts FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'created_at', 'confirmed_through');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON booking_rules FOR EACH ROW EXECUTE FUNCTION app.record_change('id', 'created_at', 'updated_at');
CREATE TRIGGER record_change AFTER UPDATE OR DELETE ON invoice_email_texts FOR EACH ROW EXECUTE FUNCTION app.record_change('kind,language', 'updated_at');
--> statement-breakpoint

-- ===== In the audit log, whoever made the change =====
-- A service writes its own audit row in the same transaction. When there is none at commit, a script, a migration or
-- somebody in the database did it: then the audit log gets a row here, so that it stays one complete list.
CREATE FUNCTION app.log_record_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF app.is_being_deleted(NEW.administration_id) OR EXISTS (
    SELECT 1 FROM public.audit_log l
     WHERE l.administration_id = NEW.administration_id AND l.created_xact = NEW.created_xact AND l.occurred_at = NEW.changed_at
  ) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.audit_log (administration_id, actor_user_id, source, action, entity_type)
  VALUES (NEW.administration_id, NEW.changed_by_user_id, 'system', 'master_data.change', 'master_data');
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER record_changes_logged AFTER INSERT ON record_changes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.log_record_change();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_change(), app.log_record_change() FROM PUBLIC;
