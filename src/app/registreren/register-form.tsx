'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ChoosePassword } from '@/components/auth/choose-password';
import { OrDivider } from '@/components/auth/or-divider';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { openApp } from '@/lib/shown-administration';
import { registerWithPasswordAction } from '../herstellen/actions';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';

export function RegisterForm({ token, name, email, mail }: { token: string; name: string; email: string; mail: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function register() {
    setPending(true);
    setError(null);
    try {
      const res = await authClient.passkey.addPasskey({ context: token, name: 'Passkey' });
      if (res.error) {
        setError('Het aanmaken van de passkey is niet gelukt. Probeer het opnieuw of vraag een nieuwe link.');
        setPending(false);
        return;
      }
      router.push('/login');
    } catch {
      setError('Het aanmaken van de passkey is niet gelukt. Probeer het opnieuw of vraag een nieuwe link.');
      setPending(false);
    }
  }

  return (
    <AuthColumn>
      <h1 className={AUTH_TITLE}>{mail ? 'Welkom' : 'Passkey aanmaken'}</h1>
      {!saved && (
        <>
          <p className="mb-7">
            {mail
              ? `Dag ${name}, kies hoe je voortaan inlogt. Een passkey (vingerafdruk, gezicht of beveiligingssleutel) is het makkelijkst en het veiligst.`
              : `Welkom, ${name}. Maak een passkey aan om voortaan in te loggen met je vingerafdruk, gezicht of beveiligingssleutel.`}
          </p>
          {error && (
            <Alert variant="destructive" role="alert" className="mb-4">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button size="lg" className="h-14 px-7 text-lg" onClick={register} disabled={pending} autoFocus>
            {pending ? 'Bezig...' : 'Passkey aanmaken'}
          </Button>
          {mail && <OrDivider>of met een wachtwoord</OrDivider>}
        </>
      )}
      {mail && (
        <ChoosePassword
          email={email}
          label="Wachtwoord"
          submitLabel="Verder met wachtwoord"
          save={(password) => registerWithPasswordAction({ token, password })}
          onSaved={() => setSaved(true)}
          onDone={() => openApp(router)}
        />
      )}
    </AuthColumn>
  );
}
