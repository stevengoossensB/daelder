import { oauthProviderClient } from '@better-auth/oauth-provider/client';
import { passkeyClient } from '@better-auth/passkey/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

/**
 * Browser-side Better Auth client. The oauth-provider plugin adds the signed `oauth_query` of the
 * current page to every non-GET request, so sign-in, /oauth2/continue and /oauth2/consent resume
 * the running OAuth flow. Responses of the form { redirect: true, url } are followed by the client.
 */
export const authClient = createAuthClient({
  plugins: [passkeyClient(), twoFactorClient(), oauthProviderClient()],
});

/** True when the current page was reached from an OAuth authorization request (signed query). */
export function isOAuthFlow(search: string): boolean {
  return new URLSearchParams(search).has('sig');
}
