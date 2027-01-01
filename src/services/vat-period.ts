import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { addDays } from '@/core/sales-invoice';
import { purchaseLinesWithVatIncluded, toEuroCents } from '@/core/purchase';
import { type VatCodeDef, type VatDirection, vatCodeMap } from '@/core/vat';
import { type ClosedVatRange, VAT_ACCOUNT_ROLES, type VatPeriod, belongsInVatReturn, codeWithoutVat } from '@/core/vat-period';
import { administrations, ledgerImports, manualEntries, periodLocks, products, purchaseDocumentLines, purchaseDocuments, salesInvoiceLines, salesInvoices, vatCodes, vatReturns } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { hasBookings } from './legal-form';
import { read } from './run';

/** Whether the administration files VAT returns (B82), and what follows from it for the services. */

const NONE = 'Deze administratie doet geen btw-aangifte.';
export const VAT_PERIOD_FIXED = 'Er is al geboekt of een btw-kwartaal afgesloten, dus de keuze voor wel of geen btw-aangifte ligt vast.';

export async function loadVatPeriod(tx: Tx, administrationId: string): Promise<VatPeriod> {
  const [row] = await tx.select({ vatPeriod: administrations.vatPeriod }).from(administrations).where(eq(administrations.id, administrationId));
  if (!row) throw notFound('Administratie');
  return row.vatPeriod;
}

export function getVatPeriod(ctx: Ctx): Promise<VatPeriod> {
  return read(ctx, (tx) => loadVatPeriod(tx, ctx.administrationId));
}

/**
 * The dates that take no VAT entries any more: closed quarters, everything up to a closed fiscal year (B75), an
 * imported period (B39) and everything before the start of the books. A quarter with a return closed here is marked:
 * a booking on it can be a correction (B250). Not in Belgium, where a correction goes into an open period (BE116).
 */
export async function loadClosedVatRanges(tx: Tx, administrationId: string): Promise<ClosedVatRange[]> {
  const locks = await tx
    .select({ kind: periodLocks.kind, from: periodLocks.startDate, to: periodLocks.endDate, vatReturnId: periodLocks.vatReturnId })
    .from(periodLocks)
    .where(and(eq(periodLocks.administrationId, administrationId), isNull(periodLocks.releasedAt)));
  const imports = await tx.select({ format: ledgerImports.format, from: ledgerImports.periodStart, to: ledgerImports.periodEnd }).from(ledgerImports).where(eq(ledgerImports.administrationId, administrationId));
  const [adm] = await tx.select({ start: administrations.bookkeepingStartDate, country: administrations.bookkeepingCountry }).from(administrations).where(eq(administrations.id, administrationId));
  const beforeStart = 'die periode ligt voor de start van je boekhouding in Daelder';
  return [
    ...locks.map((l) => ({ from: l.kind === 'full' ? '' : l.from, to: l.to, reason: 'de btw van die periode is al afgesloten', isReturn: l.vatReturnId !== null && adm?.country === 'NL' })),
    ...imports.map((i) => (i.format === 'opening_balance' ? { from: '', to: i.to, reason: beforeStart } : { from: i.from, to: i.to, reason: 'die periode is geïmporteerd uit een auditfile' })),
    ...(adm?.start ? [{ from: '', to: addDays(adm.start, -1), reason: beforeStart }] : []),
  ];
}

/** The same for a screen that shows where the VAT of a draft will go. */
export function getClosedVatRanges(ctx: Ctx): Promise<ClosedVatRange[]> {
  return read(ctx, (tx) => loadClosedVatRanges(tx, ctx.administrationId));
}

/** After the first booking or closed VAT quarter the choice for returns cannot change (B82). */
async function choiceIsFixed(tx: Tx, administrationId: string): Promise<boolean> {
  const [vatReturn] = await tx.select({ id: vatReturns.id }).from(vatReturns).where(eq(vatReturns.administrationId, administrationId)).limit(1);
  return !!vatReturn || (await hasBookings(tx, administrationId));
}

export function isVatPeriodFixed(ctx: Ctx): Promise<boolean> {
  return read(ctx, (tx) => choiceIsFixed(tx, ctx.administrationId));
}

/** For everything that is about VAT itself: codes, the return, the EC sales list and quarters. */
export async function requireVatReturns(tx: Tx, administrationId: string): Promise<void> {
  if ((await loadVatPeriod(tx, administrationId)) === 'none') {
    throw new ServiceError('validation', `${NONE} Er zijn dus geen btw-codes, btw-kwartalen en btw-overzicht. Bedragen zijn inclusief btw: laat de btw-code overal weg.`);
  }
}

/** Refuses a VAT code that ends up in a return when there are no returns. `where` starts the message, like "Regel 1: ". */
export function checkCodeFits(period: VatPeriod, code: Parameters<typeof belongsInVatReturn>[0], where = ''): void {
  if (period === 'none' && belongsInVatReturn(code)) {
    throw new ServiceError('validation', `${where}${where ? NONE.replace('Deze', 'deze') : NONE} Laat de btw-code weg en vul bedragen in inclusief btw.`);
  }
}

/** Refuses a VAT account when there are no VAT returns: VAT belongs in the costs (B115). */
export function checkAccountFits(period: VatPeriod, account: { code: string; name: string; systemRole: string | null }): void {
  if (period === 'none' && VAT_ACCOUNT_ROLES.has(account.systemRole)) {
    throw new ServiceError('validation', `${NONE} Op ${account.code} ${account.name} kun je dus niet boeken: btw hoort bij de kosten, op dezelfde rekening als de inkoop.`);
  }
}

/** checkCodeFits for ids from an input; an unknown id is left to the foreign key. */
export async function checkCodeIdsFit(tx: Tx, administrationId: string, ids: readonly (string | null | undefined)[]): Promise<void> {
  const wanted = ids.filter((id): id is string => !!id);
  if (wanted.length === 0) return;
  const period = await loadVatPeriod(tx, administrationId);
  if (period !== 'none') return;
  const rows = await tx.select().from(vatCodes).where(and(eq(vatCodes.administrationId, administrationId), inArray(vatCodes.id, wanted)));
  for (const c of rows) checkCodeFits(period, c);
}

/** The code without VAT for this direction, which every line gets when there are no VAT returns. */
export function noVatCode<T extends Parameters<typeof belongsInVatReturn>[0]>(codes: Iterable<T>, direction: VatDirection): T {
  const code = codeWithoutVat(codes, direction);
  if (!code) throw new ServiceError('validation', 'De btw-code zonder btw ontbreekt in deze administratie.');
  return code;
}

/**
 * What the stored default codes of products, contacts, rules and ledger accounts count as. Without VAT returns
 * they are ignored, not deleted: a change of the choice before the first booking brings them back.
 */
export async function vatDefaults(tx: Tx, administrationId: string): Promise<{ stored: boolean; salesId: string | null }> {
  if ((await loadVatPeriod(tx, administrationId)) !== 'none') return { stored: true, salesId: null };
  const rows = await tx.select().from(vatCodes).where(eq(vatCodes.administrationId, administrationId));
  return { stored: false, salesId: noVatCode(rows, 'sales').id };
}

/**
 * Changes the choice, until the first booking (B82, O13). The caller holds the period guard and updates the
 * administration itself. Drafts lose their VAT when the returns stop: a purchase then has the amount including VAT.
 */
export async function changeVatPeriod(tx: Tx, administrationId: string, next: VatPeriod): Promise<void> {
  const current = await loadVatPeriod(tx, administrationId);
  // Between a quarter and a month (Belgium) nothing changes in the books; see checkCountryRules in administration.ts.
  if (next === current || (next !== 'none' && current !== 'none')) return;
  if (await choiceIsFixed(tx, administrationId)) throw new ServiceError('validation', VAT_PERIOD_FIXED);
  if (next !== 'none') {
    const [sale] = await tx.select({ id: salesInvoiceLines.id }).from(salesInvoiceLines).where(eq(salesInvoiceLines.administrationId, administrationId)).limit(1);
    const [purchase] = await tx.select({ id: purchaseDocumentLines.id }).from(purchaseDocumentLines).where(eq(purchaseDocumentLines.administrationId, administrationId)).limit(1);
    if (sale || purchase) throw new ServiceError('validation', 'Er staan nog concepten zonder btw. Verwijder eerst de conceptfacturen en de conceptinkopen; daarna kun je kiezen voor btw-aangifte per kwartaal.');
    // A product made without VAT returns has the code without VAT, which nobody chose (B113).
    const codes = await tx.select().from(vatCodes).where(eq(vatCodes.administrationId, administrationId));
    const withoutVat = await tx.select({ name: products.name }).from(products).where(and(eq(products.administrationId, administrationId), eq(products.vatCodeId, noVatCode(codes, 'sales').id), isNull(products.archivedAt))).orderBy(products.name);
    if (withoutVat.length > 0) {
      const names = withoutVat.slice(0, 5).map((p) => p.name).join(', ') + (withoutVat.length > 5 ? ` en nog ${withoutVat.length - 5}` : '');
      throw new ServiceError('validation', `Deze producten hebben geen btw: ${names}. Archiveer ze eerst, kies dan btw-aangifte per kwartaal, en zet ze daarna terug met de juiste btw-code.`);
    }
    return;
  }
  const codes = await tx.select().from(vatCodes).where(eq(vatCodes.administrationId, administrationId));
  await tx.update(salesInvoiceLines).set({ vatCodeId: noVatCode(codes, 'sales').id, vatRateBps: 0 }).where(eq(salesInvoiceLines.administrationId, administrationId));
  await tx.update(salesInvoices).set({ vatCents: 0, totalCents: sql`${salesInvoices.subtotalCents}` }).where(and(eq(salesInvoices.administrationId, administrationId), eq(salesInvoices.status, 'draft')));

  const defs = vatCodeMap(codes as unknown as VatCodeDef[]);
  const codeById = new Map(codes.map((c) => [c.id, c.code]));
  const purchaseCode = noVatCode(codes, 'purchase').id;
  const drafts = await tx.select({ id: purchaseDocuments.id, fxRateE6: purchaseDocuments.fxRateE6 }).from(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, administrationId), eq(purchaseDocuments.status, 'draft')));
  for (const d of drafts) {
    const rows = await tx.select().from(purchaseDocumentLines).where(and(eq(purchaseDocumentLines.administrationId, administrationId), eq(purchaseDocumentLines.purchaseDocumentId, d.id)));
    if (rows.length === 0) continue;
    const included = (amount: (l: (typeof rows)[number]) => number | null, vatCents: (l: (typeof rows)[number]) => number | null) =>
      rows.some((l) => amount(l) === null) ? rows.map(amount) : purchaseLinesWithVatIncluded(rows.map((l) => ({ amountCents: amount(l)!, vatCode: codeById.get(l.vatCodeId)!, vatCents: vatCents(l) })), defs);
    const foreign = included((l) => l.foreignAmountCents, () => null);
    // Euro amounts of a foreign document follow from the rate, as when the draft is saved (B24).
    const euro = d.fxRateE6 && foreign.every((x) => x !== null) ? foreign.map((x) => toEuroCents(x!, d.fxRateE6!)) : included((l) => l.amountCents, (l) => l.vatCents);
    for (const [i, l] of rows.entries()) {
      await tx.update(purchaseDocumentLines).set({ vatCodeId: purchaseCode, vatCents: null, documentLineCount: 1, amountCents: euro[i]!, foreignAmountCents: foreign[i]! }).where(and(eq(purchaseDocumentLines.administrationId, administrationId), eq(purchaseDocumentLines.id, l.id)));
    }
    const sum = (xs: (number | null)[]) => (xs.some((x) => x === null) ? null : xs.reduce<number>((a, x) => a + x!, 0));
    const total = sum(euro);
    await tx
      .update(purchaseDocuments)
      .set({ subtotalCents: total, vatCents: total === null ? null : 0, totalCents: total, totalForeignCents: sum(foreign) })
      .where(and(eq(purchaseDocuments.administrationId, administrationId), eq(purchaseDocuments.id, d.id)));
  }

  const memoriaal = await tx.select({ id: manualEntries.id, lines: manualEntries.lines }).from(manualEntries).where(and(eq(manualEntries.administrationId, administrationId), eq(manualEntries.status, 'draft')));
  for (const m of memoriaal) {
    const lines = (m.lines as Record<string, unknown>[]).map((l) => ({ ...l, vatCodeId: null }));
    await tx.update(manualEntries).set({ lines, updatedAt: new Date() }).where(and(eq(manualEntries.administrationId, administrationId), eq(manualEntries.id, m.id)));
  }
}

/**
 * The VAT code fields of an input for a product, contact or ledger account. Refuses a code that needs a return;
 * without VAT returns the fields are left out, so that the stored codes stay as they are (see vatDefaults).
 */
export async function acceptVatFields<T extends object>(tx: Tx, administrationId: string, data: T, fields: readonly (keyof T)[]): Promise<T> {
  await checkCodeIdsFit(tx, administrationId, fields.map((f) => data[f] as string | null | undefined));
  if ((await loadVatPeriod(tx, administrationId)) !== 'none') return data;
  return Object.fromEntries(Object.entries(data).filter(([k]) => !(fields as readonly string[]).includes(k))) as T;
}
