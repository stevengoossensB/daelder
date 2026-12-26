'use server';

import { chooseAdministration } from '@/app/administratie-kiezen/actions';
import { type ActionResult, runAction } from '@/lib/action';
import { requireSession } from '@/lib/session';
import { acceptInvitation } from '@/services/members';

/** Accepts as the signed-in user, whose address the database compares, and opens that administration. */
export async function acceptInvitationAction(token: string): Promise<ActionResult> {
  const session = await requireSession();
  const accepted = await runAction(() => acceptInvitation({ token: session.session.token }, { token }));
  if (!accepted.ok) return accepted;
  const chosen = await chooseAdministration(accepted.data.administrationId);
  return chosen.ok ? { ok: true, data: undefined } : { ok: false, error: chosen.error };
}
