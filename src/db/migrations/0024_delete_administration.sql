-- Deleting a whole administration (SPEC.md point 16, PLAN.md phase 16). Only whoever runs the server can do it:
-- scripts/delete-administration.ts, as the owner role. Everything of the administration goes in one transaction,
-- or nothing does. The files in the document storage follow after it.

-- All that stays: which id, when, and whether its files are gone too. No name and no e-mail address.
-- No foreign key, because the administration is gone. The app role sees the row of its active administration
-- only, so never one.
CREATE TABLE "deleted_administrations" (
	"administration_id" uuid PRIMARY KEY NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_xact" bigint DEFAULT (pg_current_xact_id()::text)::bigint NOT NULL,
	"files_deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE deleted_administrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE deleted_administrations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON deleted_administrations FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
GRANT SELECT ON deleted_administrations TO frugalbird_app;
--> statement-breakpoint

-- ===== All or nothing =====
-- The row above opens the triggers below, for its own transaction and administration only. That transaction can
-- only commit when the administration itself is gone, and every table refers to it: a part of it can never go.
CREATE FUNCTION app.check_administration_is_gone() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.administrations a WHERE a.id = NEW.administration_id) THEN
    RAISE EXCEPTION 'Administration % can only be deleted as a whole', NEW.administration_id USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER deleted_administrations_whole AFTER INSERT OR UPDATE ON deleted_administrations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_administration_is_gone();
--> statement-breakpoint
CREATE FUNCTION app.is_being_deleted(p_administration_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.deleted_administrations d
                  WHERE d.administration_id = p_administration_id AND d.deleted_xact = (pg_current_xact_id()::text)::bigint);
END $$;
--> statement-breakpoint

-- ===== What may never be deleted, except with its whole administration =====
-- The functions stay as they are. Deleting gets a trigger of its own, because only that one has the exception.
DROP TRIGGER audit_log_immutable ON audit_log;
CREATE TRIGGER audit_log_immutable BEFORE UPDATE ON audit_log FOR EACH ROW EXECUTE FUNCTION app.reject_mutation();
CREATE TRIGGER audit_log_delete BEFORE DELETE ON audit_log FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.reject_mutation();
--> statement-breakpoint
DROP TRIGGER documents_immutable ON documents;
CREATE TRIGGER documents_immutable BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION app.reject_mutation();
CREATE TRIGGER documents_delete BEFORE DELETE ON documents FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.reject_mutation();
--> statement-breakpoint
DROP TRIGGER journal_entries_immutable ON journal_entries;
CREATE TRIGGER journal_entries_immutable BEFORE UPDATE ON journal_entries FOR EACH ROW EXECUTE FUNCTION app.reject_mutation();
CREATE TRIGGER journal_entries_delete BEFORE DELETE ON journal_entries FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.reject_mutation();
--> statement-breakpoint
DROP TRIGGER journal_lines_immutable ON journal_lines;
CREATE TRIGGER journal_lines_immutable BEFORE UPDATE ON journal_lines FOR EACH ROW EXECUTE FUNCTION app.reject_mutation();
CREATE TRIGGER journal_lines_delete BEFORE DELETE ON journal_lines FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.reject_mutation();
--> statement-breakpoint
DROP TRIGGER ledger_imports_immutable ON ledger_imports;
CREATE TRIGGER ledger_imports_immutable BEFORE UPDATE ON ledger_imports FOR EACH ROW EXECUTE FUNCTION app.reject_mutation();
CREATE TRIGGER ledger_imports_delete BEFORE DELETE ON ledger_imports FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.reject_mutation();
--> statement-breakpoint
DROP TRIGGER ledger_accounts_delete ON ledger_accounts;
CREATE TRIGGER ledger_accounts_delete BEFORE DELETE ON ledger_accounts FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_ledger_account_delete();
--> statement-breakpoint
DROP TRIGGER ledger_accounts_partner ON ledger_accounts;
CREATE TRIGGER ledger_accounts_partner BEFORE UPDATE ON ledger_accounts FOR EACH ROW EXECUTE FUNCTION app.check_partner_account_change();
CREATE TRIGGER ledger_accounts_partner_delete BEFORE DELETE ON ledger_accounts FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_partner_account_change();
--> statement-breakpoint
DROP TRIGGER fiscal_year_closings_change ON fiscal_year_closings;
CREATE TRIGGER fiscal_year_closings_change BEFORE INSERT OR UPDATE ON fiscal_year_closings FOR EACH ROW EXECUTE FUNCTION app.check_fiscal_year_closing_change();
CREATE TRIGGER fiscal_year_closings_delete BEFORE DELETE ON fiscal_year_closings FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_fiscal_year_closing_change();
--> statement-breakpoint
DROP TRIGGER manual_entries_change ON manual_entries;
CREATE TRIGGER manual_entries_change BEFORE INSERT OR UPDATE ON manual_entries FOR EACH ROW EXECUTE FUNCTION app.check_manual_entry_change();
CREATE TRIGGER manual_entries_delete BEFORE DELETE ON manual_entries FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_manual_entry_change();
--> statement-breakpoint
DROP TRIGGER partners_change ON partners;
CREATE TRIGGER partners_change BEFORE INSERT OR UPDATE ON partners FOR EACH ROW EXECUTE FUNCTION app.check_partner_change();
CREATE TRIGGER partners_delete BEFORE DELETE ON partners FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_partner_change();
--> statement-breakpoint
DROP TRIGGER period_locks_change ON period_locks;
CREATE TRIGGER period_locks_change BEFORE INSERT OR UPDATE ON period_locks FOR EACH ROW EXECUTE FUNCTION app.check_period_lock_change();
CREATE TRIGGER period_locks_delete BEFORE DELETE ON period_locks FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_period_lock_change();
--> statement-breakpoint
DROP TRIGGER profit_distributions_change ON profit_distributions;
CREATE TRIGGER profit_distributions_change BEFORE INSERT OR UPDATE ON profit_distributions FOR EACH ROW EXECUTE FUNCTION app.check_profit_distribution_change();
CREATE TRIGGER profit_distributions_delete BEFORE DELETE ON profit_distributions FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_profit_distribution_change();
--> statement-breakpoint
DROP TRIGGER purchase_documents_change ON purchase_documents;
CREATE TRIGGER purchase_documents_change BEFORE INSERT OR UPDATE ON purchase_documents FOR EACH ROW EXECUTE FUNCTION app.check_purchase_document_change();
CREATE TRIGGER purchase_documents_delete BEFORE DELETE ON purchase_documents FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_purchase_document_change();
--> statement-breakpoint
DROP TRIGGER purchase_document_lines_change ON purchase_document_lines;
CREATE TRIGGER purchase_document_lines_change BEFORE INSERT OR UPDATE ON purchase_document_lines FOR EACH ROW EXECUTE FUNCTION app.check_purchase_document_line_change();
CREATE TRIGGER purchase_document_lines_delete BEFORE DELETE ON purchase_document_lines FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_purchase_document_line_change();
--> statement-breakpoint
DROP TRIGGER sales_invoices_change ON sales_invoices;
CREATE TRIGGER sales_invoices_change BEFORE INSERT OR UPDATE ON sales_invoices FOR EACH ROW EXECUTE FUNCTION app.check_sales_invoice_change();
CREATE TRIGGER sales_invoices_delete BEFORE DELETE ON sales_invoices FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_sales_invoice_change();
--> statement-breakpoint
DROP TRIGGER sales_invoice_lines_change ON sales_invoice_lines;
CREATE TRIGGER sales_invoice_lines_change BEFORE INSERT OR UPDATE ON sales_invoice_lines FOR EACH ROW EXECUTE FUNCTION app.check_sales_invoice_line_change();
CREATE TRIGGER sales_invoice_lines_delete BEFORE DELETE ON sales_invoice_lines FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_sales_invoice_line_change();
--> statement-breakpoint
DROP TRIGGER vat_returns_change ON vat_returns;
CREATE TRIGGER vat_returns_change BEFORE INSERT OR UPDATE ON vat_returns FOR EACH ROW EXECUTE FUNCTION app.check_vat_return_change();
CREATE TRIGGER vat_returns_delete BEFORE DELETE ON vat_returns FOR EACH ROW WHEN (NOT app.is_being_deleted(OLD.administration_id)) EXECUTE FUNCTION app.check_vat_return_change();
--> statement-breakpoint

-- ===== Who leaves with it =====
-- Whoever has or had access here, has none anywhere else and is in no other audit log.
CREATE FUNCTION app.users_only_in(p_administration_id uuid) RETURNS SETOF text
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT u.id FROM auth.users u
     WHERE u.id IN (SELECT m.user_id FROM public.memberships m WHERE m.administration_id = p_administration_id
                    UNION SELECT l.actor_user_id FROM public.audit_log l WHERE l.administration_id = p_administration_id
                    UNION SELECT i.accepted_by_user_id FROM public.invitations i WHERE i.administration_id = p_administration_id)
       AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = u.id AND m.administration_id <> p_administration_id)
       AND NOT EXISTS (SELECT 1 FROM public.audit_log l WHERE l.actor_user_id = u.id AND l.administration_id <> p_administration_id)
     ORDER BY u.id
  $$;
--> statement-breakpoint

-- ===== Deleting =====
-- The administration has to be read-only first. That lets changes that are busy finish and refuses new ones, so
-- nothing waits for this transaction while this one waits for it.
CREATE FUNCTION app.delete_administration(p_administration_id uuid) RETURNS TABLE (deleted_at timestamptz, removed_users int)
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_locked text[];
  v_users text[];
  v_deletes text;
BEGIN
  PERFORM 1 FROM public.administrations a WHERE a.id = p_administration_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administration % does not exist', p_administration_id USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.read_only_administrations r WHERE r.administration_id = p_administration_id) THEN
    RAISE EXCEPTION 'Administration % has to be read-only before it is deleted', p_administration_id USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  INSERT INTO public.deleted_administrations (administration_id) VALUES (p_administration_id);

  -- Locked first and looked at again after it: somebody who is just getting access elsewhere stays.
  v_locked := ARRAY(SELECT u.id FROM auth.users u WHERE u.id IN (SELECT app.users_only_in(p_administration_id)) ORDER BY u.id FOR UPDATE);
  v_users := ARRAY(SELECT o FROM app.users_only_in(p_administration_id) o WHERE o = ANY (v_locked));

  -- One statement, because tables refer to each other in circles and the references are checked at its end.
  -- From the catalog, so that a new table is never forgotten. The commands of 0025_management.sql stay: only ids,
  -- so that repeating an old one does nothing.
  SELECT string_agg(format('d%s AS (DELETE FROM public.%I WHERE administration_id = $1)', c.oid, c.relname), ', ') INTO v_deletes
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname NOT IN ('administrations', 'deleted_administrations', 'management_commands');
  EXECUTE 'WITH ' || v_deletes || ' DELETE FROM public.administrations WHERE id = $1' USING p_administration_id;

  -- Connections with this administration, also half-made ones. As revokeClient (src/services/access.ts): an app
  -- stays known for as long as a token it still has could be valid.
  UPDATE auth.oauth_clients c SET updated_at = now() AT TIME ZONE 'UTC'
   WHERE c.client_id IN (SELECT k.client_id FROM auth.oauth_consents k WHERE k.reference_id = p_administration_id::text OR k.user_id = ANY (v_users));
  UPDATE auth.oauth_clients c SET reference_id = NULL WHERE c.reference_id = p_administration_id::text;
  DELETE FROM auth.oauth_access_tokens t WHERE t.reference_id = p_administration_id::text;
  DELETE FROM auth.oauth_refresh_tokens t WHERE t.reference_id = p_administration_id::text;
  DELETE FROM auth.oauth_consents k WHERE k.reference_id = p_administration_id::text;
  DELETE FROM auth.verifications v
   WHERE strpos(v.value, p_administration_id::text) > 0 OR EXISTS (SELECT 1 FROM unnest(v_users) o WHERE strpos(v.value, o) > 0);
  UPDATE auth.sessions s SET active_administration_id = NULL WHERE s.active_administration_id = p_administration_id::text;

  -- An app that somebody connected first can be in use by others. Passkeys, sessions and tokens go with the user.
  UPDATE auth.oauth_clients c SET user_id = NULL WHERE c.user_id = ANY (v_users);
  DELETE FROM auth.users u WHERE u.id = ANY (v_users);
  RETURN QUERY SELECT d.deleted_at, cardinality(v_users) FROM public.deleted_administrations d WHERE d.administration_id = p_administration_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.check_administration_is_gone(), app.is_being_deleted(uuid), app.users_only_in(uuid), app.delete_administration(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_being_deleted(uuid) TO frugalbird_app;
