import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthShell } from '@/components/auth-shell';
import { mailEnabled } from '@/lib/mail';
import { consumeForAddress } from '@/lib/rate-limit';
import { resolveRegistrationToken } from '@/lib/registration-tokens';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { RegisterForm } from './register-form';

export const generateMetadata = (): Metadata => ({ title: mailEnabled() ? 'Registreren' : 'Passkey aanmaken' });

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  const value = typeof token === 'string' ? token : '';
  if (consumeForAddress('registration')) {
    return (
      <AuthShell>
        <AuthColumn>
          <div role="alert">
            <h1 className={AUTH_TITLE}>Te veel pogingen</h1>
            <p>Registratielinks zijn te vaak achter elkaar geopend. Wacht een paar minuten en open je link opnieuw.</p>
          </div>
        </AuthColumn>
      </AuthShell>
    );
  }
  const user = value ? await resolveRegistrationToken(value) : null;
  return (
    <AuthShell>
      {user ? (
        <RegisterForm token={value} name={user.name} email={user.email} mail={mailEnabled()} />
      ) : (
        <AuthColumn>
          <div role="alert">
            <h1 className={AUTH_TITLE}>Registratielink ongeldig</h1>
            <p>Deze link is ongeldig, verlopen of al gebruikt. {mailEnabled() ? 'Heb je al een account, dan herstel je je toegang met je mail.' : 'Vraag de beheerder om een nieuwe registratielink.'}</p>
            {mailEnabled() && (
              <p className="mt-5">
                <Link href="/herstellen" className="underline underline-offset-4">Toegang herstellen</Link>
              </p>
            )}
          </div>
        </AuthColumn>
      )}
    </AuthShell>
  );
}
