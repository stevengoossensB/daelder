import { z } from 'zod';
import { authPool } from '@/db/pools';
import { signedInRecently } from '@/lib/recent-sign-in';
import { listMyAdministrations } from './administration';
import { ServiceError, notFound } from './context';
import { parseInput } from './run';

/**
 * "Mijn toegang" (PLAN.md fase 8): a user's own passkeys, sessions and connected MCP clients. Personal, so
 * not tied to an administration and not available through MCP: a connected client must not be able to
 * extend or hide its own access. Everything here is in schema auth and limited to the given user.
 */

export interface AccessSession {
  /** The session of this request, from the cookie. */
  id: string;
  userId: string;
  createdAt: Date;
}

export interface PasskeyView {
  id: string;
  name: string;
  createdAt: string | null;
  /** Synchronised by a password manager or phone, so it survives the loss of one device. */
  synced: boolean;
}

export interface SessionView {
  id: string;
  current: boolean;
  createdAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface ConnectedClientView {
  clientId: string;
  /** The administration the connection is for; null for one the user left. */
  administrationId: string | null;
  administrationName: string | null;
  name: string;
  scopes: string[];
  connectedAt: string;
  lastUsedAt: string | null;
}

/** Better Auth stores UTC in columns without a time zone, so the queries say that. */
export async function getMyAccess(session: AccessSession): Promise<{ passkeys: PasskeyView[]; sessions: SessionView[]; clients: ConnectedClientView[]; signedInRecently: boolean }> {
  const db = authPool();
  const [passkeys, sessions, clients, administrations] = await Promise.all([
    db.query<{ id: string; name: string | null; created_at: Date | null; backed_up: boolean }>("select id, name, created_at at time zone 'UTC' as created_at, backed_up from auth.passkeys where user_id = $1 order by 3, id", [session.userId]),
    db.query<{ id: string; created_at: Date; expires_at: Date; ip_address: string | null; user_agent: string | null }>(
      "select id, created_at at time zone 'UTC' as created_at, expires_at at time zone 'UTC' as expires_at, ip_address, user_agent from auth.sessions where user_id = $1 and expires_at at time zone 'UTC' > now() order by 2 desc, id",
      [session.userId],
    ),
    db.query<{ client_id: string; reference_id: string | null; name: string | null; scopes: string[]; created_at: Date; last_used: Date | null }>(
      `select c.client_id, c.reference_id, k.name, c.scopes, c.created_at at time zone 'UTC' as created_at,
              (select max(t.created_at) at time zone 'UTC' from auth.oauth_refresh_tokens t
                where t.client_id = c.client_id and t.user_id = c.user_id and t.reference_id is not distinct from c.reference_id) as last_used
         from auth.oauth_consents c join auth.oauth_clients k on k.client_id = c.client_id
        where c.user_id = $1 order by c.created_at desc, c.id`,
      [session.userId],
    ),
    listMyAdministrations(session.userId),
  ]);
  const names = new Map(administrations.map((a) => [a.id, a.name]));
  return {
    signedInRecently: signedInRecently(session),
    passkeys: passkeys.rows.map((p) => ({ id: p.id, name: p.name || 'Passkey', createdAt: p.created_at?.toISOString() ?? null, synced: p.backed_up })),
    sessions: sessions.rows.map((s) => ({
      id: s.id,
      current: s.id === session.id,
      createdAt: s.created_at.toISOString(),
      expiresAt: s.expires_at.toISOString(),
      ipAddress: s.ip_address || null,
      userAgent: s.user_agent || null,
    })),
    clients: clients.rows.map((c) => ({
      clientId: c.client_id,
      administrationId: c.reference_id,
      administrationName: c.reference_id ? (names.get(c.reference_id) ?? null) : null,
      name: c.name || c.client_id,
      scopes: c.scopes.filter((s) => s === 'read' || s === 'write'),
      connectedAt: c.created_at.toISOString(),
      lastUsedAt: c.last_used?.toISOString() ?? null,
    })),
  };
}

const id = z.string().min(1).max(200);

/** Removes a passkey, after a recent sign-in and never the last one: that would lock the user out. */
export async function removePasskey(session: AccessSession, input: { id: string }): Promise<void> {
  const data = parseInput(z.object({ id }).strict(), input);
  if (!signedInRecently(session)) throw new ServiceError('forbidden', 'Bevestig eerst met je passkey dat jij het bent.');
  const client = await authPool().connect();
  try {
    await client.query('begin');
    // Lock the user: two removals at once must not each see the other passkey as the one that stays.
    await client.query('select 1 from auth.users where id = $1 for update', [session.userId]);
    const all = await client.query<{ id: string }>('select id from auth.passkeys where user_id = $1', [session.userId]);
    if (!all.rows.some((p) => p.id === data.id)) throw notFound('Passkey');
    if (all.rows.length < 2) throw new ServiceError('validation', 'Dit is je enige passkey. Voeg eerst een andere toe, anders kun je niet meer inloggen.');
    await client.query('delete from auth.passkeys where id = $1 and user_id = $2', [data.id, session.userId]);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/** Signs out one other session of this user, at once: a session is looked up in the database on every request. */
export async function revokeSession(session: AccessSession, input: { id: string }): Promise<void> {
  const data = parseInput(z.object({ id }).strict(), input);
  if (data.id === session.id) throw new ServiceError('validation', 'Dit is de sessie die je nu gebruikt. Gebruik Uitloggen.');
  const r = await authPool().query('delete from auth.sessions where id = $1 and user_id = $2', [data.id, session.userId]);
  if (!r.rowCount) throw notFound('Sessie');
}

/**
 * After confirming with the passkey there is a new session. It takes over the administration of the one
 * before it, which ends. Returns false when the passkey belongs to somebody else: then nothing is taken over.
 */
export async function replaceSession(session: AccessSession, input: { previousId: string }): Promise<boolean> {
  const data = parseInput(z.object({ previousId: id }).strict(), input);
  if (data.previousId === session.id) return true;
  const r = await authPool().query(
    `with previous as (delete from auth.sessions where id = $1 and user_id = $2 returning active_administration_id)
     update auth.sessions s set active_administration_id = previous.active_administration_id from previous where s.id = $3`,
    [data.previousId, session.userId, session.id],
  );
  return r.rowCount === 1;
}

export async function revokeOtherSessions(session: AccessSession): Promise<{ revoked: number }> {
  const r = await authPool().query('delete from auth.sessions where user_id = $1 and id <> $2', [session.userId, session.id]);
  return { revoked: r.rowCount ?? 0 };
}

/**
 * Disconnects an MCP client from one administration. It works at once: /mcp asks for the consent on every
 * request (hasMcpConsent), so an access token that is still valid no longer opens anything.
 */
export async function revokeClient(session: AccessSession, input: { clientId: string; administrationId: string | null }): Promise<void> {
  const data = parseInput(z.object({ clientId: z.string().min(1).max(2000), administrationId: z.string().max(200).nullable() }).strict(), input);
  const client = await authPool().connect();
  const key = [data.clientId, session.userId, data.administrationId];
  const where = 'client_id = $1 and user_id = $2 and reference_id is not distinct from $3';
  try {
    await client.query('begin');
    const r = await client.query(`delete from auth.oauth_consents where ${where}`, key);
    await client.query(`delete from auth.oauth_access_tokens where ${where}`, key);
    await client.query(`delete from auth.oauth_refresh_tokens where ${where}`, key);
    // Keeps it known for as long as a token it still has could be valid (removeUnusedClients).
    await client.query(`update auth.oauth_clients set updated_at = now() at time zone 'UTC' where client_id = $1`, [data.clientId]);
    // Codes that were handed out but not exchanged yet.
    await client.query(
      `delete from auth.verifications
        where case when value like '{"type":"authorization_code"%'
                   then value::jsonb ->> 'userId' = $2 and value::jsonb -> 'query' ->> 'client_id' = $1 and value::jsonb ->> 'referenceId' is not distinct from $3
                   else false end`,
      key,
    );
    await client.query('commit');
    if (!r.rowCount) throw notFound('Koppeling');
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
