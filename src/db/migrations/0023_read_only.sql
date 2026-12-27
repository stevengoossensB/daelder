-- Read-only administrations (SPEC.md point 14, PLAN.md phase 16). Whoever runs the server can put a whole
-- administration on read-only; the app cannot, and cannot undo it either: it may only SELECT this table.
-- A row means read-only since that moment, no row means that nothing is different.

CREATE TABLE "read_only_administrations" (
	"administration_id" uuid PRIMARY KEY NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "read_only_administrations" ADD CONSTRAINT "read_only_administrations_administration_id_administrations_id_fk" FOREIGN KEY ("administration_id") REFERENCES "public"."administrations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE read_only_administrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE read_only_administrations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON read_only_administrations FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
GRANT SELECT ON read_only_administrations TO frugalbird_app;
--> statement-breakpoint

-- ===== The check =====
-- Every change holds this lock (shared) until its transaction ends, and switching takes it exclusively
-- (src/services/read-only.ts). So a booking that was busy is in before the switch, or is refused as a whole.
CREATE FUNCTION app.read_only_lock_key(p_administration_id uuid) RETURNS bigint
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
  AS $$ SELECT hashtextextended('daelder.read_only:' || p_administration_id::text, 0) $$;
--> statement-breakpoint
CREATE FUNCTION app.assert_not_read_only(p_administration_id uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_administration_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(app.read_only_lock_key(p_administration_id));
  -- A new statement, so with a snapshot from after the lock.
  IF EXISTS (SELECT 1 FROM public.read_only_administrations r WHERE r.administration_id = p_administration_id) THEN
    RAISE EXCEPTION 'Administration % is read-only', p_administration_id USING ERRCODE = 'insufficient_privilege';
  END IF;
END $$;
--> statement-breakpoint
-- session_user is who is connected, also inside the functions of 0018_access.sql, which run as the owner of the
-- tables. The owner itself (scripts, migrations, restoring a backup) is not held back.
CREATE FUNCTION app.connected_as_table_owner(p_table oid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = p_table AND pg_get_userbyid(c.relowner) = session_user) $$;
--> statement-breakpoint
-- Once per statement: row level security lets the app role change rows of the active administration only.
CREATE FUNCTION app.refuse_read_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT app.connected_as_table_owner(TG_RELID) THEN
    PERFORM app.assert_not_read_only(app.current_administration_id());
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- Per row, where it depends on the row: who has access is changed by functions that see every administration.
CREATE FUNCTION app.refuse_read_only_row() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT app.connected_as_table_owner(TG_RELID) THEN
    PERFORM app.assert_not_read_only(NEW.administration_id);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- ===== On every table =====
-- A new table gets this trigger in its own migration; tests/integration/read-only.test.ts fails without it.
-- Not here: the audit log and the idempotency keys, which an export and taking away access also write.
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND c.relname NOT IN ('read_only_administrations', 'audit_log', 'idempotency_keys', 'documents', 'memberships', 'invitations')
  LOOP
    EXECUTE format('CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only()', t);
  END LOOP;
END $$;
--> statement-breakpoint
-- An export and the PDF of a final invoice are kept the first time somebody opens them. The app role cannot
-- change or delete a document at all.
CREATE TRIGGER a_read_only BEFORE INSERT ON documents
  FOR EACH ROW WHEN (NEW.kind NOT IN ('export', 'sales_pdf')) EXECUTE FUNCTION app.refuse_read_only_row();
-- Taking away access stays possible: that deletes a membership and revokes invitations. Nobody comes in.
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION app.refuse_read_only_row();
CREATE TRIGGER a_read_only BEFORE INSERT ON invitations
  FOR EACH ROW EXECUTE FUNCTION app.refuse_read_only_row();
--> statement-breakpoint
-- As in 0018_access.sql, but the link opens nothing while the administration is read-only: otherwise somebody
-- would make a passkey first and be refused after it.
CREATE OR REPLACE FUNCTION app.invitation_by_token(p_token_hash text) RETURNS TABLE (administration_name text, name text, email text, role text, invited_by text, has_account boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT a.name, i.name, i.email, i.role, u.name, app.has_account(i.email)
      FROM public.invitations i JOIN public.administrations a ON a.id = i.administration_id LEFT JOIN auth.users u ON u.id = i.created_by_user_id
     WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
       AND NOT EXISTS (SELECT 1 FROM public.read_only_administrations r WHERE r.administration_id = i.administration_id)
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.read_only_lock_key(uuid), app.assert_not_read_only(uuid), app.connected_as_table_owner(oid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_only_lock_key(uuid), app.assert_not_read_only(uuid), app.connected_as_table_owner(oid) TO frugalbird_app;
