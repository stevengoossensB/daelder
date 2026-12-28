import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AuthShell } from '@/components/auth-shell';
import { mailEnabled } from '@/lib/mail';
import { consumeForAddress } from '@/lib/rate-limit';
import { recoveryContext, resolveRecoveryToken } from '@/lib/recovery';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { RecoveryForm } from './recovery-form';
import { RequestForm } from './request-form';

export const metadata: Metadata = { title: 'Toegang herstellen', robots: { index: false, follow: false } };

function Message({ title, text, again }: { title: string; text: string; again?: boolean }) {
  return (
    <AuthShell>
      <AuthColumn>
        <div role="alert">
          <h1 className={AUTH_TITLE}>{title}</h1>
          <p>{text}</p>
          {again && (
            <p className="mt-5">
              <Link href="/herstellen" className="underline underline-offset-4">Vraag een nieuwe link</Link>
            </p>
          )}
        </div>
      </AuthColumn>
    </AuthShell>
  );
}

/** Public, and only there when the app sends mail. */
export default async function RecoveryPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  if (!mailEnabled()) notFound();
  const { token } = await searchParams;
  if (token === undefined) {
    return (
      <AuthShell>
        <RequestForm />
      </AuthShell>
    );
  }
  // As opening a registration link: per address.
  if (consumeForAddress('registration')) return <Message title="Te veel pogingen" text="Herstellinks zijn te vaak achter elkaar geopend. Wacht een paar minuten en open je link opnieuw." />;
  const value = typeof token === 'string' ? token : '';
  const user = value ? await resolveRecoveryToken(value) : null;
  if (!user) return <Message title="Link ongeldig" text="Deze link is ongeldig, verlopen of al gebruikt. Een link werkt 30 minuten en een keer." again />;
  return (
    <AuthShell>
      <RecoveryForm token={value} email={user.email} verified={user.verified} contexts={{ keep: recoveryContext(value, false), lost: recoveryContext(value, true) }} />
    </AuthShell>
  );
}
