import type { Metadata } from 'next';
import { PageHeader } from '@/components/form-bits';
import { allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { ContactForm } from '../contact-form';

export const metadata: Metadata = { title: 'Nieuw contact' };

export default async function NieuwContactPage() {
  const ctx = await requireSessionCtx();
  const [items, country] = await Promise.all([allVatCodes(ctx), getBookkeepingCountry(ctx)]);
  return (
    <div>
      <PageHeader title="Nieuw contact" />
      <ContactForm vatCodes={items} country={country} />
    </div>
  );
}
