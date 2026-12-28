'use client';

import { useState } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import type { ActionResult } from '@/lib/action';
import { NewPasswordField } from './new-password-field';
import { CodeStep, PasswordSignIn, startPasswordSignIn } from './password-sign-in';

/**
 * Makes a password with a link (registration, invitation or recovery), and then signs in with it: the link itself
 * never signs in, so the code by mail comes next.
 */
export function ChoosePassword({
  email,
  label,
  submitLabel,
  save,
  onDone,
  onSaved,
}: {
  email: string;
  label: string;
  submitLabel: string;
  save: (password: string) => Promise<ActionResult<{ email: string }>>;
  onDone: () => void | Promise<void>;
  /** The password was stored: only signing in is left. */
  onSaved?: () => void;
}) {
  const [password, setPassword] = useState('');
  const [saved, setSaved] = useState<{ email: string; step: 'code' | 'password'; error: string | null } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      const r = await save(password);
      if (!r.ok) {
        setError(r.error);
        setPending(false);
        return;
      }
      onSaved?.();
      const start = await startPasswordSignIn(r.data.email, password);
      if (start.status === 'done') {
        await onDone();
        return;
      }
      setPassword('');
      setSaved({ email: r.data.email, step: start.status === 'code' ? 'code' : 'password', error: start.error });
    } catch {
      setError('Opslaan is niet gelukt. Probeer het opnieuw.');
    }
    setPending(false);
  }

  if (saved?.step === 'code') {
    return <CodeStep email={saved.email} initialError={saved.error} onDone={onDone} onRestart={(problem) => setSaved({ ...saved, step: 'password', error: problem })} onBack={() => setSaved({ ...saved, step: 'password', error: null })} />;
  }
  if (saved) {
    return (
      <div className="flex w-full flex-col gap-3">
        <p className="text-base">Je wachtwoord is opgeslagen. Log ermee in.</p>
        <PasswordSignIn email={saved.email} initialError={saved.error} onDone={onDone} autoFocus />
      </div>
    );
  }
  return (
    <form method="post" onSubmit={(e) => void submit(e)} className="flex w-full max-w-sm flex-col gap-3 text-base">
      <NewPasswordField value={password} onChange={setPassword} username={email} label={label} />
      <FormError error={error} />
      <div>
        <Button type="submit" variant="outline" size="lg" disabled={pending}>{pending ? 'Bezig...' : submitLabel}</Button>
      </div>
    </form>
  );
}
