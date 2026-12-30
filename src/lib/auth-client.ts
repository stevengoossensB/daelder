import { oauthProviderClient } from '@better-auth/oauth-provider/client';
import { passkeyClient } from '@better-auth/passkey/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import { LINK_HEADER } from './one-time-link';

/**
 * Browser-side Better Auth client. The oauth-provider plugin adds the signed `oauth_query` of the
 * current page to every non-GET request, so sign-in, /oauth2/continue and /oauth2/consent resume
 * the running OAuth flow. Responses of the form { redirect: true, url } are followed by the client.
 */
export const authClient = createAuthClient({
  plugins: [passkeyClient(), twoFactorClient(), oauthProviderClient()],
  fetchOptions: {
    // The passkey plugin puts the code of a one-time link in the address of a request.
    onRequest(request) {
      const url = new URL(request.url);
      const token = url.searchParams.get('context');
      if (token === null) return;
      url.searchParams.delete('context');
      request.headers.set(LINK_HEADER, token);
      request.url = url;
    },
  },
});

/** True when the current page was reached from an OAuth authorization request (signed query). */
export function isOAuthFlow(search: string): boolean {
  return new URLSearchParams(search).has('sig');
}
