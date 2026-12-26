-- Access for others (PLAN.md fase 12, B80): four roles, invitations, and functions that are the only way to
-- change who has access. The app role still has nothing but SELECT on memberships and invitations. The
-- functions do not trust app.user_id, which the app role sets itself: they want the token of a session of an
-- owner, and the app role cannot read sessions.

ALTER TABLE "memberships" DROP CONSTRAINT "memberships_role_check";
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_check" CHECK ("memberships"."role" in ('owner', 'bookkeeper', 'preparer', 'viewer'));
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by_user_id" text,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "invitations_administration_id_id_key" UNIQUE("administration_id","id"),
	CONSTRAINT "invitations_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "invitations_role_check" CHECK ("invitations"."role" in ('bookkeeper', 'preparer', 'viewer')),
	CONSTRAINT "invitations_token_hash_check" CHECK ("invitations"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "invitations_name_check" CHECK (length(btrim("invitations"."name")) between 1 and 200 and "invitations"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "invitations_email_check" CHECK (length("invitations"."email") between 3 and 320 and "invitations"."email" = lower(btrim("invitations"."email"))),
	CONSTRAINT "invitations_accepted_check" CHECK (("invitations"."accepted_at" is null) = ("invitations"."accepted_by_user_id" is null) and ("invitations"."accepted_at" is null or "invitations"."revoked_at" is null))
);
--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_administration_id_administrations_id_fk" FOREIGN KEY ("administration_id") REFERENCES "public"."administrations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON invitations FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
GRANT SELECT ON invitations TO frugalbird_app;
--> statement-breakpoint

-- ===== Helpers, for the functions below only =====
-- The user of a session that is still valid, or NULL. Better Auth stores UTC without a time zone.
CREATE FUNCTION app.session_user_id(p_session_token text, p_recent boolean) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT s.user_id FROM auth.sessions s
     WHERE s.token = p_session_token
       AND s.expires_at > (now() AT TIME ZONE 'UTC')
       AND (NOT p_recent OR s.created_at > (now() AT TIME ZONE 'UTC') - interval '10 minutes')
  $$;
--> statement-breakpoint
-- The owner behind the session, for the active administration. Takes the lock under which access changes, so
-- that two owners cannot remove each other at the same time; bookings do not wait for it.
CREATE FUNCTION app.assert_owner_session(p_session_token text, p_recent boolean) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_administration_id uuid := app.current_administration_id();
  v_user_id text;
BEGIN
  IF v_administration_id IS NULL THEN
    RAISE EXCEPTION 'No active administration' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- With an older snapshot the checks after the lock would not see what the other owner just did.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Changing access needs read committed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM public.administrations a WHERE a.id = v_administration_id FOR NO KEY UPDATE;
  v_user_id := app.session_user_id(p_session_token, false);
  IF v_user_id IS NULL OR v_user_id IS DISTINCT FROM app.current_user_id() OR NOT EXISTS (
    SELECT 1 FROM public.memberships m WHERE m.administration_id = v_administration_id AND m.user_id = v_user_id AND m.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'Only an owner who is signed in can change access' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_recent AND app.session_user_id(p_session_token, true) IS NULL THEN
    RAISE EXCEPTION 'Changing access needs a recent sign-in' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_user_id;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.assert_other_owner(p_administration_id uuid, p_user_id text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.administration_id = p_administration_id AND m.role = 'owner' AND m.user_id <> p_user_id) THEN
    RAISE EXCEPTION 'The last owner of an administration must stay' USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
-- An invitation that can still be used, locked until commit so that it works once.
CREATE FUNCTION app.lock_invitation(p_token_hash text) RETURNS public.invitations
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_invitation public.invitations;
BEGIN
  SELECT * INTO v_invitation FROM public.invitations i
   WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This invitation is not valid any more' USING ERRCODE = 'check_violation';
  END IF;
  RETURN v_invitation;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.join_administration(p_invitation public.invitations, p_user_id text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.memberships m WHERE m.administration_id = p_invitation.administration_id AND m.user_id = p_user_id) THEN
    RAISE EXCEPTION 'This user already has access to the administration' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.memberships (administration_id, user_id, role) VALUES (p_invitation.administration_id, p_user_id, p_invitation.role);
  UPDATE public.invitations SET accepted_at = now(), accepted_by_user_id = p_user_id WHERE id = p_invitation.id;
  INSERT INTO public.audit_log (administration_id, actor_user_id, source, action, entity_type, entity_id, summary)
  VALUES (p_invitation.administration_id, p_user_id, 'ui', 'member.join', 'membership', p_user_id, jsonb_build_object('role', p_invitation.role, 'invitationId', p_invitation.id));
END $$;
--> statement-breakpoint

-- ===== For the owner, called by the app role =====
-- A new invitation replaces the open one for the same address.
CREATE FUNCTION app.create_invitation(p_session_token text, p_name text, p_email text, p_role text, p_token_hash text) RETURNS TABLE (id uuid, expires_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_user_id text := app.assert_owner_session(p_session_token, true);
  v_administration_id uuid := app.current_administration_id();
  v_email text := lower(btrim(p_email));
BEGIN
  IF EXISTS (SELECT 1 FROM public.memberships m JOIN auth.users u ON u.id = m.user_id WHERE m.administration_id = v_administration_id AND lower(u.email) = v_email) THEN
    RAISE EXCEPTION 'This user already has access to the administration' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.invitations i SET revoked_at = now()
   WHERE i.administration_id = v_administration_id AND i.email = v_email AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  RETURN QUERY
    INSERT INTO public.invitations AS i (administration_id, name, email, role, token_hash, created_by_user_id, expires_at)
    VALUES (v_administration_id, btrim(p_name), v_email, p_role, p_token_hash, v_user_id, now() + interval '7 days')
    RETURNING i.id, i.expires_at;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.revoke_invitation(p_session_token text, p_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM app.assert_owner_session(p_session_token, false);
  UPDATE public.invitations i SET revoked_at = now()
   WHERE i.administration_id = app.current_administration_id() AND i.id = p_id AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  RETURN FOUND;
END $$;
--> statement-breakpoint
-- Returns the role before the change, or NULL when the user is no member.
CREATE FUNCTION app.change_member_role(p_session_token text, p_user_id text, p_role text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_administration_id uuid := app.current_administration_id();
  v_role text;
BEGIN
  PERFORM app.assert_owner_session(p_session_token, true);
  SELECT m.role INTO v_role FROM public.memberships m WHERE m.administration_id = v_administration_id AND m.user_id = p_user_id;
  IF v_role IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_role = 'owner' AND p_role IS DISTINCT FROM 'owner' THEN
    PERFORM app.assert_other_owner(v_administration_id, p_user_id);
    -- Links this owner handed out would outlive the right to invite.
    UPDATE public.invitations i SET revoked_at = now()
     WHERE i.administration_id = v_administration_id AND i.created_by_user_id = p_user_id AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  END IF;
  UPDATE public.memberships m SET role = p_role WHERE m.administration_id = v_administration_id AND m.user_id = p_user_id;
  RETURN v_role;
END $$;
--> statement-breakpoint
-- Takes away the access and everything that could bring it back: the MCP connections to this administration,
-- with their tokens and codes, and open invitations for or by this user. Returns the role, or NULL for no member.
CREATE FUNCTION app.remove_member(p_session_token text, p_user_id text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_administration_id uuid := app.current_administration_id();
  v_role text;
  v_clients text[];
BEGIN
  PERFORM app.assert_owner_session(p_session_token, false);
  SELECT m.role INTO v_role FROM public.memberships m WHERE m.administration_id = v_administration_id AND m.user_id = p_user_id;
  IF v_role IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_role = 'owner' THEN
    PERFORM app.assert_other_owner(v_administration_id, p_user_id);
  END IF;
  DELETE FROM public.memberships m WHERE m.administration_id = v_administration_id AND m.user_id = p_user_id;
  UPDATE public.invitations i SET revoked_at = now()
   WHERE i.administration_id = v_administration_id AND i.accepted_at IS NULL AND i.revoked_at IS NULL
     AND (i.created_by_user_id = p_user_id OR i.email = (SELECT lower(btrim(u.email)) FROM auth.users u WHERE u.id = p_user_id));
  -- As revokeClient (src/services/access.ts), in the same order, or the two could wait for each other.
  WITH gone AS (DELETE FROM auth.oauth_consents k WHERE k.user_id = p_user_id AND k.reference_id = v_administration_id::text RETURNING k.client_id)
  SELECT array_agg(gone.client_id) INTO v_clients FROM gone;
  DELETE FROM auth.oauth_access_tokens t WHERE t.user_id = p_user_id AND t.reference_id = v_administration_id::text;
  DELETE FROM auth.oauth_refresh_tokens t WHERE t.user_id = p_user_id AND t.reference_id = v_administration_id::text;
  -- A client stays known for as long as a token it still has could be valid.
  PERFORM 1 FROM auth.oauth_clients c WHERE c.client_id = ANY (v_clients) ORDER BY c.client_id FOR NO KEY UPDATE;
  UPDATE auth.oauth_clients c SET updated_at = now() AT TIME ZONE 'UTC' WHERE c.client_id = ANY (v_clients);
  DELETE FROM auth.verifications v
   WHERE CASE WHEN v.value LIKE '{"type":"authorization_code"%'
              THEN v.value::jsonb ->> 'userId' = p_user_id AND v.value::jsonb ->> 'referenceId' = v_administration_id::text
              ELSE false END;
  UPDATE auth.sessions s SET active_administration_id = NULL WHERE s.user_id = p_user_id AND s.active_administration_id = v_administration_id::text;
  RETURN v_role;
END $$;
--> statement-breakpoint

-- ===== For the invited person, called by the auth role =====
-- What the page of the link shows; nothing for a link that is used, revoked or expired. An account counts once
-- it has a passkey or access to something, or when somebody with access to the server made it or vouched for it
-- (email_verified, scripts/create-user.ts): a link must never add a passkey to an account like that.
CREATE FUNCTION app.has_account(p_email text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM auth.users u WHERE lower(u.email) = p_email
                     AND (u.email_verified OR EXISTS (SELECT 1 FROM auth.passkeys p WHERE p.user_id = u.id) OR EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = u.id)))
  $$;
--> statement-breakpoint
CREATE FUNCTION app.invitation_by_token(p_token_hash text) RETURNS TABLE (administration_name text, name text, email text, role text, invited_by text, has_account boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT a.name, i.name, i.email, i.role, u.name, app.has_account(i.email)
      FROM public.invitations i JOIN public.administrations a ON a.id = i.administration_id LEFT JOIN auth.users u ON u.id = i.created_by_user_id
     WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
  $$;
--> statement-breakpoint
-- Somebody without an account verified a new passkey: makes the user and gives the access, in one go.
CREATE FUNCTION app.register_invited_user(p_token_hash text, p_new_user_id text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_invitation public.invitations := app.lock_invitation(p_token_hash);
  v_user_id text;
BEGIN
  -- One at a time per address, also from links of two administrations.
  PERFORM pg_advisory_xact_lock(hashtextextended('daelder.invited:' || v_invitation.email, 0));
  IF app.has_account(v_invitation.email) THEN
    RAISE EXCEPTION 'This user already has an account' USING ERRCODE = 'check_violation';
  END IF;
  SELECT u.id INTO v_user_id FROM auth.users u WHERE lower(u.email) = v_invitation.email LIMIT 1;
  IF v_user_id IS NULL THEN
    INSERT INTO auth.users (id, name, email, email_verified, created_at, updated_at)
    VALUES (p_new_user_id, v_invitation.name, v_invitation.email, false, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')
    RETURNING id INTO v_user_id;
  END IF;
  -- Nothing from before may still open an account that is used again: no session and no registration link.
  DELETE FROM auth.sessions s WHERE s.user_id = v_user_id;
  DELETE FROM auth.verifications v WHERE v.value = v_user_id;
  PERFORM app.join_administration(v_invitation, v_user_id);
  RETURN v_user_id;
END $$;
--> statement-breakpoint
-- Somebody with an account accepts while signed in. The invitation is for one address, whoever has the link. A
-- session that was left open is not enough: accepting ends the others.
CREATE FUNCTION app.accept_invitation(p_token_hash text, p_session_token text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_invitation public.invitations := app.lock_invitation(p_token_hash);
  v_user_id text := app.session_user_id(p_session_token, false);
BEGIN
  IF v_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_user_id AND lower(u.email) = v_invitation.email) THEN
    RAISE EXCEPTION 'This invitation is for somebody else' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app.session_user_id(p_session_token, true) IS NULL THEN
    RAISE EXCEPTION 'Accepting an invitation needs a recent sign-in' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.join_administration(v_invitation, v_user_id);
  -- Whoever was in before may have a session left on a device they lost: only the one that accepts goes on.
  DELETE FROM auth.sessions s WHERE s.user_id = v_user_id AND s.token <> p_session_token;
  RETURN v_invitation.administration_id;
END $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.session_user_id(text, boolean), app.assert_owner_session(text, boolean), app.assert_other_owner(uuid, text),
  app.lock_invitation(text), app.join_administration(public.invitations, text), app.has_account(text),
  app.create_invitation(text, text, text, text, text), app.revoke_invitation(text, uuid), app.change_member_role(text, text, text), app.remove_member(text, text),
  app.invitation_by_token(text), app.register_invited_user(text, text), app.accept_invitation(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_invitation(text, text, text, text, text), app.revoke_invitation(text, uuid), app.change_member_role(text, text, text), app.remove_member(text, text) TO frugalbird_app;
GRANT EXECUTE ON FUNCTION app.invitation_by_token(text), app.register_invited_user(text, text), app.accept_invitation(text, text) TO frugalbird_auth;
