import type { Metadata } from 'next';
import { PageHeader } from '@/components/form-bits';
import { allVatCodes } from '@/lib/lookups';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { RoleNotice } from '@/components/role-notice';
import { getVatPeriod } from '@/services/vat-period';
import { ContactForm } from '../contact-form';

export const metadata: Metadata = { title: 'Nieuw contact' };

export default async function NieuwContactPage() {
  const ctx = await requireSessionCtx();
  if (!(await sessionCan('contact.create'))) {
    return (
      <div>
        <PageHeader title="Nieuw contact" />
        <RoleNotice back={{ href: '/contacten', label: 'Terug naar contacten' }} />
      </div>
    );
  }
  const [items, country, vatPeriod] = await Promise.all([allVatCodes(ctx), getBookkeepingCountry(ctx), getVatPeriod(ctx)]);
  return (
    <div>
      <PageHeader title="Nieuw contact" />
      <ContactForm vatCodes={items} country={country} withVat={vatPeriod !== 'none'} />
    </div>
  );
}
