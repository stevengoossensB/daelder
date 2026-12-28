'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { requireAccessSession } from '@/lib/session';
import { removeMyPassword, removePasskey, replaceSession, revokeClient, revokeOtherSessions, revokeSession, setMyPassword } from '@/services/access';

// The user always comes from the session cookie, never from the client.

export async function removePasskeyAction(id: string): Promise<ActionResult> {
  const session = await requireAccessSession();
  const result = await runAction(async () => {
    await removePasskey(session, { id });
    return undefined;
  });
  if (result.ok) revalidatePath('/toegang');
  return result;
}

export async function setPasswordAction(password: string): Promise<ActionResult<{ changed: boolean }>> {
  const session = await requireAccessSession();
  const result = await runAction(() => setMyPassword(session, { password }));
  if (result.ok) revalidatePath('/toegang');
  return result;
}

export async function removePasswordAction(): Promise<ActionResult> {
  const session = await requireAccessSession();
  const result = await runAction(async () => {
    await removeMyPassword(session);
    return undefined;
  });
  if (result.ok) revalidatePath('/toegang');
  return result;
}

export async function revokeSessionAction(id: string): Promise<ActionResult> {
  const session = await requireAccessSession();
  const result = await runAction(async () => {
    await revokeSession(session, { id });
    return undefined;
  });
  if (result.ok) revalidatePath('/toegang');
  return result;
}

export async function revokeOtherSessionsAction(): Promise<ActionResult> {
  const session = await requireAccessSession();
  const result = await runAction(async () => {
    await revokeOtherSessions(session);
    return undefined;
  });
  if (result.ok) revalidatePath('/toegang');
  return result;
}

export async function revokeClientAction(clientId: string, administrationId: string | null): Promise<ActionResult> {
  const session = await requireAccessSession();
  const result = await runAction(async () => {
    await revokeClient(session, { clientId, administrationId });
    return undefined;
  });
  if (result.ok) revalidatePath('/toegang');
  return result;
}

/**
 * Called after signing in again, with the passkey or the password: the new session takes over from the previous one.
 * `same` is false when somebody else signed in; then there is nothing to show here.
 */
export async function confirmIdentityAction(previousId: string): Promise<ActionResult<{ same: boolean }>> {
  const session = await requireAccessSession();
  const result = await runAction(async () => ({ same: await replaceSession(session, { previousId }) }));
  // Re-rendering for somebody else would redirect before the client can send them to the start page.
  if (result.ok && result.data.same) revalidatePath('/toegang');
  return result;
}
