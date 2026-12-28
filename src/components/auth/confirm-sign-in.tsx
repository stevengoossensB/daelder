'use client';

import { useState } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { PasswordSignIn } from './password-sign-in';

/** How the signed-in user can confirm that it is them, and their address for the password. */
export interface Identity {
  ways: { passkey: boolean; password: boolean };
  email: string;
}

/**
 * Signs in again, with the passkey or the password, and then calls `onSignedIn`.
 *
 * With a password on a device that is not remembered, the server takes the session away until the code was given.
 * So nothing on the page may ask the server anything in that step, and giving up there goes to the sign-in page.
 */
export function ConfirmSignIn({ identity, onSignedIn, onCancel, disabled, large }: { identity: Identity; onSignedIn: () => Promise<void>; onCancel?: () => void; disabled?: boolean; large?: boolean }) {
  const { ways, email } = identity;
  const [password, setPassword] = useState(!ways.passkey);
  const [signedOut, setSignedOut] = useState(false);
  const [codeStep, setCodeStep] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new form after each sign-in: when what came next failed, it can be tried again.
  const [attempt, setAttempt] = useState(0);
  const busy = pending || !!disabled;
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  const cancel = signedOut ? () => window.location.assign('/login') : onCancel;

  async function passkey() {
    setPending(true);
    setError(null);
    try {
      const res = await authClient.signIn.passkey();
      if (res.error) setError('Bevestigen is niet gelukt. Probeer het opnieuw.');
      else await onSignedIn();
    } catch {
      setError('Dat is niet gelukt. Probeer het opnieuw.');
    }
    setPending(false);
  }

  return (
    <div className="flex w-full flex-col items-start gap-3">
      <FormError error={error} />
      {!codeStep && (
        <div className="flex flex-wrap items-center gap-2.5">
          {ways.passkey && (
            <Button type="button" size={large ? 'lg' : 'default'} className={large ? 'h-14 px-7 text-lg' : undefined} autoFocus={large} onClick={() => void passkey()} disabled={busy}>
              Bevestig met je passkey
            </Button>
          )}
          {ways.password && !password && <Button type="button" variant="outline" onClick={() => setPassword(true)} disabled={busy}>Bevestig met je wachtwoord</Button>}
          {cancel && <Button type="button" variant="outline" onClick={cancel} disabled={busy}>Annuleren</Button>}
        </div>
      )}
      {ways.password && password && (
        <PasswordSignIn
          key={attempt}
          email={email}
          submitLabel="Bevestigen met wachtwoord"
          autoFocus
          backLabel="Annuleren"
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          onBack={() => window.location.assign('/login')}
          onCodeStep={(active) => {
            setCodeStep(active);
            if (active) setSignedOut(true);
          }}
          onDone={async () => {
            await onSignedIn();
            setSignedOut(false);
            setCodeStep(false);
            setPassword(!ways.passkey);
            setAttempt((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
