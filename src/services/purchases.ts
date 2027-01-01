import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { BELGIAN_REPLACED_TEXT, belgianClosedServiceDateText } from '@/core/belgium/reversal';
import { type ParsedUbl, UBL_MODEL, UBL_VERSION, UblError, isSameParty, looksLikeXml, parseUbl, storedUblSchema, ublExtraction } from '@/core/belgium/ubl';
import { type BookkeepingCountry } from '@/core/countries';
import { LOCAL_MODEL, LOCAL_VERSION, type ReaderContext, type StoredLocal, localExtraction, storedLocalSchema } from '@/core/document-reader';
import { detectUploadType, UPLOAD_EXTENSIONS } from '@/core/file-type';
import { UnbalancedEntryError } from '@/core/journal';
import { MAX_DOCUMENT_LINE_COUNT, StatedVatError, buildPrivatePaymentEntry, buildSignedPurchaseEntry } from '@/core/postings';
import {
  type ExtractionParseResult,
  type ParsedExtraction,
  type PurchaseLineDraft,
  type PurchaseWarning,
  type Reading,
  matchSupplier,
  parseExtraction,
  parseReading,
  proposePurchase,
  purchaseTotals,
  purchaseVatDate,
  purchaseWarnings,
  rememberedDefaults,
  separateReturnWarning,
  statedVatText,
  toEuroCents,
} from '@/core/purchase';
import { type DirectPayment, directPaymentWarning, directPaymentWindow, duplicateWarning, findDirectPayment, findPurchaseDuplicates } from '@/core/purchase-duplicates';
import { quarterOf } from '@/core/vat-closing';
import { closedServiceDateText, correctedReversalText, movedReversalText, undoneCorrectionText } from '@/core/purchase-reversal';
import { type VatCodeDef, vatCodeMap } from '@/core/vat';
import { type VatPeriod, vatClosedOn } from '@/core/vat-period';
import { insertJournalEntry } from '@/db/journal-store';
import { administrations, contacts, documents, extractions, journalEntries, journalLines, ledgerAccounts, purchaseDocumentLines, purchaseDocuments, vatCodes } from '@/db/schema/public';
import { BusyError, inTurn } from '@/db/turns';
import { type Tx } from '@/db/types';
import { type Extractor, type ExtractorInput, type ExtractorOutput, extractionConfigured, getExtractor, localReadingFirst } from '@/lib/extraction';
import { PhotoError, heicToJpeg, prepareForExtraction } from '@/lib/images';
import { readLocally as readOnThisComputer } from '@/lib/local-reader';
import { signUploadUrl } from '@/lib/upload-url';
import { type PersonInput, advancesAccount, checkAdvanceLines, newPersonNameField, refusePerson, requirePerson } from './advances';
import { savedAi } from './ai-settings';
import { vatPeriodOn } from './belgium/periods';
import { type Ctx, ServiceError, notFound } from './context';
import { checkVatId, contactFields } from './contacts';
import { countryOf, getBookkeepingCountry } from './country';
import { readDocument, storeDocument } from './documents';
import { type EntryDocumentTarget, entryDocumentTargetInput, requireEntryDocumentTarget } from './entry-documents';
import { getLegalFormProfile, loadProfile, missingAccount } from './legal-form';
import { ownerAccounts, requirePartner } from './partners';
import { type QuarterRef, correctedQuarterOf, expectedCorrection, placeReversal, placeVat, quarterRef, quarterSchema, recordVatCorrection, undoneCorrection } from './vat-corrections';
import { checkCodeFits, loadClosedVatRanges, loadVatPeriod, noVatCode } from './vat-period';
import { reversalOf, reversalSchema, vatOfEntry } from './reversals';
import { mutate, parseInput, read, requirePermission } from './run';
import { MAX_UPLOAD_BYTES, inUploadTurn, limitUploads } from './upload-limit';
import { LOCAL_READERS, READER_VERSION, isLocalType, readLocally } from './purchase-reader';
import { closedPeriods, directlyBooked, ibansOf, paymentWithFile } from './direct-payments';
import { consume } from '@/lib/rate-limit';

// ===== Schemas =====

export const purchaseWarningSchema = z.object({
  code: z.string(),
  message: z.string(),
  /** Duplicate warnings: the other document. */
  purchaseDocumentId: z.uuid().optional(),
  /** payment_booked_directly: the bank transaction that already booked these costs. */
  bankTransactionId: z.uuid().optional(),
});

export const purchaseLineSchema = z.object({
  id: z.uuid(),
  position: z.number().int(),
  description: z.string(),
  ledgerAccountId: z.uuid(),
  vatCodeId: z.uuid(),
  vatCode: z.string(),
  /** Excl. VAT in euro; null in a foreign currency draft without a rate. */
  amountCents: z.number().int().nullable(),
  /** VAT as stated on the document (euro); null means computed. */
  vatCents: z.number().int().nullable(),
  foreignAmountCents: z.number().int().nullable(),
  documentLineCount: z.number().int().describe('Voor hoeveel regels van het stuk van de leverancier deze regel staat. Het btw-bedrag mag per regel van het stuk ruim een halve cent afwijken van de berekende btw, en minstens 1 cent.'),
});

export const extractedSupplierSchema = z.object({
  name: z.string().nullable(),
  vatId: z.string().nullable(),
  kvkNumber: z.string().nullable(),
  /** Belgian administrations only. */
  enterpriseNumber: z.string().nullable().optional(),
  countryCode: z.string().nullable(),
  iban: z.string().nullable(),
});

export const extractionSummarySchema = z.object({
  id: z.uuid(),
  status: z.enum(['pending', 'succeeded', 'failed']),
  /** The model that answered; without an answer the model that was asked. */
  model: z.string(),
  error: z.string().nullable(),
  /** The supplier as read from the document, to create or check the contact. */
  supplier: extractedSupplierSchema.nullable(),
  documentType: z.string().nullable(),
  totalCents: z.number().int().nullable(),
  currency: z.string().nullable(),
});

export const purchaseDocumentSummarySchema = z.object({
  id: z.uuid(),
  status: z.enum(['draft', 'booked', 'reversed']),
  contactId: z.uuid().nullable(),
  contactName: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
  invoiceDate: z.string().nullable(),
  description: z.string().nullable(),
  currency: z.string(),
  /** Total payable in euro (null while incomplete). */
  totalCents: z.number().int().nullable(),
  /** Booked documents: still owed to the supplier (positive) or to receive (negative); 0 is settled. */
  openCents: z.number().int().nullable(),
  paid: z.boolean(),
  documentId: z.uuid().nullable(),
  extractionStatus: z.enum(['pending', 'succeeded', 'failed']).nullable(),
  createdAt: z.string(),
  /** Created by an XAF import (open item at the import's year end): no lines and no file. */
  isImported: z.boolean(),
  /** Listed from Expert/M without a booking of its own (Belgium, BE62); `unsettled` was not settled at the end of those years. */
  importTreatment: z.enum(['reference', 'unsettled']).nullable(),
});
export type PurchaseDocumentSummary = z.infer<typeof purchaseDocumentSummarySchema>;

export const purchaseDocumentSchema = purchaseDocumentSummarySchema.extend({
  deliveryDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  totalForeignCents: z.number().int().nullable(),
  /** Foreign units per euro times 10^6 (ECB quote). */
  fxRateE6: z.number().int().nullable(),
  subtotalCents: z.number().int().nullable(),
  vatCents: z.number().int().nullable(),
  customerDetailsOnDocument: z.boolean().nullable(),
  /** The JPEG made from a HEIC photo, for display. */
  previewDocumentId: z.uuid().nullable(),
  replacesId: z.uuid().nullable(),
  replacedById: z.uuid().nullable(),
  bookedAt: z.string().nullable(),
  journalEntryId: z.uuid().nullable(),
  correctsQuarter: quarterSchema.nullable().describe('Het btw-kwartaal waarvan de aangifte al is afgesloten en waarop het stuk een correctie is. Bij een concept: waarop het een correctie wordt als het nu wordt geboekt; boeken vraagt daarvoor een bevestiging. Null als dat niet zo is, en bij een concept waarvan nog een datum, bedrag of koers ontbreekt.'),
  privatePaymentEntryIds: z.array(z.uuid()),
  reversal: reversalSchema
    .nullable()
    .describe('Wat tegenboeken nu zou doen. Null als het stuk niet is geboekt of uit een vorig pakket komt.'),
  reversalCorrectsQuarter: quarterSchema.nullable().describe('Bij een tegengeboekt stuk: het btw-kwartaal op de afgesloten aangifte waarvan de tegenboeking een correctie is. Null bij een gewone tegenboeking of zonder tegenboeking.'),
  lines: z.array(purchaseLineSchema),
  extraction: extractionSummarySchema.nullable(),
  warnings: z.array(purchaseWarningSchema),
});
export type PurchaseDocument = z.infer<typeof purchaseDocumentSchema>;

const idempotencyKey = z.string().min(1).max(200).optional();
const cents = z.number().int().refine((n) => Number.isSafeInteger(n) && Math.abs(n) <= 1e13, 'Bedrag in centen');
const optionalText = (max: number) => z.string().trim().max(max).transform((s) => (s === '' ? null : s)).nullable().optional();

// ===== Helpers =====

type VatRow = typeof vatCodes.$inferSelect;
type AccountRow = typeof ledgerAccounts.$inferSelect;
type DocRow = typeof purchaseDocuments.$inferSelect;

function toDef(c: VatRow): VatCodeDef {
  return {
    code: c.code,
    name: c.name,
    direction: c.direction as VatCodeDef['direction'],
    rateBps: c.rateBps,
    mechanism: c.mechanism as VatCodeDef['mechanism'],
    baseRubric: c.baseRubric as VatCodeDef['baseRubric'],
    vatRubric: c.vatRubric as VatCodeDef['vatRubric'],
    deductionRubric: c.deductionRubric as VatCodeDef['deductionRubric'],
    deductibleBps: c.deductibleBps,
    periodBasis: c.periodBasis as VatCodeDef['periodBasis'],
    requiresCustomerVatId: c.requiresCustomerVatId,
    invoiceNote: c.invoiceNote,
  };
}

async function loadBooks(tx: Tx, administrationId: string) {
  const codeRows = await tx.select().from(vatCodes).where(eq(vatCodes.administrationId, administrationId));
  const accountRows = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, administrationId)).orderBy(asc(ledgerAccounts.code));
  const country = await countryOf(tx, administrationId);
  const belgian = country === 'BE';
  const role = (r: string) => accountRows.find((a) => a.systemRole === r)?.id;
  const fallbackExpense = accountRows.find((a) => a.code === (belgian ? '619000' : '4900') && a.type === 'expense')?.id ?? accountRows.find((a) => a.type === 'expense' && !a.archivedAt)?.id;
  const prepayment = accountRows.find((a) => a.code === (belgian ? '416000' : '1190') && a.type === 'asset')?.id ?? role('suspense');
  return {
    country,
    vatPeriod: await loadVatPeriod(tx, administrationId),
    codeRows,
    codeById: new Map(codeRows.map((c) => [c.id, c])),
    codeIdByCode: new Map(codeRows.map((c) => [c.code, c.id])),
    defs: vatCodeMap(codeRows.map(toDef)),
    accountRows,
    accountById: new Map(accountRows.map((a) => [a.id, a])),
    roles: { creditors: role('creditors'), vatPayable: role('vat_payable'), vatReceivable: role('vat_receivable') },
    fallbackExpense,
    prepayment,
  };
}
type Books = Awaited<ReturnType<typeof loadBooks>>;

/** A line that counts as the supplier's category: an expense account or a fixed asset (class 0; class 2 in Belgium). */
const isCategoryAccount = (a: AccountRow | undefined, country: BookkeepingCountry) => !!a && !a.systemRole && (a.type === 'expense' || (a.type === 'asset' && a.code.startsWith(country === 'BE' ? '2' : '0')));

interface LineRow {
  description: string;
  ledgerAccountId: string;
  vatCodeId: string;
  amountCents: number | null;
  vatCents: number | null;
  foreignAmountCents: number | null;
  documentLineCount: number;
}

function coreLines(rows: readonly LineRow[], books: Books): PurchaseLineDraft[] {
  return rows.map((l) => ({
    accountId: l.ledgerAccountId,
    amountCents: l.amountCents ?? 0,
    vatCode: books.codeById.get(l.vatCodeId)?.code ?? '?',
    description: l.description || null,
    ...(l.vatCents !== null ? { vatCents: l.vatCents } : {}),
    documentLineCount: l.documentLineCount,
  }));
}

function totalsOf(rows: readonly LineRow[], books: Books): { subtotalCents: number | null; vatCents: number | null; totalCents: number | null; totalForeignCents: number | null } {
  const foreign = rows.every((l) => l.foreignAmountCents !== null) && rows.length > 0 ? rows.reduce((a, l) => a + (l.foreignAmountCents ?? 0), 0) : null;
  if (rows.length === 0 || rows.some((l) => l.amountCents === null)) return { subtotalCents: null, vatCents: null, totalCents: null, totalForeignCents: foreign };
  try {
    return { ...purchaseTotals(coreLines(rows, books), books.defs), totalForeignCents: foreign };
  } catch (e) {
    if (e instanceof StatedVatError) return { subtotalCents: null, vatCents: null, totalCents: null, totalForeignCents: foreign };
    throw e;
  }
}

async function writeLines(tx: Tx, ctx: Ctx, docId: string, rows: readonly LineRow[], books: Books) {
  await tx.delete(purchaseDocumentLines).where(and(eq(purchaseDocumentLines.administrationId, ctx.administrationId), eq(purchaseDocumentLines.purchaseDocumentId, docId)));
  if (rows.length) {
    await tx.insert(purchaseDocumentLines).values(rows.map((l, i) => ({ ...l, administrationId: ctx.administrationId, purchaseDocumentId: docId, position: i + 1 })));
  }
  const t = totalsOf(rows, books);
  await tx
    .update(purchaseDocuments)
    .set({ subtotalCents: t.subtotalCents, vatCents: t.vatCents, totalCents: t.totalCents, totalForeignCents: t.totalForeignCents })
    .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, docId)));
}

/** Proposal lines as stored rows; amounts in a foreign currency are converted when a rate is known. */
function proposalRows(lines: readonly PurchaseLineDraft[], currency: string, fxRateE6: number | null, books: Books): LineRow[] {
  return lines.map((l) => {
    const vatCodeId = books.codeIdByCode.get(l.vatCode);
    if (!vatCodeId) throw new Error(`VAT code ${l.vatCode} is missing`);
    if (currency === 'EUR') return { description: l.description ?? '', ledgerAccountId: l.accountId, vatCodeId, amountCents: l.amountCents, vatCents: l.vatCents ?? null, foreignAmountCents: null, documentLineCount: 1 };
    return {
      description: l.description ?? '',
      ledgerAccountId: l.accountId,
      vatCodeId,
      foreignAmountCents: l.amountCents,
      amountCents: fxRateE6 ? toEuroCents(l.amountCents, fxRateE6) : null,
      vatCents: l.vatCents !== undefined && fxRateE6 ? toEuroCents(l.vatCents, fxRateE6) : null,
      documentLineCount: 1,
    };
  });
}

function sameLines(a: readonly LineRow[], b: readonly LineRow[]): boolean {
  const key = (rows: readonly LineRow[]) => JSON.stringify(rows.map((l) => [l.description, l.ledgerAccountId, l.vatCodeId, l.amountCents, l.vatCents, l.foreignAmountCents, l.documentLineCount]));
  return key(a) === key(b);
}

function rememberedFor(contact: typeof contacts.$inferSelect | undefined, books: Books) {
  if (!contact?.defaultExpenseAccountId) return null;
  const codeOf = (id: string | null | undefined) => (id ? (books.codeById.get(id)?.code ?? null) : null);
  return {
    accountId: contact.defaultExpenseAccountId,
    vatCode: codeOf(contact.defaultPurchaseVatCodeId),
    accountVatCode: codeOf(books.accountById.get(contact.defaultExpenseAccountId)?.defaultVatCodeId),
  };
}

function propose(extraction: ParsedExtraction, contact: typeof contacts.$inferSelect | undefined, books: Books) {
  if (!books.fallbackExpense || !books.prepayment) throw new ServiceError('validation', 'Er is geen kostenrekening of rekening voor vooruitbetalingen in het grootboekschema.');
  return proposePurchase({ extraction, remembered: rememberedFor(contact, books), codes: books.defs, accounts: { fallbackExpense: books.fallbackExpense, prepayment: books.prepayment }, country: books.country, vatPeriod: books.vatPeriod });
}

/** Creditors balance per document, as owed to the supplier (positive). */
async function openAmounts(tx: Tx, administrationId: string, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: journalLines.purchaseDocumentId, open: sql<number>`coalesce(-sum(${journalLines.amountCents}), 0)::bigint` })
    .from(journalLines)
    .innerJoin(ledgerAccounts, and(eq(ledgerAccounts.administrationId, journalLines.administrationId), eq(ledgerAccounts.id, journalLines.ledgerAccountId)))
    .where(and(eq(journalLines.administrationId, administrationId), inArray(journalLines.purchaseDocumentId, ids), eq(ledgerAccounts.systemRole, 'creditors')))
    .groupBy(journalLines.purchaseDocumentId);
  return new Map(rows.map((r) => [r.id ?? '', Number(r.open)]));
}

function parsedResult(result: unknown, country: BookkeepingCountry): ParsedExtraction | null {
  if (result === null || result === undefined) return null;
  const r = parseStored(result, country);
  return r.ok ? r.value : null;
}

function summaryOf(d: DocRow, contactName: string | null, open: Map<string, number>, extractionStatus: string | null): PurchaseDocumentSummary {
  const openCents = d.status === 'draft' ? null : (open.get(d.id) ?? 0);
  return {
    id: d.id,
    status: d.status as PurchaseDocumentSummary['status'],
    contactId: d.contactId,
    contactName,
    invoiceNumber: d.invoiceNumber,
    invoiceDate: d.invoiceDate,
    description: d.description,
    currency: d.currency,
    totalCents: d.totalCents,
    openCents,
    paid: d.status === 'booked' && openCents === 0 && (d.totalCents ?? 0) !== 0 && d.importTreatment !== 'unsettled',
    documentId: d.documentId,
    extractionStatus: extractionStatus as PurchaseDocumentSummary['extractionStatus'],
    createdAt: d.createdAt.toISOString(),
    isImported: d.isImported,
    importTreatment: d.importTreatment as PurchaseDocumentSummary['importTreatment'],
  };
}

/** Other documents of the same supplier that may be this document (B71). A booked document is only compared with booked ones. */
async function duplicatesOf(tx: Tx, ctx: Ctx, d: DocRow) {
  if (!d.contactId || d.status === 'reversed') return [];
  const others = await tx
    .select({
      id: purchaseDocuments.id,
      status: purchaseDocuments.status,
      invoiceNumber: purchaseDocuments.invoiceNumber,
      invoiceDate: purchaseDocuments.invoiceDate,
      currency: purchaseDocuments.currency,
      totalCents: purchaseDocuments.totalCents,
      totalForeignCents: purchaseDocuments.totalForeignCents,
    })
    .from(purchaseDocuments)
    .where(
      and(
        eq(purchaseDocuments.administrationId, ctx.administrationId),
        eq(purchaseDocuments.contactId, d.contactId),
        ne(purchaseDocuments.id, d.id),
        inArray(purchaseDocuments.status, d.status === 'draft' ? ['draft', 'booked'] : ['booked']),
      ),
    )
    .orderBy(asc(purchaseDocuments.createdAt));
  const candidate = (x: (typeof others)[number]) => ({ ...x, status: x.status as PurchaseDocumentSummary['status'] });
  return findPurchaseDuplicates(candidate(d), others.map(candidate));
}

/** A payment of this document that is already booked as costs, by a booking rule or directly (B71). */
async function directPaymentOf(tx: Tx, ctx: Ctx, d: Pick<DocRow, 'contactId' | 'invoiceNumber' | 'invoiceDate' | 'dueDate' | 'totalCents' | 'status' | 'extractionId' | 'documentId'>, supplierName: string | null, { vatPeriod, country }: { vatPeriod: VatPeriod; country: BookkeepingCountry }, hasVat: boolean): Promise<{ payment: DirectPayment; warning: PurchaseWarning } | null> {
  if (!d.invoiceDate) return null;
  const { locks, isClosed, isFinal, takesCorrection } = await closedPeriods(tx, ctx);
  // A document from a closed quarter gets a later date to be booked. Its own date must still find the payment.
  const [ext] = d.extractionId && locks > 0
    ? await tx.select({ status: extractions.status, result: extractions.result }).from(extractions).where(and(eq(extractions.administrationId, ctx.administrationId), eq(extractions.id, d.extractionId)))
    : [];
  const readDate = ext?.status === 'succeeded' ? (parsedResult(ext.result, country)?.invoiceDate ?? null) : null;
  const closedDate = readDate && readDate < d.invoiceDate && isClosed(readDate) ? readDate : null;
  const { from } = directPaymentWindow(closedDate ?? d.invoiceDate);
  const { to } = directPaymentWindow(d.invoiceDate);
  // This very file was added to a payment (BE73): then there is nothing to guess.
  const known = d.documentId ? await paymentWithFile(tx, ctx, d.documentId) : null;
  const linked = known && (await directlyBooked(tx, ctx, 'costs', known.date, known.date)).find((p) => p.id === known.id);
  const payments = linked ? [linked] : await directlyBooked(tx, ctx, 'costs', from, to);
  if (payments.length === 0) return null;
  const payment = linked || findDirectPayment({ ...d, closedDate, supplierName, supplierIbans: await ibansOf(tx, ctx, d.contactId) }, payments);
  if (!payment) return null;
  const booked = d.status === 'booked';
  // As long as the year is open, a booking in a closed VAT quarter can still be reversed: without VAT, or as a
  // correction on a return that was closed here (B28, B254).
  const periodClosed = isFinal(payment.bookingDate, payment.hasVat);
  // The same goes for the document, unless a manual entry on its date must take out VAT.
  const documentPeriodClosed = isFinal(d.invoiceDate, hasVat || (periodClosed && payment.hasVat));
  // The VAT that the manual entry takes out: of the document's quarter, or of the payment's when it comes later. A
  // draft that still has to get a date in an open period corrects nothing.
  const vatDate = !documentPeriodClosed ? d.invoiceDate : booked ? payment.bookingDate : null;
  const corrects = payment.hasVat && vatDate && takesCorrection(vatDate) ? quarterRef(quarterOf(vatDate)) : null;
  return { payment, warning: directPaymentWarning(payment, { booked, periodClosed, documentPeriodClosed, withVat: vatPeriod !== 'none', belgian: country === 'BE', corrects }) };
}

/** Booking refused because this supplier's invoice number is already booked, or its payment is already booked as costs; `confirmDuplicate` books anyway. */
export class DuplicatePurchaseError extends ServiceError {
  constructor(public readonly duplicates: PurchaseWarning[]) {
    super('conflict', duplicates.map((w) => w.message).join(' '), duplicates);
  }
}

type EntryRow = typeof journalEntries.$inferSelect;

/** The entry that booked a document, whether it has VAT for a return, and its reversal. */
async function bookingOf(tx: Tx, ctx: Ctx, id: string): Promise<{ entry: EntryRow; hasVat: boolean; reversal: EntryRow | null } | null> {
  const entries = await tx
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.purchaseDocumentId, id), eq(journalEntries.sourceType, 'purchase_document')));
  const entry = entries.find((e) => !e.reversesEntryId);
  if (!entry) return null;
  return { entry, hasVat: (await vatOfEntry(tx, ctx, entry.id)) === 'return', reversal: entries.find((e) => e.reversesEntryId === entry.id) ?? null };
}

/** The VAT dates of the document that a draft replaces and of its reversal. Null without one, or without VAT. */
async function replacedVatDates(tx: Tx, ctx: Ctx, d: Pick<DocRow, 'replacesId'>): Promise<{ vatDate: string; reversalVatDate: string; correction: { belongs: QuarterRef; corrected: QuarterRef; undone: { reopened: boolean } | null } | null } | null> {
  const booked = d.replacesId ? await bookingOf(tx, ctx, d.replacesId) : null;
  if (!booked?.hasVat || !booked.reversal) return null;
  const corrected = await correctedQuarterOf(tx, ctx.administrationId, booked.reversal.id);
  // The document can itself have been a correction (B254).
  const belongs = (await correctedQuarterOf(tx, ctx.administrationId, booked.entry.id)) ?? quarterRef(quarterOf(booked.entry.vatDate));
  return { vatDate: booked.entry.vatDate, reversalVatDate: booked.reversal.vatDate, correction: corrected && { belongs, corrected, undone: await undoneCorrection(tx, ctx.administrationId, booked.entry.id, booked.reversal.id) } };
}

/** The booking of a document: its totals, journal lines and the VAT date by the ordinary rules. Null while a date, amount, rate or account is missing. */
function buildBooking(d: Pick<DocRow, 'invoiceDate' | 'deliveryDate' | 'currency' | 'fxRateE6'>, rows: readonly LineRow[], books: Books) {
  const { creditors, vatPayable, vatReceivable } = books.roles;
  if (!creditors || !vatPayable || !vatReceivable || !d.invoiceDate || (d.currency !== 'EUR' && !d.fxRateE6)) return null;
  if (rows.length === 0 || rows.some((l) => l.amountCents === null)) return null;
  const lines = coreLines(rows, books);
  const totals = purchaseTotals(lines, books.defs);
  const entryLines = buildSignedPurchaseEntry({ lines, codes: books.defs, accounts: { creditors, vatPayable, vatReceivable } });
  const vatDate = purchaseVatDate({ invoiceDate: d.invoiceDate, deliveryDate: d.deliveryDate, vatCodes: lines.map((l) => l.vatCode), codes: books.defs, creditNote: books.country === 'NL' && totals.totalCents < 0 });
  return { invoiceDate: d.invoiceDate, lines, totals, entryLines, vatDate };
}

/** The closed quarter that a draft would correct if it were booked now (B250). A supplier that is still missing changes nothing about that. */
async function draftCorrects(tx: Tx, ctx: Ctx, d: DocRow, rows: readonly LineRow[], books: Books): Promise<QuarterRef | null> {
  let booking: ReturnType<typeof buildBooking>;
  try {
    booking = buildBooking(d, rows, books);
  } catch {
    // The amounts or dates cannot be booked as they are; booking says why.
    return null;
  }
  return booking && expectedCorrection(tx, ctx, { vatDate: booking.vatDate, bookingDate: booking.invoiceDate, lines: booking.entryLines });
}

async function loadView(tx: Tx, ctx: Ctx, id: string): Promise<PurchaseDocument> {
  const [d] = await tx.select().from(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, id)));
  if (!d) throw notFound('Inkoopstuk');
  const books = await loadBooks(tx, ctx.administrationId);
  const contact = d.contactId ? (await tx.select().from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, d.contactId))))[0] : undefined;
  const lineRows = await tx
    .select()
    .from(purchaseDocumentLines)
    .where(and(eq(purchaseDocumentLines.administrationId, ctx.administrationId), eq(purchaseDocumentLines.purchaseDocumentId, id)))
    .orderBy(asc(purchaseDocumentLines.position));
  const ext = d.extractionId ? (await tx.select().from(extractions).where(and(eq(extractions.administrationId, ctx.administrationId), eq(extractions.id, d.extractionId))))[0] : undefined;
  const entries = await tx
    .select({ id: journalEntries.id, sourceType: journalEntries.sourceType, reversesEntryId: journalEntries.reversesEntryId })
    .from(journalEntries)
    .where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.purchaseDocumentId, id)))
    .orderBy(asc(journalEntries.entryNo));
  const [replacement] = await tx.select({ id: purchaseDocuments.id }).from(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.replacesId, id)));
  const [preview] = d.documentId
    ? await tx.select({ id: documents.id }).from(documents).where(and(eq(documents.administrationId, ctx.administrationId), eq(documents.derivedFromDocumentId, d.documentId))).orderBy(asc(documents.createdAt), asc(documents.id)).limit(1)
    : [];
  const open = await openAmounts(tx, ctx.administrationId, [id]);
  const parsed = ext?.status === 'succeeded' ? parsedResult(ext.result, books.country) : null;

  const warnings: PurchaseWarning[] = [];
  if (parsed) {
    const fromProposal = propose(parsed, contact, books).warnings.filter((w) => (w.code === 'incomplete_reading' && d.status === 'draft') || ['check_vat_category', 'other_buyer', 'prepayment_settled', 'foreign_vat', 'unknown_rate', 'vat_not_found', 'import_of_goods'].includes(w.code));
    warnings.push(...fromProposal);
  }
  const lines = lineRows.map((l) => ({
    id: l.id,
    position: l.position,
    description: l.description,
    ledgerAccountId: l.ledgerAccountId,
    vatCodeId: l.vatCodeId,
    vatCode: books.codeById.get(l.vatCodeId)?.code ?? '?',
    amountCents: l.amountCents,
    vatCents: l.vatCents,
    foreignAmountCents: l.foreignAmountCents,
    documentLineCount: l.documentLineCount,
  }));
  if (d.status === 'draft' && lineRows.length > 0 && d.totalCents === null && lineRows.every((l) => l.amountCents !== null)) {
    try {
      purchaseTotals(coreLines(lineRows, books), books.defs);
    } catch (e) {
      if (e instanceof StatedVatError) warnings.push({ code: 'totals_mismatch', message: statedVatText(e) });
    }
  }
  if (parsed && parsed.totalCents !== null && d.currency === 'EUR' && parsed.currency === 'EUR' && d.totalCents !== null) {
    const expected = parsed.documentType === 'credit_note' ? -Math.abs(parsed.amountDueCents ?? parsed.totalCents) : (parsed.amountDueCents ?? parsed.totalCents);
    if (expected !== 0 && expected !== d.totalCents) {
      warnings.push({ code: 'totals_mismatch', message: 'Het totaal van de regels wijkt af van het totaal op het stuk. Controleer de bedragen.' });
    }
  }
  if (d.currency !== 'EUR' && !d.fxRateE6) {
    warnings.push({ code: 'foreign_currency', message: `De bedragen staan in ${d.currency}. Vul de koers in: de ECB-koers of de laatst bekende verkoopkoers op de ${books.vatPeriod === 'none' ? 'factuurdatum' : 'btw-datum'} (B24).` });
  }
  if (books.vatPeriod === 'none') {
    const w = separateReturnWarning({ countries: [contact?.countryCode, parsed?.supplier.countryCode], vatTreatment: parsed?.vatTreatment ?? null, supplyType: parsed?.supplyType ?? 'unknown' });
    if (w && d.status !== 'reversed' && !d.isImported) warnings.push(w);
  } else {
    warnings.push(...purchaseWarnings({ totalCents: d.totalCents ?? 0, customerDetailsOnDocument: d.customerDetailsOnDocument }, books.country));
  }
  if (d.status === 'draft' || (d.status === 'booked' && (open.get(id) ?? 0) !== 0)) {
    const paid = await directPaymentOf(tx, ctx, d, contact?.companyName ?? parsed?.supplier.name ?? null, books, lineRows.length === 0 || lineRows.some((l) => books.codeById.get(l.vatCodeId)?.mechanism !== 'none'));
    if (paid) warnings.push(paid.warning);
  }
  warnings.push(...(await duplicatesOf(tx, ctx, d)).map(duplicateWarning));
  const replaced = d.status === 'draft' ? await replacedVatDates(tx, ctx, d) : null;
  const correction = replaced?.correction;
  const reversedCorrection = correction && (correction.undone ? undoneCorrectionText(correction.corrected, correction.undone.reopened) : correctedReversalText(correction.belongs, correction.corrected));
  const moved =
    replaced &&
    (books.country === 'BE'
      ? (await vatPeriodOn(tx, ctx, replaced.vatDate)).start !== (await vatPeriodOn(tx, ctx, replaced.reversalVatDate)).start && BELGIAN_REPLACED_TEXT
      : (reversedCorrection ?? movedReversalText(replaced.vatDate, replaced.reversalVatDate)));
  if (moved) warnings.push({ code: 'replaces_filed_document', message: moved });
  const booked = d.status === 'booked' && !d.isImported ? await bookingOf(tx, ctx, id) : null;

  const booking = entries.find((e) => e.sourceType === 'purchase_document' && !e.reversesEntryId);
  const reversedPayments = new Set(entries.filter((e) => e.reversesEntryId).map((e) => e.reversesEntryId));
  return purchaseDocumentSchema.parse({
    ...summaryOf(d, contact?.companyName ?? null, open, ext?.status ?? null),
    deliveryDate: d.deliveryDate,
    dueDate: d.dueDate,
    totalForeignCents: d.totalForeignCents,
    fxRateE6: d.fxRateE6,
    subtotalCents: d.subtotalCents,
    vatCents: d.vatCents,
    customerDetailsOnDocument: d.customerDetailsOnDocument,
    previewDocumentId: preview?.id ?? null,
    replacesId: d.replacesId,
    replacedById: replacement?.id ?? null,
    bookedAt: d.bookedAt?.toISOString() ?? null,
    journalEntryId: booking?.id ?? null,
    correctsQuarter: d.status === 'draft' ? await draftCorrects(tx, ctx, d, lineRows, books) : await correctedQuarterOf(tx, ctx.administrationId, booking?.id ?? null),
    reversal: booked && (await reversalOf(tx, ctx, booked.entry, 'stuk')),
    reversalCorrectsQuarter: await correctedQuarterOf(tx, ctx.administrationId, entries.find((e) => booking && e.reversesEntryId === booking.id)?.id ?? null),
    privatePaymentEntryIds: entries.filter((e) => e.sourceType === 'private_payment' && !e.reversesEntryId && !reversedPayments.has(e.id)).map((e) => e.id),
    lines,
    extraction: ext
      ? {
          id: ext.id,
          status: ext.status,
          model: ext.answeredModel ?? ext.model,
          error: ext.error,
          supplier: parsed?.supplier ?? null,
          documentType: parsed?.documentType ?? null,
          totalCents: parsed && !(parsed.local && parsed.totalCents === 0) ? (parsed.amountDueCents ?? parsed.totalCents) : null,
          currency: parsed?.currency ?? null,
        }
      : null,
    warnings,
  });
}

async function lockDraft(tx: Tx, ctx: Ctx, id: string): Promise<DocRow> {
  const [d] = await tx.select().from(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, id))).for('update');
  if (!d) throw notFound('Inkoopstuk');
  if (d.status !== 'draft') throw new ServiceError('validation', 'Een geboekt inkoopstuk kan niet meer worden gewijzigd; tegenboeken maakt een nieuw concept.');
  return d;
}

function mapCoreError(e: unknown): never {
  if (e instanceof StatedVatError) throw new ServiceError('validation', statedVatText(e), e.message);
  if (e instanceof UnbalancedEntryError) throw new ServiceError('validation', 'Het inkoopstuk heeft geen bedragen om te boeken.', e.errors);
  throw e;
}

// ===== Read =====

export const listPurchaseDocumentsInput = z
  .object({
    limit: z.number().int().min(1).max(100).default(100),
    cursor: z.uuid().optional(),
    status: z.enum(['draft', 'booked', 'reversed']).optional(),
  })
  .strict();

/** Newest first; `cursor` is the id of the last item of the previous page. */
export async function listPurchaseDocuments(ctx: Ctx, input: z.input<typeof listPurchaseDocumentsInput> = {}): Promise<{ items: PurchaseDocumentSummary[]; nextCursor: string | null }> {
  const q = parseInput(listPurchaseDocumentsInput, input);
  return read(ctx, async (tx) => {
    const rows = await tx
      .select({ d: purchaseDocuments, contactName: contacts.companyName, extractionStatus: extractions.status })
      .from(purchaseDocuments)
      .leftJoin(contacts, and(eq(contacts.administrationId, purchaseDocuments.administrationId), eq(contacts.id, purchaseDocuments.contactId)))
      .leftJoin(extractions, and(eq(extractions.administrationId, purchaseDocuments.administrationId), eq(extractions.id, purchaseDocuments.extractionId)))
      .where(
        and(
          eq(purchaseDocuments.administrationId, ctx.administrationId),
          q.status ? eq(purchaseDocuments.status, q.status) : undefined,
          q.cursor ? lt(purchaseDocuments.id, q.cursor) : undefined,
        ),
      )
      .orderBy(desc(purchaseDocuments.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const open = await openAmounts(tx, ctx.administrationId, page.filter((r) => r.d.status !== 'draft').map((r) => r.d.id));
    return {
      items: page.map((r) => summaryOf(r.d, r.contactName, open, r.extractionStatus)),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.d.id ?? null) : null,
    };
  });
}

export async function getPurchaseDocument(ctx: Ctx, id: string): Promise<PurchaseDocument> {
  const pid = parseInput(z.uuid(), id);
  return read(ctx, (tx) => loadView(tx, ctx, pid));
}

// ===== Upload and extraction =====

export const uploadPurchaseDocumentInput = z
  .object({
    filename: z.string().trim().min(1).max(255),
    bytes: z.instanceof(Uint8Array),
    /** Run the extraction right after the upload (default). 'free': only an e-invoice; the rest waits for a batch with a limit (BE83). */
    extract: z.union([z.boolean(), z.literal('free')]).default(true),
    idempotencyKey,
  })
  .strict();

/**
 * Stores a receipt or purchase invoice (pdf, photo or e-invoice) and creates a draft. The same bytes give the
 * same document and the same draft. A HEIC photo is kept and converted to JPEG. Then the draft is filled with a
 * proposal; nothing is booked. An e-invoice is always read here. A pdf or photo goes to the AI, if one is set up;
 * otherwise the app reads the text in a pdf, and a scan or photo with OCR. What cannot be read has no extraction:
 * the user fills it in. In a Belgian administration the app always reads first, and AI only adds to it (BE49).
 */
export async function uploadPurchaseDocument(ctx: Ctx, input: z.input<typeof uploadPurchaseDocumentInput>): Promise<PurchaseDocument & { duplicate: boolean }> {
  const { idempotencyKey: key, extract: wanted, ...data } = parseInput(uploadPurchaseDocumentInput, input);
  // Waiting for a batch only exists in a Belgian administration.
  const extract = wanted === 'free' && (await getBookkeepingCountry(ctx)) !== 'BE' ? true : wanted;
  if (data.bytes.byteLength > MAX_UPLOAD_BYTES) throw new ServiceError('validation', 'Het bestand is groter dan 20 MB.');
  limitUploads(ctx);
  const out = await inUploadTurn(ctx, () => storePurchaseFile(ctx, data, extract !== false, key));
  // Past the limit the file is kept and waits as 'Wordt uitgelezen', to be read later or filled in by hand.
  if (extract && !out.duplicate && (out.reading || out.readsHere || (extract === true && out.takesTurn && !extractionWait(ctx)))) await runExtraction(ctx, out.id, out.reading);
  return { ...(await getPurchaseDocument(ctx, out.id)), duplicate: out.duplicate };
}

/** One at a time for everybody, because of the memory it takes. */
async function convertPhoto(bytes: Uint8Array): Promise<Uint8Array> {
  try {
    return await inTurn('convert-photo', 1, () => heicToJpeg(bytes), 20);
  } catch (e) {
    if (e instanceof PhotoError) throw new ServiceError('validation', e.message);
    if (e instanceof BusyError) throw new ServiceError('rate_limited', e.message);
    throw e;
  }
}

/** What the app read by itself: an e-invoice or the text of a pdf (fase 17), or a scan or photo with OCR (BE49). */
type OwnReading = Reading | StoredLocal;

interface StoredFile {
  id: string;
  duplicate: boolean;
  /** Already read while the file was stored. */
  reading: OwnReading | null;
  /** Reading it still has to happen, without AI and at no cost. */
  readsHere?: boolean;
  /** Reading it still has to happen and counts for the limit: AI, or OCR in a Belgian administration. */
  takesTurn: boolean;
}

async function storePurchaseFile(ctx: Ctx, data: { filename: string; bytes: Uint8Array }, extract: boolean, key: string | undefined): Promise<StoredFile> {
  await requirePermission(ctx, 'purchase_document.upload');
  // An e-invoice in UBL only in a Belgian administration (BE29).
  const ubl = looksLikeXml(data.bytes) && (await getBookkeepingCountry(ctx)) === 'BE' ? readBelgianUbl(data.bytes) : null;
  if (ubl) return storeUbl(ctx, data, key, ubl);
  const type = detectUploadType(data.bytes);
  if (!type) throw new ServiceError('validation', 'Upload een pdf, een foto (jpeg, png, webp of heic) of een e-factuur (UBL, xml).');
  const jpeg = type === 'image/heic' ? await convertPhoto(data.bytes) : null;
  const country = await getBookkeepingCountry(ctx);
  // A Belgian document is read after it is stored: here first, and by AI for what is missing (BE47).
  const belgian = country === 'BE' && localReadingFirst();
  const ai = belgian || type === 'application/xml' ? null : getExtractor((await getLegalFormProfile(ctx)).words.buyer, country, await savedAi(ctx));
  const local = !belgian && !ai && isLocalType(type) ? { type, ...(await readLocally(ctx, data.bytes, type)) } : null;
  // What nothing can read has no extraction, so it also has nothing that failed. When it is too busy it waits as 'Wordt uitgelezen'.
  const scan = belgian || ai || type === 'application/xml' || local?.answer || local?.busy ? null : await readScan(ctx, jpeg ?? data.bytes, jpeg ? 'image/jpeg' : type);
  const extractor =
    ai ??
    (belgian || scan ? { model: LOCAL_MODEL, promptVersion: LOCAL_VERSION } : local && (local.answer || local.busy) ? { model: LOCAL_READERS[local.type], promptVersion: READER_VERSION } : null);
  const sha256 = createHash('sha256').update(data.bytes).digest('hex');
  const stored = await mutate<{ id: string; duplicate: boolean }>(ctx, { action: 'purchase_document.upload', entityType: 'purchase_document', input: { sha256, filename: data.filename }, idempotencyKey: key }, async (tx) => {
    const base = data.filename.replace(/\.[^.]*$/, '') || 'bon';
    const original = await storeDocument(tx, ctx, { kind: 'purchase', filename: `${base}.${UPLOAD_EXTENSIONS[type]}`, mimeType: type, bytes: data.bytes });
    let extractDocId = original.id;
    if (jpeg) extractDocId = (await storeDocument(tx, ctx, { kind: 'purchase', filename: `${base}.jpg`, mimeType: 'image/jpeg', bytes: jpeg, derivedFromDocumentId: original.id })).id;
    const inside = local?.pdf ? await storeDocument(tx, ctx, { kind: 'purchase', filename: `${base}.pdf`, mimeType: 'application/pdf', bytes: local.pdf, derivedFromDocumentId: original.id }) : null;
    return draftFor(tx, ctx, { documentId: original.id, insideId: inside?.id, extractDocumentId: extractDocId, filename: data.filename, extractor });
  });
  return { ...stored, reading: extract ? (local?.answer ?? scan) : null, takesTurn: ai !== null || belgian };
}

/** The draft with its pending extraction, if something can read it, or the draft that this file already has. */
async function draftFor(tx: Tx, ctx: Ctx, f: { documentId: string; insideId?: string; extractDocumentId: string; filename: string; extractor: { model: string; promptVersion: string } | null }) {
  // The pdf from an e-invoice and that e-invoice are the same purchase, whichever came first.
  const [source] = await tx.select({ id: documents.derivedFromDocumentId }).from(documents).where(and(eq(documents.administrationId, ctx.administrationId), eq(documents.id, f.documentId)));
  const sameFile = [f.documentId, source?.id, f.insideId].filter((x): x is string => !!x);
  const [existing] = await tx
    .select({ id: purchaseDocuments.id })
    .from(purchaseDocuments)
    .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), inArray(purchaseDocuments.documentId, sameFile), ne(purchaseDocuments.status, 'reversed')));
  if (existing) return { result: { id: existing.id, duplicate: true }, entityId: existing.id, summary: { duplicate: true, documentId: f.documentId } };
  const [ext] = f.extractor
    ? await tx
        .insert(extractions)
        .values({ administrationId: ctx.administrationId, documentId: f.extractDocumentId, model: f.extractor.model, promptVersion: f.extractor.promptVersion })
        .returning({ id: extractions.id })
    : [];
  const [doc] = await tx
    .insert(purchaseDocuments)
    .values({ administrationId: ctx.administrationId, documentId: f.documentId, extractionId: ext?.id ?? null })
    .returning({ id: purchaseDocuments.id });
  return { result: { id: doc!.id, duplicate: false }, entityId: doc!.id, summary: { documentId: f.documentId, filename: f.filename } };
}

function readBelgianUbl(bytes: Uint8Array): ParsedUbl {
  try {
    return parseUbl(bytes);
  } catch (e) {
    if (e instanceof UblError) throw new ServiceError('validation', e.message);
    throw e;
  }
}

/** Stores an e-invoice, with the pdf inside it as the preview. An invoice of this administration itself is no purchase. */
async function storeUbl(ctx: Ctx, data: { filename: string; bytes: Uint8Array }, key: string | undefined, ubl: ParsedUbl): Promise<StoredFile> {
  const sha256 = createHash('sha256').update(data.bytes).digest('hex');
  const stored = await mutate<{ id: string; duplicate: boolean }>(ctx, { action: 'purchase_document.upload', entityType: 'purchase_document', input: { sha256, filename: data.filename }, idempotencyKey: key }, async (tx) => {
    if (isSameParty(ubl.invoice.supplier, await ownNumbers(tx, ctx))) throw new ServiceError('validation', 'Dit is een e-factuur van je eigen onderneming, dus een verkoop en geen inkoop.');
    const base = data.filename.replace(/\.[^.]*$/, '') || 'e-factuur';
    const original = await storeDocument(tx, ctx, { kind: 'purchase', filename: `${base}.xml`, mimeType: 'application/xml', bytes: data.bytes });
    const inside = ubl.pdf ? await storeDocument(tx, ctx, { kind: 'purchase', filename: `${ubl.pdf.filename.replace(/\.[^.]*$/, '') || base}.pdf`, mimeType: 'application/pdf', bytes: ubl.pdf.bytes, derivedFromDocumentId: original.id }) : null;
    return draftFor(tx, ctx, { documentId: original.id, insideId: inside?.id, extractDocumentId: original.id, filename: data.filename, extractor: { model: UBL_MODEL, promptVersion: UBL_VERSION } });
  });
  return { ...stored, reading: null, readsHere: true, takesTurn: false };
}

async function ownNumbers(tx: Tx, ctx: Ctx) {
  const [a] = await tx.select({ vatId: administrations.vatId, enterpriseNumber: administrations.enterpriseNumber }).from(administrations).where(eq(administrations.id, ctx.administrationId));
  return a ?? { vatId: null, enterpriseNumber: null };
}

/**
 * Runs the pending extraction of a draft and fills the draft with the proposal (supplier match,
 * fields, lines with the remembered category). A refused answer becomes a failed extraction and
 * leaves the draft empty. Only the extraction and the draft change; no journal entry.
 */
export async function extractPurchaseDocument(ctx: Ctx, input: { id: string }): Promise<PurchaseDocument> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  await requirePermission(ctx, 'purchase_document.extract');
  const xml = await read(ctx, async (tx) => {
    const [d] = await tx.select({ type: documents.mimeType }).from(purchaseDocuments).innerJoin(documents, and(eq(documents.administrationId, purchaseDocuments.administrationId), eq(documents.id, purchaseDocuments.documentId))).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, id)));
    return d?.type === 'application/xml';
  });
  const country = await getBookkeepingCountry(ctx);
  const wait = !xml && (country === 'BE' || getExtractor((await getLegalFormProfile(ctx)).words.buyer, country, await savedAi(ctx))) ? extractionWait(ctx) : 0;
  if (wait) throw new ServiceError('rate_limited', `Er zijn te veel bonnen achter elkaar uitgelezen. Probeer het over ${Math.ceil(wait / 60)} minuten opnieuw of vul de gegevens zelf in.`);
  return runExtraction(ctx, id);
}

/** Counts one extraction by an AI, or by OCR in a Belgian administration. That costs money or computing time, so there is a limit per administration. */
function extractionWait(ctx: Ctx): number {
  return consume('extractionHour', ctx.administrationId) || consume('extractionDay', ctx.administrationId);
}

/** Receipts being read at this moment. One process serves the app, so asking twice does not pay twice. */
const extracting = new Map<string, Promise<void>>();

/** Asks the AI, or throws AiHeld when it may not be asked now: the document then keeps waiting (BE83). */
export type AiGate = (extractor: Extractor, input: ExtractorInput) => Promise<ExtractorOutput>;
export class AiHeld extends Error {}

/** Reads one waiting document of a batch. Every request to the AI goes through the gate. */
export async function extractThroughGate(ctx: Ctx, id: string, gate: AiGate): Promise<PurchaseDocument> {
  await requirePermission(ctx, 'purchase_document.extract');
  return runExtraction(ctx, id, null, gate);
}

async function runExtraction(ctx: Ctx, id: string, reading: OwnReading | null = null, gate?: AiGate): Promise<PurchaseDocument> {
  const key = `${ctx.administrationId} ${id}`;
  let busy = extracting.get(key);
  if (!busy) {
    busy = extractOnce(ctx, id, reading, gate).finally(() => extracting.delete(key));
    extracting.set(key, busy);
  }
  await busy;
  return getPurchaseDocument(ctx, id);
}

type Outcome = { ok: true; raw: unknown; parsed: ParsedExtraction } | { ok: false; error: string };

const failed = (e: unknown): Outcome => ({ ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 1000) });
const localOutcome = (r: StoredLocal, country: BookkeepingCountry): Outcome => ({ ok: true, raw: r, parsed: localExtraction(r, country) });

/** What a reading without AI must know: who the buyer is, and which suppliers are known. */
async function readerContext(tx: Tx, ctx: Ctx, country: BookkeepingCountry): Promise<ReaderContext> {
  const [a] = await tx.select().from(administrations).where(eq(administrations.id, ctx.administrationId));
  if (!a) throw notFound('Administratie');
  const known = await tx.select({ companyName: contacts.companyName }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), isNull(contacts.archivedAt)));
  return { country, own: { names: [a.name, a.legalName], vatId: a.vatId, number: country === 'BE' ? a.enterpriseNumber : a.kvkNumber, iban: a.iban, postalCode: a.postalCode }, contacts: known };
}

/** A scan or photo of a Dutch administration without AI. Null when OCR finds nothing, or is not installed: the user fills it in. */
async function readScan(ctx: Ctx, bytes: Uint8Array, mimeType: string): Promise<StoredLocal | null> {
  const context = await read(ctx, (tx) => readerContext(tx, ctx, 'NL'));
  return readOnThisComputer(bytes, mimeType, context).catch(() => null);
}

/** Any stored result of a reading, by the app itself or by an AI. */
function parseStored(result: unknown, country: BookkeepingCountry): ExtractionParseResult {
  const local = storedLocalSchema.safeParse(result);
  if (local.success) return { ok: true, value: localExtraction(local.data, country) };
  if (country !== 'BE') return parseReading(result);
  const ubl = storedUblSchema.safeParse(result);
  return ubl.success ? { ok: true, value: ublExtraction(ubl.data) } : parseExtraction(result, country);
}

/** Where to pay the supplier and with what reference, as read from the document; null when it does not say (BE92). */
export function payeeOf(result: unknown, country: BookkeepingCountry): { iban: string | null; reference: string | null } {
  const own = storedLocalSchema.safeParse(result);
  const stored = own.success ? own : storedUblSchema.safeParse(result);
  return { iban: parsedResult(result, country)?.supplier.iban ?? null, reference: stored.success ? (stored.data.paymentReference ?? null) : null };
}

const outcomeOf = (raw: unknown, parsed: ExtractionParseResult): Outcome => (parsed.ok ? { ok: true, raw, parsed: parsed.value } : { ok: false, error: `Antwoord voldoet niet aan het schema: ${parsed.error}` });

/** `reading` is what the app already read while it stored the file. */
async function extractOnce(ctx: Ctx, id: string, reading: OwnReading | null, gate?: AiGate): Promise<void> {
  const pending = await read(ctx, async (tx) => {
    const [d] = await tx.select().from(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, id)));
    if (!d) throw notFound('Inkoopstuk');
    if (!d.extractionId) return null;
    const [e] = await tx.select().from(extractions).where(and(eq(extractions.administrationId, ctx.administrationId), eq(extractions.id, d.extractionId)));
    return e?.status === 'pending' ? e : null;
  });
  if (!pending) return;

  const country = await getBookkeepingCountry(ctx);
  let outcome: Outcome;
  let answeredModel: string | null = null;
  let tokens: { input: number | null; output: number | null } = { input: null, output: null };
  /** Set when AI read the document after the local reading fell short: that answer gets its own row. */
  let ai: { model: string; promptVersion: string } | null = null;
  let local: StoredLocal | null = null;
  try {
    if (reading) outcome = outcomeOf(reading, parseStored(reading, country));
    else {
      const file = await readDocument(ctx, pending.documentId);
      if (pending.model === UBL_MODEL) {
        const { invoice } = parseUbl(file.bytes);
        const raw = { ...invoice, otherBuyer: isSameParty(invoice.buyer, await read(ctx, (tx) => ownNumbers(tx, ctx))) === false };
        outcome = { ok: true, raw, parsed: ublExtraction(raw) };
      } else if (country !== 'BE') {
        const type = file.meta.mimeType;
        const extractor = type === 'application/xml' ? null : getExtractor((await getLegalFormProfile(ctx)).words.buyer, country, await savedAi(ctx));
        if (extractor) {
          const res = await extractor.extract(await prepareForExtraction(file.bytes, type));
          answeredModel = res.model;
          tokens = { input: res.inputTokens, output: res.outputTokens };
          outcome = outcomeOf(res.raw, parseExtraction(res.raw));
        } else {
          // The file waited for its turn, or for an AI that is no longer set up.
          const own = isLocalType(type) ? await readLocally(ctx, file.bytes, type) : null;
          // Too busy again: it keeps waiting.
          if (own?.busy) return;
          const raw = own?.answer ?? (type === 'application/xml' ? null : await readScan(ctx, file.bytes, type));
          if (raw === null) throw new Error('er staat geen tekst in die Daelder zelf kan lezen');
          answeredModel = own?.answer && isLocalType(type) ? LOCAL_READERS[type] : LOCAL_MODEL;
          outcome = outcomeOf(raw, parseStored(raw, country));
        }
      } else {
        let localError: unknown = null;
        const saved = await savedAi(ctx);
        const hasAi = extractionConfigured(saved);
        if (localReadingFirst()) {
          const context = await read(ctx, (tx) => readerContext(tx, ctx, country));
          local = await readOnThisComputer(file.bytes, file.meta.mimeType, context).catch((e: unknown) => {
            localError = e;
            return null;
          });
        }
        if (local && (local.certain || !hasAi)) outcome = localOutcome(local, country);
        else if (localError && !hasAi) throw localError;
        else {
          try {
            const extractor = getExtractor((await getLegalFormProfile(ctx)).words.buyer, country, saved);
            if (!extractor) throw new Error('er is geen AI ingesteld');
            if (pending.model === LOCAL_MODEL) ai = { model: extractor.model, promptVersion: extractor.promptVersion };
            const prepared = await prepareForExtraction(file.bytes, file.meta.mimeType);
            const res = await (gate ? gate(extractor, prepared) : extractor.extract(prepared));
            answeredModel = res.model;
            tokens = { input: res.inputTokens, output: res.outputTokens };
            outcome = outcomeOf(res.raw, parseExtraction(res.raw, country));
          } catch (e) {
            if (e instanceof AiHeld) throw e;
            outcome = failed(e);
          }
          // AI is an extra: when it fails, what was read here still counts.
          if (!outcome.ok && local) {
            outcome = localOutcome({ ...local, aiError: outcome.error.slice(0, 200) }, country);
            ai = null;
            answeredModel = null;
          }
        }
      }
    }
  } catch (e) {
    if (e instanceof AiHeld) return;
    outcome = failed(e);
  }

  await mutate(ctx, { action: 'purchase_document.extract', entityType: 'purchase_document', input: { id, extractionId: pending.id } }, async (tx) => {
    let extractionId = pending.id;
    const finished = {
      status: outcome.ok ? 'succeeded' : 'failed',
      result: outcome.ok ? (outcome.raw as object) : null,
      error: outcome.ok ? null : outcome.error,
      answeredModel,
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      completedAt: new Date(),
    };
    const done = await tx
      .update(extractions)
      .set(ai ? { status: local ? 'succeeded' : 'failed', result: local, error: local ? null : 'Zonder AI niet leesbaar', completedAt: finished.completedAt } : finished)
      .where(and(eq(extractions.administrationId, ctx.administrationId), eq(extractions.id, pending.id), eq(extractions.status, 'pending')))
      .returning({ id: extractions.id });
    if (done.length > 0 && ai) {
      const [row] = await tx.insert(extractions).values({ administrationId: ctx.administrationId, documentId: pending.documentId, ...ai, ...finished }).returning({ id: extractions.id });
      extractionId = row!.id;
      await tx
        .update(purchaseDocuments)
        .set({ extractionId })
        .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, id), eq(purchaseDocuments.extractionId, pending.id), eq(purchaseDocuments.status, 'draft')));
    }
    if (done.length === 0 || !outcome.ok) return { result: null, entityId: id, summary: { status: outcome.ok ? 'succeeded' : 'failed' } };

    const [d] = await tx
      .select()
      .from(purchaseDocuments)
      .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, id), eq(purchaseDocuments.extractionId, extractionId)))
      .for('update');
    const [hasLines] = await tx.select({ id: purchaseDocumentLines.id }).from(purchaseDocumentLines).where(eq(purchaseDocumentLines.purchaseDocumentId, id)).limit(1);
    // A draft the user already filled in keeps their input.
    if (!d || d.status !== 'draft' || hasLines) return { result: null, entityId: id, summary: { status: 'succeeded', applied: false } };

    const books = await loadBooks(tx, ctx.administrationId);
    const e = outcome.parsed;
    const candidates = await tx
      .select({ id: contacts.id, companyName: contacts.companyName, vatId: contacts.vatId, kvkNumber: contacts.kvkNumber, enterpriseNumber: contacts.enterpriseNumber })
      .from(contacts)
      .where(and(eq(contacts.administrationId, ctx.administrationId), isNull(contacts.archivedAt)));
    const match = matchSupplier(e.supplier, candidates);
    const contact = match ? (await tx.select().from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, match.contactId))))[0] : undefined;
    const proposal = propose(e, contact, books);
    await tx
      .update(purchaseDocuments)
      .set({
        contactId: contact?.id ?? null,
        invoiceNumber: e.invoiceNumber?.slice(0, 100) ?? null,
        invoiceDate: e.invoiceDate,
        deliveryDate: e.deliveryDate,
        dueDate: e.dueDate,
        description: e.description || null,
        currency: e.currency,
        customerDetailsOnDocument: e.customerDetailsOnDocument,
      })
      .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, id)));
    await writeLines(tx, ctx, id, proposalRows(proposal.lines, e.currency, null, books), books);
    return { result: null, entityId: id, summary: { status: 'succeeded', applied: true, matchedOn: match?.matchedOn ?? null } };
  });
}

/**
 * A one-time URL to upload a purchase document (MCP, PLAN.md 8), valid for 15 minutes. With a target the file goes
 * with that manual entry or bank transaction instead (B238), and with no other: the target is in the signature. The
 * same idempotency key gives the same user the same URL; the request is in the audit log.
 */
export async function requestDocumentUpload(ctx: Ctx, input: { idempotencyKey?: string; target?: EntryDocumentTarget } = {}): Promise<{ uploadUrl: string; method: 'POST'; expiresAt: string; instructions: string }> {
  const { idempotencyKey: key, target } = parseInput(z.object({ idempotencyKey, target: entryDocumentTargetInput.optional() }).strict(), input);
  if (target) await requirePermission(ctx, 'entry_document.attach');
  return mutate(ctx, { action: 'purchase_document.request_upload', entityType: 'document', input: { userId: ctx.userId, target }, idempotencyKey: key }, async (tx) => {
    if (target) await requireEntryDocumentTarget(tx, ctx, target);
    const signed = signUploadUrl({ administrationId: ctx.administrationId, userId: ctx.userId, clientId: ctx.clientId, target });
    return {
      result: {
        uploadUrl: signed.url,
        method: 'POST' as const,
        expiresAt: signed.expiresAt,
        instructions: `POST de bytes van de pdf, foto of e-factuur (UBL) als body naar deze URL, met de bestandsnaam in de query-parameter filename. ${target ? `Het bestand komt bij de ${'manualEntryId' in target ? 'memoriaalboeking' : 'banktransactie'} en wordt niet uitgelezen of geboekt. Het antwoord bevat het stuk.` : 'Het antwoord bevat het inkoopstuk.'} De URL werkt voor één bestand.`,
      },
      summary: { expiresAt: signed.expiresAt, ...target },
    };
  });
}

// ===== Draft =====

const lineInput = z
  .object({
    description: z.string().trim().max(2000).default(''),
    ledgerAccountId: z.uuid(),
    /** Required, except in an administration without VAT returns; there the amounts include VAT. */
    vatCodeId: z.uuid().optional(),
    /** Excl. VAT in euro. Required for a euro document; computed from the rate otherwise. */
    amountCents: cents.optional(),
    /** Excl. VAT in the document currency (foreign currency only). */
    foreignAmountCents: cents.optional(),
    /** VAT as stated on the document, in euro; leave out to compute. Only for codes with charged VAT. */
    vatCents: cents.nullable().optional(),
    /** For how many lines of the supplier's document this line stands (B243). */
    documentLineCount: z.number().int().min(1).max(MAX_DOCUMENT_LINE_COUNT).default(1),
  })
  .strict();

export const updatePurchaseDocumentDraftInput = z
  .object({
    id: z.uuid(),
    contactId: z.uuid().nullable().optional(),
    /** Creates the supplier as a contact and links it (instead of contactId). */
    newSupplier: z
      .object({
        companyName: z.string().trim().min(1).max(200),
        vatId: optionalText(20),
        kvkNumber: optionalText(8),
        enterpriseNumber: contactFields.enterpriseNumber.optional(),
        /** The country of the administration when absent. */
        countryCode: z.string().regex(/^[A-Z]{2}$/).optional(),
      })
      .strict()
      .optional(),
    invoiceNumber: optionalText(100),
    invoiceDate: z.iso.date().nullable().optional(),
    deliveryDate: z.iso.date().nullable().optional(),
    dueDate: z.iso.date().nullable().optional(),
    description: optionalText(500),
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
    fxRateE6: z.number().int().positive().nullable().optional(),
    /** Replaces all lines when given. */
    lines: z.array(lineInput).max(100).optional(),
    idempotencyKey,
  })
  .strict();

export async function updatePurchaseDocumentDraft(ctx: Ctx, input: z.input<typeof updatePurchaseDocumentDraftInput>): Promise<PurchaseDocument> {
  const { idempotencyKey: key, ...data } = parseInput(updatePurchaseDocumentDraftInput, input);
  if (data.newSupplier && data.contactId) throw new ServiceError('validation', 'Kies een bestaand contact of maak een nieuwe leverancier, niet beide.');
  return mutate(ctx, { action: 'purchase_document.update', entityType: 'purchase_document', input: data, idempotencyKey: key }, async (tx) => {
    const d = await lockDraft(tx, ctx, data.id);
    const books = await loadBooks(tx, ctx.administrationId);
    let contactId = data.contactId === undefined ? d.contactId : data.contactId;
    if (data.newSupplier) {
      await checkVatId(tx, ctx, data.newSupplier.vatId);
      const [c] = await tx
        .insert(contacts)
        .values({ administrationId: ctx.administrationId, isSupplier: true, isCustomer: false, ...data.newSupplier, countryCode: data.newSupplier.countryCode ?? books.country })
        .returning({ id: contacts.id });
      contactId = c!.id;
    } else if (data.contactId) {
      const [c] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, data.contactId)));
      if (!c) throw new ServiceError('validation', 'Het contact bestaat niet in deze administratie.');
    }
    const currency = data.currency ?? d.currency;
    const fxRateE6 = currency === 'EUR' ? null : data.fxRateE6 === undefined ? d.fxRateE6 : data.fxRateE6;
    await tx
      .update(purchaseDocuments)
      .set({
        contactId,
        ...(data.invoiceNumber !== undefined ? { invoiceNumber: data.invoiceNumber } : {}),
        ...(data.invoiceDate !== undefined ? { invoiceDate: data.invoiceDate } : {}),
        ...(data.deliveryDate !== undefined ? { deliveryDate: data.deliveryDate } : {}),
        ...(data.dueDate !== undefined ? { dueDate: data.dueDate } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        currency,
        fxRateE6,
      })
      .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, d.id)));

    let rows: LineRow[] | null = null;
    if (data.lines) {
      rows = data.lines.map((l, i) => {
        const account = books.accountById.get(l.ledgerAccountId);
        if (!account) throw new ServiceError('validation', `Regel ${i + 1}: de rekening bestaat niet in deze administratie.`);
        if (account.systemRole && account.systemRole !== 'suspense') throw new ServiceError('validation', `Regel ${i + 1}: kies een kosten- of activarekening, geen systeemrekening.`);
        if (account.type === 'revenue') throw new ServiceError('validation', `Regel ${i + 1}: kies een kosten- of activarekening, geen omzetrekening.`);
        const code = l.vatCodeId ? books.codeById.get(l.vatCodeId) : books.vatPeriod === 'none' ? noVatCode(books.codeRows, 'purchase') : null;
        if (code === null) throw new ServiceError('validation', `Regel ${i + 1}: kies een btw-code.`);
        if (!code) throw new ServiceError('validation', `Regel ${i + 1}: de btw-code bestaat niet in deze administratie.`);
        if (code.direction !== 'purchase') throw new ServiceError('validation', `Regel ${i + 1}: kies een btw-code voor inkoop.`);
        checkCodeFits(books.vatPeriod, code, `Regel ${i + 1}: `);
        if (l.vatCents != null && code.mechanism !== 'charged') throw new ServiceError('validation', `Regel ${i + 1}: bij ${code.code} staat geen btw-bedrag op het stuk.`);
        if (currency === 'EUR') {
          if (l.amountCents === undefined) throw new ServiceError('validation', `Regel ${i + 1}: vul het bedrag ${books.vatPeriod === 'none' ? 'inclusief' : 'exclusief'} btw in.`);
          return { description: l.description, ledgerAccountId: l.ledgerAccountId, vatCodeId: code.id, amountCents: l.amountCents, vatCents: l.vatCents ?? null, foreignAmountCents: null, documentLineCount: l.documentLineCount };
        }
        if (l.foreignAmountCents === undefined) throw new ServiceError('validation', `Regel ${i + 1}: vul het bedrag in ${currency} in.`);
        return {
          description: l.description,
          ledgerAccountId: l.ledgerAccountId,
          vatCodeId: code.id,
          foreignAmountCents: l.foreignAmountCents,
          amountCents: fxRateE6 ? toEuroCents(l.foreignAmountCents, fxRateE6) : (l.amountCents ?? null),
          vatCents: l.vatCents ?? null,
          documentLineCount: l.documentLineCount,
        };
      });
    } else {
      const current = await tx
        .select()
        .from(purchaseDocumentLines)
        .where(and(eq(purchaseDocumentLines.administrationId, ctx.administrationId), eq(purchaseDocumentLines.purchaseDocumentId, d.id)))
        .orderBy(asc(purchaseDocumentLines.position));
      const contactChanged = contactId !== d.contactId && contactId !== null;
      const ext = d.extractionId ? (await tx.select().from(extractions).where(and(eq(extractions.administrationId, ctx.administrationId), eq(extractions.id, d.extractionId))))[0] : undefined;
      const parsed = ext?.status === 'succeeded' ? parsedResult(ext.result, books.country) : null;
      if (contactChanged && parsed) {
        // A newly chosen supplier brings its remembered category: propose the lines again, unless they were changed by hand.
        const contactOf = async (id: string | null) => (id ? (await tx.select().from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, id))))[0] : undefined);
        const contact = await contactOf(contactId);
        if (rememberedFor(contact, books)) {
          const proposed = proposalRows(propose({ ...parsed, currency: d.currency }, await contactOf(d.contactId), books).lines, d.currency, d.fxRateE6, books);
          if (sameLines(current, proposed)) rows = proposalRows(propose({ ...parsed, currency }, contact, books).lines, currency, fxRateE6, books);
        }
      }
      if (!rows && (data.currency !== undefined || data.fxRateE6 !== undefined)) {
        rows = current.map((l) => ({
          description: l.description,
          ledgerAccountId: l.ledgerAccountId,
          vatCodeId: l.vatCodeId,
          foreignAmountCents: currency === 'EUR' ? null : (l.foreignAmountCents ?? l.amountCents),
          amountCents: currency === 'EUR' ? (l.amountCents ?? l.foreignAmountCents) : fxRateE6 ? toEuroCents(l.foreignAmountCents ?? l.amountCents ?? 0, fxRateE6) : null,
          vatCents: l.vatCents,
          documentLineCount: l.documentLineCount,
        }));
      }
    }
    if (rows) await writeLines(tx, ctx, d.id, rows, books);
    return { result: await loadView(tx, ctx, d.id), entityId: d.id, summary: { lines: rows?.length ?? null } };
  });
}

export async function deletePurchaseDocumentDraft(ctx: Ctx, input: { id: string }): Promise<{ id: string }> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  return mutate(ctx, { action: 'purchase_document.delete', entityType: 'purchase_document', input: { id } }, async (tx) => {
    await lockDraft(tx, ctx, id);
    await tx.delete(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, id)));
    return { result: { id }, entityId: id };
  });
}

// ===== Booking =====

/**
 * Books a confirmed draft: the journal entry of paragraph 7 in the same transaction, and the
 * supplier remembers the category and VAT code of the largest line. When a booked document of the
 * supplier has the same invoice number, it refuses until `confirmDuplicate` is given (B71). When the return over
 * its VAT is closed, it is a correction on that quarter and refuses until `vatCorrection` is given (B250).
 */
export async function bookPurchaseDocument(ctx: Ctx, input: { id: string; confirmDuplicate?: boolean; vatCorrection?: boolean; idempotencyKey?: string }): Promise<PurchaseDocument> {
  const { id, confirmDuplicate, vatCorrection, idempotencyKey: key } = parseInput(z.object({ id: z.uuid(), confirmDuplicate: z.boolean().optional(), vatCorrection: z.boolean().optional(), idempotencyKey }).strict(), input);
  return mutate(ctx, { action: 'purchase_document.book', entityType: 'purchase_document', input: { id, confirmDuplicate: confirmDuplicate || undefined, vatCorrection: vatCorrection || undefined }, idempotencyKey: key }, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${ctx.administrationId}::uuid))`);
    const d = await lockDraft(tx, ctx, id);
    const books = await loadBooks(tx, ctx.administrationId);
    const country = await countryOf(tx, ctx.administrationId);
    const { creditors, vatPayable, vatReceivable } = books.roles;
    if (!creditors || !vatPayable || !vatReceivable) throw new ServiceError('validation', 'De rekeningen Crediteuren, Te betalen btw en Te vorderen btw ontbreken.');
    if (!d.contactId) throw new ServiceError('validation', 'Kies of maak eerst de leverancier.');
    if (!d.invoiceDate) throw new ServiceError('validation', 'Vul de datum van het stuk in.');
    if (d.currency !== 'EUR' && !d.fxRateE6) throw new ServiceError('validation', `Vul de koers van ${d.currency} in.`);
    // The lock makes two bookings of the same supplier wait for each other, so both cannot miss the other as duplicate.
    const [contact] = await tx.select().from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, d.contactId))).for('no key update');
    if (!contact) throw notFound('Leverancier');
    const rows = await tx
      .select()
      .from(purchaseDocumentLines)
      .where(and(eq(purchaseDocumentLines.administrationId, ctx.administrationId), eq(purchaseDocumentLines.purchaseDocumentId, id)))
      .orderBy(asc(purchaseDocumentLines.position));
    if (rows.length === 0 || rows.some((l) => l.amountCents === null)) throw new ServiceError('validation', 'Vul de bedragen van alle regels in.');
    let built: ReturnType<typeof buildBooking>;
    try {
      built = buildBooking(d, rows, books);
    } catch (e) {
      if (e instanceof Error && /afwijkende leverdatum/.test(e.message)) throw new ServiceError('validation', e.message);
      mapCoreError(e);
    }
    if (!built) throw new Error('A draft with everything filled in has a booking');
    const { lines, totals, entryLines, vatDate } = built;
    const placement = await placeVat(tx, ctx, { vatDate, bookingDate: d.invoiceDate, lines: entryLines, vatCorrection });
    const closed = placement.corrects || vatDate === d.invoiceDate ? null : vatClosedOn(await loadClosedVatRanges(tx, ctx.administrationId), vatDate);
    if (closed) {
      throw new ServiceError('conflict', country === 'BE' ? belgianClosedServiceDateText(vatDate, closed) : closedServiceDateText(vatDate, closed, await replacedVatDates(tx, ctx, d)));
    }

    const duplicates = (await duplicatesOf(tx, ctx, d)).filter((m) => m.kind === 'number' && m.document.status === 'booked');
    const paid = await directPaymentOf(tx, ctx, { ...d, totalCents: totals.totalCents }, contact.companyName, books, lines.some((l) => books.defs.get(l.vatCode)?.mechanism !== 'none'));
    const doubles = [...duplicates.map(duplicateWarning), ...(paid ? [paid.warning] : [])];
    if (doubles.length > 0 && !confirmDuplicate) throw new DuplicatePurchaseError(doubles);

    await tx
      .update(purchaseDocuments)
      .set({ status: 'booked', subtotalCents: totals.subtotalCents, vatCents: totals.vatCents, totalCents: totals.totalCents, bookedAt: new Date(), bookedByUserId: ctx.userId })
      .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, id)));
    const entry = await insertJournalEntry(tx, ctx.administrationId, {
      date: d.invoiceDate,
      vatDate: placement.vatDate,
      description: ['Inkoop', contact.companyName, d.invoiceNumber].filter(Boolean).join(' ').slice(0, 500),
      sourceType: 'purchase_document',
      purchaseDocumentId: id,
      createdByUserId: ctx.userId,
      createdVia: ctx.source,
      lines: entryLines.map((l) => ({
        ledgerAccountId: l.accountId,
        amountCents: l.amountCents,
        description: l.description ?? null,
        vatCodeId: l.vatCode ? (books.codeIdByCode.get(l.vatCode) ?? null) : null,
        vatRubric: l.vatRubric ?? null,
        vatComponent: l.vatComponent ?? null,
        contactId: l.accountId === creditors ? contact.id : null,
        purchaseDocumentId: l.accountId === creditors ? id : null,
      })),
    });
    await recordVatCorrection(tx, ctx, { entryId: entry.id, placement, lines: entryLines });

    const remember = rememberedDefaults(rows.map((r) => ({ accountId: r.ledgerAccountId, vatCode: r.vatCodeId, amountCents: r.amountCents ?? 0, isCategory: isCategoryAccount(books.accountById.get(r.ledgerAccountId), books.country) })));
    await tx
      .update(contacts)
      .set({ isSupplier: true, ...(remember ? { defaultExpenseAccountId: remember.accountId, defaultPurchaseVatCodeId: remember.vatCode } : {}) })
      .where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, contact.id)));
    return { result: await loadView(tx, ctx, id), entityId: id, summary: { totalCents: totals.totalCents, entryNo: entry.entryNo, ...(placement.corrects ? { correctsQuarter: quarterRef(placement.corrects) } : {}), ...(duplicates.length > 0 ? { confirmedDuplicateOf: duplicates.map((m) => m.document.id) } : {}), ...(paid ? { confirmedPaymentBookedDirectly: paid.payment.id } : {}) } };
  });
}

/**
 * A booked document paid with private money: D Creditors; C Private deposits (of the partner, in a vof or maatschap), for
 * what is still open. In a stichting or vereniging somebody paid it in advance: C the debt to that person (B147).
 */
export async function registerPrivatePayment(ctx: Ctx, input: { id: string; date?: string; partnerId?: string; idempotencyKey?: string } & PersonInput): Promise<PurchaseDocument> {
  const data = parseInput(z.object({ id: z.uuid(), date: z.iso.date().optional(), partnerId: z.uuid().optional(), contactId: z.uuid().optional(), newPersonName: newPersonNameField.optional(), idempotencyKey }).strict(), input);
  return mutate(ctx, { action: 'purchase_document.private_payment', entityType: 'purchase_document', input: { id: data.id, date: data.date, partnerId: data.partnerId, contactId: data.contactId, newPersonName: data.newPersonName }, idempotencyKey: data.idempotencyKey }, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${ctx.administrationId}::uuid))`);
    const [d] = await tx.select().from(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, data.id))).for('update');
    if (!d) throw notFound('Inkoopstuk');
    const profile = await loadProfile(tx, ctx.administrationId);
    const { words } = profile;
    if (d.status !== 'booked') throw new ServiceError('validation', `Alleen een geboekt inkoopstuk kan ${words.privatePaidBy} betaald zijn.`);
    const books = await loadBooks(tx, ctx.administrationId);
    const { creditors } = books.roles;
    if (!creditors) throw missingAccount('Crediteuren', books.accountRows.some((a) => a.systemRole === 'equity'));
    refusePerson(profile, data);
    const advances = profile.advancesAccount ? await advancesAccount(tx, ctx.administrationId, profile) : null;
    if (advances) await requirePartner(tx, ctx.administrationId, false, data.partnerId);
    const person = advances ? await requirePerson(tx, ctx, data) : null;
    const { deposits: privateDeposits, partner } = advances ? { deposits: advances, partner: null } : await ownerAccounts(tx, ctx, data.partnerId);
    const open = (await openAmounts(tx, ctx.administrationId, [d.id])).get(d.id) ?? 0;
    if (open <= 0) throw new ServiceError('validation', 'Er staat niets meer open op dit inkoopstuk.');
    const date = data.date ?? d.invoiceDate!;
    const lines = buildPrivatePaymentEntry({ amountCents: open, accounts: { creditors, privateDeposits } });
    const entry = await insertJournalEntry(tx, ctx.administrationId, {
      date,
      description: `${words.privatePaid}${partner || person ? ` door ${(partner ?? person)!.name}` : ''}: inkoop ${d.invoiceNumber ?? ''}`.trim().slice(0, 500),
      sourceType: 'private_payment',
      purchaseDocumentId: d.id,
      createdByUserId: ctx.userId,
      createdVia: ctx.source,
      lines: lines.map((l) => ({
        ledgerAccountId: l.accountId,
        amountCents: l.amountCents,
        contactId: l.accountId === creditors ? d.contactId : (person?.id ?? null),
        purchaseDocumentId: l.accountId === creditors ? d.id : null,
      })),
    });
    return { result: await loadView(tx, ctx, d.id), entityId: d.id, summary: { amountCents: open, entryNo: entry.entryNo, ...(partner ? { partnerId: partner.id } : {}), ...(person ? { contactId: person.id } : {}) } };
  });
}

/**
 * Takes back `registerPrivatePayment`, for one registered on the wrong document (B122): reverses every private
 * payment of the document that still counts, on a date in an open period. The document is open again.
 */
export async function reversePrivatePayment(ctx: Ctx, input: { id: string; date: string; idempotencyKey?: string }): Promise<PurchaseDocument> {
  const data = parseInput(z.object({ id: z.uuid(), date: z.iso.date(), idempotencyKey }).strict(), input);
  return mutate(ctx, { action: 'purchase_document.reverse_private_payment', entityType: 'purchase_document', input: { id: data.id, date: data.date }, idempotencyKey: data.idempotencyKey }, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${ctx.administrationId}::uuid))`);
    const [d] = await tx.select().from(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, data.id))).for('update');
    if (!d) throw notFound('Inkoopstuk');
    const payments = await privatePaymentsOf(tx, ctx, d.id);
    if (payments.length === 0) {
      const { words } = await loadProfile(tx, ctx.administrationId);
      throw new ServiceError('validation', `Dit inkoopstuk heeft geen boeking '${words.privatePaid}' om terug te draaien.`);
    }
    if (payments.some((p) => data.date < p.date)) throw new ServiceError('validation', 'Een tegenboeking kan niet eerder gedateerd zijn dan de oorspronkelijke boeking.');
    const paid = await tx.select().from(journalLines).where(and(eq(journalLines.administrationId, ctx.administrationId), inArray(journalLines.entryId, payments.map((p) => p.id))));
    await checkAdvanceLines(tx, ctx, data.date, paid.map((l) => ({ ...l, amountCents: -l.amountCents })), { reversal: true });
    for (const p of payments) {
      const lines = await tx.select().from(journalLines).where(and(eq(journalLines.administrationId, ctx.administrationId), eq(journalLines.entryId, p.id))).orderBy(asc(journalLines.lineNo));
      await insertJournalEntry(tx, ctx.administrationId, {
        date: data.date,
        description: `Tegenboeking van boeking ${p.entryNo}`,
        sourceType: 'private_payment',
        purchaseDocumentId: d.id,
        reversesEntryId: p.id,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
        lines: lines.map((l) => ({ ledgerAccountId: l.ledgerAccountId, amountCents: -l.amountCents, description: l.description, contactId: l.contactId, purchaseDocumentId: l.purchaseDocumentId })),
      });
    }
    return { result: await loadView(tx, ctx, d.id), entityId: d.id, summary: { reversedEntryNos: payments.map((p) => p.entryNo) } };
  });
}

/** The private payments of a document that were not reversed. */
async function privatePaymentsOf(tx: Tx, ctx: Ctx, id: string): Promise<{ id: string; entryNo: number; date: string }[]> {
  const rows = await tx
    .select({ id: journalEntries.id, entryNo: journalEntries.entryNo, date: journalEntries.date, reverses: journalEntries.reversesEntryId })
    .from(journalEntries)
    .where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.purchaseDocumentId, id), eq(journalEntries.sourceType, 'private_payment')))
    .orderBy(asc(journalEntries.entryNo));
  const reversed = new Set(rows.map((r) => r.reverses));
  return rows.filter((r) => r.reverses === null && !reversed.has(r.id));
}

/**
 * Reverses a booked document: a reversal entry dated in an open period, the document becomes
 * "reversed" and a new draft with the same file and lines replaces it. Without a date it gets the
 * proposed one. The VAT goes out of the quarter it is in, or when that is closed, out of the quarter
 * of the reversal (B242). When the return of that quarter is closed in the app, the reversal is a correction on it and
 * refuses until `vatCorrection` is given (B254). A paid document is refused; reverse the payment first.
 */
export async function reversePurchaseDocument(ctx: Ctx, input: { id: string; date?: string; vatCorrection?: boolean; idempotencyKey?: string }): Promise<PurchaseDocument> {
  const data = parseInput(z.object({ id: z.uuid(), date: z.iso.date().optional(), vatCorrection: z.boolean().optional(), idempotencyKey }).strict(), input);
  return mutate(ctx, { action: 'purchase_document.reverse', entityType: 'purchase_document', input: { id: data.id, date: data.date, vatCorrection: data.vatCorrection || undefined }, idempotencyKey: data.idempotencyKey }, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${ctx.administrationId}::uuid))`);
    const [d] = await tx.select().from(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, data.id))).for('update');
    if (!d) throw notFound('Inkoopstuk');
    if (d.status !== 'booked') throw new ServiceError('validation', 'Alleen een geboekt inkoopstuk kan worden tegengeboekt.');
    if (d.isImported) throw new ServiceError('validation', 'Dit stuk komt uit je vorige pakket en kan niet worden tegengeboekt. Corrigeer het met een memoriaalboeking.');
    const open = (await openAmounts(tx, ctx.administrationId, [d.id])).get(d.id) ?? 0;
    if (open !== d.totalCents) {
      const { words } = await loadProfile(tx, ctx.administrationId);
      const how = (await privatePaymentsOf(tx, ctx, d.id)).length > 0 ? `Draai eerst '${words.privatePaid}' terug.` : 'Draai eerst de betaling terug: boek de bankboeking tegen, of de memoriaalboeking die naar dit stuk verwijst.';
      throw new ServiceError('validation', `Dit inkoopstuk is (deels) betaald. ${how}`);
    }
    const booked = await bookingOf(tx, ctx, d.id);
    if (!booked) throw notFound('Journaalpost');
    const original = booked.entry;
    const proposal = await reversalOf(tx, ctx, booked.entry, 'stuk');
    const date = data.date ?? proposal.date;
    if (date < original.date) throw new ServiceError('validation', 'Een tegenboeking kan niet eerder gedateerd zijn dan de oorspronkelijke boeking.');
    const placement = await placeReversal(tx, ctx, { original, hasVat: booked.hasVat, vatDate: proposal.vatDate ?? date, bookingDate: date, vatCorrection: data.vatCorrection });
    const { vatDate } = placement;
    const lines = await tx.select().from(journalLines).where(and(eq(journalLines.administrationId, ctx.administrationId), eq(journalLines.entryId, original.id))).orderBy(asc(journalLines.lineNo));

    await tx.update(purchaseDocuments).set({ status: 'reversed' }).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.id, d.id)));
    const reversal = await insertJournalEntry(tx, ctx.administrationId, {
      date,
      vatDate,
      description: `Tegenboeking van boeking ${original.entryNo}`,
      sourceType: 'purchase_document',
      purchaseDocumentId: d.id,
      reversesEntryId: original.id,
      createdByUserId: ctx.userId,
      createdVia: ctx.source,
      lines: lines.map((l) => ({
        ledgerAccountId: l.ledgerAccountId,
        amountCents: -l.amountCents,
        description: l.description,
        vatCodeId: l.vatCodeId,
        vatRubric: l.vatRubric as never,
        vatComponent: l.vatComponent as never,
        contactId: l.contactId,
        purchaseDocumentId: l.purchaseDocumentId,
      })),
    });
    await recordVatCorrection(tx, ctx, { entryId: reversal.id, placement, lines });

    const { id: _id, status: _s, bookedAt: _b, bookedByUserId: _u, createdAt: _c, updatedAt: _up, replacesId: _r, ...copy } = d;
    const [draft] = await tx.insert(purchaseDocuments).values({ ...copy, status: 'draft', replacesId: d.id }).returning({ id: purchaseDocuments.id });
    const rows = await tx.select().from(purchaseDocumentLines).where(and(eq(purchaseDocumentLines.administrationId, ctx.administrationId), eq(purchaseDocumentLines.purchaseDocumentId, d.id))).orderBy(asc(purchaseDocumentLines.position));
    if (rows.length) {
      await tx.insert(purchaseDocumentLines).values(rows.map(({ id: _lid, purchaseDocumentId: _p, ...l }) => ({ ...l, purchaseDocumentId: draft!.id })));
    }
    return { result: await loadView(tx, ctx, draft!.id), entityId: draft!.id, summary: { reversed: d.id, entryNo: reversal.entryNo, date, vatDate, ...(placement.corrects ? { correctsQuarter: quarterRef(placement.corrects) } : {}) } };
  });
}
