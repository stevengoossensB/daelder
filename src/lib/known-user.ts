import { type Queryable, deleteLatecomers, deletePassword, deleteWaysIn, lockUser, untilQuiet } from './ways-in';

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
  password: boolean;
  administrations: string[];
}

/** Capitals do not matter: an invitation has the address in lower case. The exact address goes first. */
export async function findKnownUser(db: Queryable, email: string): Promise<KnownUser | null> {
  const r = await db.query<KnownUser>(
    `select u.id, u.name, u.email_verified as verified,
            (select count(*)::int from auth.passkeys p where p.user_id = u.id) as passkeys,
            exists (select 1 from auth.accounts c where c.user_id = u.id and c.password is not null) as password,
            array(select a.name from memberships m join administrations a on a.id = m.administration_id where m.user_id = u.id order by a.name) as administrations
       from auth.users u where lower(u.email) = lower($1) order by u.email = $1 desc, u.created_at limit 1`,
    [email],
  );
  return r.rows[0] ?? null;
}

/** Whether a new link needs an explicit choice about the ways in that are there. */
export const needsChoice = (u: KnownUser) => !u.verified && (u.passkeys > 0 || u.password);

/** Whoever runs the script vouches for the address; from then on an invitation never adds a passkey (0018_access.sql). */
export const vouchFor = (db: Queryable, userId: string) => db.query('update auth.users set email_verified = true where id = $1', [userId]);

/** For a terminal: shows characters that would do something there, or hide something, as their code. */
export const printable = (text: string) => JSON.stringify(text).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

async function inOne<T>(db: Queryable, fn: () => Promise<T>): Promise<T> {
  await db.query('begin');
  try {
    const result = await fn();
    await db.query('commit');
    return result;
  } catch (e) {
    await db.query('rollback').catch(() => undefined);
    throw e;
  }
}

/**
 * Ends every way in to the account: passkeys, the password, sessions, connected apps and links. The access itself
 * stays. It goes on until nothing came back.
 */
export async function removeWaysIn(db: Queryable, userId: string, pauseMs = 1000): Promise<void> {
  await inOne(db, async () => {
    await lockUser(db, userId);
    await deleteWaysIn(db, userId);
  });
  const quiet = await untilQuiet(
    () =>
      inOne(db, async () => {
        const late = await deleteLatecomers(db, userId, true);
        return late + Number(await deletePassword(db, userId));
      }),
    pauseMs,
  );
  // Not before: after a removal that failed the next run must ask again.
  if (quiet) return void (await vouchFor(db, userId));
  throw new Error('Somebody keeps signing in to this account while its passkeys are removed. Stop the app, run this again with --remove-passkeys and start the app after that.');
}
