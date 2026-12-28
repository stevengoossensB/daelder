import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth-shell';
import { resolveInvitation } from '@/lib/invitations';
import { mailEnabled } from '@/lib/mail';
import { consumeForAddress } from '@/lib/rate-limit';
import { getSession, requireAccessSession } from '@/lib/session';
import { getMyWaysIn } from '@/services/access';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { InvitationFlow } from './invitation-flow';

export const metadata: Metadata = { title: 'Uitnodiging' };

function Message({ title, text }: { title: string; text: string }) {
  return (
    <AuthShell>
      <AuthColumn>
        <div role="alert">
          <h1 className={AUTH_TITLE}>{title}</h1>
          <p>{text}</p>
        </div>
      </AuthColumn>
    </AuthShell>
  );
}

/** Public: the link of an invitation. Nothing here redirects to an address taken from the URL. */
export default async function InvitationPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  const value = typeof token === 'string' ? token : '';
  // As opening a registration link: per address.
  if (consumeForAddress('registration')) return <Message title="Te veel pogingen" text="Uitnodigingen zijn te vaak achter elkaar geopend. Wacht een paar minuten en open je link opnieuw." />;
  const invitation = value ? await resolveInvitation(value) : null;
  if (!invitation) return <Message title="Uitnodiging ongeldig" text="Deze link is ongeldig, verlopen, ingetrokken of al gebruikt. Vraag een nieuwe link aan degene die je deze gaf." />;
  const session = await getSession();
  const mode = session ? (session.user.email.toLowerCase() === invitation.email ? 'accept' : 'other') : invitation.hasAccount ? 'sign-in' : 'register';
  const ways = mode === 'accept' ? await getMyWaysIn(await requireAccessSession()) : { passkey: true, password: false };
  return (
    <AuthShell>
      <InvitationFlow
        token={value}
        mode={mode}
        administrationName={invitation.administrationName}
        invitedBy={invitation.invitedBy}
        email={invitation.email}
        role={invitation.role}
        signedInAs={session?.user.name ?? null}
        mail={mailEnabled()}
        ways={ways}
      />
    </AuthShell>
  );
}
