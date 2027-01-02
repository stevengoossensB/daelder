import { updateAdministration } from '../../src/services/administration';
import { type Ctx } from '../../src/services/context';
import { createContact } from '../../src/services/contacts';
import { createSalesInvoiceDraft, finalizeSalesInvoice } from '../../src/services/sales-invoices';
import { vatCodeId } from './db';

/** Fills in the mandatory seller data (B11, B12, B16). */
export async function completeSeller(ctx: Ctx, name = 'Frugal Test') {
  await updateAdministration(ctx, {
    name,
    legalName: `${name} Eenmanszaak`,
    addressLine1: 'Kanaalweg 1',
    postalCode: '3526 KL',
    city: 'Utrecht',
    kvkNumber: '12345678',
    vatId: 'NL123456789B01',
    iban: 'NL91ABNA0417164300',
    email: 'factuur@example.test',
  });
}

export async function dutchCustomer(ctx: Ctx, over: Partial<Parameters<typeof createContact>[1]> = {}) {
  return createContact(ctx, { companyName: 'Klant BV', addressLine1: 'Marktplein 2', postalCode: '2801 AA', city: 'Gouda', countryCode: 'NL', ...over });
}

export async function germanCustomer(ctx: Ctx) {
  return createContact(ctx, { companyName: 'Kunde GmbH', addressLine1: 'Hauptstraße 5', postalCode: '10115', city: 'Berlin', countryCode: 'DE', vatId: 'DE123456789' });
}

const europeans = new Map<string, Promise<string>>();
/** One German customer per administration, for a manual entry with the code for EU services. */
export const euCustomerId = (ctx: Ctx): Promise<string> =>
  europeans.get(ctx.administrationId) ?? europeans.set(ctx.administrationId, germanCustomer(ctx).then((c) => c.id)).get(ctx.administrationId)!;

/** A draft with one line of `amountCents` excl. VAT at `code`. */
export async function draft(ctx: Ctx, contactId: string, opts: { code?: string; amountCents?: number; invoiceDate?: string; deliveryDate?: string | null; quantityMilli?: number } = {}) {
  return createSalesInvoiceDraft(ctx, {
    contactId,
    invoiceDate: opts.invoiceDate ?? '2026-06-15',
    deliveryDate: opts.deliveryDate ?? null,
    lines: [{ description: 'Ontwikkelwerk', quantityMilli: opts.quantityMilli ?? 1000, unitPriceCents: opts.amountCents ?? 10000, vatCodeId: await vatCodeId(ctx.administrationId, opts.code ?? 'V21') }],
  });
}

export async function finalInvoice(ctx: Ctx, contactId: string, opts: Parameters<typeof draft>[2] = {}) {
  const d = await draft(ctx, contactId, opts);
  return finalizeSalesInvoice(ctx, { id: d.id });
}
