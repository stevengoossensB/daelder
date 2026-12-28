import { createHash, randomBytes } from 'node:crypto';
import { authPool } from '@/db/pools';
import { noticeMail, recoveryMail } from './account-mails';
import { mailEnabled, sendMail, sendMailLater } from './mail';
import { consume, consumeForAddress } from './rate-limit';
import { clearSignInLimits } from './sign-in-limits';
import { deleteLatecomers, deleteWaysIn, endSessions, inTransaction, lockUser, storePassword, untilQuiet } from './ways-in';

/**
 * "Lukt inloggen niet?" (PLAN.md fase 18, B186): a link by mail with which somebody makes a new password or passkey.
 * The database keeps a hash of it. Making a new way in ends every session and remembered device.
 */
const PREFIX = 'account-recovery:';
export const RECOVERY_TTL_MINUTES = 30;
const identifier = (token: string) => PREFIX + createHash('sha256').update(token).digest('hex');
const isToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);

export interface RecoveringUser {
  id: string;
  name: string;
  email: string;
  /** Whether anybody ever checked that the address belongs to this account. If not, every old way in goes (B126). */
  verified: boolean;
}

/** Makes a link and mails it, when there is an account. A new link replaces the one before. */
export async function sendRecoveryLink(email: string): Promise<void> {
  if (!mailEnabled()) return;
  const found = await authPool().query<{ id: string }>('select id from auth.users where lower(email) = lower($1) order by email = lower($1) desc, created_at limit 1', [email]);
  const id = found.rows[0]?.id;
  // Per visitor first: a stranger who keeps asking must not use up what the owner of the account needs.
  if (!id || consumeForAddress('recoveryAccountAddress', id) || consume('recoveryAccount', id)) return;
  const token = randomBytes(32).toString('base64url');
  const user = await inTransaction(authPool(), async (db) => {
    const locked = await lockUser(db, id);
    if (!locked) return null;
    await db.query('delete from auth.verifications where value = $1 and starts_with(identifier, $2)', [id, PREFIX]);
    await db.query(
      `insert into auth.verifications (id, identifier, value, expires_at, created_at, updated_at)
       values ($1, $2, $3, now() at time zone 'UTC' + make_interval(mins => $4), now() at time zone 'UTC', now() at time zone 'UTC')`,
      [randomBytes(16).toString('hex'), identifier(token), id, RECOVERY_TTL_MINUTES],
    );
    return locked;
  });
  if (user) await sendMail(recoveryMail(user.email, token, RECOVERY_TTL_MINUTES));
}

export async function resolveRecoveryToken(token: string): Promise<RecoveringUser | null> {
  if (!isToken(token) || !mailEnabled()) return null;
  const r = await authPool().query<RecoveringUser>(
    `select u.id, u.name, u.email, u.email_verified as verified from auth.verifications v join auth.users u on u.id = v.value
      where v.identifier = $1 and v.expires_at > now() at time zone 'UTC'`,
    [identifier(token)],
  );
  return r.rows[0] ?? null;
}

/**
 * The passkey of a recovery is registered through Better Auth, which passes on one text: the link, and whether a
 * device was lost.
 */
const LOST = '.lost';
export const recoveryContext = (token: string, lostDevice: boolean) => token + (lostDevice ? LOST : '');
export const parseRecoveryContext = (context: string) => (context.endsWith(LOST) ? { token: context.slice(0, -LOST.length), lostDevice: true } : { token: context, lostDevice: false });

/**
 * Uses up the link and takes away the old ways in, just before the new one counts. `null` when the link was used or
 * replaced in the meantime. With `passwordHash` that password is the new way in; a passkey is stored by the caller.
 */
export async function recover(token: string, opts: { lostDevice: boolean; passwordHash?: string }, pauseMs = 1000): Promise<RecoveringUser | null> {
  const known = await resolveRecoveryToken(token);
  if (!known) return null;
  const done = await inTransaction(authPool(), async (db) => {
    const user = await lockUser(db, known.id);
    const used = await db.query(`delete from auth.verifications where identifier = $1 and value = $2 and expires_at > now() at time zone 'UTC'`, [identifier(token), known.id]);
    if (!user || used.rowCount !== 1) return null;
    const everything = opts.lostDevice || !user.verified;
    await (everything ? deleteWaysIn : endSessions)(db, known.id);
    if (opts.passwordHash && !(await storePassword(db, user.id, opts.passwordHash))) throw new Error('This address belongs to two accounts');
    await db.query('update auth.users set email_verified = true where id = $1', [user.id]);
    return { user, everything };
  });
  if (!done) return null;
  if (!(await untilQuiet(() => inTransaction(authPool(), (db) => deleteLatecomers(db, known.id, done.everything)), pauseMs))) console.error('Recovery: somebody kept signing in to the account that was recovered');
  clearSignInLimits(done.user);
  sendMailLater(noticeMail(done.user.email, 'recovered'));
  return done.user;
}
