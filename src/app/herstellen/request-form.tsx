'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Field, FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { requestRecoveryAction } from './actions';

export function RequestForm() {
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      const r = await requestRecoveryAction(email);
      if (r.ok) setSent(true);
      else setError(r.error);
    } catch {
      setError('Versturen is niet gelukt. Probeer het opnieuw.');
    }
    setPending(false);
  }

  return (
    <AuthColumn>
      <h1 className={AUTH_TITLE}>Lukt inloggen niet?</h1>
      {sent ? (
        // The same answer whether there is an account or not.
        <p role="status" className="mb-6">Als er een account is met dit adres, krijg je binnen een paar minuten een mail. De link werkt 30 minuten.</p>
      ) : (
        <>
          <p className="mb-6">Vul je e-mailadres in. Je krijgt een link waarmee je een nieuw wachtwoord of een nieuwe passkey maakt.</p>
          <form method="post" onSubmit={(e) => void submit(e)} className="flex w-full max-w-sm flex-col gap-3 text-base">
            <Field label="E-mailadres" htmlFor="recovery-email">
              <Input id="recovery-email" name="username" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" maxLength={320} required autoFocus />
            </Field>
            <FormError error={error} />
            <div>
              <Button type="submit" size="lg" disabled={pending}>{pending ? 'Bezig...' : 'Stuur de link'}</Button>
            </div>
          </form>
        </>
      )}
      <p className="mt-6 text-base leading-6">
        <Link href="/login" className="underline underline-offset-4">Terug naar inloggen</Link>
      </p>
    </AuthColumn>
  );
}
