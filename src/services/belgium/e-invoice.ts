import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { type Grid } from '@/core/belgium/grids';
import { belgianVatNote } from '@/core/belgium/invoice-language';
import { type EInvoice, EInvoiceError, buildUblInvoice, eInvoiceProblem } from '@/core/belgium/ubl-invoice';
import { contacts, salesInvoices, vatCodes } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from '../context';
import { countryOf, requireCountry } from '../country';
import { parseInput, read } from '../run';
import { getSalesInvoicePdf, invoiceView } from '../sales-invoices';

/**
 * A final sales invoice as an e-invoice (UBL, BE65). It is made from the snapshot of the invoice each time and not
 * stored: nothing is sent yet, so there is no version to keep.
 */

export const eInvoiceSchema = z.object({ filename: z.string(), xml: z.string() });

async function load(tx: Tx, ctx: Ctx, id: string) {
  const [inv] = await tx.select().from(salesInvoices).where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.id, id)));
  if (!inv) throw notFound('Factuur');
  return inv;
}

const isFromEarlierProgram = (inv: typeof salesInvoices.$inferSelect) => inv.isImported || inv.salesImportId !== null || inv.ledgerImportId !== null;

/** What the e-invoice is made of: the snapshot, without the PDF. */
async function finalInvoice(tx: Tx, ctx: Ctx, id: string): Promise<EInvoice> {
  const codes = await tx.select({ code: vatCodes.code, grid: vatCodes.baseRubric }).from(vatCodes).where(eq(vatCodes.administrationId, ctx.administrationId));
  const view = await invoiceView(tx, ctx, id);
  // The reason for no VAT as the PDF gives it, in the language of the invoice (BE63).
  const vat = { ...view.vat, perCode: view.vat.perCode.map((c) => ({ ...c, note: belgianVatNote(view.language, c.note) })) };
  return { ...view, vat, number: view.number!, grids: new Map(codes.map((c) => [c.code, c.grid as Grid | null])), pdf: null };
}

/**
 * What stands in the way of an e-invoice: `problem` is null when nothing does. For a draft it looks at the customer as
 * it is now. Null when there is none to make at all: a Dutch administration, or an invoice sent from an earlier program.
 */
export async function getEInvoiceStatus(ctx: Ctx, id: string): Promise<{ problem: string | null } | null> {
  const iid = parseInput(z.uuid(), id);
  return read(ctx, async (tx) => {
    if ((await countryOf(tx, ctx.administrationId)) !== 'BE') return null;
    const inv = await load(tx, ctx, iid);
    if (isFromEarlierProgram(inv)) return null;
    if (inv.status === 'final') {
      try {
        buildUblInvoice(await finalInvoice(tx, ctx, iid));
        return { problem: null };
      } catch (e) {
        if (e instanceof EInvoiceError) return { problem: e.message };
        throw e;
      }
    }
    const [contact] = await tx.select().from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, inv.contactId)));
    if (!contact) throw notFound('Contact');
    return { problem: eInvoiceProblem(contact) };
  });
}

/** The file. `withPdf` puts the PDF of the invoice in it, which is made and stored when that has not happened yet. */
export async function getEInvoice(ctx: Ctx, input: { id: string; withPdf: boolean }): Promise<z.infer<typeof eInvoiceSchema>> {
  const { id, withPdf } = parseInput(z.object({ id: z.uuid(), withPdf: z.boolean() }).strict(), input);
  const invoice = await read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', 'Een e-factuur maken');
    const inv = await load(tx, ctx, id);
    if (inv.status !== 'final') throw new ServiceError('validation', 'Een e-factuur kan pas als de factuur definitief is.');
    if (isFromEarlierProgram(inv)) throw new ServiceError('validation', 'Deze factuur komt uit een vorig programma. Daelder maakt er geen e-factuur van.');
    return finalInvoice(tx, ctx, id);
  });
  try {
    // Before the PDF: a refusal should not cost a rendering.
    const xml = buildUblInvoice(invoice);
    const filename = `${invoice.kind === 'credit_note' ? 'creditnota' : 'factuur'}-${invoice.number.replace(/[^A-Za-z0-9._-]/g, '_')}.xml`;
    if (!withPdf) return { filename, xml };
    const pdf = await getSalesInvoicePdf(ctx, id);
    return { filename, xml: buildUblInvoice({ ...invoice, pdf: { filename: pdf.filename, base64: Buffer.from(pdf.bytes).toString('base64') } }) };
  } catch (e) {
    if (e instanceof EInvoiceError) throw new ServiceError('validation', e.message);
    throw e;
  }
}
