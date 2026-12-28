'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { OrDivider } from '@/components/auth/or-divider';
import { PasswordSignIn } from '@/components/auth/password-sign-in';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { authClient, isOAuthFlow } from '@/lib/auth-client';
import { openApp } from '@/lib/shown-administration';
import { AuthColumn } from './auth-column';

/** `mail`: whether the app sends mail. Without it there is no password and no way to recover. */
export function LoginForm({ mail }: { mail: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codeStep, setCodeStep] = useState(false);

  // In an OAuth flow the oauth-provider plugin answers with a redirect that the client follows.
  function enter() {
    if (!isOAuthFlow(window.location.search)) openApp(router);
  }

  async function signIn() {
    setPending(true);
    setError(null);
    try {
      const res = await authClient.signIn.passkey();
      if (res.error) {
        setError('Inloggen met je passkey is niet gelukt. Probeer het opnieuw.');
        setPending(false);
        return;
      }
      enter();
    } catch {
      setError('Inloggen met je passkey is niet gelukt. Probeer het opnieuw.');
      setPending(false);
    }
  }

  return (
    <AuthColumn>
      <h1 className="mb-3 text-[clamp(3.25rem,7vw,5.5rem)] leading-none tracking-[-0.025em]">Inloggen</h1>
      {!codeStep && (
        <>
          <p className="mb-7">{mail ? 'Log in met je passkey, of met je e-mailadres en wachtwoord.' : 'Log in met je passkey. Een wachtwoord is niet nodig.'}</p>
          {error && (
            <Alert variant="destructive" role="alert" className="mb-4">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button size="lg" className="h-14 px-7 text-lg" onClick={signIn} disabled={pending} autoFocus>
            {pending ? 'Bezig met inloggen...' : 'Inloggen met passkey'}
          </Button>
          {mail && <OrDivider>of</OrDivider>}
        </>
      )}
      {mail ? (
        <>
          <PasswordSignIn onDone={enter} onCodeStep={setCodeStep} />
          <p className="mt-6 text-base leading-6">
            <Link href="/herstellen" className="underline underline-offset-4">Lukt inloggen niet?</Link>
          </p>
        </>
      ) : (
        <p className="mt-7 max-w-80 text-base leading-6 text-muted-foreground">Nog geen passkey? Vraag een registratielink aan de beheerder.</p>
      )}
    </AuthColumn>
  );
}
