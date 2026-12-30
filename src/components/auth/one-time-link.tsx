'use client';

import { type ReactNode, createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AUTH_TITLE, AuthColumn } from '@/app/login/auth-column';
import { AuthShell } from '@/components/auth-shell';
import { Button } from '@/components/ui/button';
import { tokenInLink } from '@/lib/one-time-link';

const Reopen = createContext<() => Promise<void>>(async () => undefined);

/** Asks the server again what the link on this page gives, for example after signing in. */
export const useReopenLink = () => useContext(Reopen);

function onNewAddress(changed: () => void) {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
}

/**
 * The page of a link that works once. The code is only in the address on this side, so the page asks the server with
 * `open` what to show. `without` is what stands there when the address has no code.
 */
export function OneTimeLink({ open, without }: { open: (token: string) => Promise<ReactNode>; without?: ReactNode }) {
  // Null on the server and until the page is active.
  const token = useSyncExternalStore(onNewAddress, () => tokenInLink(window.location.href), () => null);
  const [shown, setShown] = useState<{ token: string; view: ReactNode } | null>(null);
  const last = useRef(0);
  const asks = token !== null && (token !== '' || without === undefined);

  const load = useCallback(async () => {
    if (token === null) return;
    const mine = ++last.current;
    let view: ReactNode;
    try {
      view = await open(token);
    } catch {
      view = null;
    }
    // Only the answer to the last question counts.
    if (mine === last.current) setShown({ token, view });
  }, [open, token]);

  useEffect(() => {
    if (asks) void load();
  }, [asks, load]);

  if (token === '' && without !== undefined) return without;
  if (shown === null || shown.token !== token) {
    return (
      <AuthShell>
        <AuthColumn>
          <p role="status">{token !== null && 'Je link wordt geopend...'}</p>
          <noscript>Zet JavaScript aan in je browser om deze pagina te gebruiken.</noscript>
        </AuthColumn>
      </AuthShell>
    );
  }
  if (shown.view === null) {
    return (
      <AuthShell>
        <AuthColumn>
          <div role="alert">
            <h1 className={AUTH_TITLE}>Openen niet gelukt</h1>
            <p className="mb-5">Probeer het opnieuw. Je link is nog niet gebruikt.</p>
          </div>
          <Button size="lg" className="h-14 px-7 text-lg" onClick={() => { setShown(null); void load(); }}>Opnieuw proberen</Button>
        </AuthColumn>
      </AuthShell>
    );
  }
  return <Reopen value={load} key={token}>{shown.view}</Reopen>;
}
