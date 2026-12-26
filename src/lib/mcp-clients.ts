import { APIError } from 'better-auth/api';
import { authPool } from '@/db/pools';
import { addressKey, consume } from '@/lib/rate-limit';
import { currentIp } from '@/lib/client-ip';

/**
 * MCP clients register themselves: their client_id is the address of a document that Better Auth fetches,
 * before it looks for a session. Anybody can therefore make this server fetch addresses and store clients.
 * This keeps strangers from using that up for the connections that exist (security review of phase 8).
 */

/** The limits of Better Auth itself are for everybody together, so they are far above ours. */
export const METADATA_FETCH_POLICY = {
  maximumFetchesPerMinute: 6000,
  maximumFetchesPerOriginPerMinute: 3000,
  maximumConcurrentFetches: 500,
  maximumConcurrentFetchesPerOrigin: 200,
} as const;

/**
 * Better Auth keeps a place per client and per origin for a minute, also for a lookup refused below, and refuses
 * everybody when there is none left. More places than fetches per minute, so that never is the first limit.
 */
export const MAX_REMEMBERED_CLIENTS = 10_000;
export const MAX_CLIENT_ID_LENGTH = 2000;

/** Called before each fetch, whatever route it is for. A client somebody has connected is always looked up. */
export async function allowClientLookup(clientId: string, userId: string | null): Promise<true> {
  const known = await authPool().query('select 1 from auth.oauth_consents where client_id = $1 limit 1', [clientId]);
  if (known.rowCount) return true;
  const wait = userId ? consume('clientLookupUser', userId) : consume('clientLookupAddress', addressKey(currentIp())) || consume('clientLookupAnonymous', 'all');
  if (wait) throw new APIError('TOO_MANY_REQUESTS', { error: 'temporarily_unavailable', error_description: 'Too many unknown clients. Try again later.' });
  return true;
}

/**
 * Removes clients that nobody connected within an hour; one that comes back registers itself again.
 * revokeClient sets updated_at, so a client stays known until every token and link it had is expired:
 * hasMcpConsent only refuses clients it knows.
 */
export async function removeUnusedClients(): Promise<number> {
  const r = await authPool().query(
    `delete from auth.oauth_clients c
      where c.client_id like 'https://%'
        and greatest(c.created_at, c.updated_at) < (now() at time zone 'UTC') - interval '1 hour'
        and not exists (select 1 from auth.oauth_consents k where k.client_id = c.client_id)
        and not exists (select 1 from auth.oauth_refresh_tokens t where t.client_id = c.client_id)`,
  );
  return r.rowCount ?? 0;
}
