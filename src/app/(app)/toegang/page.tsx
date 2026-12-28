import type { Metadata } from 'next';
import { PageHeader } from '@/components/form-bits';
import { mailEnabled } from '@/lib/mail';
import { getSession, requireAccessSession } from '@/lib/session';
import { getMyAccess, getMyWaysIn } from '@/services/access';
import { ClientsSection } from './clients-section';
import { deviceName } from './device-name';
import { PasskeysSection } from './passkeys-section';
import { PasswordSection } from './password-section';
import { SessionsSection } from './sessions-section';

export const metadata: Metadata = { title: 'Mijn toegang' };

// Formatted here, on the server, so the browser shows the same text.
const DATE = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
const DATE_TIME = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
const date = (iso: string) => DATE.format(new Date(iso));
const dateTime = (iso: string) => DATE_TIME.format(new Date(iso));

export default async function ToegangPage() {
  const session = await requireAccessSession();
  const [access, ways, user] = await Promise.all([getMyAccess(session), getMyWaysIn(session), getSession()]);
  const identity = { ways, email: user!.user.email };
  const mail = mailEnabled();
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader title="Mijn toegang" description="Hoe jij inlogt en wie er namens jou bij de boekhouding kan." />
      <PasskeysSection
        passkeys={access.passkeys.map((p) => ({ id: p.id, name: p.name, addedOn: p.createdAt && date(p.createdAt), synced: p.synced }))}
        signedInRecently={access.signedInRecently}
        sessionId={session.id}
        identity={identity}
        mail={mail}
      />
      {access.password && (
        <PasswordSection set={access.password.set} since={access.password.since && date(access.password.since)} hasPasskey={access.passkeys.length > 0} sessionId={session.id} identity={identity} />
      )}
      <SessionsSection
        mail={mail}
        sessions={access.sessions.map((s) => ({ id: s.id, current: s.current, device: deviceName(s.userAgent), ipAddress: s.ipAddress, signedInOn: dateTime(s.createdAt), expiresOn: dateTime(s.expiresAt) }))}
      />
      <ClientsSection
        clients={access.clients.map((c) => ({
          clientId: c.clientId,
          administrationId: c.administrationId,
          administrationName: c.administrationName,
          name: c.name,
          canWrite: c.scopes.includes('write'),
          connectedOn: date(c.connectedAt),
          lastUsedOn: c.lastUsedAt && dateTime(c.lastUsedAt),
        }))}
      />
    </div>
  );
}
