-- The management link (SPEC.md point 15, PLAN.md phase 16): another program on the same server may ask four
-- things. It connects through a process of its own (scripts/management.ts), under a role that can run the
-- five functions at the end and nothing else: no table, no other function. That role only exists when somebody
-- turns the link on, so the grants are not here but in grantManagement (src/db/admin.ts).

-- ===== What was asked =====
-- One row per command that was carried out, under the key the caller gave it, so that asking again gives the
-- same answer. No name, e-mail address or link. The rows stay when the administration is deleted (there is no
-- foreign key for that reason): a late repeat of an old command must not make a new administration.
CREATE TABLE "management_commands" (
	"key" text PRIMARY KEY NOT NULL,
	"administration_id" uuid NOT NULL,
	"command" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result_at" timestamp with time zone,
	CONSTRAINT "management_commands_key_check" CHECK ("management_commands"."key" ~ '^[A-Za-z0-9_-]{16,100}$'),
	CONSTRAINT "management_commands_command_check" CHECK ("management_commands"."command" in ('create', 'read_only_on', 'read_only_off', 'delete'))
);
--> statement-breakpoint
CREATE INDEX "management_commands_administration_idx" ON "management_commands" USING btree ("administration_id","command");
--> statement-breakpoint
ALTER TABLE management_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE management_commands FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON management_commands FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
GRANT SELECT ON management_commands TO frugalbird_app;
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON management_commands FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
--> statement-breakpoint

-- ===== The start link =====
-- An invitation for the first owner, for 24 hours, that nobody in the app made. Everything 0018_access.sql
-- decides about invitations holds for it too: it works once, for one address, and never adds a passkey to an
-- account that is there already. An owner still cannot invite another owner.
ALTER TABLE "invitations" ALTER COLUMN "created_by_user_id" DROP NOT NULL;
ALTER TABLE "invitations" DROP CONSTRAINT "invitations_role_check";
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_role_check" CHECK ("invitations"."role" in ('owner', 'bookkeeper', 'preparer', 'viewer'));
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_start_link_check" CHECK (("invitations"."role" = 'owner') = ("invitations"."created_by_user_id" is null));
--> statement-breakpoint

-- ===== Switching read-only, for the script and for the link =====
-- `changed` is false when it already was as asked: nothing is written then, and `since` stays what it was.
CREATE FUNCTION app.set_read_only(p_administration_id uuid, p_on boolean) RETURNS TABLE (name text, since timestamptz, changed boolean)
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_name text;
  v_since timestamptz;
BEGIN
  -- This lock before the next one: the first setup takes them in the same order.
  SELECT a.name INTO v_name FROM public.administrations a WHERE a.id = p_administration_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administration % does not exist', p_administration_id USING ERRCODE = 'no_data_found';
  END IF;
  -- Waits for every change that is busy, and makes the next ones wait.
  PERFORM pg_advisory_xact_lock(app.read_only_lock_key(p_administration_id));
  SELECT r.since INTO v_since FROM public.read_only_administrations r WHERE r.administration_id = p_administration_id;
  IF FOUND = p_on THEN
    RETURN QUERY SELECT v_name, v_since, false;
    RETURN;
  END IF;
  IF p_on THEN
    v_since := clock_timestamp();
    INSERT INTO public.read_only_administrations (administration_id, since) VALUES (p_administration_id, v_since);
  ELSE
    v_since := NULL;
    DELETE FROM public.read_only_administrations r WHERE r.administration_id = p_administration_id;
  END IF;
  INSERT INTO public.audit_log (administration_id, source, action, entity_type, entity_id, request_id)
  VALUES (p_administration_id, 'system', CASE WHEN p_on THEN 'administration.read_only_on' ELSE 'administration.read_only_off' END, 'administration', p_administration_id::text, gen_random_uuid());
  RETURN QUERY SELECT v_name, v_since, true;
END $$;
--> statement-breakpoint

-- ===== Helpers of the link =====
-- A refusal has SQLSTATE DM001 and a fixed code as its message (src/services/management.ts).
-- The command that was carried out under this key, or NULL. Holds the key until commit: the same command twice
-- at the same time is carried out once.
CREATE FUNCTION app.management_earlier(p_key text, p_command text, p_administration_id uuid) RETURNS public.management_commands
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_earlier public.management_commands;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('daelder.management:' || p_key, 0));
  SELECT * INTO v_earlier FROM public.management_commands c WHERE c.key = p_key;
  IF FOUND AND (v_earlier.command <> p_command OR v_earlier.administration_id <> coalesce(p_administration_id, v_earlier.administration_id)) THEN
    RAISE EXCEPTION 'key_reused' USING ERRCODE = 'DM001';
  END IF;
  RETURN v_earlier;
END $$;
--> statement-breakpoint
-- Only administrations that were made through the link. Any other one does not exist for it, so a stolen key does
-- not reach the books somebody keeps on the same server.
CREATE FUNCTION app.management_assert_known(p_administration_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.management_commands c WHERE c.administration_id = p_administration_id AND c.command = 'create') THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'DM001';
  END IF;
END $$;
--> statement-breakpoint

-- ===== The four commands =====
-- A new administration as scripts/create-user.ts makes it, but without an owner: that is whoever uses the link.
-- Asked again it gives a new link and the old one stops working, until somebody used one; `link_expires_at` is
-- NULL from then on.
CREATE FUNCTION app.management_create(p_key text, p_name text, p_email text, p_token_hash text, p_administration_name text, p_vat_codes jsonb, p_accounts jsonb)
  RETURNS TABLE (administration_id uuid, link_expires_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_id uuid := (app.management_earlier(p_key, 'create', NULL)).administration_id;
  v_email text := lower(btrim(p_email));
  v_expires_at timestamptz := now() + interval '24 hours';
BEGIN
  IF v_id IS NOT NULL THEN
    PERFORM 1 FROM public.administrations a WHERE a.id = v_id FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'deleted' USING ERRCODE = 'DM001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.invitations i WHERE i.administration_id = v_id AND i.role = 'owner' AND i.email = v_email AND i.name = btrim(p_name)) THEN
      RAISE EXCEPTION 'key_reused' USING ERRCODE = 'DM001';
    END IF;
    -- Waits for somebody who is using the link at this moment; looked at again after it.
    UPDATE public.invitations i SET revoked_at = now() WHERE i.administration_id = v_id AND i.role = 'owner' AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
    IF EXISTS (SELECT 1 FROM public.invitations i WHERE i.administration_id = v_id AND i.role = 'owner' AND i.accepted_at IS NOT NULL) THEN
      RETURN QUERY SELECT v_id, NULL::timestamptz;
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM public.read_only_administrations r WHERE r.administration_id = v_id) THEN
      RAISE EXCEPTION 'read_only' USING ERRCODE = 'DM001';
    END IF;
  ELSE
    INSERT INTO public.administrations AS a (name) VALUES (p_administration_name) RETURNING a.id INTO v_id;
    INSERT INTO public.vat_codes (administration_id, code, name, direction, rate_bps, mechanism, base_rubric, vat_rubric, deduction_rubric, period_basis, requires_customer_vat_id, invoice_note)
    SELECT v_id, c."code", c."name", c."direction", c."rateBps", c."mechanism", c."baseRubric", c."vatRubric", c."deductionRubric", c."periodBasis", c."requiresCustomerVatId", c."invoiceNote"
      FROM jsonb_to_recordset(p_vat_codes) AS c("code" text, "name" text, "direction" text, "rateBps" int, "mechanism" text, "baseRubric" text, "vatRubric" text, "deductionRubric" text, "periodBasis" text, "requiresCustomerVatId" boolean, "invoiceNote" text);
    INSERT INTO public.ledger_accounts (administration_id, code, name, type, system_role, closes_at_year_end, default_vat_code_id)
    SELECT v_id, l."code", l."name", l."type", l."systemRole", l."closesAtYearEnd", v.id
      FROM jsonb_to_recordset(p_accounts) AS l("code" text, "name" text, "type" text, "systemRole" text, "closesAtYearEnd" boolean, "defaultVatCode" text)
      LEFT JOIN public.vat_codes v ON v.administration_id = v_id AND v.code = l."defaultVatCode";
    INSERT INTO public.management_commands (key, administration_id, command) VALUES (p_key, v_id, 'create');
  END IF;
  INSERT INTO public.invitations (administration_id, name, email, role, token_hash, expires_at) VALUES (v_id, btrim(p_name), v_email, 'owner', p_token_hash, v_expires_at);
  RETURN QUERY SELECT v_id, v_expires_at;
END $$;
--> statement-breakpoint
-- Since when it is read-only, or NULL. Asked again it gives the first answer and changes nothing, also when it was
-- switched again in between.
CREATE FUNCTION app.management_set_read_only(p_key text, p_administration_id uuid, p_on boolean) RETURNS timestamptz
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_command text := CASE WHEN p_on THEN 'read_only_on' ELSE 'read_only_off' END;
  v_earlier public.management_commands := app.management_earlier(p_key, v_command, p_administration_id);
  v_since timestamptz;
BEGIN
  PERFORM app.management_assert_known(p_administration_id);
  IF v_earlier.key IS NOT NULL THEN
    RETURN v_earlier.result_at;
  END IF;
  PERFORM 1 FROM public.administrations a WHERE a.id = p_administration_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'deleted' USING ERRCODE = 'DM001';
  END IF;
  SELECT s.since INTO v_since FROM app.set_read_only(p_administration_id, p_on) s;
  INSERT INTO public.management_commands (key, administration_id, command, result_at) VALUES (p_key, p_administration_id, v_command, v_since);
  RETURN v_since;
END $$;
--> statement-breakpoint
-- Deletes for good, but only after 30 days of read-only without a break. `p_files` is how many files the process
-- finds for this administration: none while there are documents means that it looks at the wrong storage, and
-- then the files would be left behind for good.
CREATE FUNCTION app.management_delete(p_key text, p_administration_id uuid, p_files int) RETURNS TABLE (deleted_at timestamptz, files_deleted_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_earlier public.management_commands := app.management_earlier(p_key, 'delete', p_administration_id);
  v_possible_at timestamptz;
BEGIN
  PERFORM app.management_assert_known(p_administration_id);
  -- Nobody can lift the read-only state between the check and the deletion: that waits for this lock.
  PERFORM 1 FROM public.administrations a WHERE a.id = p_administration_id FOR UPDATE;
  IF FOUND THEN
    -- Hours, so that a change of the clock does not count.
    SELECT r.since + interval '720 hours' INTO v_possible_at FROM public.read_only_administrations r WHERE r.administration_id = p_administration_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_read_only' USING ERRCODE = 'DM001';
    END IF;
    IF v_possible_at > now() THEN
      RAISE EXCEPTION 'too_early' USING ERRCODE = 'DM001', DETAIL = to_char(v_possible_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    END IF;
    IF coalesce(p_files, 0) = 0 AND EXISTS (SELECT 1 FROM public.documents d WHERE d.administration_id = p_administration_id) THEN
      RAISE EXCEPTION 'storage_mismatch' USING ERRCODE = 'DM001';
    END IF;
    PERFORM app.delete_administration(p_administration_id);
  END IF;
  IF v_earlier.key IS NULL THEN
    INSERT INTO public.management_commands (key, administration_id, command, result_at)
    SELECT p_key, d.administration_id, 'delete', d.deleted_at FROM public.deleted_administrations d WHERE d.administration_id = p_administration_id;
  END IF;
  RETURN QUERY SELECT d.deleted_at, d.files_deleted_at FROM public.deleted_administrations d WHERE d.administration_id = p_administration_id;
END $$;
--> statement-breakpoint
-- The second half of deleting: the process removed the files and saw that none came back.
CREATE FUNCTION app.management_files_deleted(p_administration_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM app.management_assert_known(p_administration_id);
  UPDATE public.deleted_administrations d SET files_deleted_at = now() WHERE d.administration_id = p_administration_id AND d.files_deleted_at IS NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.management_status(p_administration_id uuid) RETURNS TABLE (present boolean, start_link_used boolean, read_only_since timestamptz, deleted_at timestamptz, files_deleted_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM app.management_assert_known(p_administration_id);
  RETURN QUERY SELECT
    EXISTS (SELECT 1 FROM public.administrations a WHERE a.id = p_administration_id),
    EXISTS (SELECT 1 FROM public.invitations i WHERE i.administration_id = p_administration_id AND i.role = 'owner' AND i.accepted_at IS NOT NULL),
    (SELECT r.since FROM public.read_only_administrations r WHERE r.administration_id = p_administration_id),
    d.deleted_at, d.files_deleted_at
    FROM (SELECT 1) x LEFT JOIN public.deleted_administrations d ON d.administration_id = p_administration_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_read_only(uuid, boolean), app.management_earlier(text, text, uuid), app.management_assert_known(uuid),
  app.management_create(text, text, text, text, text, jsonb, jsonb), app.management_set_read_only(text, uuid, boolean), app.management_delete(text, uuid, int),
  app.management_files_deleted(uuid), app.management_status(uuid) FROM PUBLIC;
