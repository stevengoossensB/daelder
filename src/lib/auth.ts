import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { mcp } from '@better-auth/mcp';
import { passkey } from '@better-auth/passkey';
import { APIError, betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createAuthMiddleware, getAuthoritativeSessionFromCtx } from 'better-auth/api';
import { jwt, twoFactor } from 'better-auth/plugins';
import { drizzle } from 'drizzle-orm/node-postgres';
import { authPool } from '@/db/pools';
import * as authSchema from '@/db/schema/auth';
import { env } from '@/env';
import { administrationClaims, listUserAdministrations, userHasMembership } from '@/lib/auth-memberships';
import { codeMail, notify } from '@/lib/account-mails';
import { newInvitedUserId, registerInvitedUser, resolveInvitation, tellInviter } from '@/lib/invitations';
import { mailEnabled, sendMail } from '@/lib/mail';
import { consume, consumeForAddress } from '@/lib/rate-limit';
import { passwordLimitKey } from '@/lib/sign-in-limits';
import { parseRecoveryContext, recover, resolveRecoveryToken } from '@/lib/recovery';
import { consumeRegistrationToken, resolveRegistrationToken } from '@/lib/registration-tokens';
import { MAX_CLIENT_ID_LENGTH, MAX_REMEMBERED_CLIENTS, METADATA_FETCH_POLICY, allowClientLookup, removeUnusedClients } from '@/lib/mcp-clients';
import { CONNECT_SIGN_IN_SECONDS, signedInRecently } from '@/lib/recent-sign-in';
import { PASSWORD_MAX } from '@/core/password';
import { RECENT_SIGN_IN_NEEDED } from '@/services/context';

export const MCP_SCOPES = ['read', 'write'] as const;
export const ADMINISTRATION_CLAIM = 'administration_id';
export const ACCESS_TOKEN_TTL_SECONDS = 600;
/** The longest a sign-in lasts. It is not extended by using the app: after this somebody signs in again. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/**
 * Who may start registering a passkey: someone with a registration or recovery link, for the user of that link only,
 * someone with an invitation who has no account yet, or a signed-in user who signed in a moment ago. A session that was left open or stolen is not enough.
 */
async function guardPasskeyRegistration(ctx: HookContext): Promise<void> {
  if (ctx.path !== '/passkey/generate-register-options') return;
  const session = await getAuthoritativeSessionFromCtx(ctx);
  const context = (ctx.query as { context?: unknown } | undefined)?.context;
  if (context !== undefined) {
    const user = typeof context === 'string' ? await userOfLink(context) : null;
    if (!user && typeof context === 'string' && (await invitedWithoutAccount(context))) {
      // An invitation is for a new user, so never for the one who is signed in.
      if (session) throw new APIError('CONFLICT', { code: 'OTHER_USER', message: 'Je bent ingelogd als iemand anders. Log eerst uit en open de link opnieuw.' });
      return;
    }
    if (!user) throw new APIError('BAD_REQUEST', { message: 'Deze registratielink is ongeldig of verlopen.' });
    // Better Auth would put the new passkey on the account that is signed in, and use up the link.
    if (session && session.user.id !== user.id) throw new APIError('CONFLICT', { code: 'OTHER_USER', message: 'Je bent ingelogd als iemand anders. Log eerst uit en open de link opnieuw.' });
    return;
  }
  if (!session) throw new APIError('UNAUTHORIZED', { message: 'Log eerst in.' });
  if (!signedInRecently({ createdAt: new Date(session.session.createdAt) })) throw new APIError('FORBIDDEN', { code: 'RECENT_SIGN_IN_REQUIRED', message: RECENT_SIGN_IN_NEEDED });
}

/** The existing account that a registration link or a recovery link is for. */
async function userOfLink(context: string) {
  return (await resolveRegistrationToken(context)) ?? (await resolveRecoveryToken(parseRecoveryContext(context).token));
}

/** The invitation of somebody who makes their first passkey with it. With an account they sign in instead. */
async function invitedWithoutAccount(token: string) {
  const invitation = await resolveInvitation(token);
  return invitation && !invitation.hasAccount ? invitation : null;
}

/** Before the passkey is stored an invitation is used up, so what the database would refuse must stop here. */
function guardPasskeyFields(ctx: HookContext): void {
  if (ctx.path !== '/passkey/verify-registration') return;
  const body = ctx.body as { name?: unknown; response?: { response?: { transports?: unknown } } } | undefined;
  const isText = (v: unknown, max: number) => typeof v === 'string' && v.length <= max && !/\p{Cc}/u.test(v);
  const transports = body?.response?.response?.transports;
  // A link never signs in by itself: after it somebody signs in as usual.
  if ((ctx.body as { createSession?: unknown } | undefined)?.createSession !== undefined) throw new APIError('BAD_REQUEST', { message: 'Ongeldige invoer.' });
  if (body?.name !== undefined && !isText(body.name, 100)) throw new APIError('BAD_REQUEST', { message: 'Deze naam voor de passkey kan niet.' });
  if (transports !== undefined && !(Array.isArray(transports) && transports.length <= 10 && transports.every((t) => isText(t, 50)))) throw new APIError('BAD_REQUEST', { message: 'Deze passkey kan niet worden bewaard.' });
}

const tooMany = () => new APIError('TOO_MANY_REQUESTS', { code: 'TOO_MANY_ATTEMPTS', message: 'Te veel pogingen. Wacht een kwartier, log in met je passkey, of kies "Lukt inloggen niet?".' });

/**
 * A password is tried a few times per account, whether that exists or not, so the answer says nothing. A device that
 * the account remembers and a passkey have nothing to do with what strangers try.
 */
async function guardPassword(ctx: HookContext): Promise<void> {
  if (ctx.path !== '/sign-in/email') return;
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  // Better Auth would also take an address to go to afterwards, and sessions of another length.
  if (Object.keys(body).some((k) => !['email', 'password', 'oauth_query'].includes(k))) throw new APIError('BAD_REQUEST', { message: 'Ongeldige invoer.' });
  const email = String(body.email);
  const key = passwordLimitKey(email);
  const device = await rememberedDevice(ctx, email);
  // By one visitor first: whoever is over that limit does not count for everybody any more.
  if (device ? consume('passwordDevice', `${key}|${device}`) : consumeForAddress('passwordAccountAddress', key) || consume('passwordAccount', key)) throw tooMany();
}

/** The remembered device this comes from, when it is one of this account. Its cookie is signed and in the database. */
async function rememberedDevice(ctx: HookContext, email: string): Promise<string | null> {
  const cookie = await ctx.getSignedCookie(ctx.context.createAuthCookie('trust_device').name, ctx.context.secret);
  const id = cookie ? cookie.split('!')[1] : undefined;
  if (!id) return null;
  const r = await authPool().query(
    `select 1 from auth.verifications v join auth.users u on u.id = v.value
      where v.identifier = $1 and v.expires_at > now() at time zone 'UTC' and u.email = $2`,
    [id, email.trim().toLowerCase()],
  );
  return r.rowCount ? id : null;
}

/**
 * The code by mail is only for finishing a sign-in. Better Auth also takes it from somebody who is signed in, and
 * would then count no tries. The number of codes per account is limited here, before a new one replaces the last.
 */
async function guardCode(ctx: HookContext): Promise<void> {
  if (ctx.path !== '/two-factor/send-otp' && ctx.path !== '/two-factor/verify-otp') return;
  if (await getAuthoritativeSessionFromCtx(ctx)) throw new APIError('CONFLICT', { code: 'SIGNED_IN', message: 'Je bent al ingelogd.' });
  if (ctx.path !== '/two-factor/send-otp') return;
  const challenge = await ctx.getSignedCookie(ctx.context.createAuthCookie('two_factor').name, ctx.context.secret);
  const waiting = challenge ? await ctx.context.internalAdapter.findVerificationValue(challenge) : null;
  // Without one Better Auth refuses by itself.
  if (waiting && (consumeForAddress('codeAccountAddress', waiting.value) || consume('codeAccountDay', waiting.value))) throw tooMany();
}

/**
 * Whether this way of signing in is still there. A sign-in that was under way when it was taken away (ways-in.ts) must
 * not end in a session, and a password never counts without the code by mail.
 */
async function mayStartSession(userId: string, path: string | undefined): Promise<boolean> {
  const r = await authPool().query<{ passkey: boolean; password: boolean }>(
    `select exists (select 1 from auth.passkeys p where p.user_id = u.id) as passkey,
            u.two_factor_enabled is true and exists (select 1 from auth.accounts a where a.user_id = u.id and a.password is not null) as password
       from auth.users u where u.id = $1`,
    [userId],
  );
  const has = r.rows[0];
  if (!has) return false;
  return path === '/sign-in/email' || path === '/two-factor/verify-otp' ? has.password && mailEnabled() : has.passkey;
}

/** The code came from the mailbox, so the address is of whoever signs in. */
async function afterCode(ctx: HookContext): Promise<void> {
  const signedIn = ctx.context.newSession;
  if (ctx.path !== '/two-factor/verify-otp' || !signedIn) return;
  await authPool().query('update auth.users set email_verified = true where id = $1 and not email_verified', [signedIn.user.id]);
  await notify(signedIn.user.id, 'new_device');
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
    // Three in ten seconds per address is too few when all visitors seem to come from one; ours are in rate-limit.ts.
    rateLimit: { customRules: { '/sign-in/email': false, '/two-factor/*': false } },
    // Without mail there is no code and no recovery, so no password either. Accounts are made by services/account.ts.
    emailAndPassword: { enabled: mailEnabled(), disableSignUp: true, maxPasswordLength: PASSWORD_MAX },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        guardClientId(ctx);
        guardPasskeyFields(ctx);
        await guardPassword(ctx);
        await guardCode(ctx);
        await guardPasskeyRegistration(ctx);
        return guardConnecting(ctx);
      }),
      after: createAuthMiddleware(afterCode),
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, ctx) => {
            if (!(await mayStartSession(session.userId, ctx?.path))) throw new APIError('UNAUTHORIZED', { message: 'Deze manier van inloggen is niet meer geldig.' });
          },
        },
      },
    },
    session: {
      expiresIn: SESSION_TTL_SECONDS,
      disableSessionRefresh: true,
      additionalFields: {
        activeAdministrationId: { type: 'string', required: false, input: false },
      },
    },
    plugins: [
      // Before mcp(): its hook gives an app access as soon as an answer has a session in it, and this one takes the
      // session of a password away until the code was given.
      twoFactor({
        otpOptions: {
          storeOTP: 'hashed',
          period: 10,
          allowedAttempts: 5,
          sendOTP: ({ user, otp }) => sendMail(codeMail(user.email, otp)),
        },
        totpOptions: { disable: true },
      }),
      passkey({
        rpName: 'Daelder',
        // No public sign-up: a passkey is registered with a one-time link from scripts/create-user or an
        // invitation, passed as the WebAuthn `context`, or by a signed-in user.
        registration: {
          requireSession: false,
          resolveUser: async ({ context }) => {
            const user = context ? await userOfLink(context) : null;
            if (!user) {
              const invitation = context ? await invitedWithoutAccount(context) : null;
              // The link can be used up since the check before (guardPasskeyRegistration): a refusal, not a server error.
              if (!invitation) throw new APIError('BAD_REQUEST', { message: 'Deze registratielink is ongeldig of verlopen.' });
              // The user does not exist until the passkey is verified (afterVerification).
              return { id: newInvitedUserId(), name: invitation.email, displayName: invitation.name };
            }
            return { id: user.id, name: user.email, displayName: user.name };
          },
          afterVerification: async ({ context, user, verification }) => {
            // The column is an integer. Refused here, because after this the link is used up.
            if ((verification.registrationInfo?.credential.counter ?? 0) > 2_147_483_647) throw new APIError('BAD_REQUEST', { message: 'Deze passkey kan niet worden bewaard.' });
            // Two registrations may have started with the same link: only the first to finish counts.
            if (!context) return void (await notify(user.id, 'passkey_added'));
            if (await resolveRecoveryToken(parseRecoveryContext(context).token)) {
              const { token, lostDevice } = parseRecoveryContext(context);
              if (!(await recover(token, { lostDevice }))) throw new APIError('BAD_REQUEST', { message: 'Deze link is al gebruikt.' });
              return;
            }
            if (await consumeRegistrationToken(context)) return void (await notify(user.id, 'passkey_added'));
            const used = new APIError('BAD_REQUEST', { message: 'Deze registratielink is al gebruikt.' });
            if (!(await invitedWithoutAccount(context))) throw used;
            const userId = await registerInvitedUser(context, user.id).catch((e: unknown) => {
              if ((e as { code?: string }).code === '23514' || (e as { code?: string }).code === '23505') throw used;
              throw e;
            });
            await tellInviter(context);
            return { userId };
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
