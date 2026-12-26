import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth-shell';
import { listMyAdministrationsCached, requireSession } from '@/lib/session';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { AdministrationPicker } from './picker';

export const metadata: Metadata = { title: 'Administratie kiezen' };

export default async function ChooseAdministrationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession();
  const params = await searchParams;
  const administrations = await listMyAdministrationsCached(session.user.id);
  const active = (session.session as { activeAdministrationId?: string | null }).activeAdministrationId ?? null;
  return (
    <AuthShell>
      {administrations.length === 0 ? (
        <AuthColumn>
          <div role="alert">
            <h1 className={AUTH_TITLE}>Geen administratie</h1>
            <p>Je account is nog niet gekoppeld aan een administratie. Vraag de beheerder om toegang.</p>
          </div>
        </AuthColumn>
      ) : (
        <AdministrationPicker administrations={administrations} activeId={active} oauth={'sig' in params} switched={'gewisseld' in params} />
      )}
    </AuthShell>
  );
}
