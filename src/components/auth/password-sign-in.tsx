'use client';

import { useRef, useState } from 'react';
import { Field, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { authClient } from '@/lib/auth-client';

const FAILED = 'Inloggen is niet gelukt. Probeer het opnieuw.';
const EXPIRED = 'Het duurde te lang. Log opnieuw in met je wachtwoord.';

export type SignInStart = { status: 'done' } | { status: 'code'; error: string | null } | { status: 'error'; error: string };

/** Asks for a code by mail. `null` when it was sent, `'restart'` when the password has to be given again. */
async function sendCode(): Promise<string | null | 'restart'> {
  const res = await authClient.twoFactor.sendOtp({});
  if (!res.error) return null;
  if (res.error.code === 'INVALID_TWO_FACTOR_COOKIE') return 'restart';
  if (res.error.status === 429) return 'Je hebt te veel codes gevraagd. De vorige code werkt nog. Een nieuwe kan pas later. Of kies "Lukt inloggen niet?" op de inlogpagina.';
  return 'De code is niet verstuurd. Probeer het met "Nieuwe code sturen".';
}

/**
 * Signs in with a password. On a device that is not remembered there is no session yet: then the code is on its way
 * and `CodeStep` finishes. Nothing goes along with the address and the password; the server refuses anything else.
 */
export async function startPasswordSignIn(email: string, password: string): Promise<SignInStart> {
  try {
    const res = await authClient.signIn.email({ email, password });
    if (res.error) {
      if (res.error.status === 401) return { status: 'error', error: 'Het e-mailadres of het wachtwoord klopt niet.' };
      if (res.error.status === 429) return { status: 'error', error: 'Te veel pogingen. Wacht een kwartier, log in met je passkey, of kies "Lukt inloggen niet?".' };
      return { status: 'error', error: FAILED };
    }
    if (!(res.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) return { status: 'done' };
    const problem = await sendCode();
    return problem === 'restart' ? { status: 'error', error: EXPIRED } : { status: 'code', error: problem };
  } catch {
    return { status: 'error', error: FAILED };
  }
}

/** The six digits from the mail. */
export function CodeStep({
  email,
  initialError = null,
  onDone,
  onRestart,
  onBack,
  backLabel = 'Terug',
}: {
  email: string;
  initialError?: string | null;
  onDone: () => void | Promise<void>;
  onRestart: (error: string) => void;
  onBack: () => void;
  backLabel?: string;
}) {
  const [code, setCode] = useState('');
  const [trust, setTrust] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [sent, setSent] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(null);
    setSent(null);
    try {
      const res = await authClient.twoFactor.verifyOtp({ code, trustDevice: trust });
      if (!res.error) {
        // In an OAuth flow the client follows the redirect itself. The button stays busy until the page changes.
        await onDone();
        return;
      }
      const kind = res.error.code;
      if (kind === 'INVALID_TWO_FACTOR_COOKIE') return onRestart(EXPIRED);
      setError(
        kind === 'INVALID_CODE'
          ? 'Deze code klopt niet. Kijk de mail na en probeer het opnieuw.'
          : kind === 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE'
            ? 'Te veel foute codes. Vraag een nieuwe code.'
            : kind === 'OTP_HAS_EXPIRED'
              ? 'Deze code werkt niet meer. Vraag een nieuwe code.'
              : res.error.status === 429
                ? 'Te veel pogingen. Wacht een kwartier, of log in met je passkey.'
                : FAILED,
      );
      setCode('');
      field.current?.focus();
    } catch {
      setError(FAILED);
    }
    setPending(false);
  }

  async function resend() {
    setPending(true);
    setError(null);
    setSent(null);
    try {
      const problem = await sendCode();
      if (problem === 'restart') return onRestart(EXPIRED);
      if (problem) setError(problem);
      else {
        setCode('');
        setSent('Er is een nieuwe code gestuurd.');
        field.current?.focus();
      }
    } catch {
      setError(FAILED);
    }
    setPending(false);
  }

  return (
    // method="post": a submit before the page is active never puts the code in the address.
    <form method="post" onSubmit={(e) => void verify(e)} className="flex w-full max-w-sm flex-col gap-3 text-base">
      <p className="wrap-anywhere">
        We hebben een code gemaild naar <strong>{email}</strong>. Zie je niets, kijk dan bij de spam.
      </p>
      <Field label="Code van 6 cijfers" htmlFor="sign-in-code">
        <Input id="sign-in-code" ref={field} name="code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus />
      </Field>
      <label className="flex min-h-11 items-center gap-3">
        <Choice type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} className="size-4 shrink-0 accent-primary" />
        Dit apparaat 30 dagen onthouden
      </label>
      <FormError error={error} />
      <FormSuccess message={sent} />
      <div className="flex flex-wrap items-center gap-2.5">
        <Button type="submit" size="lg" disabled={pending}>{pending ? 'Bezig...' : 'Bevestigen'}</Button>
        <Button type="button" variant="outline" size="lg" disabled={pending} onClick={() => void resend()}>Nieuwe code sturen</Button>
        <Button type="button" variant="link" className="px-1" disabled={pending} onClick={onBack}>{backLabel}</Button>
      </div>
    </form>
  );
}

/** E-mail address and password, then the code. With `email` the address is fixed: this is that person. */
export function PasswordSignIn({
  email: fixedEmail,
  onDone,
  onCodeStep,
  onBack,
  backLabel,
  submitLabel = 'Inloggen met wachtwoord',
  initialError = null,
  autoFocus,
}: {
  email?: string;
  onDone: () => void | Promise<void>;
  /** The code step began (true) or was left (false). */
  onCodeStep?: (active: boolean) => void;
  /** Instead of going back to the password, from the code step. */
  onBack?: () => void;
  backLabel?: string;
  submitLabel?: string;
  initialError?: string | null;
  autoFocus?: boolean;
}) {
  const [typed, setTyped] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState<{ error: string | null } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const email = fixedEmail ?? typed.trim();

  function leaveCodeStep(problem: string | null) {
    setCode(null);
    setError(problem);
    onCodeStep?.(false);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const start = await startPasswordSignIn(email, password);
    if (start.status === 'done') {
      await onDone();
      return;
    }
    if (start.status === 'code') {
      setPassword('');
      setCode({ error: start.error });
      onCodeStep?.(true);
    } else setError(start.error);
    setPending(false);
  }

  if (code) return <CodeStep email={email} initialError={code.error} onDone={onDone} onRestart={leaveCodeStep} onBack={onBack ?? (() => leaveCodeStep(null))} backLabel={backLabel} />;

  return (
    <form method="post" onSubmit={(e) => void submit(e)} className="flex w-full max-w-sm flex-col gap-3 text-base">
      {fixedEmail ? (
        <input type="text" name="username" autoComplete="username" value={fixedEmail} readOnly tabIndex={-1} aria-hidden className="sr-only" />
      ) : (
        <Field label="E-mailadres" htmlFor="sign-in-email">
          <Input id="sign-in-email" name="username" type="email" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="username" maxLength={320} required />
        </Field>
      )}
      <Field label="Wachtwoord" htmlFor="sign-in-password">
        <Input id="sign-in-password" name="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required autoFocus={autoFocus} />
      </Field>
      <FormError error={error} />
      <div>
        <Button type="submit" variant="outline" size="lg" disabled={pending}>{pending ? 'Bezig...' : submitLabel}</Button>
      </div>
    </form>
  );
}
