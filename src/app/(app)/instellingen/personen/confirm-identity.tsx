'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmSignIn, type Identity } from '@/components/auth/confirm-sign-in';
import { FormError } from '@/components/form-bits';
import type { ActionResult } from '@/lib/action';
import { confirmIdentityAction } from '../../toegang/actions';

export const needsRecentSignIn = (r: ActionResult<unknown>) => !r.ok && !!r.details?.some((d) => d.code === 'recent_sign_in');

/**
 * Asks to sign in again when the server wants a recent sign-in, and then does what was asked. What was filled
 * in stays on the page.
 */
export function useConfirmIdentity(sessionId: string, identity: Identity) {
  const router = useRouter();
  const [retry, setRetry] = useState<(() => Promise<void>) | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirmed(next: () => Promise<void>) {
    setPending(true);
    setError(null);
    try {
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
    /** Nothing else on the page may ask the server anything while this is open (see ConfirmSignIn). */
    asking: !!retry,
    ask: (next: () => Promise<void>) => setRetry(() => next),
    cancel: () => {
      setRetry(null);
      setError(null);
    },
    box: retry && (
      <div className="flex flex-col gap-3 border-l-4 border-rule bg-muted px-4 py-3 text-sm" role="group" aria-label="Bevestig dat jij het bent" data-testid="confirm-identity">
        <p>Om de toegang te wijzigen, bevestig je eerst dat jij het bent.</p>
        <FormError error={error} />
        <ConfirmSignIn identity={identity} onSignedIn={() => confirmed(retry)} onCancel={() => setRetry(null)} disabled={pending} />
      </div>
    ),
  };
}
