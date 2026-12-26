'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { authClient, isOAuthFlow } from '@/lib/auth-client';
import { openApp } from '@/lib/shown-administration';
import { AuthColumn } from './auth-column';

export function LoginForm() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      // In an OAuth flow the oauth-provider plugin answers with a redirect that the client follows.
      if (!isOAuthFlow(window.location.search)) {
        openApp(router);
      }
    } catch {
      setError('Inloggen met je passkey is niet gelukt. Probeer het opnieuw.');
      setPending(false);
    }
  }

  return (
    <AuthColumn>
      <h1 className="mb-3 text-[clamp(3.25rem,7vw,5.5rem)] leading-none tracking-[-0.025em]">Inloggen</h1>
      <p className="mb-7">Log in met je passkey. Een wachtwoord is niet nodig.</p>
      {error && (
        <Alert variant="destructive" role="alert" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button size="lg" className="h-14 px-7 text-lg" onClick={signIn} disabled={pending} autoFocus>
        {pending ? 'Bezig met inloggen...' : 'Inloggen met passkey'}
      </Button>
      <p className="mt-7 max-w-80 text-base leading-6 text-muted-foreground">Nog geen passkey? Vraag een registratielink aan de beheerder.</p>
    </AuthColumn>
  );
}
