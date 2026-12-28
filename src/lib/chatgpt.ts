import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, errors as joseErrors, jwtVerify } from 'jose';
import { env } from '@/env';
import type { ChatGptModel, SignInProblem } from './ai-models';

/**
 * Sign in with ChatGPT (docs/beslissingen-belgie.md BE54): an owner lets Daelder use the ChatGPT plan instead of an API
 * key. Only the calls to OpenAI are here; services/chatgpt.ts keeps the tokens. Follows OpenAI's description for
 * open-source apps: https://developers.openai.com/siwc/token-sharing-open-source
 */

const API = 'https://api.openai.com/v1';
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
/** Without this one the sign-in only says who somebody is. */
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
/** Not a client itself: the answer to the first sign-in holds the id that was made for this user. */
const NEW_CLIENT = 'dynamic_agent_client';
export const CALLBACK_PATH = '/api/ai/chatgpt';
const TIMEOUT_MS = 15_000;

/** Tests put a local stand-in here; the address is also the issuer of the tokens. */
const authUrl = () => process.env.OPENAI_AUTH_URL || 'https://auth.openai.com';
const apiUrl = () => process.env.OPENAI_BASE_URL || API;

export class SignInError extends Error {
  constructor(public readonly problem: SignInProblem) {
    super(problem);
  }
}

/** The tokens are of no use any more: only signing in again helps. */
export class SessionEndedError extends Error {}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  /** Milliseconds since 1970. */
  expiresAt: number;
}

/**
 * Where OpenAI sends the browser: always 127.0.0.1, also when the app is open on localhost. Null when that is not this
 * app, because it runs on another computer than the browser.
 */
export function callbackUrl(): string | null {
  const url = new URL(env().APP_URL);
  if (url.protocol !== 'http:' || (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1')) return null;
  return `http://127.0.0.1:${url.port || '80'}${CALLBACK_PATH}`;
}

/** Tells OpenAI which installation this is, without saying whose: the same as long as the secret of the server is. */
export function hostId(): string {
  const b = createHmac('sha256', env().BETTER_AUTH_SECRET).update('daelder.openai-host.v1').digest().subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return `urn:uuid:${b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')}`;
}

export interface Attempt {
  state: string;
  nonce: string;
  verifier: string;
}

const random = () => randomBytes(32).toString('base64url');
export const newAttempt = (): Attempt => ({ state: random(), nonce: random(), verifier: random() });

/** `known` is the client and the last ID token of an earlier sign-in. */
export function authorizeUrl(attempt: Attempt, redirectUri: string, known: { clientId: string; idToken: string } | null): string {
  const url = new URL(`${authUrl()}/api/accounts/authorize`);
  url.search = new URLSearchParams({
    ...(known ? { client_id: known.clientId, id_token_hint: known.idToken } : { client_id: NEW_CLIENT, agent_name_hint: 'Daelder' }),
    ext_agent_host_id: hostId(),
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SCOPES,
    resource: API,
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
  }).toString();
  return url.toString();
}

const request = (url: string, init: RequestInit = {}) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
const tokenRequest = (fields: Record<string, string>) => request(`${authUrl()}/api/accounts/oauth/token`, { method: 'POST', body: new URLSearchParams({ ...fields, resource: API }) });

interface TokenAnswer extends Tokens {
  idToken: string | null;
  scope: string | null;
}

async function tokensOf(res: Response): Promise<TokenAnswer> {
  const body = (await res.json()) as Record<string, unknown>;
  const text = (name: string) => (typeof body[name] === 'string' && body[name] ? body[name] : null);
  const accessToken = text('access_token');
  const refreshToken = text('refresh_token');
  // Never the answer itself in an error: it holds tokens.
  if (!accessToken || !refreshToken) throw new Error('OpenAI gave no tokens');
  return { accessToken, refreshToken, idToken: text('id_token'), scope: text('scope'), expiresAt: Date.now() + (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000 };
}

export interface SignedIn extends Tokens {
  idToken: string;
  /** Who signed in, at OpenAI. */
  subject: string;
  email: string | null;
  mayUsePlan: boolean;
}

const g = globalThis as unknown as { __daelderOpenAiKeys?: { url: string; keys: ReturnType<typeof createRemoteJWKSet> } };
function signingKeys() {
  const url = `${authUrl()}/.well-known/jwks.json`;
  if (g.__daelderOpenAiKeys?.url !== url) g.__daelderOpenAiKeys = { url, keys: createRemoteJWKSet(new URL(url)) };
  return g.__daelderOpenAiKeys.keys;
}

/** Trades the code for tokens and checks who they belong to. */
export async function exchangeCode(input: { code: string; clientId: string; redirectUri: string; attempt: Attempt; callbackScope: string | null }): Promise<SignedIn> {
  const { attempt, clientId } = input;
  try {
    const res = await tokenRequest({ grant_type: 'authorization_code', client_id: clientId, code: input.code, code_verifier: attempt.verifier, redirect_uri: input.redirectUri });
    if (!res.ok) throw new SignInError(res.status >= 500 ? 'unreachable' : 'failed');
    const { idToken, scope, ...tokens } = await tokensOf(res);
    if (!idToken) throw new SignInError('failed');
    const { payload } = await jwtVerify(idToken, signingKeys(), { issuer: authUrl(), audience: clientId, requiredClaims: ['sub', 'exp'] });
    if (payload.nonce !== attempt.nonce) throw new SignInError('failed');
    return { ...tokens, idToken, subject: payload.sub!, email: typeof payload.email === 'string' ? payload.email : null, mayUsePlan: (scope ?? input.callbackScope ?? '').split(' ').includes(PLAN_SCOPE) };
  } catch (e) {
    if (e instanceof SignInError) throw e;
    throw new SignInError(e instanceof joseErrors.JOSEError && !(e instanceof joseErrors.JWKSTimeout) ? 'failed' : 'unreachable');
  }
}

/** Codes after which a refresh token never works again. */
const ENDED = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

/** Every refresh token works once, so the caller lets only one refresh run at a time and keeps the new set as a whole. */
export async function refreshTokens(clientId: string, refreshToken: string): Promise<Tokens & { idToken: string | null }> {
  const res = await tokenRequest({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
    const error = body?.error;
    const code = typeof error === 'object' && error ? (error as { code?: unknown }).code : (error ?? body?.code);
    if (typeof code === 'string' && ENDED.has(code)) throw new SessionEndedError('The refresh token is not valid any more');
    throw new Error(`Refreshing failed with HTTP ${res.status}`);
  }
  const { accessToken, refreshToken: next, expiresAt, idToken } = await tokensOf(res);
  return { accessToken, refreshToken: next, expiresAt, idToken };
}

/** Ends the session at OpenAI. False when that is not certain: the user can still disconnect Daelder in ChatGPT. */
export async function revokeTokens(clientId: string, refreshToken: string): Promise<boolean> {
  try {
    const found = await request(`${authUrl()}/.well-known/openid-configuration`);
    const endpoint = ((await found.json()) as { revocation_endpoint?: unknown }).revocation_endpoint;
    if (typeof endpoint !== 'string' || new URL(endpoint).origin !== new URL(authUrl()).origin) return false;
    return (await request(endpoint, { method: 'POST', body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId }) })).ok;
  } catch {
    return false;
  }
}

/** The models of this account. Sends no document and costs nothing. Status 0: not reachable. */
export async function listModels(accessToken: string): Promise<{ ok: true; models: ChatGptModel[] } | { ok: false; status: number }> {
  try {
    const res = await request(`${apiUrl()}/models`, { headers: { authorization: `Bearer ${accessToken}` } });
    if (!res.ok) return { ok: false, status: res.status };
    const { models } = (await res.json()) as { models?: { slug?: unknown; display_name?: unknown; visibility?: unknown }[] };
    if (!Array.isArray(models)) return { ok: false, status: res.status };
    return { ok: true, models: models.flatMap((m) => (m.visibility === 'list' && typeof m.slug === 'string' ? [{ slug: m.slug, name: typeof m.display_name === 'string' ? m.display_name : m.slug }] : [])) };
  } catch {
    return { ok: false, status: 0 };
  }
}
