'use client';

import { CheckIcon } from 'lucide-react';
import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import type { AppIdentity, Destination } from './app-identity';

const ERRORS: Record<string, string> = {
  RECENT_SIGN_IN_REQUIRED: 'Het duurde te lang. Begin opnieuw met koppelen vanuit de app.',
  OTHER_ADMINISTRATION: 'Er is intussen een andere administratie gekozen. Herlaad de pagina.',
};

function DestinationText({ destination }: { destination: Destination }) {
  switch (destination.kind) {
    case 'web':
      return <strong>{destination.host}</strong>;
    case 'computer':
      return (
        <>
          Een programma op deze computer (<strong>{destination.host}</strong>)
        </>
      );
    case 'device':
      return (
        <>
          Een programma op dit apparaat (schema <strong>{destination.scheme}</strong>)
        </>
      );
    case 'unknown':
      return <>Onbekend adres</>;
  }
}

export function ConsentForm({
  clientName,
  app,
  destination,
  administration,
  lasting,
  scopes,
  allScopes,
}: {
  clientName: string;
  app: AppIdentity;
  destination: Destination;
  administration: { id: string; name: string } | null;
  lasting: boolean;
  scopes: { scope: string; text: string }[];
  allScopes: string;
}) {
  const [pending, setPending] = useState<'accept' | 'deny' | null>(null);
  const [error, setError] = useState<{ text: string; reload: boolean } | null>(null);

  async function answer(accept: boolean) {
    setPending(accept ? 'accept' : 'deny');
    setError(null);
    // The oauth-provider client plugin adds the signed oauth_query; the returned redirect is followed.
    const res = await authClient.$fetch('/oauth2/consent', {
      method: 'POST',
      body: { accept, scope: accept ? allScopes : undefined, administration_id: accept ? administration?.id : undefined },
    });
    if (res.error) {
      const code = (res.error as { code?: string }).code ?? '';
      setError({
        text: ERRORS[code] ?? 'Je keuze kon niet worden verwerkt. Probeer het opnieuw vanuit de applicatie.',
        reload: code === 'OTHER_ADMINISTRATION',
      });
      setPending(null);
    }
  }

  return (
    <AuthColumn>
      {/* The name is the app's own choice and may be long: clamped so the address below stays near the top. */}
      <h1 className={`${AUTH_TITLE} line-clamp-3`}>
        <bdi>{clientName}</bdi> wil toegang
      </h1>
      <dl className="mb-4 w-full border-y border-rule py-3 wrap-anywhere">
        <dt className="text-base text-muted-foreground">{app.isHost ? 'Adres van de app' : 'Kenmerk van de app'}</dt>
        <dd className="text-2xl leading-8 font-bold">
          <bdi>{app.value}</bdi>
        </dd>
        <dd className="mb-3 text-base leading-6 text-muted-foreground">
          De naam hierboven heeft de app zelf gekozen. Herken haar aan {app.isHost ? 'dit adres' : 'dit kenmerk'}.
        </dd>
        <dt className="text-base text-muted-foreground">Na toestaan ga je naar</dt>
        <dd>
          <DestinationText destination={destination} />
        </dd>
      </dl>
      <p className="mb-4 font-bold">Sta dit alleen toe als je zojuist zelf vanuit die app bent gaan koppelen.</p>
      <p className="mb-6 wrap-anywhere">
        {administration ? (
          <>
            Toegang tot de administratie <strong>{administration.name}</strong>.
          </>
        ) : (
          'Toegang tot je administratie.'
        )}{' '}
        {lasting ? (
          <>
            De app houdt toegang totdat je haar ontkoppelt onder{' '}
            <a href="/toegang" target="_blank" className="underline underline-offset-4">
              Mijn toegang
            </a>
            .
          </>
        ) : (
          'Je kunt de toegang later intrekken.'
        )}
      </p>
      {error && (
        <Alert variant="destructive" role="alert" className="mb-4">
          <AlertDescription>
            {error.text}
            {error.reload && (
              <Button type="button" variant="outline" className="mt-2" onClick={() => window.location.reload()}>
                Pagina herladen
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      <ul className="mb-7 w-full border-t border-rule text-base leading-6">
        {scopes.map((s) => (
          <li key={s.scope} className="flex gap-3 border-b py-3">
            <CheckIcon className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
            {s.text}
          </li>
        ))}
        {scopes.length === 0 && <li className="border-b py-3 text-muted-foreground">Alleen basisgegevens van je account.</li>}
      </ul>
      <div className="flex flex-wrap gap-3">
        <Button size="lg" onClick={() => answer(true)} disabled={pending !== null}>
          {pending === 'accept' ? 'Bezig...' : 'Toestaan'}
        </Button>
        <Button size="lg" variant="outline" onClick={() => answer(false)} disabled={pending !== null}>
          Weigeren
        </Button>
      </div>
    </AuthColumn>
  );
}
