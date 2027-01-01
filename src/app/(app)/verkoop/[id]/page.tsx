import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { INVOICE_LANGUAGES, languageChoices } from '@/core/invoice-language';
import { ibansIn } from '@/core/purchase-text';
import { validateFinalization } from '@/core/sales-invoice';
import type { VatPeriod } from '@/core/vat-period';
import { allLedgerAccounts, allProducts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { type Administration, getAdministration } from '@/services/administration';
import { getEInvoiceStatus } from '@/services/belgium/e-invoice';
import { getContact } from '@/services/contacts';
import { ServiceError } from '@/services/context';
import { getLegalFormProfile } from '@/services/legal-form';
import { footerIn, getSalesInvoice } from '@/services/sales-invoices';
import { getClosedVatRanges, getVatPeriod } from '@/services/vat-period';
import { DraftEditor, type MissingIban, type TextSource } from './draft-editor';
import { FinalView } from './final-view';

export const metadata: Metadata = { title: 'Factuur' };

export default async function FactuurPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const invoice = await getSalesInvoice(ctx, id).catch((e: unknown) => {
    if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'validation')) notFound();
    throw e;
  });
  if (invoice.status === 'final') return <FinalView ctx={ctx} invoice={invoice} />;
  const [vatCodes, accounts, products, vatPeriod, { words }, administration, contact, closedVatRanges, eInvoice] = await Promise.all([allVatCodes(ctx, true), allLedgerAccounts(ctx), allProducts(ctx), getVatPeriod(ctx), getLegalFormProfile(ctx), getAdministration(ctx), getContact(ctx, invoice.contactId), getClosedVatRanges(ctx), getEInvoiceStatus(ctx, id)]);
  const sellerDetails = await missingSellerDetails(administration, invoice.invoiceDate, vatPeriod);
  // Not required, but without it the customer cannot see where to pay. A credit note asks for no payment, and
  // somebody can have put the IBAN in the footer.
  const withoutIban = invoice.kind === 'invoice' && !administration.iban && ibansIn(footerIn(invoice.language, administration) ?? '').length === 0;
  const missingIban: MissingIban | undefined = !withoutIban ? undefined : sellerDetails ? 'here' : (await sessionCan('administration.update')) ? 'settings' : 'owner';
  const textSource = { customer: contact.companyName, attention: contact.attention, paymentTermDays: contact.paymentTermDays ?? administration.defaultPaymentTermDays, footer: Object.fromEntries(INVOICE_LANGUAGES.map((l) => [l, footerIn(l, administration)])) as TextSource['footer'] };
  return (
    <div className="flex flex-col gap-6">
      {eInvoice?.problem && <Alert className="max-w-5xl"><AlertDescription data-testid="e-invoice-problem">Van deze factuur kan Daelder straks geen e-factuur (UBL) maken. {eInvoice.problem}</AlertDescription></Alert>}
      {invoice.kind === 'invoice' && invoice.lines.length > 0 && (await sessionCan('recurring_invoice.save')) && <p className="order-last text-sm"><Link className="underline underline-offset-4" href={`/verkoop/terugkerend/nieuw?factuur=${invoice.id}`}>Deze factuur laten terugkeren</Link>, bijvoorbeeld elke maand. Bewaar eerst je wijzigingen.</p>}
      <DraftEditor textSource={textSource} buyer={{ countryCode: contact.countryCode, vatId: contact.vatId }} languages={languageChoices(administration.invoiceLanguages, invoice.language)} sellerDetails={sellerDetails} missingIban={missingIban} fixedPaymentLink={administration.paymentLink} revenueWord={words.result.revenue} key={invoice.id} invoice={invoice} vatCodes={vatCodes} withVat={vatPeriod !== 'none'} closedVatRanges={closedVatRanges} accounts={accounts.filter((a) => a.type === 'revenue')} products={products} />
    </div>
  );
}

/**
 * The company details to ask on the draft: given when the invoice misses one and this user may fill them in.
 * What is missing follows from the same check as making the invoice final.
 */
async function missingSellerDetails(a: Administration, invoiceDate: string, vatPeriod: VatPeriod) {
  if (!(await sessionCan('administration.update'))) return undefined;
  const nobody = { name: '', addressLine1: null, postalCode: null, city: null, countryCode: null, vatId: null };
  const errors = validateFinalization({ kind: 'invoice', invoiceDate, deliveryDate: null, seller: a, buyer: nobody, lines: [], codes: new Map(), vatPeriod, country: a.bookkeepingCountry });
  // The name is asked at the first setup.
  if (!errors.some((e) => e.code.startsWith('seller_') && e.code !== 'seller_name')) return undefined;
  const initial = {
    kvkNumber: a.kvkNumber ?? '',
    enterpriseNumber: a.enterpriseNumber ?? '',
    vatId: a.vatId ?? '',
    addressLine1: a.addressLine1 ?? '',
    postalCode: a.postalCode ?? '',
    city: a.city ?? '',
    iban: a.iban ?? '',
    email: a.email ?? '',
  };
  return { initial, withVat: vatPeriod !== 'none', belgian: a.bookkeepingCountry === 'BE' };
}
