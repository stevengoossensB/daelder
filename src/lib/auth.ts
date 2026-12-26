import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { mcp } from '@better-auth/mcp';
import { passkey } from '@better-auth/passkey';
import { APIError, betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createAuthMiddleware, getAuthoritativeSessionFromCtx } from 'better-auth/api';
import { jwt } from 'better-auth/plugins';
import { drizzle } from 'drizzle-orm/node-postgres';
import { authPool } from '@/db/pools';
import * as authSchema from '@/db/schema/auth';
import { env } from '@/env';
import { administrationClaims, listUserAdministrations, userHasMembership } from '@/lib/auth-memberships';
import { consumeRegistrationToken, resolveRegistrationToken } from '@/lib/registration-tokens';
import { MAX_CLIENT_ID_LENGTH, MAX_REMEMBERED_CLIENTS, METADATA_FETCH_POLICY, allowClientLookup, removeUnusedClients } from '@/lib/mcp-clients';
import { CONNECT_SIGN_IN_SECONDS, signedInRecently } from '@/lib/recent-sign-in';

export const MCP_SCOPES = ['read', 'write'] as const;
export const ADMINISTRATION_CLAIM = 'administration_id';
export const ACCESS_TOKEN_TTL_SECONDS = 600;
/** The longest a sign-in lasts. It is not extended by using the app: after this the passkey is asked again. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/**
 * Who may start registering a passkey: someone with a registration link, for the user of that link only, or a
 * signed-in user who used their passkey a moment ago. A session that was left open or stolen is not enough.
 */
async function guardPasskeyRegistration(ctx: HookContext): Promise<void> {
  if (ctx.path !== '/passkey/generate-register-options') return;
  const session = await getAuthoritativeSessionFromCtx(ctx);
  const context = (ctx.query as { context?: unknown } | undefined)?.context;
  if (context !== undefined) {
    const user = typeof context === 'string' ? await resolveRegistrationToken(context) : null;
    if (!user) throw new APIError('BAD_REQUEST', { message: 'Deze registratielink is ongeldig of verlopen.' });
    // Better Auth would put the new passkey on the account that is signed in, and use up the link.
    if (session && session.user.id !== user.id) throw new APIError('CONFLICT', { code: 'OTHER_USER', message: 'Je bent ingelogd als iemand anders. Log eerst uit en open de link opnieuw.' });
    return;
  }
  if (!session) throw new APIError('UNAUTHORIZED', { message: 'Log eerst in.' });
  if (!signedInRecently({ createdAt: new Date(session.session.createdAt) })) throw new APIError('FORBIDDEN', { code: 'RECENT_SIGN_IN_REQUIRED', message: 'Bevestig eerst met je passkey dat jij het bent.' });
}

/** Better Auth remembers every client_id it was asked about for a while, so an address has a normal length. */
function guardClientId(ctx: HookContext): void {
  for (const source of [ctx.query, ctx.body] as ({ client_id?: unknown } | undefined)[]) {
    const id = source?.client_id;
    if (typeof id === 'string' && id.length > MAX_CLIENT_ID_LENGTH) throw new APIError('BAD_REQUEST', { error: 'invalid_client', error_description: 'client_id is too long' });
  }
}

/**
 * Connecting an app gives it access that outlives the session, so an old session is not enough for that either:
 * - every request to connect asks for a sign-in of a moment ago (max_age), also when the app was allowed before;
 * - allowing it needs one too, and is for the administration that was on the screen.
 */
async function guardConnecting(ctx: HookContext): Promise<{ context: { query: Record<string, unknown> } } | undefined> {
  if (ctx.path === '/oauth2/authorize') {
    // A POST has its parameters in the body, out of reach of this: handleAuthRequest refuses it.
    const query = (ctx.query ?? {}) as Record<string, unknown>;
    const asked = query.max_age === undefined ? NaN : Number(query.max_age);
    return { context: { query: { ...query, max_age: asked >= 0 && asked < CONNECT_SIGN_IN_SECONDS ? query.max_age : String(CONNECT_SIGN_IN_SECONDS) } } };
  }
  if (ctx.path !== '/oauth2/consent') return;
  const body = (ctx.body ?? {}) as { accept?: unknown; administration_id?: unknown };
  if (body.accept !== true) return;
  const session = await getAuthoritativeSessionFromCtx(ctx);
  if (!session) throw new APIError('UNAUTHORIZED', { message: 'Log eerst in.' });
  if (!signedInRecently({ createdAt: new Date(session.session.createdAt) })) throw new APIError('FORBIDDEN', { code: 'RECENT_SIGN_IN_REQUIRED', message: 'Het inloggen is te lang geleden. Begin opnieuw met koppelen.' });
  if (body.administration_id !== undefined && body.administration_id !== (await connectingAdministration(session.user.id, session.session))) {
    throw new APIError('CONFLICT', { code: 'OTHER_ADMINISTRATION', message: 'Er is intussen een andere administratie gekozen. Laad de pagina opnieuw.' });
  }
}

/** The administration a new connection is for: the active one, or the only one. Null when there is a choice. */
async function connectingAdministration(userId: string, session: object): Promise<string | null> {
  const active = (session as { activeAdministrationId?: string | null }).activeAdministrationId;
  if (active && (await userHasMembership(userId, active))) return active;
  const all = await listUserAdministrations(userId);
  return all.length === 1 ? all[0]! : null;
}

function createAuth() {
  const appUrl = env().APP_URL;
  return betterAuth({
    appName: 'Daelder',
    baseURL: appUrl,
    secret: env().BETTER_AUTH_SECRET,
    database: drizzleAdapter(drizzle(authPool()), { provider: 'pg', schema: authSchema, usePlural: true }),
    emailAndPassword: { enabled: false },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        guardClientId(ctx);
        await guardPasskeyRegistration(ctx);
        return guardConnecting(ctx);
      }),
    },
    session: {
      expiresIn: SESSION_TTL_SECONDS,
      disableSessionRefresh: true,
      additionalFields: {
        activeAdministrationId: { type: 'string', required: false, input: false },
      },
    },
    plugins: [
      passkey({
        rpName: 'Daelder',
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
            // Two registrations may have started with the same link: only the first to finish counts.
            if (context && !(await consumeRegistrationToken(context))) throw new APIError('BAD_REQUEST', { message: 'Deze registratielink is al gebruikt.' });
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
        // Clients register themselves with a metadata document (cimd). Nobody manages clients or resources by hand.
        clientPrivileges: () => false,
        resourcePrivileges: () => false,
        // Per address. Without TRUSTED_PROXIES all users and connections behind a proxy share one address.
        rateLimit: { token: { window: 60, max: 120 }, authorize: { window: 60, max: 120 } },
        postLogin: {
          page: '/administratie-kiezen',
          // A connector is bound to one administration: the one chosen between login and consent.
          consentReferenceId: async ({ user, session }) => {
            const id = await connectingAdministration(user.id, session);
            if (!id) throw new Error('Kies eerst een administratie.');
            return id;
          },
          shouldRedirect: async ({ user, session }) => (await connectingAdministration(user.id, session)) === null,
        },
        // The administration travels in the token; issuance is refused once the membership is gone.
        customAccessTokenClaims: (info) => administrationClaims(ADMINISTRATION_CLAIM, info),
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: 'mcp-2026-07-28',
        metadataFetchPolicy: METADATA_FETCH_POLICY,
        maxCacheEntries: MAX_REMEMBERED_CLIENTS,
        isMetadataDocumentUrlAllowed: async (clientId, ctx) => allowClientLookup(clientId, (await getAuthoritativeSessionFromCtx(ctx))?.user.id ?? null),
        onClientCreated: async () => void (await removeUnusedClients()),
      }),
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
