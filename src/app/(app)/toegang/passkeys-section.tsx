'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmSignIn, type Identity } from '@/components/auth/confirm-sign-in';
import { Field, FormError, FormSuccess } from '@/components/form-bits';
import { RemoveIcon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { authClient } from '@/lib/auth-client';
import { SettingsSection } from '../instellingen/section';
import { confirmIdentityAction, removePasskeyAction } from './actions';
import { ConfirmBox } from './confirm-box';
import { Row } from './row';

export interface PasskeyRow {
  id: string;
  name: string;
  addedOn: string | null;
  synced: boolean;
}

/** What to do once the user has confirmed that it is them. */
type Intent = { kind: 'add' } | { kind: 'remove'; id: string };

export function PasskeysSection({
  passkeys,
  signedInRecently,
  sessionId,
  identity,
  mail,
}: {
  passkeys: PasskeyRow[];
  signedInRecently: boolean;
  sessionId: string;
  identity: Identity;
  /** Whether the app sends mail, and so knows passwords and recovery. */
  mail: boolean;
}) {
  const router = useRouter();
  const [confirmed, setConfirmed] = useState(false);
  // The server knows best: it may refuse although the page was loaded within the time limit.
  const [refused, setRefused] = useState(false);
  const recent = (signedInRecently || confirmed) && !refused;
  const [intent, setIntent] = useState<Intent | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // While it is asked who this is, nothing else may ask the server anything (see ConfirmSignIn).
  const busy = pending || !!intent;
  // The last way in stays: the only passkey goes when there is a password.
  const onlyOne = passkeys.length < 2 && !identity.ways.password;

  function reset() {
    setError(null);
    setDone(null);
  }

  async function run(fn: () => Promise<void>) {
    setPending(true);
    try {
      await fn();
    } catch {
      setError('Dat is niet gelukt. Probeer het opnieuw.');
    } finally {
      setPending(false);
    }
  }

  function askToConfirm(next: Intent) {
    setRefused(true);
    setIntent(next);
  }

  async function remove(id: string) {
    const r = await removePasskeyAction(id);
    if (r.ok) {
      setRemoving(null);
      setDone('Passkey verwijderd.');
      router.refresh();
    } else if (r.code === 'forbidden') askToConfirm({ kind: 'remove', id });
    else setError(r.error);
  }

  async function afterSignIn(next: Intent) {
    reset();
    await run(async () => {
      const r = await confirmIdentityAction(sessionId);
      if (!r.ok) return setError(r.error);
      // A full load, not the router: this is now somebody else, so nothing on this page may be kept.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      if (!r.data.same) return window.location.assign('/');
      setConfirmed(true);
      setRefused(false);
      setIntent(null);
      router.refresh();
      // Removing needs no second passkey prompt, so it goes on by itself. Adding does, and a browser
      // may only show that after a new click: the name form asks for one.
      if (next.kind === 'remove') await remove(next.id);
      else setAdding(true);
    });
  }

  function startAdding() {
    reset();
    setRemoving(null);
    if (recent) setAdding(true);
    else setIntent({ kind: 'add' });
  }

  function add(e: React.FormEvent) {
    e.preventDefault();
    reset();
    const label = name.trim();
    if (!label) return setError('Geef de passkey een naam.');
    void run(async () => {
      const r = await authClient.passkey.addPasskey({ name: label });
      if (!r?.error) {
        setAdding(false);
        setName('');
        setDone('Passkey toegevoegd.');
        router.refresh();
        return;
      }
      const code = 'code' in r.error ? r.error.code : undefined;
      if (code === 'RECENT_SIGN_IN_REQUIRED') askToConfirm({ kind: 'add' });
      else if (code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') setError('Dit apparaat of deze wachtwoordkluis heeft al een passkey voor jou. Kies een ander.');
      else setError('Toevoegen is niet gelukt. Probeer het opnieuw.');
    });
  }

  function removeConfirmed(id: string) {
    reset();
    if (!recent) return setIntent({ kind: 'remove', id });
    void run(() => remove(id));
  }

  return (
    <SettingsSection
      title="Passkeys"
      description={
        mail ? (
          'Met een tweede passkey raak je niet buitengesloten. Ben je ze allemaal kwijt, dan herstel je je toegang met je mail.'
        ) : (
          <>
            Met een tweede passkey raak je niet buitengesloten. Ben je ze allemaal kwijt, dan maak je op de server een nieuwe link met <code className="wrap-anywhere">daelder create-user</code>.
          </>
        )
      }
    >
      <div className="flex flex-col gap-3">
        {passkeys.length === 0 && <p className="text-sm text-muted-foreground">Je hebt nog geen passkey.</p>}
        <ul className="border-t border-rule empty:hidden">
          {passkeys.map((p) => (
            <Row
              key={p.id}
              testId="passkey-row"
              title={p.name}
              facts={
                <>
                  {p.addedOn && <span>Toegevoegd op {p.addedOn}</span>}
                  {p.synced && <span>Gesynchroniseerd</span>}
                </>
              }
              action={
                <Button
                  type="button"
                  variant="remove"
                  size="sm"
                  disabled={onlyOne || busy}
                  aria-describedby={onlyOne ? 'only-passkey' : undefined}
                  onClick={() => {
                    reset();
                    setIntent(null);
                    setRemoving(p.id);
                  }}
                >
                  <RemoveIcon className="size-4.5" /> Verwijderen
                </Button>
              }
            >
              {removing === p.id && (
                <ConfirmBox
                  testId="confirm-remove-passkey"
                  question={`Passkey "${p.name}" verwijderen? Je kunt er daarna niet meer mee inloggen.`}
                  confirmLabel="Ja, verwijderen"
                  pending={busy}
                  onConfirm={() => removeConfirmed(p.id)}
                  onCancel={() => {
                    setRemoving(null);
                    setIntent(null);
                  }}
                />
              )}
            </Row>
          ))}
        </ul>
        {onlyOne && passkeys.length > 0 && (
          <p id="only-passkey" className="text-sm text-muted-foreground">
            Dit is je enige passkey. Voeg eerst een tweede toe{mail ? ' of stel een wachtwoord in' : ''}, dan kun je deze verwijderen.
          </p>
        )}

        {intent && (
          <div className="flex flex-col gap-3 border-l-4 border-rule bg-muted px-4 py-3 text-sm" role="group" aria-label="Bevestig dat jij het bent" data-testid="confirm-identity">
            <p>Om je passkeys te wijzigen, bevestig je eerst dat jij het bent.</p>
            <ConfirmSignIn identity={identity} onSignedIn={() => afterSignIn(intent)} onCancel={() => setIntent(null)} disabled={pending} />
          </div>
        )}
        <FormError error={error} />
        <FormSuccess message={done} />

        {adding ? (
          <form onSubmit={add} className="flex flex-col gap-3">
            <Field label="Naam van de passkey" htmlFor="passkey-name" hint="Bijvoorbeeld: Telefoon.">
              <Input id="passkey-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="off" autoFocus />
            </Field>
            <div className="flex flex-wrap items-center gap-2.5">
              <Button type="submit" disabled={busy}>{pending ? 'Bezig...' : 'Toevoegen'}</Button>
              <Button type="button" variant="outline" onClick={() => setAdding(false)} disabled={busy}>Annuleren</Button>
            </div>
          </form>
        ) : (
          <div>
            <Button type="button" variant="outline" onClick={startAdding} disabled={busy}>Passkey toevoegen</Button>
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
