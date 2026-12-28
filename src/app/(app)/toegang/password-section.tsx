'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Identity } from '@/components/auth/confirm-sign-in';
import { NewPasswordField } from '@/components/auth/new-password-field';
import { FormError, FormSuccess } from '@/components/form-bits';
import { RemoveIcon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { needsRecentSignIn, useConfirmIdentity } from '../instellingen/personen/confirm-identity';
import { SettingsSection } from '../instellingen/section';
import { removePasswordAction, setPasswordAction } from './actions';
import { ConfirmBox } from './confirm-box';

/** Only shown when the app sends mail: a password never works without the code by mail. */
export function PasswordSection({ set, since, hasPasskey, sessionId, identity: me }: { set: boolean; since: string | null; hasPasskey: boolean; sessionId: string; identity: Identity }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const identity = useConfirmIdentity(sessionId, me);
  const busy = pending || identity.asking;

  function reset() {
    identity.cancel();
    setError(null);
    setDone(null);
    setRemoving(false);
    setEditing(false);
    setPassword('');
  }

  async function save(value: string): Promise<void> {
    setPending(true);
    setError(null);
    try {
      const r = await setPasswordAction(value);
      if (!r.ok) {
        if (needsRecentSignIn(r)) return identity.ask(() => save(value));
        return setError(r.error);
      }
      setEditing(false);
      setPassword('');
      setDone(r.data.changed ? 'Wachtwoord gewijzigd.' : 'Wachtwoord ingesteld.');
      router.refresh();
    } catch {
      setError('Opslaan is niet gelukt. Probeer het opnieuw.');
    } finally {
      setPending(false);
    }
  }

  async function remove(): Promise<void> {
    setPending(true);
    setError(null);
    try {
      const r = await removePasswordAction();
      if (!r.ok) {
        if (needsRecentSignIn(r)) return identity.ask(remove);
        return setError(r.error);
      }
      setRemoving(false);
      setDone('Wachtwoord verwijderd.');
      router.refresh();
    } catch {
      setError('Verwijderen is niet gelukt. Probeer het opnieuw.');
    } finally {
      setPending(false);
    }
  }

  return (
    <SettingsSection title="Wachtwoord" description="Naast of in plaats van een passkey. Op een nieuw apparaat vraagt de app ook een code uit je mail.">
      <div className="flex flex-col gap-3">
        <p className="text-sm">{set ? `Je hebt een wachtwoord${since ? `, ingesteld op ${since}` : ''}.` : 'Je hebt geen wachtwoord.'}</p>
        {editing ? (
          <form
            method="post"
            onSubmit={(e) => {
              e.preventDefault();
              identity.cancel();
              void save(password);
            }}
            className="flex max-w-sm flex-col gap-3"
          >
            {set && <p className="text-sm text-muted-foreground">Na het wijzigen ben je op je andere apparaten uitgelogd.</p>}
            <NewPasswordField value={password} onChange={setPassword} username={me.email} label="Nieuw wachtwoord" autoFocus />
            <div className="flex flex-wrap items-center gap-2.5">
              <Button type="submit" disabled={busy}>{pending ? 'Bezig...' : 'Wachtwoord opslaan'}</Button>
              <Button type="button" variant="outline" onClick={reset} disabled={busy}>Annuleren</Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="button" variant="outline" disabled={busy} onClick={() => { reset(); setEditing(true); }}>
              {set ? 'Wachtwoord wijzigen' : 'Wachtwoord instellen'}
            </Button>
            {set && (
              <Button type="button" variant="remove" disabled={busy || !hasPasskey} aria-describedby={hasPasskey ? undefined : 'only-password'} onClick={() => { reset(); setRemoving(true); }}>
                <RemoveIcon className="size-4.5" /> Wachtwoord verwijderen
              </Button>
            )}
          </div>
        )}
        {set && !hasPasskey && (
          <p id="only-password" className="text-sm text-muted-foreground">
            Je hebt geen passkey. Voeg er eerst een toe, dan kun je je wachtwoord verwijderen.
          </p>
        )}
        {removing && (
          <ConfirmBox
            testId="confirm-remove-password"
            question="Wachtwoord verwijderen? Je logt daarna alleen nog met een passkey in."
            confirmLabel="Ja, wachtwoord verwijderen"
            pending={busy}
            onConfirm={() => void remove()}
            onCancel={reset}
          />
        )}
        {identity.box}
        <FormError error={error} />
        <FormSuccess message={done} />
      </div>
    </SettingsSection>
  );
}
