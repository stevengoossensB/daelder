import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { Button } from '@/components/ui/button';
import { mailEnabled } from '@/lib/mail';
import { getSession, requireAccessSession, requireSessionCtx, sessionCan } from '@/lib/session';
import { getMyWaysIn } from '@/services/access';
import { getAdministration } from '@/services/administration';
import { listMembers } from '@/services/members';
import { InviteSection } from './invite-section';
import { MembersSection } from './members-section';

export const metadata: Metadata = { title: 'Mensen met toegang' };

const DATE = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
const date = (iso: string) => DATE.format(new Date(iso));

export default async function PersonenPage() {
  const ctx = await requireSessionCtx();
  const header = (
    <PageHeader
      title="Mensen met toegang"
      description="Wie bij deze administratie kan, en wat ze mogen."
      actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>}
    />
  );
  if (!(await sessionCan('member.remove'))) {
    return (
      <div className="flex max-w-4xl flex-col">
        {header}
        <RoleNotice>Alleen een eigenaar beheert wie er toegang heeft.</RoleNotice>
      </div>
    );
  }
  const [{ members, invitations }, session, { name }] = await Promise.all([listMembers(ctx), requireAccessSession(), getAdministration(ctx)]);
  const identity = { ways: await getMyWaysIn(session), email: (await getSession())!.user.email };
  return (
    <div className="flex max-w-4xl flex-col">
      {header}
      <MembersSection identity={identity} key={`members-${ctx.administrationId}`} administration={{ id: ctx.administrationId, name }} sessionId={session.id} members={members.map((m) => ({ userId: m.userId, name: m.name, email: m.email, role: m.role, since: date(m.since), isYou: m.isYou }))} />
      <InviteSection identity={identity} mail={mailEnabled()} key={`invite-${ctx.administrationId}`} administration={{ id: ctx.administrationId, name }} sessionId={session.id} invitations={invitations.map((i) => ({ id: i.id, name: i.name, email: i.email, role: i.role, expiresOn: date(i.expiresAt), expired: i.expired }))} />
    </div>
  );
}
