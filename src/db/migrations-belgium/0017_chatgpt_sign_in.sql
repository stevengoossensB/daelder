-- An owner can connect OpenAI by signing in with ChatGPT instead of with an API key (docs/beslissingen-belgie.md BE54).
-- The session holds the tokens and is encrypted by the app, like the key.
ALTER TABLE "ai_settings" ADD COLUMN "chatgpt_session_encrypted" text;
--> statement-breakpoint
ALTER TABLE "ai_settings" DROP CONSTRAINT "ai_settings_key_check";
--> statement-breakpoint
-- An AI has its own key or its own session, never both; reading on this computer keeps none.
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_key_check" CHECK (
	("provider" = 'local') = ("api_key_encrypted" IS NULL AND "chatgpt_session_encrypted" IS NULL)
	AND ("api_key_encrypted" IS NULL OR "chatgpt_session_encrypted" IS NULL)
	AND ("api_key_encrypted" IS NULL) = ("api_key_last4" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_chatgpt_check" CHECK ("chatgpt_session_encrypted" IS NULL OR ("provider" = 'openai' AND "chatgpt_session_encrypted" LIKE 'v1.%'));
