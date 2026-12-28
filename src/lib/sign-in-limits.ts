import { createHash } from 'node:crypto';
import { clearLimit } from './rate-limit';

/** Never the address itself: the counters are for addresses without an account too. */
export const passwordLimitKey = (email: string) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

/** After a recovery or another password: what others tried or used up before must not keep this person out. */
export function clearSignInLimits(user: { id: string; email: string }): void {
  for (const name of ['passwordAccountAddress', 'passwordAccount'] as const) clearLimit(name, passwordLimitKey(user.email));
  for (const name of ['codeAccountAddress', 'codeAccountDay'] as const) clearLimit(name, user.id);
}
