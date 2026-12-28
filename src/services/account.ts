import { z } from 'zod';
import { authPool } from '@/db/pools';
import { notify } from '@/lib/account-mails';
import { newInvitedUserId, registerInvitedUser, resolveInvitation, tellInviter } from '@/lib/invitations';
import { mailEnabled } from '@/lib/mail';
import { recover, resolveRecoveryToken, sendRecoveryLink } from '@/lib/recovery';
import { consumeRegistrationToken, resolveRegistrationToken } from '@/lib/registration-tokens';
import { clearSignInLimits } from '@/lib/sign-in-limits';
import { endSessions, inTransaction, lockUser, storePassword } from '@/lib/ways-in';
import { ServiceError } from './context';
import { ADDRESS_TWICE, hashNewPassword, passwordInput } from './passwords';
import { mapDbError, parseInput } from './run';

/**
 * Getting into an account with a link: the first password, and recovery (PLAN.md fase 18). For somebody who is not
 * signed in, so without an administration and not available through MCP. Passkeys with the same links go through
 * Better Auth (src/lib/auth.ts). After all of these somebody signs in as usual; a link never signs in by itself.
 */

const link = z.string().min(1).max(200);
const INVALID_LINK = 'Deze link is ongeldig, verlopen of al gebruikt.';

function requireMail(): void {
  if (!mailEnabled()) throw new ServiceError('validation', 'Deze installatie verstuurt geen e-mail. Vraag de beheerder om een registratielink.');
}

/**
 * Mails a link when there is an account. The work goes on after the answer, so neither the answer nor the time it takes
 * says whether there is one.
 */
export function requestRecovery(input: { email: string }): void {
  requireMail();
  const { email } = parseInput(z.object({ email: z.string().trim().toLowerCase().pipe(z.email().max(320)) }).strict(), input);
  sendRecoveryLink(email).catch((e: unknown) => console.error(`Recovery link: ${(e as Error).message}`));
}

export async function recoverWithPassword(input: { token: string; password: string; lostDevice: boolean }): Promise<{ email: string }> {
  const data = parseInput(z.object({ token: link, password: passwordInput, lostDevice: z.boolean() }).strict(), input);
  requireMail();
  const user = await resolveRecoveryToken(data.token);
  if (!user) throw new ServiceError('validation', INVALID_LINK);
  if (user.email !== user.email.toLowerCase()) throw new ServiceError('conflict', ADDRESS_TWICE);
  const passwordHash = await hashNewPassword(data.password, user);
  const done = await recover(data.token, { lostDevice: data.lostDevice, passwordHash });
  if (!done) throw new ServiceError('validation', INVALID_LINK);
  return { email: done.email };
}

/**
 * The first password, with a registration link (scripts/create-user.ts) or an invitation. `signedInAs` is who the
 * browser is signed in as: a link of somebody else is refused, as with a passkey.
 */
export async function registerWithPassword(input: { token: string; password: string }, signedInAs: string | null): Promise<{ email: string }> {
  const data = parseInput(z.object({ token: link, password: passwordInput }).strict(), input);
  requireMail();
  const other = () => new ServiceError('conflict', 'Je bent ingelogd als iemand anders. Log eerst uit en open de link opnieuw.');
  const user = await resolveRegistrationToken(data.token);
  if (user) {
    if (signedInAs && signedInAs !== user.id) throw other();
    const hash = await hashNewPassword(data.password, user);
    const before = await inTransaction(authPool(), async (db) => {
      await lockUser(db, user.id);
      const had = await db.query<{ passkey: boolean; password: boolean }>(
        `select exists (select 1 from auth.passkeys where user_id = $1) as passkey, exists (select 1 from auth.accounts where user_id = $1 and password is not null) as password`,
        [user.id],
      );
      if (!(await consumeRegistrationToken(data.token, db))) throw new ServiceError('validation', INVALID_LINK);
      if (!(await storePassword(db, user.id, hash))) throw new ServiceError('conflict', ADDRESS_TWICE);
      await endSessions(db, user.id);
      return had.rows[0]!;
    });
    clearSignInLimits(user);
    // Not about the very first way in: that is no news to anybody.
    if (before.passkey || before.password) await notify(user.id, before.password ? 'password_changed' : 'password_added');
    return { email: user.email };
  }
  const invitation = await resolveInvitation(data.token);
  if (!invitation) throw new ServiceError('validation', INVALID_LINK);
  if (signedInAs) throw other();
  if (invitation.hasAccount) throw new ServiceError('conflict', 'Er is al een account met dit e-mailadres. Log in om de uitnodiging te accepteren.');
  const hash = await hashNewPassword(data.password, invitation);
  try {
    // The account, the access and the password together, or none of them.
    await inTransaction(authPool(), async (db) => {
      const id = await registerInvitedUser(data.token, newInvitedUserId(), db);
      if (!(await storePassword(db, id, hash))) throw new ServiceError('conflict', ADDRESS_TWICE);
    });
  } catch (e) {
    throw mapDbError(e);
  }
  await tellInviter(data.token);
  return { email: invitation.email };
}
