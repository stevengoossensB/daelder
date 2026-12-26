import type pg from 'pg';

/**
 * For scripts/create-user.ts: the account that has an address already. Nobody checks the address of somebody who
 * came in with an invitation, so whoever had the link may not be who the address belongs to. A new registration
 * link would then put the passkey of the real person next to one of a stranger.
 */
export interface KnownUser {
  id: string;
  name: string;
  /** False for an account from an invitation, until somebody with access to the server vouched for it. */
  verified: boolean;
  passkeys: number;
  administrations: string[];
}

type Queryable = Pick<pg.Client, 'query'>;

/** Capitals do not matter: an invitation has the address in lower case. The exact address goes first. */
export async function findKnownUser(db: Queryable, email: string): Promise<KnownUser | null> {
  const r = await db.query<KnownUser>(
    `select u.id, u.name, u.email_verified as verified,
            (select count(*)::int from auth.passkeys p where p.user_id = u.id) as passkeys,
            array(select a.name from memberships m join administrations a on a.id = m.administration_id where m.user_id = u.id order by a.name) as administrations
       from auth.users u where lower(u.email) = lower($1) order by u.email = $1 desc, u.created_at limit 1`,
    [email],
  );
  return r.rows[0] ?? null;
}

/** Whether a new link needs an explicit choice about the passkeys that are there. */
export const needsChoice = (u: KnownUser) => !u.verified && u.passkeys > 0;

/** Whoever runs the script vouches for the address; from then on an invitation never adds a passkey (0018_access.sql). */
export const vouchFor = (db: Queryable, userId: string) => db.query('update auth.users set email_verified = true where id = $1', [userId]);

/** For a terminal: shows characters that would do something there, or hide something, as their code. */
export const printable = (text: string) => JSON.stringify(text).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

async function deleteWaysIn(db: Queryable, userId: string): Promise<void> {
  await db.query('begin');
  try {
    await db.query('delete from auth.passkeys where user_id = $1', [userId]);
    await db.query('delete from auth.sessions where user_id = $1', [userId]);
    // As revokeClient: an app stays known for as long as a token it still has could be valid.
    await db.query(`update auth.oauth_clients set updated_at = now() at time zone 'UTC' where client_id in (select client_id from auth.oauth_consents where user_id = $1)`, [userId]);
    await db.query('delete from auth.oauth_consents where user_id = $1', [userId]);
    await db.query('delete from auth.oauth_access_tokens where user_id = $1', [userId]);
    await db.query('delete from auth.oauth_refresh_tokens where user_id = $1', [userId]);
    // Codes of apps, and earlier registration links (the value is then the user id).
    await db.query(`delete from auth.verifications where value = $1 or case when value like '{"type":"authorization_code"%' then value::jsonb ->> 'userId' = $1 else false end`, [userId]);
    await db.query('commit');
  } catch (e) {
    await db.query('rollback').catch(() => undefined);
    throw e;
  }
}

/**
 * Ends every way in to the account: passkeys, sessions, connected apps and links. The access itself stays. A request that
 * had just been let in may still store a passkey or session, so it looks again after a second, until nothing came back.
 */
export async function removeWaysIn(db: Queryable, userId: string, pauseMs = 1000): Promise<void> {
  for (let round = 0; round < 5; round++) {
    await deleteWaysIn(db, userId);
    await new Promise((r) => setTimeout(r, pauseMs));
    const left = await db.query('select 1 from auth.passkeys where user_id = $1 union all select 1 from auth.sessions where user_id = $1', [userId]);
    // Not before: after a removal that failed the next run must ask again.
    if (left.rowCount === 0) return void (await vouchFor(db, userId));
  }
  throw new Error('Somebody keeps signing in to this account while its passkeys are removed. Stop the app, run this again with --remove-passkeys and start the app after that.');
}
