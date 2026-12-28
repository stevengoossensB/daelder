import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { authPool } from '@/db/pools';
import { type MembershipRole } from '@/services/permissions';
import { acceptedMail } from './account-mails';
import { mailEnabled, sendMailLater } from './mail';

/**
 * The link of an invitation (PLAN.md fase 12). The database keeps a hash only. What a link gives is decided by
 * the functions of 0018_access.sql: once, for seven days, for one address and one administration. A start link of
 * the management link (management.ts) is an invitation too: for the first owner, and for 24 hours.
 */
export const INVITATION_TTL_DAYS = 7;

export const newInvitationToken = () => randomBytes(32).toString('base64url');
export const hashInvitationToken = (token: string) => createHash('sha256').update(token).digest('hex');
const isToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);

export interface InvitationView {
  administrationName: string;
  name: string;
  email: string;
  role: MembershipRole;
  invitedBy: string | null;
  /** Somebody with an account signs in to accept; the link never adds a passkey to it. */
  hasAccount: boolean;
}

/** What the link is for, or null when it is used, revoked, expired or unknown. */
export async function resolveInvitation(token: string): Promise<InvitationView | null> {
  if (!isToken(token)) return null;
  const r = await authPool().query<{ administration_name: string; name: string; email: string; role: MembershipRole; invited_by: string | null; has_account: boolean }>(
    'select * from app.invitation_by_token($1)',
    [hashInvitationToken(token)],
  );
  const i = r.rows[0];
  return i ? { administrationName: i.administration_name, name: i.name, email: i.email, role: i.role, invitedBy: i.invited_by, hasAccount: i.has_account } : null;
}

/** An id for the user who may come to exist once the passkey is verified. */
export const newInvitedUserId = () => `usr_${randomUUID()}`;

/** Makes the user and gives the access; returns the id of the user the passkey is for. */
export async function registerInvitedUser(token: string, newUserId: string, db: Pick<pg.Pool, 'query'> = authPool()): Promise<string> {
  const r = await db.query<{ id: string }>('select app.register_invited_user($1, $2) as id', [hashInvitationToken(token), newUserId]);
  return r.rows[0]!.id;
}

/** Mails whoever invited somebody that the invitation was used. Never a reason for the accepting itself to fail. */
export async function tellInviter(token: string): Promise<void> {
  if (!mailEnabled()) return;
  try {
    const r = await authPool().query<{ owner_email: string; name: string; email: string; role: MembershipRole; administration_name: string }>('select * from app.accepted_invitation($1)', [hashInvitationToken(token)]);
    const a = r.rows[0];
    if (a) sendMailLater(acceptedMail(a.owner_email, { name: a.name, email: a.email, role: a.role, administrationName: a.administration_name }));
  } catch (e) {
    console.error(`Could not mail that an invitation was accepted: ${(e as Error).message}`);
  }
}
