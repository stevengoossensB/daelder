'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ChoosePassword } from '@/components/auth/choose-password';
import { OrDivider } from '@/components/auth/or-divider';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { authClient } from '@/lib/auth-client';
import { openApp } from '@/lib/shown-administration';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { recoverWithPasswordAction } from './actions';

const ANSWERS = [
  { lost: true, label: 'Ja, ik ben een apparaat kwijt', effect: 'Ook je oude passkeys, je oude wachtwoord en gekoppelde apps vervallen.' },
  { lost: false, label: 'Nee, niets kwijt', effect: 'Je oude passkeys blijven werken.' },
];
const UNANSWERED = 'Beantwoord eerst de vraag of je een apparaat kwijt bent.';
const PASSKEY_FAILED = 'Het aanmaken van de passkey is niet gelukt. Probeer het opnieuw of vraag een nieuwe link.';

export function RecoveryForm({ token, email, verified, contexts }: { token: string; email: string; verified: boolean; contexts: { keep: string; lost: string } }) {
  const router = useRouter();
  // With an address nobody checked before, every old way in goes: there is nothing to ask.
  const [lost, setLost] = useState<boolean | null>(verified ? null : true);
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function passkey() {
    setError(null);
    if (lost === null) return setError(UNANSWERED);
    setPending(true);
    try {
      const res = await authClient.passkey.addPasskey({ context: lost ? contexts.lost : contexts.keep, name: 'Passkey' });
      if (!res.error) return router.push('/login');
      setError('code' in res.error && res.error.code === 'OTHER_USER' ? (res.error.message ?? PASSKEY_FAILED) : PASSKEY_FAILED);
    } catch {
      setError(PASSKEY_FAILED);
    }
    setPending(false);
  }

  return (
    <AuthColumn>
      <h1 className={AUTH_TITLE}>Toegang herstellen</h1>
      {!saved && (
        <>
          <p className="mb-5 wrap-anywhere">
            Voor <strong>{email}</strong>. Daarna ben je op al je apparaten uitgelogd.
          </p>
          {verified ? (
            <fieldset className="mb-5 flex w-full max-w-sm flex-col gap-1 text-base">
              <legend className="mb-1 font-semibold">Ben je een apparaat kwijt?</legend>
              {ANSWERS.map((a) => (
                <label key={String(a.lost)} className="flex min-h-11 items-start gap-3 py-1.5">
                  <Choice type="radio" name="lost" checked={lost === a.lost} onChange={() => { setLost(a.lost); setError(null); }} className="mt-1 size-4 shrink-0 accent-primary" aria-label={a.label} aria-describedby={`lost-${a.lost}`} />
                  <span className="flex flex-col">
                    <span>{a.label}</span>
                    <span id={`lost-${a.lost}`} className="text-sm leading-5 text-muted-foreground">{a.effect}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : (
            <p className="mb-5 text-base leading-6">Dit adres is niet eerder gecontroleerd. Daarom vervallen je oude passkeys, je oude wachtwoord en gekoppelde apps.</p>
          )}
          <div className="mb-3 empty:hidden">
            <FormError error={error} />
          </div>
          <Button size="lg" className="h-14 px-7 text-lg" onClick={() => void passkey()} disabled={pending}>
            {pending ? 'Bezig...' : 'Nieuwe passkey maken'}
          </Button>
          <OrDivider>of een nieuw wachtwoord</OrDivider>
        </>
      )}
      <ChoosePassword
        email={email}
        label="Nieuw wachtwoord"
        submitLabel="Wachtwoord opslaan"
        save={async (password) => (lost === null ? { ok: false, error: UNANSWERED } : recoverWithPasswordAction({ token, password, lostDevice: lost }))}
        onSaved={() => setSaved(true)}
        onDone={() => openApp(router)}
      />
    </AuthColumn>
  );
}
