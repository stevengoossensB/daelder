import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { AuthShell } from '@/components/auth-shell';
import { getAuth } from '@/lib/auth';
import { listMyAdministrationsCached, requireSession } from '@/lib/session';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { appIdentity, destination } from './app-identity';
import { ConsentForm } from './consent-form';

export const metadata: Metadata = { title: 'Toestemming' };

const SCOPE_TEXT: Record<string, string> = {
  read: 'Gegevens lezen: facturen, bonnen, banktransacties, rapporten en instellingen bekijken.',
  write: 'Gegevens wijzigen: facturen maken, bonnen en banktransacties boeken en gegevens aanpassen.',
};

async function clientName(clientId: string): Promise<string> {
  try {
    const client = (await getAuth().api.getOAuthClientPublic({ query: { client_id: clientId }, headers: await headers() })) as {
      client_name?: string;
      name?: string;
    };
    return client.client_name ?? client.name ?? clientId;
  } catch {
    return clientId;
  }
}

export default async function ConsentPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession();
  const params = await searchParams;
  const clientId = typeof params.client_id === 'string' ? params.client_id : null;
  const scopeParam = typeof params.scope === 'string' ? params.scope : '';
  if (!clientId || !('sig' in params)) {
    return (
      <AuthShell>
        <AuthColumn>
          <div role="alert">
            <h1 className={AUTH_TITLE}>Geen koppelverzoek</h1>
            <p>Deze pagina is alleen bedoeld voor een verzoek van een externe applicatie, zoals Claude.</p>
          </div>
        </AuthColumn>
      </AuthShell>
    );
  }
  const scopes = scopeParam.split(' ').filter((s) => s in SCOPE_TEXT);
  const active = (session.session as { activeAdministrationId?: string | null }).activeAdministrationId;
  const mine = await listMyAdministrationsCached(session.user.id);
  // What is shown here is also what the form sends, so the server can refuse when it changed meanwhile.
  // The same choice as connectingAdministration in src/lib/auth.ts.
  const administration = mine.find((a) => a.id === active) ?? (mine.length === 1 ? mine[0] : undefined);
  const redirectUri = typeof params.redirect_uri === 'string' ? params.redirect_uri : null;
  const name = await clientName(clientId);
  return (
    <AuthShell>
      <ConsentForm
        clientName={name}
        app={appIdentity(clientId)}
        destination={destination(redirectUri)}
        administration={administration ? { id: administration.id, name: administration.name } : null}
        lasting={scopeParam.split(' ').includes('offline_access')}
        scopes={scopes.map((s) => ({ scope: s, text: SCOPE_TEXT[s]! }))}
        allScopes={scopeParam}
      />
    </AuthShell>
  );
}
