import type pg from 'pg';

/**
 * Taking away the ways in to an account, for recovery (recovery.ts), a new password (services/account.ts) and
 * scripts/create-user.ts (known-user.ts). All of it runs inside the transaction of the caller, who locks the user first:
 * a session that is being made waits for that lock.
 */
export type Queryable = Pick<pg.Client, 'query'>;

export const lockUser = (db: Queryable, userId: string) =>
  db.query<{ id: string; name: string; email: string; verified: boolean }>('select id, name, email, email_verified as verified from auth.users where id = $1 for update', [userId]).then((r) => r.rows[0] ?? null);

/** Remembered devices, sign-ins that wait for a code, and links for this account: their value is the id of the user. */
export const forgetDevicesAndLinks = (db: Queryable, userId: string) => db.query('delete from auth.verifications where value = $1', [userId]);

/** Returns how many there were. */
export async function endSessions(db: Queryable, userId: string, keepId: string | null = null): Promise<number> {
  const r = await db.query('delete from auth.sessions where user_id = $1 and id is distinct from $2', [userId, keepId]);
  await forgetDevicesAndLinks(db, userId);
  return r.rowCount ?? 0;
}

/** Returns how many consents and tokens there were. */
async function disconnectApps(db: Queryable, userId: string): Promise<number> {
  // As revokeClient: an app stays known for as long as a token it still has could be valid.
  await db.query(`update auth.oauth_clients set updated_at = now() at time zone 'UTC' where client_id in (select client_id from auth.oauth_consents where user_id = $1)`, [userId]);
  const consents = await db.query('delete from auth.oauth_consents where user_id = $1', [userId]);
  await db.query('delete from auth.oauth_access_tokens where user_id = $1', [userId]);
  const tokens = await db.query('delete from auth.oauth_refresh_tokens where user_id = $1', [userId]);
  // Codes that were handed out but not exchanged yet.
  await db.query(`delete from auth.verifications where case when value like '{"type":"authorization_code"%' then value::jsonb ->> 'userId' = $1 else false end`, [userId]);
  return (consents.rowCount ?? 0) + (tokens.rowCount ?? 0);
}

export const deletePasskeys = (db: Queryable, userId: string) => db.query('delete from auth.passkeys where user_id = $1', [userId]);

export async function deletePassword(db: Queryable, userId: string): Promise<boolean> {
  const r = await db.query('delete from auth.accounts where user_id = $1 and password is not null', [userId]);
  await db.query('update auth.users set two_factor_enabled = false where id = $1', [userId]);
  return (r.rowCount ?? 0) > 0;
}

/** Everything: passkeys, password, sessions, remembered devices, links and connected apps. What somebody has access to stays. */
export async function deleteWaysIn(db: Queryable, userId: string): Promise<void> {
  await deletePasskeys(db, userId);
  await deletePassword(db, userId);
  await endSessions(db, userId);
  await disconnectApps(db, userId);
}

/**
 * A request that was let in just before the ways in were taken away may still store what it was making, once the lock
 * is gone: a session, a passkey, or a connected app with a token that would stay valid. So `sweep` takes away again
 * what came, until a whole pause went by without anything. The caller has used the first round. False when somebody kept
 * coming back.
 */
export async function untilQuiet(sweep: () => Promise<number>, pauseMs = 1000, rounds = 5): Promise<boolean> {
  for (let round = 0; round < rounds; round++) {
    await new Promise((r) => setTimeout(r, pauseMs));
    if ((await sweep()) === 0) return true;
  }
  return false;
}

/** What came back after `deleteWaysIn` (`everything`) or `endSessions`. Leaves a password that was set in between. */
export async function deleteLatecomers(db: Queryable, userId: string, everything: boolean): Promise<number> {
  await lockUser(db, userId);
  const sessions = await endSessions(db, userId);
  if (!everything) return sessions;
  return sessions + ((await deletePasskeys(db, userId)).rowCount ?? 0) + (await disconnectApps(db, userId));
}

/**
 * Stores the hash the way Better Auth does. The code by mail is part of it: a password without it must never open an
 * account, so the two are always set together (and auth.ts refuses a sign-in without). The caller holds the lock.
 * False when Better Auth could not find this account by its address.
 */
export async function storePassword(db: Queryable, userId: string, hash: string): Promise<boolean> {
  const r = await db.query('update auth.users set two_factor_enabled = true where id = $1 and email = lower(email)', [userId]);
  if (r.rowCount !== 1) return false;
  await db.query('delete from auth.accounts where user_id = $1 and password is not null', [userId]);
  await db.query(
    `insert into auth.accounts (id, account_id, provider_id, user_id, password, created_at, updated_at)
     values (gen_random_uuid()::text, $1, 'credential', $1, $2, now() at time zone 'UTC', now() at time zone 'UTC')`,
    [userId, hash],
  );
  return true;
}

/** Runs `fn` in a transaction of its own. */
export async function inTransaction<T>(pool: Pick<pg.Pool, 'connect'>, fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
