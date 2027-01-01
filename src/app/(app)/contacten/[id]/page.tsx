import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/form-bits';
import { allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { getContact } from '@/services/contacts';
import { getBookkeepingCountry } from '@/services/country';
import { getAdministration } from '@/services/administration';
import { getRecordNumbering } from '@/services/record-numbers';
import { getVatIdStatus } from '@/services/vat-id-checks';
import { getVatPeriod } from '@/services/vat-period';
import { ContactForm } from '../contact-form';

export const metadata: Metadata = { title: 'Contact' };

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const [contact, codes, country, vatPeriod, numbering, administration, vatIdStatus] = await Promise.all([
    getContact(ctx, id).catch((e: unknown) => {
      if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'validation')) notFound();
      throw e;
    }),
    allVatCodes(ctx, true),
    getBookkeepingCountry(ctx),
    getVatPeriod(ctx),
    getRecordNumbering(ctx),
    getAdministration(ctx),
    getVatIdStatus(ctx, { contactId: id }).catch(() => undefined),
  ]);
  return (
    <div>
      <PageHeader title={contact.companyName} />
      <ContactForm key={contact.id} vatIdStatus={vatIdStatus} contact={contact} vatCodes={codes} country={country} withVat={vatPeriod !== 'none'} numbered={numbering.customer.enabled} languagesOn={administration.invoiceLanguages} />
    </div>
  );
}
