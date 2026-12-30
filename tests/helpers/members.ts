import { randomBytes, randomUUID } from 'node:crypto';
import { tokenInLink } from '../../src/lib/one-time-link';
import { type Ctx } from '../../src/services/context';
import { type OwnerSession } from '../../src/services/members';
import { type MembershipRole, ROLES } from '../../src/services/permissions';
import { asOwner, createTenant, createUser } from './db';

/** A sign-in of a while ago, as Better Auth stores it: UTC without a time zone. */
export async function createSession(userId: string, opts: { minutesAgo?: number; expired?: boolean; administrationId?: string } = {}): Promise<OwnerSession & { id: string }> {
  const id = randomUUID();
  const token = randomBytes(24).toString('base64url');
  const r = await asOwner<{ at: Date }>(
    `insert into auth.sessions (id, token, user_id, created_at, updated_at, expires_at, active_administration_id)
     values ($1, $2, $3, now() at time zone 'UTC' - make_interval(mins => $4), now() at time zone 'UTC', now() at time zone 'UTC' + make_interval(hours => $5), $6)
     returning created_at at time zone 'UTC' as at`,
    [id, token, userId, opts.minutesAgo ?? 0, opts.expired ? -1 : 24, opts.administrationId ?? null],
  );
  return { id, token, createdAt: r.rows[0]!.at };
}

export interface Person {
  userId: string;
  ctx: Ctx;
  session: OwnerSession & { id: string };
}

/** Adds somebody with this role to an administration. */
export async function addPerson(administrationId: string, role: MembershipRole, name: string = role): Promise<Person> {
  const userId = await createUser(name);
  await asOwner('insert into memberships (administration_id, user_id, role) values ($1, $2, $3)', [administrationId, userId, role]);
  return { userId, ctx: { userId, administrationId, source: 'ui', requestId: randomUUID() }, session: await createSession(userId, { administrationId }) };
}

/** One administration with somebody in every role. */
export async function tenantWithRoles(name: string, options?: Parameters<typeof createTenant>[2]): Promise<{ administrationId: string; people: Record<MembershipRole, Person> }> {
  const { administrationId, userId, ctx } = await createTenant(name, 'owner', options);
  const people = { owner: { userId, ctx, session: await createSession(userId, { administrationId }) } } as Record<MembershipRole, Person>;
  for (const role of ROLES) if (role !== 'owner') people[role] = await addPerson(administrationId, role);
  return { administrationId, people };
}

export const roleOf = async (administrationId: string, userId: string) => (await asOwner<{ role: string }>('select role from memberships where administration_id = $1 and user_id = $2', [administrationId, userId])).rows[0]?.role;

export const tokenOf = (url: string | null) => tokenInLink(url!);
