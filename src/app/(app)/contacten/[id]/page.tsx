import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/form-bits';
import { allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { getContact } from '@/services/contacts';
import { getBookkeepingCountry } from '@/services/country';
import { getVatPeriod } from '@/services/vat-period';
import { ContactForm } from '../contact-form';

export const metadata: Metadata = { title: 'Contact' };

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const [contact, codes, country, vatPeriod] = await Promise.all([
    getContact(ctx, id).catch((e: unknown) => {
      if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'validation')) notFound();
      throw e;
    }),
    allVatCodes(ctx),
    getBookkeepingCountry(ctx),
    getVatPeriod(ctx),
  ]);
  return (
    <div>
      <PageHeader title={contact.companyName} />
      <ContactForm key={contact.id} contact={contact} vatCodes={codes} country={country} withVat={vatPeriod !== 'none'} />
    </div>
  );
}
