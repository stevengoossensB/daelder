'use client';

import { useState } from 'react';
import { Field } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PASSWORD_MIN } from '@/core/password';

/** A password somebody makes up now. The hidden address lets a password manager keep the two together. */
export function NewPasswordField({ value, onChange, username, label, autoFocus }: { value: string; onChange: (value: string) => void; username: string; label: string; autoFocus?: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex w-full flex-col items-start gap-1">
      <input type="text" name="username" autoComplete="username" value={username} readOnly tabIndex={-1} aria-hidden className="sr-only" />
      <Field label={label} htmlFor="new-password" hint={`Minstens ${PASSWORD_MIN} tekens. Een paar losse woorden is goed.`} className="self-stretch">
        <Input id="new-password" name="password" type={shown ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} required autoFocus={autoFocus} />
      </Field>
      <Button type="button" variant="link" size="sm" className="h-9 px-1" aria-controls="new-password" onClick={() => setShown(!shown)}>
        {shown ? 'Verberg wachtwoord' : 'Toon wachtwoord'}
      </Button>
    </div>
  );
}
