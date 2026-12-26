'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ChevronRightIcon } from '@/components/icons';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { openApp } from '@/lib/shown-administration';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { chooseAdministration } from './actions';

export function AdministrationPicker({
  administrations,
  activeId,
  oauth,
  switched,
}: {
  administrations: { id: string; name: string }[];
  activeId: string | null;
  oauth: boolean;
  /** This tab still showed another administration than another tab had chosen since (requireSessionCtx). */
  switched: boolean;
}) {
  const router = useRouter();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const autoStarted = useRef(false);

  async function choose(id: string) {
    setPendingId(id);
    setError(null);
    try {
      const result = await chooseAdministration(id);
      if (!result.ok) {
        setError(result.error);
        setPendingId(null);
        return;
      }
      if (oauth) {
        // Resume the OAuth flow after the post-login step; the client follows the returned redirect.
        const res = await authClient.$fetch('/oauth2/continue', { method: 'POST', body: { postLogin: true } });
        if (res.error) {
          setError('De koppeling kon niet worden voortgezet. Probeer het opnieuw vanuit de applicatie.');
          setPendingId(null);
        }
        return;
      }
      openApp(router);
    } catch {
      setError('Kiezen is niet gelukt. Probeer het opnieuw.');
      setPendingId(null);
    }
  }

  const single = administrations.length === 1 ? administrations[0] : undefined;
  useEffect(() => {
    if (single && !autoStarted.current) {
      autoStarted.current = true;
      void choose(single.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [single?.id]);

  if (single && !error) {
    return (
      <AuthColumn>
        <h1 className={AUTH_TITLE}>Administratie openen</h1>
        <p>{single.name} wordt geopend...</p>
      </AuthColumn>
    );
  }

  return (
    <AuthColumn>
      <h1 className={AUTH_TITLE}>Administratie kiezen</h1>
      <p className="mb-6">Met welke administratie wil je werken?</p>
      {switched && !error && (
        <Alert role="alert" className="mb-4">
          <AlertDescription>Je hebt intussen in een ander tabblad een andere administratie gekozen. Wat je hier nog niet had opgeslagen, is niet bewaard.</AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive" role="alert" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <ul className="w-full border-t border-rule">
        {administrations.map((a, i) => (
          <li key={a.id} className="border-b">
            <Button variant="ghost" className="h-auto min-h-14 w-full justify-start gap-3 px-2 py-3 text-left text-lg whitespace-normal" disabled={pendingId !== null} autoFocus={i === 0} onClick={() => choose(a.id)}>
              <span className="min-w-0 flex-1 wrap-anywhere">{a.name}</span>
              {a.id === activeId && <span className="bg-mark px-1.5 text-xs text-mark-foreground">actief</span>}
              <ChevronRightIcon className="size-5" />
            </Button>
          </li>
        ))}
      </ul>
    </AuthColumn>
  );
}
