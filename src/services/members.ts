import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { env } from '@/env';
import { authPool } from '@/db/pools';
import { users } from '@/db/schema/auth';
import { administrations, invitations, memberships } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { invitationMail } from '@/lib/account-mails';
import { hashInvitationToken, newInvitationToken, tellInviter } from '@/lib/invitations';
import { mailEnabled, sendMail } from '@/lib/mail';
import { signedInRecently } from '@/lib/recent-sign-in';
import { type Ctx, RECENT_SIGN_IN_NEEDED, ServiceError, notFound } from './context';
import { INVITABLE_ROLES, type MembershipRole, ROLES, can, refusal } from './permissions';
import { mapDbError, mutate, parseInput, read } from './run';

/**
 * Who has access to the administration (PLAN.md fase 12, B80). For the owner, in the app only: a connected MCP
 * client must not be able to let people in. The changes are made by functions in the database (0018_access.sql)
 * that check the session of the owner themselves, because the app role may not write to memberships.
 */

/** The session of this request, from the cookie. The token proves to the database who asks. */
export interface OwnerSession {
  token: string;
  createdAt: Date;
}

export interface MemberView {
  userId: string;
  name: string;
  email: string;
  role: MembershipRole;
  since: string;
  isYou: boolean;
}

export interface InvitationListItem {
  id: string;
  name: string;
  email: string;
  role: MembershipRole;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
}

/** The role of this user and whether the administration is read-only, to leave out what cannot be done. */
export function getMyRights(ctx: Ctx): Promise<{ role: MembershipRole; readOnlySince: string | null }> {
  return read(ctx, async (_tx, { role, readOnlySince }) => ({ role, readOnlySince }));
}

/** The people with access and the invitations nobody accepted yet. */
export async function listMembers(ctx: Ctx): Promise<{ members: MemberView[]; invitations: InvitationListItem[] }> {
  return read(ctx, async (tx, rctx) => {
    if (!can(rctx.role, 'member.invite')) throw new ServiceError('forbidden', refusal('member.invite'));
    const members = await tx
      .select({ userId: memberships.userId, name: users.name, email: users.email, role: memberships.role, since: memberships.createdAt })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.administrationId, ctx.administrationId))
      .orderBy(asc(memberships.createdAt), asc(memberships.userId));
    const open = await tx
      .select({ id: invitations.id, name: invitations.name, email: invitations.email, role: invitations.role, createdAt: invitations.createdAt, expiresAt: invitations.expiresAt, expired: sql<boolean>`${invitations.expiresAt} <= now()` })
      .from(invitations)
      .where(and(eq(invitations.administrationId, ctx.administrationId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
      .orderBy(desc(invitations.id));
    return {
      members: members.map((m) => ({ ...m, role: m.role as MembershipRole, since: m.since.toISOString(), isYou: m.userId === ctx.userId })),
      invitations: open.map((i) => ({ ...i, role: i.role as MembershipRole, createdAt: i.createdAt.toISOString(), expiresAt: i.expiresAt.toISOString() })),
    };
  });
}

function requireRecentSignIn(session: OwnerSession): void {
  if (!signedInRecently(session)) throw new ServiceError('forbidden', RECENT_SIGN_IN_NEEDED, [{ code: 'recent_sign_in', message: RECENT_SIGN_IN_NEEDED }]);
}

export const inviteMemberInput = z
  .object({
    // Shown in a terminal too (scripts/create-user.ts), where control characters could hide something.
    name: z.string().trim().min(1).max(200).refine((n) => !/\p{Cc}/u.test(n), 'De naam bevat tekens die niet kunnen.'),
    email: z.string().trim().toLowerCase().pipe(z.email().max(320)),
    role: z.enum(INVITABLE_ROLES),
  })
  .strict();

export interface NewInvitation {
  id: string;
  /** Only now: the database keeps a hash of it. Null when the app mailed it: then nobody else gets to see it. */
  url: string | null;
  expiresAt: string;
}

const DATE = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });

/** Whether the app mails an invitation itself, or the owner passes on the link. */
export const invitationsByMail = mailEnabled;

/**
 * Makes the link for one person, replacing an open one for the same address. With mail the app sends it, and it is in no
 * answer: only somebody who can read the mail of that address has it. A mail that cannot be sent leaves nothing behind.
 */
async function makeInvitation(tx: Tx, ctx: Ctx, session: OwnerSession, data: { name: string; email: string; role: MembershipRole }): Promise<NewInvitation> {
  const token = newInvitationToken();
  const byMail = mailEnabled();
  const r = await tx.execute<{ id: string; expires_at: string }>(
    sql`select id, to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as expires_at from app.create_invitation(${session.token}, ${data.name}, ${data.email}, ${data.role}, ${hashInvitationToken(token)}, ${byMail})`,
  );
  const row = r.rows[0]!;
  if (!byMail) {
    const url = new URL('/uitnodiging', env().APP_URL);
    url.searchParams.set('token', token);
    return { id: row.id, url: url.toString(), expiresAt: row.expires_at };
  }
  const [about] = await tx.select({ administrationName: administrations.name, invitedBy: users.name }).from(administrations).innerJoin(users, eq(users.id, ctx.userId)).where(eq(administrations.id, ctx.administrationId));
  try {
    await sendMail(invitationMail(data.email, { administrationName: about!.administrationName, invitedBy: about!.invitedBy, role: data.role, token, expiresOn: DATE.format(new Date(row.expires_at)) }));
  } catch (e) {
    console.error(`Invitation: ${(e as Error).message}`);
    throw new ServiceError('conflict', 'De mail is niet verstuurd, dus er is geen uitnodiging gemaakt. Probeer het later opnieuw.');
  }
  return { id: row.id, url: null, expiresAt: row.expires_at };
}

export async function inviteMember(ctx: Ctx, session: OwnerSession, input: z.input<typeof inviteMemberInput>): Promise<NewInvitation> {
  const data = parseInput(inviteMemberInput, input);
  return mutate(ctx, { action: 'member.invite', entityType: 'invitation', input: data }, async (tx) => {
    requireRecentSignIn(session);
    const result = await makeInvitation(tx, ctx, session, data);
    return { result, entityId: result.id, summary: { name: data.name, role: data.role } };
  });
}

/** The same invitation with a new link and seven new days; the link before it stops working. Also for one that expired. */
export async function resendInvitation(ctx: Ctx, session: OwnerSession, input: { id: string }): Promise<NewInvitation> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  return mutate(ctx, { action: 'member.invite', entityType: 'invitation', input: { id } }, async (tx) => {
    requireRecentSignIn(session);
    const [open] = await tx
      .select({ name: invitations.name, email: invitations.email, role: invitations.role })
      .from(invitations)
      .where(and(eq(invitations.administrationId, ctx.administrationId), eq(invitations.id, id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
    if (!open || open.role === 'owner') throw notFound('Uitnodiging');
    const result = await makeInvitation(tx, ctx, session, { ...open, role: open.role as MembershipRole });
    return { result, entityId: result.id, summary: { name: open.name, role: open.role } };
  });
}

export async function revokeInvitation(ctx: Ctx, session: OwnerSession, input: { id: string }): Promise<void> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  await mutate(ctx, { action: 'member.revoke_invitation', entityType: 'invitation', input: { id } }, async (tx) => {
    const [row] = await tx.select({ name: invitations.name }).from(invitations).where(and(eq(invitations.administrationId, ctx.administrationId), eq(invitations.id, id)));
    const r = await tx.execute<{ ok: boolean }>(sql`select app.revoke_invitation(${session.token}, ${id}::uuid) as ok`);
    if (!r.rows[0]?.ok) throw notFound('Uitnodiging');
    return { result: null, entityId: id, summary: { name: row?.name } };
  });
}

const userId = z.string().min(1).max(200);

export const changeMemberRoleInput = z.object({ userId, role: z.enum(ROLES) }).strict();

/** Another role, which counts from the next request on. The last owner stays owner. */
export async function changeMemberRole(ctx: Ctx, session: OwnerSession, input: z.input<typeof changeMemberRoleInput>): Promise<void> {
  const data = parseInput(changeMemberRoleInput, input);
  await mutate(ctx, { action: 'member.change_role', entityType: 'membership', input: data }, async (tx) => {
    requireRecentSignIn(session);
    const r = await tx.execute<{ previous: MembershipRole | null }>(sql`select app.change_member_role(${session.token}, ${data.userId}, ${data.role}) as previous`);
    const previous = r.rows[0]?.previous;
    if (!previous) throw notFound('Persoon');
    const [user] = await tx.select({ name: users.name }).from(users).where(eq(users.id, data.userId));
    return { result: null, entityId: data.userId, summary: { name: user?.name, previousRole: previous, role: data.role } };
  });
}

/** Takes the access away at once: open sessions, connected apps and their links stop working for this administration. */
export async function removeMember(ctx: Ctx, session: OwnerSession, input: { userId: string }): Promise<void> {
  const data = parseInput(z.object({ userId }).strict(), input);
  await mutate(ctx, { action: 'member.remove', entityType: 'membership', input: data }, async (tx) => {
    const r = await tx.execute<{ previous: MembershipRole | null }>(sql`select app.remove_member(${session.token}, ${data.userId}) as previous`);
    const previous = r.rows[0]?.previous;
    if (!previous) throw notFound('Persoon');
    const [user] = await tx.select({ name: users.name }).from(users).where(eq(users.id, data.userId));
    return { result: null, entityId: data.userId, summary: { name: user?.name, role: previous } };
  });
}

/** Accepts an invitation as the user who signed in a moment ago, whose address it must be for. Ends their other sessions. Returns the administration. */
export async function acceptInvitation(session: { token: string }, input: { token: string }): Promise<{ administrationId: string }> {
  const { token } = parseInput(z.object({ token: z.string().min(1).max(200) }).strict(), input);
  let administrationId: string;
  try {
    const r = await authPool().query<{ id: string }>('select app.accept_invitation($1, $2) as id', [hashInvitationToken(token), session.token]);
    administrationId = r.rows[0]!.id;
  } catch (e) {
    throw mapDbError(e);
  }
  await tellInviter(token);
  return { administrationId };
}
