'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Field, FormError, FormSuccess } from '@/components/form-bits';
import { RemoveIcon } from '@/components/icons';
import { Alert, AlertDescription } from '@/components/ui/alert';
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

/** What to do once the user has confirmed with their passkey. */
type Intent = { kind: 'add' } | { kind: 'remove'; id: string };

export function PasskeysSection({ passkeys, signedInRecently, sessionId }: { passkeys: PasskeyRow[]; signedInRecently: boolean; sessionId: string }) {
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
  const onlyOne = passkeys.length < 2;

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

  function confirmIdentity(next: Intent) {
    reset();
    void run(async () => {
      const signIn = await authClient.signIn.passkey();
      if (signIn.error) return setError('Bevestigen is niet gelukt. Probeer het opnieuw.');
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
        <>
          Met een tweede passkey raak je niet buitengesloten. Ben je ze allemaal kwijt, dan maak je op de server een nieuwe link met <code className="wrap-anywhere">daelder create-user</code>.
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <ul className="border-t border-rule">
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
                  disabled={onlyOne || pending}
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
                  pending={pending}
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
        {onlyOne && (
          <p id="only-passkey" className="text-sm text-muted-foreground">
            Dit is je enige passkey. Voeg eerst een tweede toe, dan kun je deze verwijderen.
          </p>
        )}

        {intent && (
          <Alert data-testid="confirm-identity">
            <AlertDescription className="flex flex-col gap-3">
              <p>Om je passkeys te wijzigen, bevestig je eerst dat jij het bent.</p>
              <div className="flex flex-wrap items-center gap-2.5">
                <Button type="button" onClick={() => confirmIdentity(intent)} disabled={pending}>Bevestig met je passkey</Button>
                <Button type="button" variant="outline" onClick={() => setIntent(null)} disabled={pending}>Annuleren</Button>
              </div>
            </AlertDescription>
          </Alert>
        )}
        <FormError error={error} />
        <FormSuccess message={done} />

        {adding ? (
          <form onSubmit={add} className="flex flex-col gap-3">
            <Field label="Naam van de passkey" htmlFor="passkey-name" hint="Bijvoorbeeld: Telefoon.">
              <Input id="passkey-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="off" autoFocus />
            </Field>
            <div className="flex flex-wrap items-center gap-2.5">
              <Button type="submit" disabled={pending}>{pending ? 'Bezig...' : 'Toevoegen'}</Button>
              <Button type="button" variant="outline" onClick={() => setAdding(false)} disabled={pending}>Annuleren</Button>
            </div>
          </form>
        ) : (
          <div>
            <Button type="button" variant="outline" onClick={startAdding} disabled={pending}>Passkey toevoegen</Button>
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
