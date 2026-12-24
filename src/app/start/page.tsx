import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/auth-shell';
import { UNNAMED_ADMINISTRATION } from '@/core/seed-data';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration, needsOnboarding } from '@/services/administration';
import { Setup } from './setup';

export const metadata: Metadata = { title: 'Aan de slag' };

export default async function StartPage() {
  const ctx = await requireSessionCtx();
  if (!(await needsOnboarding(ctx))) redirect('/');
  const a = await getAdministration(ctx);
  const year = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels', year: 'numeric' }).format(new Date());
  return (
    <AuthShell>
      <Setup
        initial={{
          legalForm: a.legalForm,
          name: a.name === UNNAMED_ADMINISTRATION ? '' : a.name,
          enterpriseNumber: a.enterpriseNumber ?? '',
          vatId: a.vatId ?? '',
          addressLine1: a.addressLine1 ?? '',
          postalCode: a.postalCode ?? '',
          city: a.city ?? '',
          iban: a.iban ?? '',
          email: a.email ?? '',
          vatPeriod: a.vatPeriod,
          bookkeepingStartDate: a.bookkeepingStartDate ?? `${year}-01-01`,
        }}
      />
    </AuthShell>
  );
}
