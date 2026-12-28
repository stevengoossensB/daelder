'use server';

import { type ActionResult, runAction } from '@/lib/action';
import { consumeForAddress } from '@/lib/rate-limit';
import { getSession } from '@/lib/session';
import { recoverWithPassword, registerWithPassword, requestRecovery } from '@/services/account';
import { ServiceError } from '@/services/context';

// For somebody who is not signed in, so everything here is limited per address.

const limited = (name: 'recovery' | 'registration') => {
  if (consumeForAddress(name)) throw new ServiceError('conflict', 'Te veel pogingen. Wacht een paar minuten en probeer het opnieuw.');
};

/** The same answer whether the address has an account or not. */
export async function requestRecoveryAction(email: string): Promise<ActionResult> {
  return runAction(async () => {
    limited('recovery');
    requestRecovery({ email });
    return undefined;
  });
}

export async function recoverWithPasswordAction(input: { token: string; password: string; lostDevice: boolean }): Promise<ActionResult<{ email: string }>> {
  return runAction(async () => {
    limited('registration');
    return recoverWithPassword(input);
  });
}

/** With a registration link or an invitation. */
export async function registerWithPasswordAction(input: { token: string; password: string }): Promise<ActionResult<{ email: string }>> {
  return runAction(async () => {
    limited('registration');
    return registerWithPassword(input, (await getSession())?.user.id ?? null);
  });
}
