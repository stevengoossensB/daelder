'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ChoosePassword } from '@/components/auth/choose-password';
import { ConfirmSignIn, type Identity } from '@/components/auth/confirm-sign-in';
import { useReopenLink } from '@/components/auth/one-time-link';
import { OrDivider } from '@/components/auth/or-divider';
import { PasswordSignIn } from '@/components/auth/password-sign-in';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { openApp } from '@/lib/shown-administration';
import { type MembershipRole, ROLE_DESCRIPTIONS, ROLE_NAMES } from '@/services/permissions';
import { registerWithPasswordAction } from '../herstellen/actions';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { acceptInvitationAction } from './actions';

interface Props {
  token: string;
  /** register: no account yet; sign-in: has one; accept: signed in with this address; other: signed in as somebody else. */
  mode: 'register' | 'sign-in' | 'accept' | 'other';
  administrationName: string;
  invitedBy: string | null;
  email: string;
  role: MembershipRole;
  signedInAs: string | null;
  /** Whether the app sends mail; without it there are only passkeys. */
  mail: boolean;
  /** For confirming an old sign-in in mode accept. */
  ways: Identity['ways'];
}

const endsSessions = (isStart: boolean) => `${isStart ? 'Als je verdergaat' : 'Bij het accepteren'} word je op al je andere apparaten uitgelogd.`;

export function InvitationFlow({ token, mode, administrationName, invitedBy, email, role, signedInAs, mail, ways }: Props) {
  const router = useRouter();
  const reopen = useReopenLink();
  // The link of a new administration, for its first owner: nobody in the app made it.
  const isStart = role === 'owner';
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The passkey is made and the link used up; only signing in is left.
  const [registered, setRegistered] = useState(false);
  // A password was stored or the code step of signing in began: the passkey is not offered next to it.
  const [withPassword, setWithPassword] = useState(false);
  // Accepting needs a sign-in of a moment ago; an older session confirms first.
  const [confirm, setConfirm] = useState(false);

  async function run(fn: () => Promise<string | null>, failure: string) {
    setPending(true);
    setError(null);
    try {
      const problem = await fn();
      if (problem === null) return;
      setError(problem);
    } catch {
      setError(failure);
    }
    setPending(false);
  }

  async function signInAfterRegistering() {
    const res = await authClient.signIn.passkey();
    if (res.error) return 'Inloggen is niet gelukt. Probeer het opnieuw.';
    openApp(router);
    return null;
  }

  const register = () =>
    run(async () => {
      const res = await authClient.passkey.addPasskey({ context: token, name: 'Passkey' });
      if (res.error) return 'Het aanmaken van de passkey is niet gelukt. Probeer het opnieuw of vraag een nieuwe link.';
      setRegistered(true);
      return signInAfterRegistering();
    }, registered ? 'Inloggen is niet gelukt. Probeer het opnieuw.' : 'Het aanmaken van de passkey is niet gelukt. Probeer het opnieuw of vraag een nieuwe link.');

  const signIn = () =>
    run(async () => {
      const res = await authClient.signIn.passkey();
      if (res.error) return 'Inloggen met je passkey is niet gelukt. Probeer het opnieuw.';
      // Stays on this link, which now shows the button to accept.
      await reopen();
      setPending(false);
      return null;
    }, 'Inloggen met je passkey is niet gelukt. Probeer het opnieuw.');

  async function acceptNow() {
    const r = await acceptInvitationAction(token);
    if (r.ok) {
      openApp(router);
      return null;
    }
    if (!r.details?.some((d) => d.code === 'recent_sign_in')) return r.error;
    setConfirm(true);
    setPending(false);
    return null;
  }

  const accept = () => run(acceptNow, 'Accepteren is niet gelukt. Probeer het opnieuw.');

  async function acceptConfirmed() {
    // With somebody else's passkey the page now says whom the invitation is for.
    void reopen();
    await run(acceptNow, 'Accepteren is niet gelukt. Probeer het opnieuw.');
  }

  const signOut = () =>
    run(async () => {
      await authClient.signOut();
      await reopen();
      setPending(false);
      return null;
    }, 'Uitloggen is niet gelukt. Probeer het opnieuw.');

  const action = (label: string, onClick: () => Promise<void>) => (
    <Button key={label} size="lg" className="h-auto min-h-14 px-7 text-lg whitespace-normal" onClick={() => void onClick()} disabled={pending} autoFocus>
      {pending ? 'Bezig...' : label}
    </Button>
  );

  return (
    <AuthColumn>
      {isStart ? (
        <>
          <h1 className={AUTH_TITLE}>Aan de slag</h1>
          <p className="mb-7">Er staat een nieuwe administratie voor je klaar. Jij wordt de eigenaar. Hierna vul je je bedrijfsgegevens in.</p>
        </>
      ) : (
        <>
          <h1 className={AUTH_TITLE}>Uitnodiging</h1>
          <p className="mb-4 wrap-anywhere">
            {invitedBy ?? 'De eigenaar'} nodigt je uit voor de administratie <strong>{administrationName}</strong>.
          </p>
          <p className="mb-7">
            Je rol wordt <strong>{ROLE_NAMES[role]}</strong>. {ROLE_DESCRIPTIONS[role]}
          </p>
        </>
      )}
      {error && (
        <Alert variant="destructive" role="alert" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {mode === 'register' && (
        <>
          {!withPassword && (
            <>
              <p className="mb-5 wrap-anywhere">
                {registered
                  ? 'Je passkey is aangemaakt. Log ermee in om de administratie te openen.'
                  : mail
                    ? `Kies hoe je inlogt als ${email}. Met een passkey (vingerafdruk, gezicht of beveiligingssleutel) is het makkelijkst en het veiligst.`
                    : `Maak een passkey aan om in te loggen als ${email}, met je vingerafdruk, gezicht of beveiligingssleutel.${isStart ? '' : ' De passkey hoort bij dit adres (deze installatie van Daelder).'}`}
              </p>
              {registered ? action('Inloggen met passkey', () => run(signInAfterRegistering, 'Inloggen is niet gelukt. Probeer het opnieuw.')) : action('Passkey aanmaken', register)}
            </>
          )}
          {mail && !registered && (
            <>
              {!withPassword && <OrDivider>of met een wachtwoord</OrDivider>}
              <ChoosePassword
                email={email}
                label="Wachtwoord"
                submitLabel="Verder met wachtwoord"
                save={(password) => registerWithPasswordAction({ token, password })}
                onSaved={() => setWithPassword(true)}
                onDone={() => openApp(router)}
              />
            </>
          )}
        </>
      )}
      {mode === 'sign-in' && (
        <>
          <p className="mb-5 wrap-anywhere">
            Er is al een account voor {email}. Log in {mail ? 'met je passkey of wachtwoord' : 'met je passkey'} om {isStart ? 'de nieuwe administratie te openen' : 'de uitnodiging te accepteren'}. {endsSessions(isStart)}
          </p>
          {!withPassword && action('Inloggen met passkey', signIn)}
          {mail && (
            <>
              {!withPassword && <OrDivider>of</OrDivider>}
              {/* Stays on this link, which then shows the button to accept. */}
              <PasswordSignIn email={email} onCodeStep={setWithPassword} onDone={reopen} />
            </>
          )}
          <p className="mt-7 text-base leading-6 text-muted-foreground">
            {mail ? (
              <Link href="/herstellen" className="underline underline-offset-4">Lukt inloggen niet?</Link>
            ) : (
              'Kun je niet inloggen? Vraag de beheerder van deze installatie om een nieuwe registratielink.'
            )}
          </p>
        </>
      )}
      {mode === 'accept' && (
        <>
          <p className="mb-5">
            {confirm ? (mail ? 'Bevestig eerst dat jij het bent. ' : 'Bevestig eerst met je passkey dat jij het bent. ') : ''}
            {endsSessions(isStart)}
          </p>
          {confirm ? <ConfirmSignIn identity={{ ways, email }} onSignedIn={acceptConfirmed} disabled={pending} large /> : action(isStart ? 'Administratie openen' : 'Uitnodiging accepteren', accept)}
        </>
      )}
      {mode === 'other' && (
        <>
          <p className="mb-5 wrap-anywhere">
            Je bent ingelogd als {signedInAs}, en deze {isStart ? 'link' : 'uitnodiging'} is voor {email}. Log uit en ga met deze link verder.
          </p>
          {action('Uitloggen', signOut)}
        </>
      )}
    </AuthColumn>
  );
}
