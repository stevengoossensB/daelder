import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/auth-shell';
import { UNNAMED_ADMINISTRATION } from '@/core/seed-data';
import { requireSessionCtx } from '@/lib/session';
import { shownAdministration } from '@/lib/shown-administration';
import { getAdministration, needsOnboarding } from '@/services/administration';
import { Setup } from './setup';

export const metadata: Metadata = { title: 'Aan de slag' };

export default async function StartPage() {
  const ctx = await requireSessionCtx();
  if (!(await needsOnboarding(ctx))) redirect('/');
  const a = await getAdministration(ctx);
  const year = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam', year: 'numeric' }).format(new Date());
  return (
    <AuthShell>
      <div className="contents" {...shownAdministration(ctx.administrationId)}>
        <Setup
          initial={{
            country: a.bookkeepingCountry,
            legalForm: a.legalForm,
            vatPeriod: a.vatPeriod,
            name: a.name === UNNAMED_ADMINISTRATION ? '' : a.name,
            kvkNumber: a.kvkNumber ?? '',
            enterpriseNumber: a.enterpriseNumber ?? '',
            vatId: a.vatId ?? '',
            addressLine1: a.addressLine1 ?? '',
            postalCode: a.postalCode ?? '',
            city: a.city ?? '',
            iban: a.iban ?? '',
            email: a.email ?? '',
            bookkeepingStartDate: a.bookkeepingStartDate ?? `${year}-01-01`,
            partners: [
              { name: '', percentage: '50' },
              { name: '', percentage: '50' },
            ],
          }}
        />
      </div>
    </AuthShell>
  );
}
