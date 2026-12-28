-- A password next to the passkey, and invitations by e-mail (PLAN.md fase 18, B184-B189).

-- ===== What the two-factor plugin of Better Auth generates =====
ALTER TABLE "auth"."users" ADD COLUMN "two_factor_enabled" boolean DEFAULT false;
--> statement-breakpoint
CREATE TABLE "auth"."two_factors" (
	"id" text PRIMARY KEY NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" text NOT NULL,
	"verified" boolean DEFAULT true,
	"failed_verification_count" integer DEFAULT 0,
	"locked_until" timestamp
);
--> statement-breakpoint
ALTER TABLE "auth"."two_factors" ADD CONSTRAINT "two_factors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "twoFactors_secret_idx" ON "auth"."two_factors" USING btree ("secret");
--> statement-breakpoint
CREATE INDEX "twoFactors_userId_idx" ON "auth"."two_factors" USING btree ("user_id");
--> statement-breakpoint
-- Better Auth looks an address up in lower case; create-user once kept it as it was typed. An address that is
-- there twice stays as it is: that account goes on with its passkey.
UPDATE auth.users u SET email = lower(u.email)
 WHERE u.email <> lower(u.email) AND NOT EXISTS (SELECT 1 FROM auth.users o WHERE o.id <> u.id AND lower(o.email) = lower(u.email));
--> statement-breakpoint

-- ===== Invitations the app sends itself =====
-- Then only somebody who can read the mail of that address has the link, so using it proves the address.
ALTER TABLE "invitations" ADD COLUMN "mailed" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- As in 0018_access.sql, and an account with only a password is an account too.
CREATE OR REPLACE FUNCTION app.has_account(p_email text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM auth.users u WHERE lower(u.email) = p_email
                     AND (u.email_verified OR EXISTS (SELECT 1 FROM auth.passkeys p WHERE p.user_id = u.id)
                          OR EXISTS (SELECT 1 FROM auth.accounts c WHERE c.user_id = u.id AND c.password IS NOT NULL)
                          OR EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = u.id)))
  $$;
--> statement-breakpoint
-- As in 0018_access.sql, with whether the app mails the link: at most three in 24 hours for one administration, so
-- that nobody uses Daelder to send mail to strangers. The lock of assert_owner_session makes the count exact.
DROP FUNCTION app.create_invitation(text, text, text, text, text);
--> statement-breakpoint
CREATE FUNCTION app.create_invitation(p_session_token text, p_name text, p_email text, p_role text, p_token_hash text, p_mailed boolean DEFAULT false) RETURNS TABLE (id uuid, expires_at timestamptz)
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
  IF p_mailed AND (SELECT count(*) FROM public.invitations i WHERE i.administration_id = v_administration_id AND i.mailed AND i.created_at > now() - interval '24 hours') >= 3 THEN
    RAISE EXCEPTION 'Too many invitation mails for this administration today' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.invitations i SET revoked_at = now()
   WHERE i.administration_id = v_administration_id AND i.email = v_email AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  RETURN QUERY
    INSERT INTO public.invitations AS i (administration_id, name, email, role, token_hash, created_by_user_id, expires_at, mailed)
    VALUES (v_administration_id, btrim(p_name), v_email, p_role, p_token_hash, v_user_id, now() + interval '7 days', coalesce(p_mailed, false))
    RETURNING i.id, i.expires_at;
END $$;
--> statement-breakpoint
-- As in 0018_access.sql, but the address of somebody who used a mailed link is known to be theirs.
CREATE OR REPLACE FUNCTION app.register_invited_user(p_token_hash text, p_new_user_id text) RETURNS text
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
    VALUES (p_new_user_id, v_invitation.name, v_invitation.email, v_invitation.mailed, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')
    RETURNING id INTO v_user_id;
  ELSIF v_invitation.mailed THEN
    UPDATE auth.users u SET email_verified = true WHERE u.id = v_user_id;
  END IF;
  -- Nothing from before may still open an account that is used again: no session and no registration link.
  DELETE FROM auth.sessions s WHERE s.user_id = v_user_id;
  DELETE FROM auth.verifications v WHERE v.value = v_user_id;
  PERFORM app.join_administration(v_invitation, v_user_id);
  RETURN v_user_id;
END $$;
--> statement-breakpoint
-- For the mail that somebody accepted: to whoever invited them, as long as they still own the administration.
-- Nothing for a link that was not used, and nothing for the link of a first owner.
CREATE FUNCTION app.accepted_invitation(p_token_hash text) RETURNS TABLE (owner_name text, owner_email text, name text, email text, role text, administration_name text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT o.name, o.email, p.name, p.email, i.role, a.name
      FROM public.invitations i
      JOIN public.administrations a ON a.id = i.administration_id
      JOIN public.memberships m ON m.administration_id = i.administration_id AND m.user_id = i.created_by_user_id AND m.role = 'owner'
      JOIN auth.users o ON o.id = i.created_by_user_id
      JOIN auth.users p ON p.id = i.accepted_by_user_id
     WHERE i.token_hash = p_token_hash AND i.accepted_at IS NOT NULL
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.create_invitation(text, text, text, text, text, boolean), app.accepted_invitation(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_invitation(text, text, text, text, text, boolean) TO frugalbird_app;
GRANT EXECUTE ON FUNCTION app.accepted_invitation(text) TO frugalbird_auth;
