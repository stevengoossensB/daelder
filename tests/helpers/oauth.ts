import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type SoftBrowser } from './authenticator';

const REDIRECT = 'http://127.0.0.1:45999/callback';
const quote = (v: string) => `'${v.replaceAll("'", "''")}'`;

/** SQL (owner role) that makes a client known to an installation, as its metadata document would. */
export function clientSql(clientId: string, resource: string): string {
  return `
    insert into auth.oauth_clients (id, client_id, name, redirect_uris, token_endpoint_auth_method, grant_types, response_types, require_pkce, scopes, created_at, updated_at)
      values (${quote(randomUUID())}, ${quote(clientId)}, 'Verzonnen assistent', array[${quote(REDIRECT)}], 'none', array['authorization_code', 'refresh_token'], array['code'], true, array['read', 'write', 'offline_access'], now(), now());
    insert into auth.oauth_resources (id, identifier, name, created_at, updated_at) values (${quote(randomUUID())}, ${quote(resource)}, ${quote(resource)}, now(), now()) on conflict (identifier) do nothing;
    insert into auth.oauth_client_resources (id, client_id, resource_id, created_at) values (${quote(randomUUID())}, ${quote(clientId)}, ${quote(resource)}, now());`;
}

/** The OAuth flow of an MCP client for the user signed in in `browser`: authorize, consent, token. */
export async function connectMcp(browser: SoftBrowser, clientId: string): Promise<{ access_token: string; refresh_token: string }> {
  const resource = `${browser.origin}/mcp`;
  const scope = 'read write offline_access';
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, scope, state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource });
  const authorize = await browser.fetch(`/api/auth/oauth2/authorize?${query}`);
  // Better Auth answers a script with JSON and a browser with a redirect.
  const location = authorize.headers.get('location') ?? ((await authorize.json()) as { url: string }).url;
  const consentPage = new URL(location, browser.origin);
  const consent = await browser.post('/api/auth/oauth2/consent', { accept: true, scope, oauth_query: consentPage.search.slice(1) });
  if (!consent.ok) throw new Error(`consent: ${consent.status} ${await consent.text()}`);
  const code = new URL(((await consent.json()) as { url: string }).url).searchParams.get('code') ?? '';
  return token(browser, { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource });
}

export function refreshMcp(browser: SoftBrowser, clientId: string, refreshToken: string): Promise<{ access_token: string; refresh_token: string }> {
  return token(browser, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, resource: `${browser.origin}/mcp` });
}

async function token(browser: SoftBrowser, form: Record<string, string>): Promise<{ access_token: string; refresh_token: string }> {
  const res = await browser.fetch('/api/auth/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: '' }, body: new URLSearchParams(form).toString() });
  if (!res.ok) throw new Error(`token: ${res.status} ${await res.text()}`);
  return (await res.json()) as { access_token: string; refresh_token: string };
}
