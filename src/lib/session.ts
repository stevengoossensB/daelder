import { cache } from 'react';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getAuth } from '@/lib/auth';
import { ADMINISTRATION_HEADER } from '@/lib/shown-administration';
import { type Ctx, newRequestId } from '@/services/context';
import { listMyAdministrations } from '@/services/administration';
import { type AccessSession } from '@/services/access';
import { type OwnerSession, getMyRights } from '@/services/members';
import { type Action, canNow } from '@/services/permissions';

const SWITCHED = '/administratie-kiezen?gewisseld=1';

/** The Better Auth session of the current request, or null. Deduplicated per request. */
export const getSession = cache(async () => getAuth().api.getSession({ headers: await headers() }));

/** Redirects to /login without a session. */
export async function requireSession() {
  const session = await getSession();
  if (!session) redirect('/login');
  return session;
}

/**
 * Ctx for server components and route handlers; server actions use requireActionCtx. Redirects to /login without a session and to
 * /administratie-kiezen without an active administration (or when the user is no longer a member), or when the tab
 * still shows another one than another tab chose since. A page opened by its address shows nothing yet.
 */
export async function requireSessionCtx(): Promise<Ctx> {
  const session = await requireSession();
  const active = (session.session as { activeAdministrationId?: string | null }).activeAdministrationId;
  if (!active) redirect('/administratie-kiezen');
  const mine = await listMyAdministrationsCached(session.user.id);
  if (!mine.some((a) => a.id === active)) redirect('/administratie-kiezen');
  const shown = (await headers()).get(ADMINISTRATION_HEADER);
  if (shown && shown !== active) redirect(SWITCHED);
  return { userId: session.user.id, administrationId: active, source: 'ui', requestId: newRequestId() };
}

/**
 * Ctx for server actions: as requireSessionCtx, but the browser must say which administration the page shows. For who has
 * access the page also gives the one it was made for (`administrationId`), so that does not depend on the browser alone.
 */
export async function requireActionCtx(administrationId?: string): Promise<Ctx> {
  const ctx = await requireSessionCtx();
  if ((await headers()).get(ADMINISTRATION_HEADER) !== ctx.administrationId || (administrationId !== undefined && administrationId !== ctx.administrationId)) redirect(SWITCHED);
  return ctx;
}

export const listMyAdministrationsCached = cache((userId: string) => listMyAdministrations(userId));

/** The session of this request for "Mijn toegang". Redirects to /login without a session. */
export async function requireAccessSession(): Promise<AccessSession> {
  const { session } = await requireSession();
  return { id: session.id, userId: session.userId, createdAt: new Date(session.createdAt) };
}

/** The session of this request with its token, for changing who has access. Redirects to /login without a session. */
export async function requireOwnerSession(): Promise<OwnerSession> {
  const { session } = await requireSession();
  return { token: session.token, createdAt: new Date(session.createdAt) };
}

/** The role of the user and the state of the active administration, once per request. For the screens: see `useCan` for client components. */
export const getSessionRights = cache(async () => getMyRights(await requireSessionCtx()));

/** Whether a server component shows something. The services refuse by themselves. */
export async function sessionCan(action: Action): Promise<boolean> {
  const { role, readOnlySince } = await getSessionRights();
  return canNow({ role, readOnly: readOnlySince !== null }, action);
}
