'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { requireOwnerSession, requireActionCtx } from '@/lib/session';
import { changeMemberRole, inviteMember, removeMember, resendInvitation, revokeInvitation } from '@/services/members';
import type { MembershipRole } from '@/services/permissions';

// The user and the administration always come from the session cookie, never from the client.

const PATH = '/instellingen/personen';
const DATE = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });

/** `url` is null when the app mailed the link. */
export interface MadeInvitation {
  id: string;
  url: string | null;
  expiresOn: string;
}

export async function inviteMemberAction(administrationId: string, input: { name: string; email: string; role: string }): Promise<ActionResult<MadeInvitation>> {
  const ctx = await requireActionCtx(String(administrationId));
  const session = await requireOwnerSession();
  const result = await runAction(async () => {
    const made = await inviteMember(ctx, session, { name: input.name, email: input.email, role: input.role as 'viewer' });
    return { id: made.id, url: made.url, expiresOn: DATE.format(new Date(made.expiresAt)) };
  });
  if (result.ok) revalidatePath(PATH);
  return result;
}

export async function resendInvitationAction(administrationId: string, id: string): Promise<ActionResult<MadeInvitation>> {
  const ctx = await requireActionCtx(String(administrationId));
  const session = await requireOwnerSession();
  const result = await runAction(async () => {
    const made = await resendInvitation(ctx, session, { id });
    return { id: made.id, url: made.url, expiresOn: DATE.format(new Date(made.expiresAt)) };
  });
  if (result.ok) revalidatePath(PATH);
  return result;
}

export async function revokeInvitationAction(administrationId: string, id: string): Promise<ActionResult> {
  const ctx = await requireActionCtx(String(administrationId));
  const session = await requireOwnerSession();
  const result = await runAction(async () => {
    await revokeInvitation(ctx, session, { id });
    return undefined;
  });
  if (result.ok) revalidatePath(PATH);
  return result;
}

/**
 * `self`: the owner changed their own role. Then nothing is revalidated: rendering this page again for them
 * would redirect before the client can send them on.
 */
export async function changeMemberRoleAction(administrationId: string, userId: string, role: MembershipRole): Promise<ActionResult<{ self: boolean }>> {
  const ctx = await requireActionCtx(String(administrationId));
  const session = await requireOwnerSession();
  const self = userId === ctx.userId;
  const result = await runAction(async () => {
    await changeMemberRole(ctx, session, { userId, role });
    return { self };
  });
  if (result.ok && !self) revalidatePath(PATH);
  return result;
}

export async function removeMemberAction(administrationId: string, userId: string): Promise<ActionResult<{ self: boolean }>> {
  const ctx = await requireActionCtx(String(administrationId));
  const session = await requireOwnerSession();
  const self = userId === ctx.userId;
  const result = await runAction(async () => {
    await removeMember(ctx, session, { userId });
    return { self };
  });
  if (result.ok && !self) revalidatePath(PATH);
  return result;
}
