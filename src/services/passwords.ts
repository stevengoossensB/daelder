import { hashPassword } from 'better-auth/crypto';
import { z } from 'zod';
import { PASSWORD_MAX, PASSWORD_MIN, type PasswordProblem, passwordProblem } from '@/core/password';
import { ServiceError } from './context';

/** Anything longer is refused before work is done on it; what a password must be is said by `hashNewPassword`. */
export const passwordInput = z.string().max(1000);

export const ADDRESS_TWICE = 'Er zijn twee accounts met dit e-mailadres. Log in met je passkey.';

const PROBLEMS: Record<PasswordProblem, string> = {
  too_short: `Gebruik minstens ${PASSWORD_MIN} tekens. Een paar losse woorden achter elkaar is goed.`,
  too_long: `Gebruik hooguit ${PASSWORD_MAX} tekens.`,
  common: 'Dit wachtwoord is te makkelijk te raden. Kies bijvoorbeeld een paar losse woorden.',
  personal: 'Gebruik niet je naam, je e-mailadres of Daelder als wachtwoord.',
};

/** Checks a new password for this person and returns what may be stored of it (scrypt, as Better Auth reads it). */
export async function hashNewPassword(password: string, person: { name: string; email: string }): Promise<string> {
  const problem = passwordProblem(password, person);
  if (problem) throw new ServiceError('validation', PROBLEMS[problem], [{ code: 'password', message: PROBLEMS[problem] }]);
  return hashPassword(password);
}
