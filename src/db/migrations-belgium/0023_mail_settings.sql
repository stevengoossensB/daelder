-- The mail accounts of an administration and what they are used for, for a Dutch and a Belgian one (docs/beslissingen-belgie.md
-- BE68). No row in mail_settings: invoices go through the mail server of the installation. The app encrypts the tokens and
-- passwords; the database never sees them.
CREATE TABLE "mail_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"provider" text NOT NULL,
	"email" text NOT NULL,
	"may_read" boolean NOT NULL,
	"secret_encrypted" text NOT NULL,
	-- The provider does not accept the sign-in any more: an owner signs in again.
	"ended" boolean DEFAULT false NOT NULL,
	"updated_by_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_accounts_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "mail_accounts_administration_id_provider_email_key" UNIQUE ("administration_id", "provider", "email"),
	CONSTRAINT "mail_accounts_provider_check" CHECK ("provider" IN ('microsoft', 'gmail')),
	CONSTRAINT "mail_accounts_sealed_check" CHECK ("secret_encrypted" LIKE 'v1.%')
);
--> statement-breakpoint
CREATE TABLE "mail_settings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"administration_id" uuid NOT NULL REFERENCES "administrations" ("id"),
	"send_account_id" uuid,
	"from_address" text,
	"from_name" text,
	"reply_to" text,
	"read_account_id" uuid,
	-- Null: the mailbox of the account itself.
	"read_mailbox" text,
	"read_folder_id" text,
	"read_folder_name" text,
	"processed_folder_id" text,
	"processed_folder_name" text,
	"updated_by_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_settings_administration_id_id_key" UNIQUE ("administration_id", "id"),
	CONSTRAINT "mail_settings_administration_id_key" UNIQUE ("administration_id"),
	CONSTRAINT "mail_settings_send_account_fk" FOREIGN KEY ("administration_id", "send_account_id") REFERENCES "mail_accounts" ("administration_id", "id"),
	CONSTRAINT "mail_settings_read_account_fk" FOREIGN KEY ("administration_id", "read_account_id") REFERENCES "mail_accounts" ("administration_id", "id"),
	-- Used as a whole: a sender never belongs to another account than it was chosen for.
	CONSTRAINT "mail_settings_send_check" CHECK (("send_account_id" IS NULL) = ("from_address" IS NULL) AND ("send_account_id" IS NOT NULL OR ("from_name" IS NULL AND "reply_to" IS NULL))),
	CONSTRAINT "mail_settings_read_check" CHECK (
		num_nonnulls("read_account_id", "read_folder_id", "read_folder_name", "processed_folder_id", "processed_folder_name") IN (0, 5)
		AND ("read_account_id" IS NOT NULL OR "read_mailbox" IS NULL)
		AND "read_folder_id" IS DISTINCT FROM CASE WHEN "read_account_id" IS NULL THEN '' ELSE "processed_folder_id" END
	)
);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "mail_accounts", "mail_settings" TO frugalbird_app;
--> statement-breakpoint
ALTER TABLE "mail_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mail_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "mail_accounts" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
ALTER TABLE "mail_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mail_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "mail_settings" FOR ALL TO frugalbird_app USING (administration_id = app.current_administration_id()) WITH CHECK (administration_id = app.current_administration_id());
--> statement-breakpoint
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "mail_accounts" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
CREATE TRIGGER a_read_only BEFORE INSERT OR UPDATE OR DELETE ON "mail_settings" FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only();
