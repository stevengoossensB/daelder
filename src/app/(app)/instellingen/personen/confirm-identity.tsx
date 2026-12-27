'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormError } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { ActionResult } from '@/lib/action';
import { authClient } from '@/lib/auth-client';
import { confirmIdentityAction } from '../../toegang/actions';

export const needsRecentSignIn = (r: ActionResult<unknown>) => !r.ok && !!r.details?.some((d) => d.code === 'recent_sign_in');

/**
 * Asks for the passkey again when the server wants a recent sign-in, and then does what was asked. What was
 * filled in stays on the page.
 */
export function useConfirmIdentity(sessionId: string) {
  const router = useRouter();
  const [retry, setRetry] = useState<(() => Promise<void>) | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm(next: () => Promise<void>) {
    setPending(true);
    setError(null);
    try {
      const signIn = await authClient.signIn.passkey();
      if (signIn.error) return setError('Bevestigen is niet gelukt. Probeer het opnieuw.');
      const r = await confirmIdentityAction(sessionId);
      if (!r.ok) return setError(r.error);
      // Somebody else's passkey: a full load, so that nothing on this page is kept.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      if (!r.data.same) return window.location.assign('/');
      setRetry(null);
      router.refresh();
      await next();
    } catch {
      setError('Dat is niet gelukt. Probeer het opnieuw.');
    } finally {
      setPending(false);
    }
  }

  return {
    ask: (next: () => Promise<void>) => setRetry(() => next),
    cancel: () => {
      setRetry(null);
      setError(null);
    },
    pending,
    box: retry && (
      <Alert data-testid="confirm-identity">
        <AlertDescription className="flex flex-col gap-3">
          <p>Om de toegang te wijzigen, bevestig je eerst dat jij het bent.</p>
          <FormError error={error} />
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="button" onClick={() => void confirm(retry)} disabled={pending}>Bevestig met je passkey</Button>
            <Button type="button" variant="outline" onClick={() => setRetry(null)} disabled={pending}>Annuleren</Button>
          </div>
        </AlertDescription>
      </Alert>
    ),
  };
}
