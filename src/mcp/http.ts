import { requireMcpAuth } from '@better-auth/mcp';
import { createMcpHandler, type McpHttpHandler } from '@modelcontextprotocol/server';
import { DEFAULT_LEGAL_FORM, type LegalFormProfile, legalFormProfile } from '@/core/legal-form-profiles';
import { env } from '@/env';
import { BusyError, inRequestTurn } from '@/db/turns';
import { ADMINISTRATION_CLAIM, getAuth } from '@/lib/auth';
import { hasMcpConsent } from '@/lib/auth-memberships';
import { consume, consumeForAddress, tooManyRequests } from '@/lib/rate-limit';
import { tooLarge, withLimitedBody } from '@/lib/read-body';
import { type Ctx, ServiceError, newRequestId } from '@/services/context';
import { getBookkeepingCountry } from '@/services/country';
import { getLegalFormProfile } from '@/services/legal-form';
import { WRITE_TOOLS } from './tool-manifest';
import { createMcpServer } from './server';

/** Room for a file of 5 MB as base64 in a tool call. */
export const MAX_MCP_BODY_BYTES = 10 * 1024 * 1024;

const rpcError = (code: number, message: string) => ({ jsonrpc: '2.0', error: { code, message }, id: null });

/** For the descriptions of the tools and whether they know partners. Without access the default will do: every tool then refuses by itself. */
async function toolProfile(ctx: Ctx): Promise<{ profile: LegalFormProfile; belgian: boolean }> {
  try {
    return { profile: await getLegalFormProfile(ctx), belgian: (await getBookkeepingCountry(ctx)) === 'BE' };
  } catch (e) {
    if (e instanceof ServiceError) return { profile: legalFormProfile(DEFAULT_LEGAL_FORM), belgian: false };
    throw e;
  }
}

let handler: McpHttpHandler | undefined;

function mcpHandler(): McpHttpHandler {
  handler ??= createMcpHandler(
    async ({ authInfo }) => {
      const extra = authInfo?.extra as { userId?: string; administrationId?: string; requestId?: string } | undefined;
      // userId and administrationId come only from the verified token.
      if (!extra?.userId || !extra.administrationId) throw new Error('MCP request without verified token context');
      const ctx = {
        userId: extra.userId,
        administrationId: extra.administrationId,
        source: 'mcp' as const,
        clientId: authInfo?.clientId || undefined,
        scopes: authInfo?.scopes ?? [],
        requestId: extra.requestId ?? newRequestId(),
      };
      const { profile, belgian } = await toolProfile(ctx);
      return createMcpServer(ctx, profile, belgian);
    },
    { legacy: 'stateless', responseMode: 'json', maxRequestBodySize: MAX_MCP_BODY_BYTES },
  );
  return handler;
}

function invalidToken(description: string): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: description }, id: null }), {
    status: 401,
    headers: { 'content-type': 'application/json', 'www-authenticate': `Bearer error="invalid_token", error_description="${description}"` },
  });
}

/** True when the JSON-RPC body (or batch) calls a write tool. */
async function callsWriteTool(req: Request): Promise<boolean> {
  const body: unknown = await req.clone().json().catch(() => null);
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((m) => {
    const msg = m as { method?: unknown; params?: { name?: unknown } } | null;
    return msg?.method === 'tools/call' && typeof msg.params?.name === 'string' && WRITE_TOOLS.has(msg.params.name);
  });
}

function insufficientScope(): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32003, message: 'insufficient_scope: this tool requires the write scope' }, id: null }), {
    status: 403,
    headers: {
      'content-type': 'application/json',
      'www-authenticate': `Bearer error="insufficient_scope", scope="read write", resource_metadata="${env().APP_URL}/.well-known/oauth-protected-resource/mcp"`,
    },
  });
}

/**
 * POST /mcp: verify the token (signature, issuer, audience, expiry, scope), check that the user did not
 * disconnect the client, then read the body and serve MCP.
 */
export async function handleMcpPost(request: Request): Promise<Response> {
  const wait = consumeForAddress('mcpAddress');
  if (wait) return tooManyRequests(wait, rpcError(-32005, 'Too many requests'));
  const protectedHandler = requireMcpAuth(
    getAuth(),
    async (unread, claims) => {
      const administrationId = claims[ADMINISTRATION_CLAIM];
      if (typeof administrationId !== 'string' || typeof claims.sub !== 'string') {
        return invalidToken('Token is not bound to an administration');
      }
      const clientId = typeof claims.azp === 'string' ? claims.azp : '';
      if (!clientId || !(await hasMcpConsent(clientId, claims.sub, administrationId))) return invalidToken('The user disconnected this client');
      const userWait = consume('mcpUser', claims.sub);
      if (userWait) return tooManyRequests(userWait, rpcError(-32005, 'Too many requests'));
      const userId = claims.sub;
      const serve = async (): Promise<Response> => {
        const req = await withLimitedBody(unread, MAX_MCP_BODY_BYTES);
        if (!req) return tooLarge(rpcError(-32600, 'Request too large (at most 10 MB)'));
        const scope = typeof claims.scope === 'string' ? claims.scope.split(' ').filter(Boolean) : [];
        if (!scope.includes('write') && (await callsWriteTool(req))) return insufficientScope();
        return mcpHandler().fetch(req, {
          authInfo: {
            token: '',
            clientId,
            scopes: scope,
            expiresAt: claims.exp,
            extra: { userId, administrationId, requestId: newRequestId() },
          },
        });
      };
      try {
        return await inRequestTurn(userId, { length: unread.headers.get('content-length'), chunked: !unread.headers.has('content-length') }, serve);
      } catch (e) {
        if (e instanceof BusyError) return tooManyRequests(5, rpcError(-32005, 'Too many requests at the same time'));
        throw e;
      }
    },
    {
      resource: `${env().APP_URL}/mcp`,
      requiredScopes: ['read'],
      // The keys are fetched over HTTP from this same server; APP_URL is not reachable inside the container.
      jwksUrl: new URL('/api/auth/jwks', env().INTERNAL_APP_URL ?? env().APP_URL).toString(),
    },
  );
  return protectedHandler(request);
}
