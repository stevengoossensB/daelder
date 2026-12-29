import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { formatDateNl } from '@/core/sales-invoice';
import { today } from '@/core/today';
import { type ViesAnswer, sellsWithoutVatToEu, vatIdCheckState, viesNumber } from '@/core/vies';
import { contacts, salesInvoiceLines, salesInvoices, vatCodes, vatIdChecks } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { askVies } from '@/lib/vies';
import { type Ctx, ServiceError, notFound } from './context';
import { countryOf } from './country';
import { mutate, parseInput, read, requirePermission } from './run';

/** VAT numbers of contacts, looked up in VIES (docs/beslissingen-belgie.md BE75). Each answer about a number is kept as proof. */

const checkSchema = z.object({
  id: z.uuid(),
  vatId: z.string().describe('Het nummer dat is nagekeken.'),
  valid: z.boolean(),
  name: z.string().nullable().describe('De naam in VIES; null als het land die niet geeft.'),
  address: z.string().nullable().describe('Het adres in VIES, met regeleinden; null als het land dat niet geeft.'),
  checkedAt: z.string(),
});
export type VatIdCheck = z.infer<typeof checkSchema>;

export const vatIdStatusSchema = z.object({
  contactId: z.uuid(),
  vatId: z.string().nullable(),
  state: z.enum(['no_number', 'not_in_vies', 'none', 'valid', 'invalid', 'old']).describe('no_number: het contact heeft geen btw-nummer. not_in_vies: VIES kent geen nummers van dit land. none: dit nummer is nog niet nagekeken. old: geldig, maar langer dan 90 dagen geleden nagekeken.'),
  checks: z.array(checkSchema).describe('De laatste 20 controles van dit contact, de nieuwste eerst, ook van een vroeger nummer.'),
});
export type VatIdStatus = z.infer<typeof vatIdStatusSchema>;

const toDto = (r: typeof vatIdChecks.$inferSelect): VatIdCheck => ({ id: r.id, vatId: r.vatId, valid: r.valid, name: r.name, address: r.address, checkedAt: r.checkedAt.toISOString() });

async function statusOf(tx: Tx, ctx: Ctx, contactId: string): Promise<VatIdStatus> {
  const [contact] = await tx.select({ vatId: contacts.vatId }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, contactId)));
  if (!contact) throw notFound('Contact');
  const rows = await tx.select().from(vatIdChecks).where(and(eq(vatIdChecks.administrationId, ctx.administrationId), eq(vatIdChecks.contactId, contactId))).orderBy(desc(vatIdChecks.checkedAt), desc(vatIdChecks.id)).limit(20);
  const last = rows[0] ? { ...rows[0], date: today(rows[0].checkedAt) } : null;
  const state = !contact.vatId ? 'no_number' : !viesNumber(contact.vatId) ? 'not_in_vies' : vatIdCheckState(last, contact.vatId, today());
  return { contactId, vatId: contact.vatId, state, checks: rows.map(toDto) };
}

const contactInput = z.object({ contactId: z.uuid() }).strict();

export function getVatIdStatus(ctx: Ctx, input: z.input<typeof contactInput>): Promise<VatIdStatus> {
  const { contactId } = parseInput(contactInput, input);
  return read(ctx, (tx) => statusOf(tx, ctx, contactId));
}

const UNAVAILABLE: Record<Extract<ViesAnswer, { status: 'unavailable' }>['reason'], string> = {
  country: 'Het land van dit btw-nummer antwoordt nu niet in VIES. Het nummer is dus niet nagekeken en er is niets bewaard. Probeer het later opnieuw.',
  service: 'VIES antwoordt nu niet. Het nummer is dus niet nagekeken en er is niets bewaard. Probeer het later opnieuw.',
  input: 'VIES kan dit btw-nummer niet lezen, dus het is niet nagekeken en er is niets bewaard. Kijk of het nummer juist is overgenomen.',
};

/** The number was not checked; that says nothing about the number. */
export class ViesUnavailableError extends ServiceError {
  constructor(reason: keyof typeof UNAVAILABLE) {
    super('conflict', UNAVAILABLE[reason]);
  }
}

const checkInput = z.object({ contactId: z.uuid(), idempotencyKey: z.string().min(1).max(200).optional() }).strict();

/** Asks VIES about the saved VAT number of a contact and keeps the answer. */
export async function checkContactVatId(ctx: Ctx, input: z.input<typeof checkInput>): Promise<VatIdStatus> {
  const { contactId, idempotencyKey } = parseInput(checkInput, input);
  await requirePermission(ctx, 'contact.check_vat_id');
  const { vatId } = await getVatIdStatus(ctx, { contactId });
  if (!vatId) throw new ServiceError('validation', 'Dit contact heeft geen btw-nummer.');
  const number = viesNumber(vatId);
  if (!number) throw new ServiceError('validation', 'VIES kent alleen btw-nummers van EU-landen en Noord-Ierland.');
  // Outside the transaction: VIES can take seconds.
  const answer = await askVies(number);
  if (answer.status === 'unavailable') throw new ViesUnavailableError(answer.reason);
  return mutate(ctx, { action: 'contact.check_vat_id', entityType: 'contact', input: { contactId }, idempotencyKey }, async (tx) => {
    const [contact] = await tx.select({ vatId: contacts.vatId }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, contactId))).for('update');
    if (contact?.vatId !== vatId) throw new ServiceError('conflict', 'Het btw-nummer is intussen gewijzigd. Probeer het opnieuw.');
    const valid = answer.status === 'valid';
    await tx.insert(vatIdChecks).values({ administrationId: ctx.administrationId, contactId, vatId, valid, ...(answer.status === 'valid' ? { name: answer.name, address: answer.address } : {}), createdByUserId: ctx.userId });
    return { result: await statusOf(tx, ctx, contactId), entityId: contactId, summary: { valid } };
  });
}

const invoiceInput = z.object({ invoiceId: z.uuid() }).strict();

/**
 * Before a draft without VAT to another member state is made final: checks the number, unless that was done today, and
 * gives the question to ask first. Null when nothing is in the way. Only a question: the user can always go on.
 */
export async function vatIdQuestion(ctx: Ctx, input: z.input<typeof invoiceInput>): Promise<string | null> {
  const { invoiceId } = parseInput(invoiceInput, input);
  await requirePermission(ctx, 'sales_invoice.finalize');
  const status = await read(ctx, async (tx) => {
    const [inv] = await tx
      .select({ contactId: salesInvoices.contactId, kind: salesInvoices.kind, vatId: contacts.vatId })
      .from(salesInvoices)
      .innerJoin(contacts, and(eq(contacts.administrationId, salesInvoices.administrationId), eq(contacts.id, salesInvoices.contactId)))
      .where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.id, invoiceId)));
    if (!inv) throw notFound('Factuur');
    if (inv.kind !== 'invoice') return null;
    const codes = await tx
      .select({ requiresCustomerVatId: vatCodes.requiresCustomerVatId })
      .from(salesInvoiceLines)
      .innerJoin(vatCodes, and(eq(vatCodes.administrationId, salesInvoiceLines.administrationId), eq(vatCodes.id, salesInvoiceLines.vatCodeId)))
      .where(and(eq(salesInvoiceLines.administrationId, ctx.administrationId), eq(salesInvoiceLines.invoiceId, invoiceId)));
    return sellsWithoutVatToEu(await countryOf(tx, ctx.administrationId), inv.vatId, codes) ? statusOf(tx, ctx, inv.contactId) : null;
  });
  if (!status) return null;
  const last = status.checks[0];
  if (status.state === 'valid' && last && today(new Date(last.checkedAt)) === today()) return null;
  try {
    const now = await checkContactVatId(ctx, { contactId: status.contactId });
    return now.state === 'invalid' ? `Btw-nummer ${now.vatId} is volgens VIES niet geldig. Zonder geldig btw-nummer van je klant mag je de btw meestal niet weglaten. Kijk het nummer na bij je klant.` : null;
  } catch (e) {
    if (!(e instanceof ViesUnavailableError)) throw e;
    if (status.state === 'valid') return null;
    const before = status.state === 'invalid' ? ' Bij de vorige controle was het nummer niet geldig.' : status.state === 'old' && last ? ` De vorige controle is van ${formatDateNl(today(new Date(last.checkedAt)))}; toen was het nummer geldig.` : '';
    return `${e.message}${before}`;
  }
}
