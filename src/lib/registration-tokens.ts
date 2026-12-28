import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { authPool } from '@/db/pools';

/**
 * One-time links to make the first passkey or password of a user (no public sign-up). The token is stored
 * hashed in auth.verifications and consumed when that is made.
 */

const PREFIX = 'passkey-registration:';
export const REGISTRATION_TTL_HOURS = 24;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

type Queryable = Pick<pg.Pool | pg.Client, 'query'>;

export async function createRegistrationToken(db: Queryable, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `insert into auth.verifications (id, identifier, value, expires_at, created_at, updated_at)
     values ($1, $2, $3, now() + make_interval(hours => $4), now(), now())`,
    [randomBytes(16).toString('hex'), PREFIX + hash(token), userId, REGISTRATION_TTL_HOURS],
  );
  return token;
}

export async function resolveRegistrationToken(token: string): Promise<{ id: string; name: string; email: string } | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const r = await authPool().query<{ id: string; name: string; email: string }>(
    `select u.id, u.name, u.email from auth.verifications v join auth.users u on u.id = v.value
      where v.identifier = $1 and v.expires_at > now()`,
    [PREFIX + hash(token)],
  );
  return r.rows[0] ?? null;
}

/** Uses up the link. Returns false when it was used or expired in the meantime. */
export async function consumeRegistrationToken(token: string, db: Queryable = authPool()): Promise<boolean> {
  const r = await db.query('delete from auth.verifications where identifier = $1 and expires_at > now()', [PREFIX + hash(token)]);
  return r.rowCount === 1;
}
