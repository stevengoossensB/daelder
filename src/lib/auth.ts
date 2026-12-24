import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { mcp } from '@better-auth/mcp';
import { passkey } from '@better-auth/passkey';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { jwt } from 'better-auth/plugins';
import { drizzle } from 'drizzle-orm/node-postgres';
import { authPool } from '@/db/pools';
import * as authSchema from '@/db/schema/auth';
import { env } from '@/env';
import { administrationClaims, listUserAdministrations, userHasMembership } from '@/lib/auth-memberships';
import { consumeRegistrationToken, resolveRegistrationToken } from '@/lib/registration-tokens';

export const MCP_SCOPES = ['read', 'write'] as const;
export const ADMINISTRATION_CLAIM = 'administration_id';
export const ACCESS_TOKEN_TTL_SECONDS = 600;

function createAuth() {
  const appUrl = env().APP_URL;
  return betterAuth({
    appName: 'Dossio',
    baseURL: appUrl,
    secret: env().BETTER_AUTH_SECRET,
    database: drizzleAdapter(drizzle(authPool()), { provider: 'pg', schema: authSchema, usePlural: true }),
    emailAndPassword: { enabled: false },
    session: {
      additionalFields: {
        activeAdministrationId: { type: 'string', required: false, input: false },
      },
    },
    plugins: [
      passkey({
        rpName: 'Dossio',
        // No public sign-up: a passkey is registered with a one-time link from scripts/create-user,
        // passed as the WebAuthn `context`, or by a signed-in user.
        registration: {
          requireSession: false,
          resolveUser: async ({ context }) => {
            const user = context ? await resolveRegistrationToken(context) : null;
            if (!user) throw new Error('Deze registratielink is ongeldig of verlopen.');
            return { id: user.id, name: user.email, displayName: user.name };
          },
          afterVerification: async ({ context }) => {
            if (context) await consumeRegistrationToken(context);
          },
        },
      }),
      jwt(),
      mcp({
        loginPage: '/login',
        consentPage: '/toestemming',
        resource: `${appUrl}/mcp`,
        scopes: ['openid', 'profile', 'email', 'offline_access', ...MCP_SCOPES],
        accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
        postLogin: {
          page: '/administratie-kiezen',
          // A connector is bound to one administration: the one chosen between login and consent.
          consentReferenceId: async ({ user, session }) => {
            const active = session.activeAdministrationId as string | null | undefined;
            if (active && (await userHasMembership(user.id, active))) return active;
            const all = await listUserAdministrations(user.id);
            if (all.length === 1) return all[0];
            throw new Error('Kies eerst een administratie.');
          },
          shouldRedirect: async ({ user, session }) => {
            const active = session.activeAdministrationId as string | null | undefined;
            if (active && (await userHasMembership(user.id, active))) return false;
            return (await listUserAdministrations(user.id)).length !== 1;
          },
        },
        // The administration travels in the token; issuance is refused once the membership is gone.
        customAccessTokenClaims: (info) => administrationClaims(ADMINISTRATION_CLAIM, info),
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: 'mcp-2026-07-28' }),
    ],
  });
}

type Auth = ReturnType<typeof createAuth>;
// Module-level (not globalThis), so a config change is picked up on hot reload.
let instance: Auth | undefined;

export function getAuth(): Auth {
  instance ??= createAuth();
  return instance;
}
